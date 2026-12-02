// 2.12.2026 21:03 (Yoni: "לרכזים וגם ליו"רים יש רעיונות והצעות ומחשבות שהם רוצים לתת לי, שזה לא מקרה ספציפי... שזה יגיע אליי,
// ושיהיה לי איזושהי יכולת להתייחס לזה, וזה יבקש ממני להתייחס לזה, עד שאני אגיב, ככה שזה לא ילך לאיבוד במיילים, וגם לא
// בוואטסאפ"): a suggestions box inside the coordinators' bot. Whoever the head let in writes an idea (with files, if they
// wish); it reaches the head alone, with the sender's own name; it stays open until the head writes a reply, and the sender
// is then told. His decisions (21:05-21:06): for now only the campus chairs he named (the list is his: config/ideas, by the
// person's own sign-in, never by a name: two coordinators are called Rotem); a suggestion always carries a name; only he
// reads the suggestions; files can be attached.
// No model is called anywhere here. A file is kept in the database in pieces of text (base64) that the page cuts and sends
// one by one, so the server does no heavy work; only the head and the file's own sender can read it back.
//   POST { op: 'state' }                    -> { can, admin, waiting?, news? }
//   POST { op: 'send', text, files: n }     -> { id }             (the sender; open at once when no files follow)
//   POST { op: 'file', idea, name, mime, size, n } -> { fid }     then { op: 'chunk', fid, seq, data } for each piece
//   POST { op: 'done', id }                 -> { ok }             the files are in: the head is told now
//   POST { op: 'mine' }                     -> { rows }           the sender's own suggestions and the replies (marks them seen)
//   POST { op: 'list' }          (the head) -> { rows, waiting }
//   POST { op: 'reply', id, text, verdict } (the head) -> { ok, sent, mailed }   the sender gets a notification and a mail
//   POST { op: 'piece', fid, seq }          -> { data }           the head, or the sender of that file
//   POST { op: 'access' } / { op: 'access', uids: [...] } (the head) -> { people: [{ uid, name, on }] }
//   POST { op: 'delete', id }    (the head) -> { ok }             the suggestion and its files
import { json, text, who, setup } from '../_lib.js';
import { notify, headMail } from './push.js';
const MAX_TEXT = 4000, MAX_FILES = 5, MAX_FILE = 8 * 1048576, PIECE = 700000, PER_DAY = 20;
export const VERDICTS = ['מתקבל', 'בבדיקה', 'לא כרגע'];
const tables = env => env.DB.batch([
  env.DB.prepare('CREATE TABLE IF NOT EXISTS ideas (id TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, t INTEGER NOT NULL, ready INTEGER NOT NULL, base TEXT, verdict TEXT, reply TEXT, reply_t INTEGER, seen INTEGER)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS idea_files (fid TEXT PRIMARY KEY, idea TEXT NOT NULL, uid TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, n INTEGER NOT NULL, t INTEGER NOT NULL)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS idea_chunks (fid TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (fid, seq))')
]);
const rid = () => [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
const ID = /^[a-f0-9]{24}$/;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\r/g, '').trim().slice(0, n);
// the page this came from: the trial copy's links lead back to the trial copy
const baseOf = request => { try { return /^\/coord-next\//.test(new URL(request.headers.get('Referer') || '').pathname) ? '/coord-next/' : '/coord/'; } catch (_) { return '/coord/'; } };
async function allowList(env) { try { const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind('config/ideas').first(); const d = r ? JSON.parse(r.data) : {}; return Array.isArray(d.uids) ? d.uids.map(String) : []; } catch (_) { return []; } }
// a suggestion whose files never finished arriving (the page was closed in the middle) counts as sent after ten minutes
const READY = '(ready = 1 OR t < ?)';
export async function waitingIdeas(env, now) {
  try { await tables(env); const r = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(t) AS t0 FROM ideas WHERE reply_t IS NULL AND ' + READY).bind((now || Date.now()) - 600e3).first();
    const o = r && r.n ? await env.DB.prepare('SELECT base FROM ideas WHERE reply_t IS NULL AND ' + READY + ' ORDER BY t LIMIT 1').bind((now || Date.now()) - 600e3).first() : null;
    return { n: r ? r.n : 0, t0: r ? r.t0 : null, base: o && o.base === '/coord-next/' ? '/coord-next/' : '/coord/' }; } catch (_) { return { n: 0, t0: null, base: '/coord/' }; }
}
async function filesOf(env, ids) {
  const out = {}; if (!ids.length) return out;
  const rs = (await env.DB.prepare('SELECT fid, idea, name, mime, size, n, (SELECT COUNT(*) FROM idea_chunks c WHERE c.fid = f.fid) AS got FROM idea_files f WHERE idea IN (' + ids.map(() => '?').join(',') + ') ORDER BY t').bind(...ids).all()).results || [];
  for (const f of rs) (out[f.idea] = out[f.idea] || []).push({ fid: f.fid, name: f.name, mime: f.mime, size: f.size, n: f.n, whole: f.got === f.n });
  return out;
}
async function tellHead(env, origin, row) {
  const link = origin + (row.base || '/coord/') + '?ideas=1';
  let sent = 0, mailed = false;
  try { sent = await notify(env, 'admin', 'הצעה חדשה מאת ' + row.name, link); } catch (_) {}
  try { mailed = await headMail(env, origin, 'הצעה חדשה מאת ' + row.name, 'התקבלה הצעה חדשה בתיבת ההצעות של בוט הרכזים, מאת ' + row.name + '.\nההצעה עצמה מחכה בבוט: ניהול > הצעות. היא תישאר פתוחה, עם תזכורת יומית, עד שתיכתב לה תגובה.', link); } catch (_) {}
  return { sent, mailed };
}
// 2.12.2026 21:34 (Yoni: "השולח יקבל מייל"): the head's reply also goes to the sender by mail, to the address the sender gave in
// the details form (log/<uid>), through the small script of the department's tracking sheet, as the remarks on cases do. A script
// that has the tool "idea_reply" (Code.gs of 2.12.2026) words it as a reply to a suggestion; an older script does not know the
// tool, and the mail goes through "send_mail", whose own wording speaks of a remark on a case, so the label says what it is.
async function mailSender(env, uid, link, reply, verdict) {
  try {
    const row = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind('config/sheet').first(), cfg = row ? JSON.parse(row.data) : {};
    const secret = (env.SHEET_SECRET && String(env.SHEET_SECRET).length >= 24) ? String(env.SHEET_SECRET) : cfg.secret || '';
    const rec = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind('log/' + uid).first(), to = rec ? String(JSON.parse(rec.data).email || '').trim() : '';
    if (!cfg.url || secret.length < 24 || to.length > 120 || !/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(to)) return false;
    const call = async (tool, args) => { const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ tool, args, secret }), redirect: 'follow' }); let j = null; try { j = JSON.parse(await r.text()); } catch (_) {} return j; };
    const text = (verdict ? verdict + '. ' : '') + reply;
    let j = await call('idea_reply', { to, link, text: text.slice(0, 3000) });
    if (!(j && j.ok)) j = await call('send_mail', { to, link, label: 'תיבת ההצעות: תגובה להצעה ששלחת (לא מקרה של סטודנט)', text: text.slice(0, 700) });
    return !!(j && j.ok);
  } catch (_) { return false; }
}
// 2.12.2026 21:34 (Yoni: "לשמור על הצעות חצי שנה"): a suggestion that got its reply is kept for half a year from the reply, then
// removed with its files. One that still waits for a reply is never removed by time.
const KEEP = 183 * 864e5;
async function sweep(env, now) {
  try {
    const old = 'SELECT id FROM ideas WHERE reply_t IS NOT NULL AND reply_t < ?';
    await env.DB.batch([env.DB.prepare('DELETE FROM idea_chunks WHERE fid IN (SELECT fid FROM idea_files WHERE idea IN (' + old + '))').bind(now - KEEP),
      env.DB.prepare('DELETE FROM idea_files WHERE idea IN (' + old + ')').bind(now - KEEP), env.DB.prepare('DELETE FROM ideas WHERE reply_t IS NOT NULL AND reply_t < ?').bind(now - KEEP)]);
  } catch (_) {}
}
export async function onRequestPost({ request, env, waitUntil }) {
  const url = new URL(request.url), origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return text('forbidden', 403);
  if (!env.DB) return text('the storage is not connected yet (binding DB)', 503);
  const u = await who(request, env);
  if (!u || u.notify || u.bench) return text('sign in', 401);
  let b = {}; try { b = await request.json(); } catch (_) { return text('bad request', 400); }
  await setup(env); await tables(env);
  const now = Date.now(), list = u.admin ? [] : await allowList(env), can = !!u.admin || list.includes(u.uid);
  const later = async p => { if (typeof waitUntil === 'function') { try { waitUntil(p); return; } catch (_) {} } try { await p; } catch (_) {} };
  if (b.op === 'state') {
    if (u.admin) { const w = await waitingIdeas(env, now); return json({ can: true, admin: true, waiting: w.n, oldest: w.t0 }); }
    if (!can) return json({ can: false });
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM ideas WHERE uid = ? AND reply_t IS NOT NULL AND (seen IS NULL OR seen < reply_t)').bind(u.uid).first();
    return json({ can: true, news: r ? r.n : 0 });
  }
  if (!can) return json({ code: 'permission_denied' }, 403);
  // ---- the sender
  if (b.op === 'send') {
    // 21:08 (Yoni: "שגם תציג לי... כאילו אני גם יו"ר קמפוס"): the head tries the sender's side himself; such a suggestion is marked as a trial
    if (u.admin && !b.demo) return json({ error: 'the head reads the suggestions' }, 400);
    const body = clean(b.text, MAX_TEXT), nf = Math.max(0, Math.min(MAX_FILES, Number(b.files) || 0));
    if (body.length < 3) return json({ error: 'empty' }, 400);
    const day = await env.DB.prepare('SELECT COUNT(*) AS n FROM ideas WHERE uid = ? AND t > ?').bind(u.uid, now - 864e5).first();
    if (day && day.n >= PER_DAY) return json({ error: 'too many' }, 429);
    // the name is the one the head wrote beside this person's access code: it cannot be typed by the sender
    const row = { id: rid(), name: u.admin ? 'יוני (הצעת ניסיון)' : clean(u.name, 60) || 'רכז/ת', base: baseOf(request) };
    await env.DB.prepare('INSERT INTO ideas (id, uid, name, body, t, ready, base) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(row.id, u.uid, row.name, body, now, nf ? 0 : 1, row.base).run();
    if (!nf) await later(tellHead(env, url.origin, row));
    return json({ id: row.id });
  }
  if (b.op === 'file') {
    const idea = String(b.idea || ''); if (!ID.test(idea)) return json({ error: 'bad id' }, 400);
    const own = await env.DB.prepare('SELECT uid, ready FROM ideas WHERE id = ?').bind(idea).first();
    if (!own || own.uid !== u.uid || own.ready) return json({ code: 'permission_denied' }, 403);
    const size = Number(b.size) || 0, n = Number(b.n) || 0;
    if (size < 1 || size > MAX_FILE || n < 1 || n > Math.ceil(MAX_FILE * 4 / 3 / PIECE) + 1) return json({ error: 'too large' }, 413);
    const have = await env.DB.prepare('SELECT COUNT(*) AS n FROM idea_files WHERE idea = ?').bind(idea).first();
    if (have && have.n >= MAX_FILES) return json({ error: 'too many files' }, 429);
    const fid = rid(), name = clean(b.name, 120).replace(/[<>"\\/]/g, '_') || 'קובץ', mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(b.mime || '')) ? String(b.mime).slice(0, 80) : 'application/octet-stream';
    await env.DB.prepare('INSERT INTO idea_files (fid, idea, uid, name, mime, size, n, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(fid, idea, u.uid, name, mime, size, n, now).run();
    return json({ fid });
  }
  if (b.op === 'chunk') {
    const fid = String(b.fid || ''), seq = Number(b.seq), data = String(b.data || '');
    if (!ID.test(fid) || !Number.isInteger(seq) || seq < 0) return json({ error: 'bad piece' }, 400);
    const f = await env.DB.prepare('SELECT f.uid, f.n, i.ready FROM idea_files f JOIN ideas i ON i.id = f.idea WHERE f.fid = ?').bind(fid).first();
    if (!f || f.uid !== u.uid || f.ready || seq >= f.n) return json({ code: 'permission_denied' }, 403);
    if (!data.length || data.length > PIECE || !/^[A-Za-z0-9+/]+=*$/.test(data.slice(0, 200)) || !/^[A-Za-z0-9+/]*=*$/.test(data.slice(-200))) return json({ error: 'bad piece' }, 400);
    await env.DB.prepare('INSERT OR REPLACE INTO idea_chunks (fid, seq, data) VALUES (?, ?, ?)').bind(fid, seq, data).run();
    return json({ ok: true });
  }
  if (b.op === 'done') {
    const id = String(b.id || ''); if (!ID.test(id)) return json({ error: 'bad id' }, 400);
    const row = await env.DB.prepare('SELECT id, uid, name, base, ready FROM ideas WHERE id = ?').bind(id).first();
    if (!row || row.uid !== u.uid) return json({ code: 'permission_denied' }, 403);
    if (!row.ready) {
      // a file that did not arrive whole is dropped: the head never gets a broken file
      await env.DB.prepare('DELETE FROM idea_chunks WHERE fid IN (SELECT fid FROM idea_files f WHERE f.idea = ? AND (SELECT COUNT(*) FROM idea_chunks c WHERE c.fid = f.fid) <> f.n)').bind(id).run();
      await env.DB.prepare('DELETE FROM idea_files WHERE idea = ? AND fid NOT IN (SELECT DISTINCT fid FROM idea_chunks)').bind(id).run();
      await env.DB.prepare('UPDATE ideas SET ready = 1 WHERE id = ?').bind(id).run();
      await later(tellHead(env, url.origin, row));
    }
    return json({ ok: true });
  }
  if (b.op === 'mine') {
    const rs = (await env.DB.prepare('SELECT id, body, t, verdict, reply, reply_t, seen FROM ideas WHERE uid = ? ORDER BY t DESC LIMIT 100').bind(u.uid).all()).results || [];
    const fs = await filesOf(env, rs.map(r => r.id));
    await env.DB.prepare('UPDATE ideas SET seen = ? WHERE uid = ? AND reply_t IS NOT NULL AND (seen IS NULL OR seen < reply_t)').bind(now, u.uid).run();
    return json({ rows: rs.map(r => ({ id: r.id, text: r.body, t: r.t, verdict: r.verdict || '', reply: r.reply || '', replyT: r.reply_t || 0, fresh: !!(r.reply_t && (!r.seen || r.seen < r.reply_t)), files: fs[r.id] || [] })) });
  }
  if (b.op === 'piece') {
    const fid = String(b.fid || ''), seq = Number(b.seq);
    if (!ID.test(fid) || !Number.isInteger(seq) || seq < 0) return json({ error: 'bad piece' }, 400);
    const f = await env.DB.prepare('SELECT uid FROM idea_files WHERE fid = ?').bind(fid).first();
    if (!f || !(u.admin || f.uid === u.uid)) return json({ code: 'permission_denied' }, 403);
    const c = await env.DB.prepare('SELECT data FROM idea_chunks WHERE fid = ? AND seq = ?').bind(fid, seq).first();
    return c ? json({ data: c.data }) : json({ error: 'missing' }, 404);
  }
  // ---- the head
  if (!u.admin) return json({ code: 'permission_denied' }, 403);
  if (b.op === 'list') {
    await sweep(env, now);
    const rs = (await env.DB.prepare('SELECT id, uid, name, body, t, verdict, reply, reply_t, seen FROM ideas WHERE ' + READY + ' ORDER BY t DESC LIMIT 500').bind(now - 600e3).all()).results || [];
    const fs = await filesOf(env, rs.map(r => r.id));
    return json({ waiting: rs.filter(r => !r.reply_t).length, verdicts: VERDICTS,
      rows: rs.map(r => ({ id: r.id, uid: r.uid, name: r.name, text: r.body, t: r.t, verdict: r.verdict || '', reply: r.reply || '', replyT: r.reply_t || 0, seen: !!(r.reply_t && r.seen && r.seen >= r.reply_t), files: (fs[r.id] || []).filter(f => f.whole) })) });
  }
  if (b.op === 'reply') {
    const id = String(b.id || ''), reply = clean(b.text, MAX_TEXT), verdict = VERDICTS.includes(b.verdict) ? b.verdict : '';
    if (!ID.test(id) || reply.length < 1) return json({ error: 'empty' }, 400);
    const row = await env.DB.prepare('SELECT uid, base FROM ideas WHERE id = ?').bind(id).first();
    if (!row) return json({ error: 'missing' }, 404);
    await env.DB.prepare('UPDATE ideas SET reply = ?, verdict = ?, reply_t = ?, ready = 1 WHERE id = ?').bind(reply, verdict, now, id).run();
    const link = url.origin + (row.base === '/coord-next/' ? '/coord-next/' : '/coord/') + '?ideas=1';
    let sent = 0; try { sent = await notify(env, row.uid, 'רמ״ח הגיב להצעה שלך', link); } catch (_) {}
    const mailed = row.uid === 'admin' ? false : await mailSender(env, row.uid, url.origin + '/coord/?ideas=1', reply, verdict);   // the script takes links to /coord/ only
    return json({ ok: true, sent, mailed });
  }
  if (b.op === 'delete') {
    const id = String(b.id || ''); if (!ID.test(id)) return json({ error: 'bad id' }, 400);
    await env.DB.batch([env.DB.prepare('DELETE FROM idea_chunks WHERE fid IN (SELECT fid FROM idea_files WHERE idea = ?)').bind(id), env.DB.prepare('DELETE FROM idea_files WHERE idea = ?').bind(id), env.DB.prepare('DELETE FROM ideas WHERE id = ?').bind(id)]);
    return json({ ok: true });
  }
  if (b.op === 'access') {
    let uids = await allowList(env);
    if (Array.isArray(b.uids)) {
      uids = [...new Set(b.uids.map(x => String(x).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)).filter(Boolean))].slice(0, 200);
      await env.DB.prepare('INSERT OR REPLACE INTO docs (path, coll, data, t) VALUES (?, ?, ?, ?)').bind('config/ideas', 'config', JSON.stringify({ uids, t: new Date(now).toISOString() }), now).run();
    }
    let codes = []; try { codes = (await env.DB.prepare('SELECT uid, name FROM codes ORDER BY created').all()).results || []; } catch (_) {}
    return json({ people: codes.map(c => ({ uid: c.uid, name: c.name, on: uids.includes(c.uid) })) });
  }
  return text('unknown op', 400);
}
