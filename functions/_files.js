// 30.12.2026 (Yoni: "אני רוצה שביומן הרכזים אני אוכל לראות את כל הקבצים שצורפו, כולל תמלול הקלטות, כולל תמונות, כולל קבצים אחרים"):
// the files a coordinator attached to a case are kept from now on, beside the case: the file itself, in pieces of base64
// (as the suggestions box keeps its files), and the text that was read from it (a recording: its transcript). Who reads them:
// the head, and the coordinator whose case it is; never a lead or someone a case was shared with. A file goes with its case:
// deleted with it, and a year after it was closed. A recording that came from WhatsApp waits, tied to no case (cid ''), until the
// question is sent; one that no question took is deleted after a day.
export const PIECE = 699999, MAX_FILE = 25 * 1048576, MAX_TEXT = 60000, DRAFT = 864e5;   // PIECE: bytes, a multiple of 3
export const tables = env => env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS case_files (fid TEXT PRIMARY KEY, uid TEXT NOT NULL, cid TEXT NOT NULL, tk TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, mime TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, n INTEGER NOT NULL, txt TEXT NOT NULL DEFAULT '', t INTEGER NOT NULL)"),
  env.DB.prepare('CREATE INDEX IF NOT EXISTS case_files_case ON case_files (uid, cid)'),
  env.DB.prepare('CREATE TABLE IF NOT EXISTS case_chunks (fid TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (fid, seq))')
]);
export const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
export const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim().slice(0, n);
function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
// a whole file the server already holds (what the iPhone Shortcut sent), waiting under its one-time ticket
export async function saveWhole(env, { tk, name, mime, kind, bytes, txt }) {
  await tables(env);
  const fid = newId(), n = Math.max(1, Math.ceil(bytes.length / PIECE));
  await env.DB.prepare("INSERT INTO case_files (fid, uid, cid, tk, name, mime, kind, size, n, txt, t) VALUES (?, '', '', ?, ?, ?, ?, ?, ?, ?, ?)").bind(fid, tk, clean(name, 200) || 'קובץ', clean(mime, 100), kind, bytes.length, n, clean(txt, MAX_TEXT), Date.now()).run();
  for (let i = 0; i < n; i++) await env.DB.prepare('INSERT INTO case_chunks (fid, seq, data) VALUES (?, ?, ?)').bind(fid, i, b64(bytes.subarray(i * PIECE, (i + 1) * PIECE))).run();
  return fid;
}
// the ticket was claimed by a signed-in coordinator: the file is theirs, still tied to no case
export async function claimFile(env, tk, uid) {
  try { await tables(env); const r = await env.DB.prepare("UPDATE case_files SET uid = ?, tk = '' WHERE tk = ? AND uid = '' RETURNING fid").bind(uid, tk).first(); return r ? r.fid : ''; } catch (_) { return ''; }
}
export async function dropCase(env, uid, cid) {
  if (!uid || !cid) return;
  await tables(env);
  await env.DB.prepare('DELETE FROM case_chunks WHERE fid IN (SELECT fid FROM case_files WHERE uid = ? AND cid = ?)').bind(uid, cid).run();
  await env.DB.prepare('DELETE FROM case_files WHERE uid = ? AND cid = ?').bind(uid, cid).run();
}
export async function dropDrafts(env, now) {
  await tables(env);
  await env.DB.prepare("DELETE FROM case_chunks WHERE fid IN (SELECT fid FROM case_files WHERE cid = '' AND t < ?)").bind((now || Date.now()) - DRAFT).run();
  await env.DB.prepare("DELETE FROM case_files WHERE cid = '' AND t < ?").bind((now || Date.now()) - DRAFT).run();
}
