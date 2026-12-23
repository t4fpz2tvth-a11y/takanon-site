// Saves public university pages and files listed in linkcheck/fetch.json under linkcheck/files/, for updating the regulations' database.
import fs from 'node:fs';
const l = JSON.parse(fs.readFileSync('linkcheck/fetch.json', 'utf8')); fs.rmSync('linkcheck/files', { recursive: true, force: true }); fs.mkdirSync('linkcheck/files', { recursive: true });
for (const [name, url] of Object.entries(l)) {
  try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; takanon-linkcheck/1.0; student union regulations bot)', 'Accept-Language': 'he' } });
    const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync('linkcheck/files/' + name, b); console.log(name, r.status, r.url, b.length); }
  catch (e) { console.log(name, 'failed', String(e)); }
}
