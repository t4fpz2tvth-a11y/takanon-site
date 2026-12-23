// 23.12.2026 (Yoni: the bot's "למסמך הרשמי" opened the university's home page): every address the bot links to as a source is
// opened, and what it really leads to is written down: the status, the address it ends at, and whether that is a site's front page.
// Public pages only, no secret. The list: linkcheck/urls.json; the result: linkcheck/result.json
import fs from 'node:fs';
const list = JSON.parse(fs.readFileSync('linkcheck/urls.json', 'utf8')), out = [];
const queue = list.slice();
async function look(url) {
  for (let i = 0; ; i++) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 40000);
    try {
      const r = await fetch(url, { signal: c.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; takanon-linkcheck/1.0; student union regulations bot)', 'Accept-Language': 'he,en;q=0.8' } });
      const type = r.headers.get('content-type') || ''; let title = '', len = 0;
      const b = Buffer.from(await r.arrayBuffer()); len = b.length;
      if (/html/.test(type)) title = ((b.toString('utf8').match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      return { status: r.status, end: r.url, type: type.split(';')[0], len, title };
    } catch (e) { if (i >= 1) return { status: 0, why: String((e.cause && e.cause.code) || e.name || e).slice(0, 60) }; await new Promise(z => setTimeout(z, 4000)); }
    finally { clearTimeout(t); }
  }
}
const root = u => { try { return new URL(u).pathname.replace(/\/+(he|index\.html?)?\/*$/, '') === ''; } catch (_) { return false; } };
async function worker() { for (;;) { const s = queue.shift(); if (!s) return; const r = await look(s.url); out.push({ ...s, ...r, home: !!(r.end && root(r.end)), moved: !!(r.end && decodeURI(r.end).replace(/\/$/, '') !== decodeURI(s.url).replace(/\/$/, '')) }); } }
await Promise.all([1, 2, 3, 4, 5].map(worker));
out.sort((a, b) => a.url < b.url ? -1 : 1);
const n = f => out.filter(f).length;
fs.writeFileSync('linkcheck/result.json', JSON.stringify({ t: new Date().toISOString(), all: out.length, ok: n(x => x.status === 200), unreachable: n(x => !x.status), broken: n(x => x.status >= 400), home: n(x => x.home), rows: out }, null, 1));
console.log(out.length, 'broken', n(x => x.status >= 400), 'unreachable', n(x => !x.status), 'home', n(x => x.home));
