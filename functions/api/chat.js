import { who, setup, sha, humanOk, failLog, failKind, botOf, deviceOf } from '../_lib.js';
import { failAlert, failAlertKind, botBack } from './push.js';
// "מה אומר התקנון?" — the site's own small server function (Cloudflare Pages Function, 3.11.2026), at /api/chat.
// It keeps the OpenRouter key (the secret OPENROUTER_KEY, set in the Cloudflare project's settings, never in this code),
// answers only the site itself, limits each visitor's questions, and passes the model's answer back as it is written.
// 11.11.2026: OPENROUTER_KEY_TEST (secret, optional) = a second key, with a spending limit of its own, for the comparison runs
// (?test=1, the head's or the bench's code): a test run can then never use up the credit the live bots answer with. Unset: one key.
// Settings (Variables and Secrets): OPENROUTER_KEY (secret), MODEL, MODEL_QUICK, PER_HOUR (default 40, per browser), IP_PER_HOUR
// (default 300, per address), COORD_PER_HOUR (default 200),
// TEST_MODELS (comma-separated: the models test.html may compare; empty = the comparison page is off).
let downSeen = 0, downChecked = 0;   // 24.11.2026: this server copy saw a failure / last looked at the shared mark that the bot is down
const hits = new Map();   // per visitor (IP), this server copy only: a first guard; the key's own spending limit is the real one
function limited(ip, perHour) {
  const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  h.push(now); hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.length > perHour;
}
// 6.11.2026 (the QA round: a campus or office address is shared by many students, and the count above is kept per server copy,
// so it neither holds nor is fair): the count is kept in the shared storage (D1, table hits, by the hour, the hour before
// counted by the part still within the last 60 minutes), per browser (the page's own random id, X-Client) with a wider cap
// per address, per coordinator by the code. Keys are hashed; nothing else is kept. Any storage error: the count in memory
async function overLimit(env, keys) {   // keys: [[key, per hour], ...]
  const now = Date.now(), h = Math.floor(now / 3600e3), frac = (now % 3600e3) / 3600e3;
  await setup(env);
  const ups = keys.map(([k]) => env.DB.prepare('INSERT INTO hits (k, h, n) VALUES (?, ?, 1) ON CONFLICT (k, h) DO UPDATE SET n = n + 1 RETURNING n').bind(k, h));
  const prev = keys.map(([k]) => env.DB.prepare('SELECT n FROM hits WHERE k = ? AND h = ?').bind(k, h - 1));
  const rs = await env.DB.batch([...ups, ...prev]);
  if (Math.random() < 0.02) env.DB.prepare('DELETE FROM hits WHERE h < ?').bind(h - 2).run().catch(() => {});
  return keys.some(([, lim], i) => {
    const cur = ((rs[i] && rs[i].results || [])[0] || {}).n || 1, before = ((rs[keys.length + i] && rs[keys.length + i].results || [])[0] || {}).n || 0;
    return cur + before * (1 - frac) > lim;
  });
}
const json = (s, status) => new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
// 25.11.2026: the cost of one call, from the usage block at the end of the model's answer (streamed or whole). See the call below
export function usageOf(txt) {
  let i = -1; const re = /"usage"\s*:\s*\{/g; for (let m; (m = re.exec(txt)); ) i = m.index + m[0].length - 1;
  if (i < 0) return null;
  let d = 0, end = -1;
  for (let j = i; j < txt.length; j++) { const c = txt[j]; if (c === '{') d++; else if (c === '}' && --d === 0) { end = j; break; } }
  if (end < 0) return null;
  let u; try { u = JSON.parse(txt.slice(i, end + 1)); } catch (_) { return null; }
  const n = v => { v = Number(v); return Number.isFinite(v) && v >= 0 ? v : 0; };
  return { usd: n(u.cost), pt: Math.round(n(u.prompt_tokens)), ct: Math.round(n(u.completion_tokens)) };
}
async function noteCost(env, copy, ev) {
  try {
    const rd = copy.getReader(), dec = new TextDecoder(); let txt = '';
    for (;;) { const { done, value } = await rd.read(); if (done) break; txt += dec.decode(value, { stream: true }); if (txt.length > 400000) txt = txt.slice(-200000); }
    txt += dec.decode();
    const u = usageOf(txt); if (!u || !(u.usd || u.pt || u.ct)) return;
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS cost (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, bot TEXT, model TEXT, usd REAL NOT NULL, pt INTEGER, ct INTEGER, t INTEGER NOT NULL)').run();
    await env.DB.prepare('INSERT INTO cost (uid, bot, model, usd, pt, ct, t) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(String(ev.uid).slice(0, 64), ev.bot, String(ev.model).slice(0, 80), u.usd, u.pt, u.ct, Date.now()).run();
  } catch (_) {}
}
export async function onRequestPost(context) {
  const { request, env } = context, t00 = Date.now();
  // 22.11.2026 (Yoni: the log of the bot's failures): written after the answer has gone out, never holding it back; not for comparison runs
  // 24.11.2026 (Yoni: "אשמח להתראה על כך"): a failure on our side (credit, key, provider, settings) also alerts the head (push.js, failAlert)
  const noteFail = (ev) => { const p = failLog(env, Object.assign({ bot: botOf(request), device: deviceOf(request), ms: Date.now() - t00 }, ev)); try { context.waitUntil(p); } catch (_) {}
    if (failAlertKind(ev.kind)) { downSeen = Date.now(); try { context.waitUntil(failAlert(env, new URL(request.url).origin, Object.assign({ bot: botOf(request) }, ev))); } catch (_) {} } };
  const url = new URL(request.url), origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return json('forbidden', 403);   // only the site itself
  // 4.11.2026 (security review): a browser always sends Origin on these calls; a call without one is not the site's page
  if (!origin && request.headers.get('Sec-Fetch-Site') !== 'same-origin' && !url.searchParams.has('test')) return json('forbidden', 403);
  if (!env.OPENROUTER_KEY || !env.MODEL) { noteFail({ kind: 'config', status: 503, msg: 'OPENROUTER_KEY or MODEL is not set in the site\'s settings' }); return json('the server is not set up yet (OPENROUTER_KEY, MODEL)', 503); }
  const test = url.searchParams.has('test');
  if ((test || 'model' in Object.fromEntries(url.searchParams)) && !((w => w.admin || w.bench)(await who(request, env) || {}))) return json('the comparison runs for the head only', 403);
  const ip = request.headers.get('CF-Connecting-IP') || 'x';
  // 6.11.2026 (the external audit's agents, four on one address, were cut off at 40): a signed-in coordinator or the head
  // counts by their own code, not by the shared office address, with room for a shift of cases (COORD_PER_HOUR, default 200)
  const me = test ? null : (request.headers.get('X-Code') || request.headers.get('Cookie')) ? await who(request, env) : null;
  const own = me && !me.bench && !me.notify;
  // 17.11.2026 (Yoni: "תבנה את 3 ההצעות"): the human check of the public bot (Cloudflare Turnstile, /api/human). A visitor who is
  // not signed in should carry the pass the page got after the check. For now it is only counted (table hits, by the day:
  // h:ok / h:no), so the share of real visitors without a pass is known before anything is blocked; TURNSTILE_ENFORCE=1
  // (a setting) turns the block on. Off altogether until TURNSTILE_SECRET is set. A storage error never blocks
  if (!test && !own && env.TURNSTILE_SECRET) {
    const pass = await humanOk(request, env);
    if (env.DB) try { await setup(env); await env.DB.prepare('INSERT INTO hits (k, h, n) VALUES (?, ?, 1) ON CONFLICT (k, h) DO UPDATE SET n = n + 1').bind(pass ? 'h:ok' : 'h:no', Math.floor(Date.now() / 864e5) + 10000000).run(); } catch (_) {}
    if (!pass && env.TURNSTILE_ENFORCE === '1') return json('human check', 403);
  }
  if (!test) {
    const perB = Number(env.PER_HOUR || 40), perIp = Number(env.IP_PER_HOUR || 300), perC = Number(env.COORD_PER_HOUR || 200);
    const cid = String(request.headers.get('X-Client') || '');
    let over;
    // a page that sends no browser id (the public pages until Yoni approves the new ones) keeps the count in memory, as before
    const okCid = /^[A-Za-z0-9_-]{8,64}$/.test(cid);
    if (!own && !okCid) over = limited(ip, perB);
    else try {
      if (!env.DB) throw new Error('no storage');
      over = await overLimit(env, own ? [['u:' + me.uid, perC]] : [['c:' + (await sha(cid + '|hits')).slice(0, 24), perB], ['ip:' + (await sha(ip + '|hits')).slice(0, 24), perIp]]);
    } catch (_) { over = limited(own ? 'u:' + me.uid : ip, own ? perC : perB); }   // the storage did not answer: the count in memory, as before
    if (over) { noteFail({ kind: 'limit', status: 429, who: own ? me.name : '', msg: own ? 'the coordinator passed COORD_PER_HOUR (' + perC + ' an hour)' : 'a visitor passed PER_HOUR (' + perB + ' an hour per browser) or IP_PER_HOUR (' + perIp + ' an hour per address)' }); return json('too many', 429); }
    // 10.11.2026 (the Fable review, #3): the page builds the prompt, so this function passes on any text, and a script that
    // changes its browser id is held only by the address cap: the key's credit could be drained and both bots stopped. One
    // count for all visitors who are not signed in, by the day (PUBLIC_PER_DAY, default 2000 calls, about 1,000 questions);
    // above it the public bot answers "not available" (503) until the next day, and the coordinators go on. A storage
    // error never blocks
    if (!own && env.DB) try {
      const day = Math.floor(Date.now() / 864e5) + 10000000;   // above the hours' numbers, so their clean-up leaves it
      const g = await env.DB.prepare("INSERT INTO hits (k, h, n) VALUES ('g:public', ?, 1) ON CONFLICT (k, h) DO UPDATE SET n = n + 1 RETURNING n").bind(day).first();
      if (g && g.n > Number(env.PUBLIC_PER_DAY || 2000)) { noteFail({ kind: 'budget', status: 503, msg: 'PUBLIC_PER_DAY (' + Number(env.PUBLIC_PER_DAY || 2000) + ' calls a day) is used up; call number ' + g.n + ' today' }); return json('the daily budget of the public bot is used up', 503); }
    } catch (_) {}
  }
  let body;
  try { body = await request.json(); } catch (_) { return json('bad request', 400); }
  const messages = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input;
  // 4.11.2026: the page's own limit is 256 KB of prompt (sample.limits); a little more for the message wrapper, no more
  // 6.11.2026 (the external audit's agents): a comparison call may carry a long tool conversation with screenshots
  // 6.11.2026 14:29 (Yoni: files on the site, "גם תמונות וסריקות"): a signed-in coordinator's message may carry pictures (the
  // page makes them small first): at most 8 in one call, each a JPEG, PNG, WebP or GIF data address, and up to 12 MB in all;
  // anyone else sends text only, as before
  let pics = 0, badPart = false;
  if (Array.isArray(messages)) for (const m of messages) if (m && Array.isArray(m.content)) for (const pt of m.content) {
    if (pt && pt.type === 'text' && typeof pt.text === 'string') continue;
    if (pt && pt.type === 'image_url' && pt.image_url && /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(String(pt.image_url.url || ''))) { pics++; continue; }
    badPart = true;
  }
  if (badPart || (pics && !(own || test)) || pics > 8) return json('bad request', 400);
  if (!Array.isArray(messages) || messages.length > (test ? 400 : 40) || JSON.stringify(messages).length > (test ? 3000000 : pics ? 12000000 : 300000)) return json('bad request', 400);
  // the models the comparison page may ask for (3.11.2026): this fixed list, and any in TEST_MODELS
  const BUILTIN_TESTS = ['openai/gpt-6-astra', 'google/gemini-4-carbon', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5', 'openai/gpt-5.4', 'openai/gpt-6-luna', 'deepseek/deepseek-v4.1-flash', 'minimax/minimax-m3.1-flash', 'z-ai/glm-5.3-flash', 'xiaomi/mimo-v2.6-flash', 'qwen/qwen3.8-flash', 'inception/mercury-3', 'google/gemini-3.8-flash', 'openai/gpt-6.1-terra', 'anthropic/claude-sonnet-5.5',
    'deepseek/deepseek-v4.1-flash-1017', '~deepseek/deepseek-pro-latest', 'openai/gpt-6-luna-pro', 'xiaomi/mimo-v2.6-pro', 'z-ai/glm-5.3-flashx', 'cohere/command-a-plus', 'mistralai/mistral-large-4-0', 'nvidia/nemotron-3.5-super-vl', 'meta/muse-spark-1.3', 'qwen/qwen3.8-max-0902', 'google/gemini-4-argon', 'x-ai/grok-4.7', 'moonshotai/kimi-k3.1-pro', 'inclusionai/ling-3.1-flash', 'reflection/beam-1.0-501b-a23b', 'stepfun/step-5-preview', 'openai/gpt-6.1-sol'];
  const tests = BUILTIN_TESTS.concat((env.TEST_MODELS || '').split(',').map(s => s.trim()).filter(Boolean));
  if (body.model && !(test && tests.includes(body.model))) return json('model not allowed', 403);
  // 15.12.2026 (PV24): tier 'deep', the advisor's "רעיונות נוספים" (pressed on demand). 15.12.2026 12:23 (Yoni: "כן", to Sonnet for
  // the button; ideas 1.08 with Haiku, 1.46 with Sonnet, about 0.018$ a press): MODEL_DEEP when set, else Sonnet, and only for a
  // signed-in coordinator; anyone else who asks for 'deep' gets the usual model, so the public page cannot spend the dearer model
  const DEEP_DEFAULT = 'anthropic/claude-sonnet-5.5';
  const model = body.model || (body.tier === 'quick' ? (env.MODEL_QUICK || env.MODEL) : body.tier === 'deep' ? (own ? (env.MODEL_DEEP || DEEP_DEFAULT) : env.MODEL) : env.MODEL);
  // 4.11.2026, speed experiments (comparison calls only, ?exp=a,b): live = the live answer length limits; noreason = no hidden
  // reasoning step; cache = the fixed rules at the start of the prompt (up to the page's mark U+2063) are cached by the provider
  const exp = test ? new Set((url.searchParams.get('exp') || '').split(',').filter(Boolean)) : new Set();
  const MARK = '\u2063';
  // a page without the mark yet: for the experiment, the fixed rules end where the student's details begin
  if (exp.has('cache')) for (const m of messages) if (m && typeof m.content === 'string' && m.content.indexOf(MARK) < 0) {
    const j = m.content.search(/\n\n(?:Student details \(given by the student\)|Details of the student's case)/);
    if (j > 0) m.content = m.content.slice(0, j) + MARK + m.content.slice(j);
  }
  for (const m of messages) if (m && Array.isArray(m.content)) for (const pt of m.content) if (pt && pt.type === 'text' && typeof pt.text === 'string') pt.text = pt.text.split(MARK).join('');
  for (const m of messages) if (m && typeof m.content === 'string' && m.content.indexOf(MARK) >= 0) {
    const i = m.content.indexOf(MARK), head = m.content.slice(0, i), tail = m.content.slice(i + 1).split(MARK).join('');
    m.content = exp.has('cache') && /^anthropic\//.test(model) ? [{ type: 'text', text: head, cache_control: { type: 'ephemeral' } }, { type: 'text', text: tail }] : head + tail;
  }
  // noask (comparison only): the answer is asked not to stop at a clarifying question, appended to the answer's own prompt
  if (exp.has('noask') && body.stream) { const m = messages[messages.length - 1]; if (m && typeof m.content === 'string') m.content += '\n\nDo not reply with a clarifying question or [[ASK]] alone: answer now, for each case the excerpts settle, and put at most one short question about a missing fact at the end.'; }
  const big = test && !exp.has('live');
  const orHeaders = { 'Authorization': 'Bearer ' + (test && env.OPENROUTER_KEY_TEST ? env.OPENROUTER_KEY_TEST : env.OPENROUTER_KEY), 'Content-Type': 'application/json', 'HTTP-Referer': url.origin, 'X-Title': 'Ma Omer HaTakanon' };
    // 4.11.2026 (security review): answers are a few thousand tokens; the comparison keeps its larger room. 6.11.2026 (the QA round):
    // a streamed answer may ask for up to 12,000 (the coordinators' answer on a long, garbled faculty text), never more PRIVACY=1 (a setting)
    // asks OpenRouter for providers that keep no data; ?private=1 on a comparison call tries it before the setting is turned on
  const orBody = JSON.stringify(Object.assign(test && Array.isArray(body.tools) ? { tools: body.tools, tool_choice: body.tool_choice || 'auto' } : {}, { model, messages, stream: !!body.stream, max_tokens: big ? Math.min(32000, Math.max(body.stream ? 16000 : 8000, body.max_tokens | 0)) : (body.stream ? Math.min(12000, Math.max(6000, body.max_tokens | 0)) : 2000), temperature: 0.2, usage: { include: true } }, exp.has('noreason') ? {} : exp.has('reasonoff') ? { reasoning: { enabled: false } } : exp.has('reasonmin') ? { reasoning: { effort: 'minimal', exclude: true } } : { reasoning: { effort: 'low', exclude: true } },
      // 5.11.2026 (the blind review): the preview copies (/next/, /coord-next/, the header X-Preview) always ask for providers that keep nothing
      // 22.11.2026 (Yoni: "מקבל", after OpenRouter's notice that a provider's stored requests were read): every live call, of both
      // bots, asks for providers that keep nothing; a comparison run stays as it was (its questions are test questions)
      !test || env.PRIVACY === '1' || request.headers.get('X-Preview') === '1' || (test && url.searchParams.has('private')) ? { provider: { data_collection: 'deny' } } : {}));
  const orCall = () => fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: orHeaders, body: orBody });
  // 17.11.2026: Cloudflare's AI Gateway between this function and OpenRouter (the project's binding AI). The prompt and the answer are never kept in
  // the gateway's log (cf-aig-collect-log-payload: false): only the count, the model, the cost and the time. Any failure
  // of the gateway itself (not the model's own answer) falls back to the straight call, and X-Via says which way it went
  let r = null, via = 'direct', logNote = '';
  // 17.11.2026 12:10: checked on the live site (ask/results_cftest3.json): the answer passes as it is, streamed too, and the
  // gateway's log of the call holds no request and no response. So the live bots go through it; AIG=0 (a setting) turns it off.
  // A comparison run goes straight unless it asks (?aig=1), so its numbers stay comparable
  const aig = test ? (url.searchParams.get('aig') || (exp.has('aig') ? '1' : '')) : env.AIG === '0' ? '' : '1';
  if (aig && env.AI && typeof env.AI.gateway === 'function') {
    try {
      // through the binding (already identified to the gateway; a plain call to the gateway's address is refused, 401)
      const gw = env.AI.gateway(env.AIG_ID || 'default');
      const g = await gw.run({ provider: 'openrouter', endpoint: 'chat/completions',
        headers: { 'authorization': orHeaders.Authorization, 'content-type': 'application/json', 'HTTP-Referer': url.origin, 'X-Title': 'Ma Omer HaTakanon', 'cf-aig-collect-log-payload': 'false' }, query: JSON.parse(orBody) });
      // only the gateway's own failure falls back (not signed, not found, its own error); the model's errors, and the
      // gateway's limits (429), pass as they are, so a spending limit set there is never bypassed
      let own = g.status === 401 || g.status === 404, txt = null;
      if (!own && g.status >= 500) { txt = await g.text(); own = /AiGatewayError/.test(txt); }
      if (own) via = 'direct (the gateway answered ' + g.status + ': ' + (txt === null ? await g.text() : txt).replace(/\s+/g, ' ').slice(0, 160) + ')';
      else { r = txt === null ? g : new Response(txt, { status: g.status, headers: g.headers }); via = 'gateway'; }
      // the comparison may ask what the gateway kept of this call (?aig=log): the names of the log's fields and the size of each
      if (r && aig === 'log' && !body.stream) {
        const id = g.headers.get('cf-aig-log-id') || gw.aiGatewayLogId || '';
        const keep = await r.text(); r = new Response(keep, { status: g.status, headers: g.headers });
        logNote = 'id=' + (id ? 'yes' : 'no');
        if (id) for (const wait of [2500, 5000]) { await new Promise(z => setTimeout(z, wait)); try { const L = await gw.getLog(id); logNote += ' ' + Object.keys(L || {}).map(k => k + ':' + (L[k] == null ? 'null' : String(typeof L[k] === 'object' ? JSON.stringify(L[k]) : L[k]).length)).join(','); break; } catch (e) { logNote += ' err:' + String(e && e.message || e).slice(0, 80); } }
      }
    } catch (e) { via = 'direct (the gateway failed: ' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 120) + ')'; }
  }
  if (!r) try { r = await orCall(); } catch (e) {
    if (!test) noteFail({ kind: 'server-network', status: 0, model, via, stream: !!body.stream, who: own ? me.name : '', msg: String(e && e.message || e) });
    return json('the model\'s service could not be reached', 502);
  }
  if (!test && !r.ok) { let et = ''; try { et = await r.clone().text(); } catch (_) {}
    noteFail({ kind: failKind(r.status, et), status: r.status, model, via, stream: !!body.stream, who: own ? me.name : '', msg: et }); }
  // 24.11.2026: a good answer while the bot is marked as down: it is back (push.js tells the head and whoever waits). The shared
  // mark is read at most once a minute by each server copy, and at once by a copy that saw the failure itself
  if (!test && r.ok && env.DB && (downSeen || Date.now() - downChecked > 60e3)) { downSeen = 0; downChecked = Date.now(); try { context.waitUntil(botBack(env, url.origin, 'תשובה ראשונה שהצליחה')); } catch (_) {} }
  // 25.11.2026 (Yoni: "כן", to keeping the cost beside every question): the model's own bill for this call (OpenRouter's usage, asked for
  // above) is read from a second copy of the answer after it has gone out, never holding it back, and kept in D1 (table cost): who
  // (the coordinator's uid, 'admin', or 'public' for a visitor who is not signed in), which bot, the model, the dollars, the tokens
  // and the time. No word of the question or the answer is kept. Not for comparison runs. Any error here changes nothing in the answer
  let out = r.body;
  if (!test && r.ok && env.DB && r.body) try {
    const two = r.body.tee(); out = two[0];
    context.waitUntil(noteCost(env, two[1], { uid: own ? String(me.uid || (me.admin ? 'admin' : 'coord')) : me ? 'auto' : 'public', bot: botOf(request), model, stream: !!body.stream }));
  } catch (_) {}
  return new Response(out, { status: r.status, headers: { 'Content-Type': r.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store', 'X-Via': via.replace(/[^\x20-\x7e]/g, '?'), 'X-Aig-Log': logNote.replace(/[^\x20-\x7e]/g, '?').slice(0, 1500) } });
}
