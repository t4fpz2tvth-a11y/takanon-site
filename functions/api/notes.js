// 30.12.2026 (Yoni): the head's remarks on a case: added, opened, answered. See functions/_notes.js.
//   POST { op: 'add', uid, id, text, label }    (the head) -> { ok, notes, sent, mailed }   a remark; the coordinator gets a notification and a mail
//   POST { op: 'opened', id, via }              (the case's own coordinator) -> { ok, notes }   the head gets a mail, once for each remark
//   POST { op: 'reply', id, nid, text }         (the case's own coordinator) -> { ok, notes }   kept on the case; the head gets a notification
//   POST { op: 'seen', uid, id }                (the head) -> { ok, notes }   the replies were read
//   POST { op: 'mail', secret, ref, from, body } (the sheet's script) -> { ok } or { ok: false, why }   an answer to the mail itself
import { who, setup } from '../_lib.js';
import { editCase, casePath, mergeNotes, openNotes, tellOpened, addReply, ownWords } from '../_notes.js';
import { notify, mailNote } from './push.js';
const json = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const ID = /^[A-Za-z0-9_-]{1,60}$/;
const same = async (a, b) => { const h = async x => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(x)))); const [x, y] = [await h(a), await h(b)]; let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]; return d === 0; };
export async function onRequestPost({ request, env, waitUntil }) {
  const origin0 = request.headers.get('Origin'), origin = new URL(request.url).origin; if (origin0 && origin0 !== origin) return json({ error: 'forbidden' }, 403);
  if (!env.DB) return json({ error: 'not set up' }, 503);
  let b = {}; try { b = await request.json(); } catch (_) {}
  await setup(env);
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS push_cfg (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
  const later = async p => { if (typeof waitUntil === 'function') { try { waitUntil(p); return; } catch (_) {} } try { await p; } catch (_) {} };
  if (b.op === 'mail') {
    const row = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind('config/sheet').first(), cfg = row ? JSON.parse(row.data) : {};
    const secret = env.SHEET_SECRET && String(env.SHEET_SECRET).length >= 24 ? String(env.SHEET_SECRET) : cfg.secret || '';
    if (secret.length < 24 || !(await same(secret, b.secret || ''))) return json({ ok: false, why: 'secret' }, 403);
    const ref = String(b.ref || '').toUpperCase(); if (!/^[A-Z2-9]{10}$/.test(ref)) return json({ ok: false, why: 'ref' });
    const m = await env.DB.prepare('SELECT v FROM push_cfg WHERE k = ?').bind('nref:' + ref).first(); if (!m) return json({ ok: false, why: 'ref' });
    const v = JSON.parse(m.v), c = await env.DB.prepare('SELECT name FROM codes WHERE uid = ?').bind(v.uid).first(); if (!c) return json({ ok: false, why: 'who' });
    // the answer counts only from the address the remark was sent to
    const from = (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(b.from || '')) || [0, String(b.from || '')])[1].trim().toLowerCase();
    if (!v.to || from !== String(v.to).toLowerCase()) return json({ ok: false, why: 'sender' });
    const text = ownWords(String(b.body || '').slice(0, 60000)); if (!text) return json({ ok: false, why: 'empty' });
    const r = await addReply(env, origin, { uid: v.uid, name: c.name }, v.id, v.nid, text, 'mail');
    if (r.error) return json({ ok: false, why: r.error }, r.status === 503 ? 503 : 200);
    await later(r.tell()); return json({ ok: true });
  }
  const u = await who(request, env); if (!u || u.notify || u.bench) return json({ error: 'sign in' }, 401);
  const id = String(b.id || ''); if (!ID.test(id)) return json({ error: 'bad case' }, 400);
  if (b.op === 'add' || b.op === 'seen') {
    if (!u.admin) return json({ error: 'not allowed' }, 403);
    const uid = String(b.uid || ''); if (!ID.test(uid) || uid === u.uid) return json({ error: 'bad case' }, 400);
    if (b.op === 'seen') {
      const r = await editCase(env, casePath(uid, id), d => { let any = false; const list = (Array.isArray(d.headNotes) ? d.headNotes : []).map(n => n && Array.isArray(n.replies) && n.replies.some(x => x && !x.seenHead) ? (any = true, Object.assign({}, n, { replies: n.replies.map(x => Object.assign({}, x, { seenHead: true })) })) : n); return any ? Object.assign({}, d, { headNotes: list }) : null; });
      return r.missing ? json({ error: 'no such case' }, 404) : r.busy ? json({ error: 'busy' }, 503) : json({ ok: true, notes: r.data.headNotes || [] });
    }
    const clean = (x, n) => String(x || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n), text = clean(b.text, 600); if (!text) return json({ error: 'empty' }, 400);
    const note = { id: Date.now().toString(36), t: new Date().toISOString(), text };
    const r = await editCase(env, casePath(uid, id), d => Object.assign({}, d, { headNotes: mergeNotes(d.headNotes, [note], true) }));
    if (r.missing) return json({ error: 'no such case' }, 404); if (r.busy) return json({ error: 'busy' }, 503);
    const link = origin + '/coord/?c=' + id + '&u=' + uid + '&n=' + note.id;
    let sent = 0, mailed = false; try { sent = await notify(env, uid, 'רמ״ח הוסיף הערה למקרה שלך', link + '&via=push'); } catch (_) {}
    try { mailed = await mailNote(env, uid, { link: link + '&via=mail', label: clean(b.label, 160), text }, { id, nid: note.id }); } catch (_) {}
    return json({ ok: true, notes: r.data.headNotes, sent, mailed });
  }
  if (u.admin) return json({ error: 'the coordinator\'s alone' }, 403);
  if (b.op === 'opened') {
    const via = ['mail', 'push'].includes(b.via) ? b.via : 'bot'; let heads = [];
    const r = await editCase(env, casePath(u.uid, id), d => { const o = openNotes(d, via); heads = o.heads; return o.any ? Object.assign({}, d, { headNotes: o.list }) : null; });
    if (r.missing) return json({ error: 'no such case' }, 404); if (r.busy) return json({ error: 'busy' }, 503);
    if (!r.same) await later(tellOpened(env, origin, u, id, heads, via));
    return json({ ok: true, notes: r.data.headNotes || [] });
  }
  if (b.op === 'reply') {
    const r = await addReply(env, origin, u, id, String(b.nid || ''), b.text, 'bot'); if (r.error) return json({ error: r.error }, r.status);
    await later(r.tell()); return json({ ok: true, notes: r.notes });
  }
  return json({ error: 'unknown op' }, 400);
}
