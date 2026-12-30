// 30.12.2026 18:13–18:15 (Yoni): (1) "אני רוצה גם שאני אקבל פוש במייל כשרכז פתח הערה שלי, בין אם זה בבוט או במייל... או בהודעת
// הפוש, אם הוא יקליק"; (2) "שיהיה עבורו אופציה של להגיב להערה", also by answering the mail itself, "שהתגובה תישמר בבוט, ולא
// תישלח למייל שלי"; (3) a mail when a coordinator adds to a case or changes it, more than five hours after the last mail on it.
// The remarks live on the case record (headNotes), each with openedT, openedVia and replies. Every change of them is made here,
// on the server, against the record as it is at that moment, so no page with an older copy of the case writes over a reply.
import { notify, headMail } from './api/push.js';
export const HOURS5 = 5 * 3600e3;
const changed = r => { const n = r && r.meta && r.meta.changes !== undefined ? r.meta.changes : r && r.changes; return n === undefined ? true : Number(n) > 0; };
export const casePath = (uid, id) => 'log/' + uid + '/cases/' + id;
const rid = () => [...crypto.getRandomValues(new Uint8Array(6))].map(x => x.toString(16).padStart(2, '0')).join('');
// a change of one case record: read, change, write only if nobody wrote in between; up to six tries. fn returns the new data or null
export async function editCase(env, path, fn) {
  for (let i = 0; i < 6; i++) {
    const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?').bind(path).first(); if (!r) return { missing: true };
    const old = JSON.parse(r.data), next = fn(JSON.parse(r.data)); if (!next) return { old, data: old, same: true };
    const w = await env.DB.prepare('UPDATE docs SET data = ?, t = ? WHERE path = ? AND data = ?').bind(JSON.stringify(next), Date.now(), path, r.data).run();
    if (changed(w)) return { old, data: next };
  }
  return { busy: true };
}
const arr = x => (Array.isArray(x) ? x : []).filter(n => n && typeof n === 'object');
// the record's remarks, with what a page sent: only the head adds a remark this way (an older page), and nobody removes one or a reply
export function mergeNotes(rec, sent, admin) {
  const out = arr(rec).map(n => Object.assign({}, n)), at = new Map(out.map(n => [n.id, n]));
  for (const n of arr(sent)) { const h = at.get(n.id); if (h) { if (n.seen) h.seen = true; } else if (admin && n.id && n.text) { const v = { id: String(n.id).slice(0, 40), t: String(n.t || '').slice(0, 40), text: String(n.text).slice(0, 600), seen: false }; out.push(v); at.set(v.id, v); } }
  return out.slice(-20);
}
export const VIA = { bot: 'בתוך הבוט', mail: 'מהקישור שבמייל', push: 'מההתראה בטלפון', reply: 'בתשובה למייל' };
const nameOf = u => String(u && u.name || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 40) || 'רכז/ת';
const linkOf = (origin, uid, id) => origin + '/coord/?c=' + id + '&u=' + uid;
// marks the remarks that were not opened yet; returns the ones that were the head's own (a campus chair's remark tells nobody)
export function openNotes(d, via, only) {
  const now = new Date().toISOString(), heads = []; let any = false;
  const list = arr(d.headNotes).map(n => {
    if (n.openedT || (only && n.id !== only) || (n.seen && !only)) return n;   // seen, with no time: opened before this was kept
    any = true; if (!n.by) heads.push(n);
    return Object.assign({}, n, { seen: true, openedT: now, openedVia: VIA[via] ? via : 'bot' });
  });
  return { list, heads, any };
}
// the head's mail: who opened, from where, and when; the remark's own first words, never the student's name
export async function tellOpened(env, origin, u, id, heads, via) {
  if (!heads.length) return false;
  const when = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const q = n => '״' + String(n.text || '').replace(/\s+/g, ' ').slice(0, 120) + (String(n.text || '').length > 120 ? '…' : '') + '״';
  return headMail(env, origin, nameOf(u) + ' פתח/ה את ההערה שלך', nameOf(u) + (heads.length === 1 ? ' פתח/ה את ההערה שלך' : ' פתח/ה ' + heads.length + ' הערות שלך') + ', ' + VIA[VIA[via] ? via : 'bot'] + ', ב־' + when + '.\n\n' + heads.map(q).join('\n'), linkOf(origin, u.uid, id));
}
// the log never keeps identity numbers: nine digits together (or 3-3-3), when they are no phone
const idOk = d => d.split('').reduce((s, c, i) => { const x = +c * (i % 2 + 1); return s + (x > 9 ? x - 9 : x); }, 0) % 10 === 0;
const noIds = s => s.replace(/(?<!\d)\d{3}[\s-]?\d{3}[\s-]?\d{3}(?!\d)/g, m => { const d = m.replace(/\D/g, ''); return d[0] !== '0' || (idOk(d) && !/^0[2-9]/.test(d)) ? '[ת"ז הוסרה]' : m; });
export async function addReply(env, origin, u, id, nid, text0, via) {
  const text = noIds(String(text0 || '')).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500); if (!text) return { error: 'empty', status: 400 };
  let heads = [], to = null, twice = false;
  const r = await editCase(env, casePath(u.uid, id), d => {
    to = arr(d.headNotes).find(n => n.id === nid) || null; if (!to) return null;
    const last = arr(to.replies).slice(-1)[0]; twice = !!(last && last.text === text && Date.now() - new Date(last.t).getTime() < 120e3); if (twice) return null;   // a double tap
    const o = openNotes(d, via === 'mail' ? 'reply' : 'bot', nid); heads = o.heads;
    return Object.assign({}, d, { headNotes: o.list.map(n => n.id !== nid ? n : Object.assign({}, n, { replies: arr(n.replies).concat([{ id: rid(), t: new Date().toISOString(), text, by: nameOf(u), via: via === 'mail' ? 'mail' : 'bot', seenHead: false }]).slice(-30) })) });
  });
  if (r.missing || !to) return { error: 'no such remark', status: 404 }; if (r.busy) return { error: 'busy', status: 503 };
  return { ok: true, notes: r.data.headNotes, twice, tell: async () => { if (twice) return;
    try { await notify(env, 'admin', nameOf(u) + ' הגיב/ה להערה' + (to.by ? ' של ' + to.by : ' שלך'), linkOf(origin, u.uid, id) + '&via=push'); } catch (_) {}   // the reply itself is only in the bot
    try { await tellOpened(env, origin, u, id, heads, via === 'mail' ? 'reply' : 'bot'); } catch (_) {} } };
}
// ---- the reply to a mail: only what the coordinator wrote, without the quoted mail under it
export const MARK = 'כתבו את התגובה מעל השורה הזו';
export function ownWords(body) {
  const lines = String(body || '').replace(/\r\n?/g, '\n').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim(), near = lines.slice(i, i + 3).join(' ');
    if (/^>/.test(l) || l.includes(MARK) || /^-{2,}\s*(?:Original Message|הודעה מקורית|Forwarded message)/i.test(l) || /^_{8,}$/.test(l) || /^--$/.test(l) || /^(?:From|מאת):\s.*(?:@|בוט הרכזים)/.test(l)
      || (/^(?:On\s|ב(?:תאריך|יום|-|־)|מאת|בוט הרכזים|\d)/.test(l) && /בוט הרכזים[\s\S]*@/.test(near))) { cut = i; break; }
  }
  return lines.slice(0, cut).join('\n').replace(/\n(?:נשלח מה-?(?:iPhone|אייפון).*|Sent from my .*|Get Outlook for .*|קבל את Outlook .*)\s*$/i, '').trim();
}
// ---- what changed in a case, in general words only (for the mail to the head)
const STEP = { question: 'נוספה שאלה או מידע', letter: 'נוסחה פנייה', status: '', note: '' };
export function whatChanged(old, now) {
  const key = i => i && (i.k || i.t + '|' + i.type), all = d => arr(d.items).concat(d.im && typeof d.im === 'object' ? arr(Object.values(d.im)) : []);
  const had = new Set(all(old).map(key)), out = [], add = x => { if (x && !out.includes(x)) out.push(x); };
  for (const i of all(now)) if (!had.has(key(i))) add(STEP[i.type]);
  const val = x => x === undefined || x === null || x === '' || x === false ? '' : typeof x === 'object' ? JSON.stringify(Object.entries(x).filter(([, v]) => v !== '' && v != null && v !== false).sort()) : String(x);
  const diff = k => { const a = val(old[k]), b = val(now[k]); return (a === '[]' ? '' : a) !== (b === '[]' ? '' : b); };
  if (val(old.status) !== val(now.status) && !(!old.status && now.status === 'open')) add(now.status === 'closed' ? 'המקרה נסגר' : old.status === 'closed' ? 'המקרה נפתח מחדש' : 'השתנה הסטטוס');
  for (const [k, l] of [['outcome', 'עודכנה תוצאת הפנייה'], ['due', 'השתנה תאריך היעד'], ['note', 'עודכנה הערת הרכז/ת'], ['own', 'עודכן הטיפול של הרכז/ת'], ['facts', 'עודכנו העובדות'], ['student', 'עודכנו פרטי הסטודנט/ית'], ['kind', 'השתנה סוג המקרה'], ['track', 'השתנה מסלול הטיפול'], ['urgent', 'השתנה סימון הדחיפות'], ['flag', 'השתנה הסימון לתשומת לב רמ״ח']]) if (diff(k)) add(l);
  return out;
}
export async function caseUpdated(env, origin, u, id, old, now) {
  try {
    if (now.general) return false;
    const what = whatChanged(old, now); if (!what.length) return false;
    const t = Date.now(), k = 'upd:' + id, t0 = new Date(old.t0 || 0).getTime() || 0;
    const row = await env.DB.prepare('SELECT v FROM push_cfg WHERE k = ?').bind(k).first();
    if (t - (row ? Number(row.v) : t0) < HOURS5) return false;   // counted from the last mail on this case: its opening, or an update
    const w = await env.DB.prepare('INSERT INTO push_cfg (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE CAST(push_cfg.v AS INTEGER) <= ?').bind(k, String(t), t - HOURS5).run();
    if (!changed(w)) return false;   // another write of the same moment has told already
    return await headMail(env, origin, 'עדכון במקרה של ' + nameOf(u), nameOf(u) + ' עדכן/ה מקרה קיים בבוט הרכזים:\n' + what.map(x => '• ' + x).join('\n'), linkOf(origin, u.uid, id));
  } catch (_) { return false; }
}
