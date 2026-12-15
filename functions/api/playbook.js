// 15.12.2026 (Yoni: "מאשר הכל. תמשיך", after the draft of the playbook, https://claude.ai/artifact/SjrbH2V2UamYgWXEaML73Z):
// the playbook (ספר הדרכים), the union's own experience inside the coordinators' bot: practical ways that worked, always marked
// "ניסיון האגודה, לא תקנון". His decisions, 14.12.2026 23:08-23:11: the bot uses it in two levels (the ways to try in every "no",
// and the "רעיונות נוספים" button on demand); "אני רוצה שגם היורים יוסיפו לספר הדרכים וגם אחרים שאאשר": the head, the campus
// chairs and whoever he adds write directly; every item keeps its author and date; the head is told of every change by another
// writer and can edit, hide or delete. No model is called here.
//   POST { op: 'list' }                       (signed in, bench too) -> { items, can, admin }   the hidden ones only for writers
//   POST { op: 'save', item }                 (a writer) -> { item }   no id: a new item; with id: an edit
//   POST { op: 'hide', id, hidden }           (a writer) -> { ok }
//   POST { op: 'delete', id }                 (the head) -> { ok }
//   POST { op: 'log' }                        (the head) -> { rows }   the last 300 changes
//   POST { op: 'editors' } / { op: 'editors', uids: [...] } (the head) -> { people: [{ uid, name, on }] }
// Kept in docs: config/playbook = { items, log }, config/playbook_editors = { uids }.
import { json, text, who, setup } from '../_lib.js';
import { notify, headMail } from './push.js';
import { PLAYBOOK_SEED } from '../_playbook_seed.js';
const LIM = { topic: 40, when: 300, what: 700, who: 200, source: 200, caution: 300 };
const MAX_ITEMS = 400, MAX_LOG = 300, PER_DAY = 60;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\r/g, '').trim().slice(0, n);
const rid = () => 'pb' + [...crypto.getRandomValues(new Uint8Array(6))].map(x => x.toString(16).padStart(2, '0')).join('');
const ID = /^pb[a-f0-9]{1,16}$/;
async function readDoc(env, path, dflt) { try { const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind(path).first(); return r ? JSON.parse(r.data) : dflt; } catch (_) { return dflt; } }
const writeDoc = (env, path, v, now) => env.DB.prepare('INSERT OR REPLACE INTO docs (path, coll, data, t) VALUES (?, ?, ?, ?)').bind(path, 'config', JSON.stringify(v), now).run();
async function editors(env) { const d = await readDoc(env, 'config/playbook_editors', {}); return Array.isArray(d.uids) ? d.uids.map(String) : []; }
// the page this came from: the trial copy's links lead back to the trial copy
const baseOf = request => { try { return /^\/coord-next\//.test(new URL(request.headers.get('Referer') || '').pathname) ? '/coord-next/' : '/coord/'; } catch (_) { return '/coord/'; } };
const pub = (it, writer) => { const o = { id: it.id, topic: it.topic, when: it.when, what: it.what, who: it.who || '', source: it.source || '', caution: it.caution || '', byName: it.byName || '', t: it.t || 0 };
  if (writer) Object.assign(o, { hidden: !!it.hidden, editedBy: it.editedBy || '', editedT: it.editedT || 0 }); return o; };
async function tellHead(env, origin, base, what) {
  const link = origin + base + '?playbook=1';
  try { await notify(env, 'admin', what, link); } catch (_) {}
  try { await headMail(env, origin, what, what + '.\nאפשר לראות, לערוך, להסתיר או למחוק בבוט: ספר הדרכים.', link); } catch (_) {}
}
export async function onRequestPost({ request, env, waitUntil }) {
  const url = new URL(request.url), origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return text('forbidden', 403);
  if (!env.DB) return text('the storage is not connected yet (binding DB)', 503);
  const u = await who(request, env);
  if (!u || u.notify) return text('sign in', 401);
  let b = {}; try { b = await request.json(); } catch (_) { return text('bad request', 400); }
  await setup(env);
  const now = Date.now(), ed = u.admin || u.bench ? [] : await editors(env), can = !u.bench && (!!u.admin || ed.includes(u.uid));
  const later = async p => { if (typeof waitUntil === 'function') { try { waitUntil(p); return; } catch (_) {} } try { await p; } catch (_) {} };
  let book = await readDoc(env, 'config/playbook', null);
  if (!book) { book = JSON.parse(JSON.stringify(PLAYBOOK_SEED)); try { await env.DB.prepare('INSERT OR IGNORE INTO docs (path, coll, data, t) VALUES (?, ?, ?, ?)').bind('config/playbook', 'config', JSON.stringify(book), now).run(); } catch (_) {} }
  book.items = Array.isArray(book.items) ? book.items : []; book.log = Array.isArray(book.log) ? book.log : [];
  if (b.op === 'list') return json({ can, admin: !!u.admin && !u.bench, items: book.items.filter(it => can || !it.hidden).map(it => pub(it, can)) });
  if (!can) return json({ code: 'permission_denied' }, 403);
  const name = u.admin ? 'יוני' : clean(u.name, 60) || 'רכז/ת';
  const logIt = (op, it) => { book.log.unshift({ t: now, op, id: it.id, topic: it.topic, uid: u.uid, name }); book.log = book.log.slice(0, MAX_LOG); };
  if (b.op === 'save') {
    const day = book.log.filter(r => r.uid === u.uid && r.t > now - 864e5).length;
    if (!u.admin && day >= PER_DAY) return json({ error: 'too many' }, 429);
    const src = b.item || {}, it = {};
    for (const k of Object.keys(LIM)) it[k] = clean(src[k], LIM[k]);
    if (it.topic.length < 2 || it.when.length < 3 || it.what.length < 3) return json({ error: 'נדרשים נושא, מתי ומה עושים' }, 400);
    const id = String(src.id || '');
    let row;
    if (id) {
      if (!ID.test(id)) return json({ error: 'bad id' }, 400);
      row = book.items.find(x => x.id === id); if (!row) return json({ error: 'missing' }, 404);
      Object.assign(row, it, { editedBy: name, editedUid: u.uid, editedT: now }); logIt('edit', row);
    } else {
      if (book.items.length >= MAX_ITEMS) return json({ error: 'full' }, 413);
      row = Object.assign({ id: rid(), by: u.uid, byName: name, t: now, hidden: false }, it); book.items.push(row); logIt('add', row);
    }
    await writeDoc(env, 'config/playbook', book, now);
    if (!u.admin) await later(tellHead(env, url.origin, baseOf(request), 'ספר הדרכים: ' + name + (id ? ' עדכן/ה שיטה' : ' הוסיף/ה שיטה') + ' (' + row.topic + ')'));
    return json({ item: pub(row, true) });
  }
  if (b.op === 'hide') {
    const id = String(b.id || ''), row = ID.test(id) && book.items.find(x => x.id === id); if (!row) return json({ error: 'missing' }, 404);
    row.hidden = !!b.hidden; row.editedBy = name; row.editedUid = u.uid; row.editedT = now; logIt(row.hidden ? 'hide' : 'show', row);
    await writeDoc(env, 'config/playbook', book, now);
    if (!u.admin) await later(tellHead(env, url.origin, baseOf(request), 'ספר הדרכים: ' + name + (row.hidden ? ' הסתיר/ה שיטה' : ' החזיר/ה שיטה') + ' (' + row.topic + ')'));
    return json({ ok: true });
  }
  // ---- the head
  if (!u.admin) return json({ code: 'permission_denied' }, 403);
  if (b.op === 'delete') {
    const id = String(b.id || ''), row = ID.test(id) && book.items.find(x => x.id === id); if (!row) return json({ error: 'missing' }, 404);
    book.items = book.items.filter(x => x.id !== id); logIt('delete', row);
    await writeDoc(env, 'config/playbook', book, now);
    return json({ ok: true });
  }
  if (b.op === 'log') return json({ rows: book.log });
  if (b.op === 'editors') {
    let uids = await editors(env);
    if (Array.isArray(b.uids)) {
      uids = [...new Set(b.uids.map(x => String(x).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)).filter(Boolean))].slice(0, 200);
      await writeDoc(env, 'config/playbook_editors', { uids, t: new Date(now).toISOString() }, now);
    }
    let codes = []; try { codes = (await env.DB.prepare('SELECT uid, name FROM codes ORDER BY created').all()).results || []; } catch (_) {}
    return json({ people: codes.map(c => ({ uid: c.uid, name: c.name, on: uids.includes(c.uid) })) });
  }
  return text('unknown op', 400);
}
