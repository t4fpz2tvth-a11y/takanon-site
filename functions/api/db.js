// The coordinators' storage (3.11.2026): the same calls the page makes inside Claude (doc get/set/update/delete,
// collection add/orderBy/limit/get), kept in Cloudflare D1. POST { op, path, data?, order?, dir?, limit? } with X-Code.
import { text, json, setup, who, allowed, codeCookie, setCookie, newSession, endSession, locked } from '../_lib.js';
import { newCase } from './push.js';
import { dropCase, dropDrafts } from '../_files.js';
import { editCase, mergeNotes, openNotes, tellOpened, caseUpdated } from '../_notes.js';
const segs = p => String(p).split('/').filter(Boolean);
// 4.11.2026 (Yoni's decision): a closed case is kept for one year from its closing, then removed with its steps and its
// private record. Checked at most every six hours by each server copy, on the next call
let swept = 0;
async function sweep(env) {
  const now = Date.now();
  if (now - swept < 6 * 3600e3) return;
  swept = now;
  try {
    const cut = new Date(now - 365 * 864e5).toISOString();
    const rows = (await env.DB.prepare("SELECT path FROM docs WHERE coll LIKE 'log/%/cases' AND json_extract(data, '$.status') = 'closed' AND json_extract(data, '$.statusT') < ?").bind(cut).all()).results || [];
    for (const r of rows) {
      const [, uid, , id] = segs(r.path), priv = 'data/users/' + uid + '/priv/cases/' + id;
      await env.DB.prepare('DELETE FROM docs WHERE path = ? OR path LIKE ? OR path = ? OR path LIKE ?').bind(r.path, r.path + '/%', priv, priv + '/%').run();
      await env.DB.prepare('DELETE FROM docs WHERE path = ?').bind('log/' + uid + '/orig/' + id).run();   // 20.11.2026: the pasted message kept for the head goes with its case
      await env.DB.prepare('DELETE FROM docs WHERE path = ?').bind('log/' + uid + '/story/' + id).run(); await dropCase(env, uid, id);   // 30.12.2026: and its files and its story
    }
    await dropDrafts(env, now);   // 30.12.2026: shared recordings that no question took
    // 5.11.2026: the public bot's feedback is kept for one year
    await env.DB.prepare("DELETE FROM docs WHERE coll = 'fb' AND t < ?").bind(now - 365 * 864e5).run();
    // 16.11.2026: the "לא נמצא" list is kept for one year too
    await env.DB.prepare("DELETE FROM docs WHERE coll = 'miss' AND t < ?").bind(now - 365 * 864e5).run();
    await env.DB.prepare("DELETE FROM docs WHERE coll = 'fail' AND t < ?").bind(now - 180 * 864e5).run();   // 22.11.2026: the log of the bot's failures
  } catch (_) {}
}
export async function onRequestPost({ request, env, waitUntil }) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return text('forbidden', 403);
  if (!env.DB) return text('the storage is not connected yet (binding DB)', 503);
  let b; try { b = await request.json(); } catch (_) { return text('bad request', 400); }
  // signing out on this device clears its sign-in cookie (4.11.2026)
  if (b && b.op === 'logout') { await endSession(env, codeCookie(request)); const r = json({ ok: true }); r.headers.append('Set-Cookie', setCookie('')); return r; }
  // work that should not hold the answer back (telling the head of a new case): after the answer when the platform allows, else before it
  const tell = async p => { if (typeof waitUntil === 'function') { try { waitUntil(p); return; } catch (_) {} } try { await p; } catch (_) {} };
  const u = await who(request, env);
  // 10.11.2026: while the address is held back for wrong codes, a device's older cookie (the code itself) is not cleared: it works again when the hour passes
  if (!u) { const r = text('sign in', 401); if (codeCookie(request) && !(await locked(request, env))) r.headers.append('Set-Cookie', setCookie('')); return r; }
  const op = b.op, path = segs(b.path || '').join('/');
  if (op === 'me') {
    // a sign-in with a code that works: this device keeps it in a cookie, so the next visits (also as an installed app) need no code
    // 10.11.2026: the cookie is a token of this device's own, never the code; a device that still holds the code (in an older
    // cookie or in the page) gets its token here, and the page then drops its copy of the code (session: true)
    if (u.via === 'session' || u.notify || u.bench) return json({ uid: u.uid, name: u.name, admin: u.admin, session: u.via === 'session' });
    let token = ''; try { token = await newSession(env, u); } catch (_) {}
    const r = json({ uid: u.uid, name: u.name, admin: u.admin, session: !!token });
    if (token) r.headers.append('Set-Cookie', setCookie(token));
    return r;
  }
  const write = ['set', 'update', 'delete', 'add'].includes(op);
  let ok = allowed(u, path, write, op);
  if (/^log\/[^/]+\/story(\/|$)/.test(path) && !u.admin) ok = false;   // 30.12.2026: the head's story of a case is the head's alone
  // 17.11.2026 21:30 (Yoni approved remarks beside the addresses): the shared book lets a coordinator add; changing and deleting
  // are the head's. One exception: a coordinator deletes a remark (note: true) that they wrote themselves
  if (!ok && op === 'delete' && !u.notify && !u.bench && (sg0 => sg0.length === 2 && sg0[0] === 'dir')(segs(path))) {
    await setup(env);
    const r0 = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind(path).first();
    try { const d0 = r0 ? JSON.parse(r0.data) : null; ok = !!(d0 && d0.note === true && d0.uid === u.uid); } catch (_) { ok = false; }
  }
  // 18.11.2026 00:00 (Yoni: "לתת לאנשים אחרים להיות אחראים על רכזים אחרים... רק לשיקול דעתי", and "לראות מקרים ספציפיים של
  // אחרים"): two more ways to READ a coordinator's cases, both set by the head alone (config/access, through /api/access):
  // a lead reads the records and the cases of the coordinators the head put under them; a case the head shared with someone
  // is read by that one, that case alone. Reading only: nothing here lets anyone write. The private records (the students'
  // own messages, the letters) stay each coordinator's alone, as they are for the head
  if (!ok && !write && (op === 'get' || op === 'list') && !u.notify && !u.bench) {
    const sg = segs(path);
    if (sg[0] === 'log' && sg.length >= 2 && sg.length <= 4 && (sg.length === 2 || sg[2] === 'cases')) {
      await setup(env);
      let acc = {}; try { const r1 = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind('config/access').first(); acc = r1 ? JSON.parse(r1.data) : {}; } catch (_) {}
      const lead = acc.leads && acc.leads[u.uid], shared = acc.shares && acc.shares[sg[1] + '/' + sg[3]];
      if (lead && Array.isArray(lead.of) && lead.of.includes(sg[1])) ok = true;
      else if (sg.length === 4 && op === 'get' && Array.isArray(shared) && shared.includes(u.uid)) ok = true;
    }
  }
  if (!ok) return json({ code: 'permission_denied' }, 403);
  await setup(env);
  await sweep(env);
  const n = segs(path).length, now = Date.now();
  if (op === 'get') {
    if (n % 2) return text('a document path', 400);
    const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind(path).first();
    return json({ exists: !!r, data: r ? JSON.parse(r.data) : null });
  }
  if (op === 'set' || op === 'update') {
    if (n % 2) return text('a document path', 400);
    const data = b.data && typeof b.data === 'object' ? b.data : {};
    const s = JSON.stringify(data); if (s.length > 900000) return text('too large', 413);
    const coll = segs(path).slice(0, -1).join('/');
    if (op === 'set') {
      // 18.11.2026 23:30 (Yoni): a coordinator's case saved for the first time tells the head (a notification and a mail, to the head alone)
      const sg = segs(path), mine = sg.length === 4 && sg[0] === 'log' && sg[2] === 'cases' && sg[1] === u.uid && !u.admin;
      const fresh = mine && !(await env.DB.prepare('SELECT 1 FROM docs WHERE path = ?').bind(path).first());
      await env.DB.prepare('INSERT OR REPLACE INTO docs (path, coll, data, t) VALUES (?, ?, ?, ?)').bind(path, coll, s, now).run();
      if (fresh) await tell(newCase(env, new URL(request.url).origin, u, sg[3], !!data.general));
      return json({ ok: true });
    }
    // 30.12.2026 (Yoni: the head hears when a remark was opened and when a case was updated): a case record is changed against what is
    // stored at that moment (a reply that came meanwhile stays), and its own coordinator's change may tell the head (_notes.js)
    const cs = segs(path);
    if (cs.length === 4 && cs[0] === 'log' && cs[2] === 'cases') {
      const own = cs[1] === u.uid && !u.admin; let heads = [];
      const e = await editCase(env, path, d => {
        const m = Object.assign({}, d, data);
        // the page sends only the details and the steps that changed, and counts on the rest staying (as in Claude's own store): until
        // 30.12.2026 one changed detail of the student (a course) dropped the others from the record until the next full write
        for (const k of ['student', 'im']) if (d[k] && data[k] && typeof d[k] === 'object' && typeof data[k] === 'object' && !Array.isArray(data[k])) m[k] = Object.assign({}, d[k], data[k]);
        if (d.headNotes || data.headNotes) { m.headNotes = mergeNotes(d.headNotes, data.headNotes, u.admin); heads = [];
          if (own) { const was = new Map((d.headNotes || []).map(x => [x && x.id, x]));   // an older page marks "seen" by itself: that is an opening too
            m.headNotes = m.headNotes.map(x => { const w = was.get(x.id); if (!x.seen || x.openedT || (w && w.seen)) return x; const o = openNotes({ headNotes: [Object.assign({}, x, { seen: false })] }, 'bot'); heads.push(...o.heads); return o.list[0]; }); } }
        return m;
      });
      if (e.missing) return json({ code: 'invalid_argument', message: 'missing' }, 404);
      if (e.busy) return json({ code: 'unavailable' }, 503);
      if (own) { const o = new URL(request.url).origin; await tell((async () => { try { await tellOpened(env, o, u, cs[3], heads, 'bot'); } catch (_) {} await caseUpdated(env, o, u, cs[3], e.old, e.data); })()); }
      return json({ ok: true });
    }
    const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind(path).first();
    if (!r) return json({ code: 'invalid_argument', message: 'missing' }, 404);
    const merged = Object.assign(JSON.parse(r.data), data);
    await env.DB.prepare('UPDATE docs SET data = ?, t = ? WHERE path = ?').bind(JSON.stringify(merged), now, path).run();
    return json({ ok: true });
  }
  if (op === 'delete') {
    await env.DB.prepare('DELETE FROM docs WHERE path = ? OR path LIKE ?').bind(path, path + '/%').run();
    // 5.11.2026 (the blind review: a case the head deleted left the student's message in its private record): from the preview
    // copy (X-Preview), a deleted case takes its private record with it, as the yearly sweep already does
    const sg = segs(path);
    // 20.11.2026: the pasted message kept for the head (log/<uid>/orig/<case>) is deleted with its case, from every copy
    if (sg.length === 4 && sg[0] === 'log' && sg[2] === 'cases') {
      await env.DB.prepare('DELETE FROM docs WHERE path = ?').bind('log/' + sg[1] + '/orig/' + sg[3]).run();
      await env.DB.prepare('DELETE FROM docs WHERE path = ?').bind('log/' + sg[1] + '/story/' + sg[3]).run();   // 30.12.2026: the case's story and its files too
      try { await dropCase(env, sg[1], sg[3]); } catch (_) {}
    }
    if (request.headers.get('X-Preview') === '1' && sg.length === 4 && sg[0] === 'log' && sg[2] === 'cases') {
      const priv = 'data/users/' + sg[1] + '/priv/cases/' + sg[3];
      await env.DB.prepare('DELETE FROM docs WHERE path = ? OR path LIKE ?').bind(priv, priv + '/%').run();
    }
    return json({ ok: true });
  }
  if (op === 'add') {
    if (n % 2 === 0) return text('a collection path', 400);
    const id = 'a' + crypto.randomUUID().replace(/-/g, '').slice(0, 19);
    // 10.11.2026: an address a coordinator adds to the shared book is small, carries who added it, and each coordinator may add 200
    let rec = b.data && typeof b.data === 'object' ? b.data : {};
    if (path === 'dir' && !u.admin) {
      rec = Object.assign({}, rec, { by: u.uid });
      if (JSON.stringify(rec).length > 2000) return text('too large', 413);
      const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE coll = 'dir' AND json_extract(data, '$.by') = ?").bind(u.uid).first();
      if (mine && mine.n >= 200) return text('too many', 429);
    }
    const s = JSON.stringify(rec); if (s.length > 900000) return text('too large', 413);
    await env.DB.prepare('INSERT INTO docs (path, coll, data, t) VALUES (?, ?, ?, ?)').bind(path + '/' + id, path, s, now).run();
    { const sg = segs(path); if (sg.length === 3 && sg[0] === 'log' && sg[2] === 'cases' && sg[1] === u.uid && !u.admin) await tell(newCase(env, new URL(request.url).origin, u, id, !!(rec && rec.general))); }
    return json({ id });
  }
  if (op === 'list') {
    if (n % 2 === 0) return text('a collection path', 400);
    const lim = Math.max(1, Math.min(Number(b.limit) || 500, 2000));
    const rows = (await env.DB.prepare('SELECT path, data FROM docs WHERE coll = ?').bind(path).all()).results || [];
    let ds = rows.map(r => ({ id: r.path.split('/').pop(), data: JSON.parse(r.data) }));
    if (b.order) { const f = String(b.order), asc = b.dir === 'asc'; ds.sort((x, y) => { const a = x.data[f], c = y.data[f]; const k = (a == null ? '' : String(a)).localeCompare(c == null ? '' : String(c)); return asc ? k : -k; }); }
    return json({ docs: ds.slice(0, lim) });
  }
  return text('unknown op', 400);
}
