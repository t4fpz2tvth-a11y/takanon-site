// 30.12.2026: the files of the coordinators' cases (see ../_files.js for what is kept, for how long and who reads it)
//   POST { op: 'file', uid?, cid, name, mime, kind, size, n, txt } -> { fid }   then { op: 'chunk', fid, seq, data } for each piece
//   POST { op: 'tie', uid?, cid, fids }   recordings that waited go to the case they were sent with
//   POST { op: 'list', uid?, cid }        -> { files: [{ fid, name, mime, kind, size, n, txt, t, whole }] }
//   POST { op: 'piece', fid, seq }        -> { data }
//   POST { op: 'drop', fid }              a waiting file that was not sent
//   POST { op: 'counts' }   (the head)    -> { counts: { '<uid>/<case>': n } }
// uid: only the head may name a coordinator other than himself
import { json, text, who, setup } from '../_lib.js';
import { tables, newId, clean, PIECE, MAX_FILE, MAX_TEXT, dropDrafts } from '../_files.js';
const FID = /^[a-f0-9]{24}$/, KEY = /^[A-Za-z0-9_-]{1,60}$/, PER_CASE = 60, PER_DAY = 200;
const KINDS = ['image', 'pdf', 'voice', 'doc'];
export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return text('forbidden', 403);
  if (!env.DB) return text('no storage', 503);
  const u = await who(request, env); if (!u || u.notify || u.bench) return json({ error: 'sign in' }, 401);
  let b = {}; try { b = await request.json(); } catch (_) { return json({ error: 'bad request' }, 400); }
  await setup(env); await tables(env);
  const uid = u.admin && b.uid ? String(b.uid) : u.uid, cid = String(b.cid || '');
  if (!KEY.test(uid) || (cid && !KEY.test(cid))) return json({ error: 'bad request' }, 400);
  const own = f => !!f && !!f.uid && (u.admin || f.uid === u.uid);
  const get = async fid => FID.test(String(fid || '')) ? await env.DB.prepare('SELECT fid, uid, cid, n FROM case_files WHERE fid = ?').bind(fid).first() : null;
  if (b.op === 'file') {
    const size = Number(b.size) | 0, n = Number(b.n) | 0, now = Date.now();
    if (!(size > 0) || size > MAX_FILE || n !== Math.max(1, Math.ceil(size / PIECE))) return json({ error: 'size' }, 413);
    if (Math.random() < 0.1) { try { await dropDrafts(env, now); } catch (_) {} }
    const day = await env.DB.prepare('SELECT COUNT(*) AS c FROM case_files WHERE uid = ? AND t > ?').bind(uid, now - 864e5).first();
    const inCase = cid ? await env.DB.prepare('SELECT COUNT(*) AS c FROM case_files WHERE uid = ? AND cid = ?').bind(uid, cid).first() : null;
    if ((day && day.c >= PER_DAY) || (inCase && inCase.c >= PER_CASE)) return json({ error: 'too many' }, 429);
    const fid = newId();
    await env.DB.prepare('INSERT INTO case_files (fid, uid, cid, name, mime, kind, size, n, txt, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(fid, uid, cid, clean(b.name, 200) || 'קובץ', clean(b.mime, 100), KINDS.includes(b.kind) ? b.kind : 'doc', size, n, clean(b.txt, MAX_TEXT), now).run();
    return json({ fid });
  }
  if (b.op === 'chunk') {
    const f = await get(b.fid), seq = Number(b.seq), data = String(b.data || '');
    if (!own(f)) return json({ error: 'not allowed' }, 403);
    if (!Number.isInteger(seq) || seq < 0 || seq >= f.n || !data || data.length > PIECE / 3 * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return json({ error: 'bad request' }, 400);
    await env.DB.prepare('INSERT OR REPLACE INTO case_chunks (fid, seq, data) VALUES (?, ?, ?)').bind(f.fid, seq, data).run();
    return json({ ok: true });
  }
  if (b.op === 'tie') {
    if (!cid) return json({ error: 'bad request' }, 400);
    let n = 0;
    for (const x of (Array.isArray(b.fids) ? b.fids : []).slice(0, 20)) { const f = await get(x); if (own(f) && !f.cid) { await env.DB.prepare('UPDATE case_files SET uid = ?, cid = ? WHERE fid = ?').bind(uid, cid, f.fid).run(); n++; } }
    return json({ ok: true, n });
  }
  if (b.op === 'drop') {
    const f = await get(b.fid); if (!own(f) || f.cid) return json({ error: 'not allowed' }, 403);
    await env.DB.batch([env.DB.prepare('DELETE FROM case_chunks WHERE fid = ?').bind(f.fid), env.DB.prepare('DELETE FROM case_files WHERE fid = ?').bind(f.fid)]);
    return json({ ok: true });
  }
  if (b.op === 'list') {
    if (!cid) return json({ files: [] });
    const rs = (await env.DB.prepare('SELECT fid, name, mime, kind, size, n, txt, t, (SELECT COUNT(*) FROM case_chunks c WHERE c.fid = f.fid) AS got FROM case_files f WHERE uid = ? AND cid = ? ORDER BY t, name').bind(uid, cid).all()).results || [];
    return json({ files: rs.map(f => ({ fid: f.fid, name: f.name, mime: f.mime, kind: f.kind, size: f.size, n: f.n, txt: f.txt, t: f.t, whole: f.got === f.n })) });
  }
  if (b.op === 'piece') {
    const f = await get(b.fid); if (!own(f)) return json({ error: 'not allowed' }, 403);
    const r = await env.DB.prepare('SELECT data FROM case_chunks WHERE fid = ? AND seq = ?').bind(f.fid, Number(b.seq) | 0).first();
    return r ? json({ data: r.data }) : json({ error: 'missing' }, 404);
  }
  if (b.op === 'counts') {
    if (!u.admin) return json({ error: 'head only' }, 403);
    const rs = (await env.DB.prepare("SELECT uid, cid, COUNT(*) AS n FROM case_files WHERE cid != '' GROUP BY uid, cid").all()).results || [];
    return json({ counts: Object.fromEntries(rs.map(r => [r.uid + '/' + r.cid, r.n])) });
  }
  return json({ error: 'unknown op' }, 400);
}
