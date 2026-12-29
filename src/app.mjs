import http from 'node:http';
import fs from 'node:fs/promises';
import dns from 'node:dns/promises';
import { loadLeads, makeLeadId } from './lib/store.mjs';
import { fetchLaunchHN, fetchSecFormD, fetchUkCompaniesHouse, fetchIndiaMCA } from './lib/sources.mjs';
import { createDraft } from './draft.mjs';

const HOST = process.env.HOST || '127.0.0.1', KEY = process.env.DASH_KEY || '1';
if (HOST !== '127.0.0.1' && KEY.length < 8) throw new Error('Set DASH_KEY (8+ characters) before sharing on your network');
const PORT = Number(process.env.PORT || 4321), DB = 'data/outreach.json';
const CAPS = { linkedin: 5, email: 10 };          // sends per day
const DAILY_DRAFTS = Number(process.env.DAILY_DRAFTS ?? 10);
let db = await fs.readFile(DB, 'utf8').then(JSON.parse, (e) => { if (e.code === 'ENOENT') return {}; throw e; });
for (const l of Object.values(db)) if (l.status === 'sending') l.status = 'check';
let saving = Promise.resolve();
const save = () => (saving = saving.then(() => fs.writeFile(DB, JSON.stringify(db, null, 2))));
const get = async (url, agent = 'Mozilla/5.0 OutReacher', ms = 12000) => {
  const r = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
};
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Ranking uses the source's own category fields. Edit data/categories.json to change it.
async function refresh() {
  const done = new Set((await loadLeads()).filter((l) => !['curated', 'needs_contact', 'skipped', 'draft_ready'].includes(l.status)).map((l) => l.id));
  const { industries, skipSubindustries = [] } = JSON.parse(await fs.readFile('data/categories.json', 'utf8'));
  const yc = async (file) => JSON.parse(await get(`https://yc-oss.github.io/api/companies/${file}.json`, undefined, 90000));
  log('Downloading YC and Launch HN lists (large, can take a minute)');
  const [hiring, all, hn] = await Promise.all([yc('hiring'), yc('all'), fetchLaunchHN(50).catch(() => [])]);
  // Launch HN has no category, so look each company up in the YC directory
  const directory = new Map([...all].sort((a, b) => a.launched_at - b.launched_at).map((c) => [makeLeadId(c.name), c]));
  const candidates = [
    ...hiring.map((c) => [c, 'yc']),
    ...hn.map((h) => [directory.get(makeLeadId(h.company)), 'hn-launch']),
  ];
  const matched = new Set();
  for (const [c, source] of candidates) {
    if (!c || c.status !== 'Active' || c.team_size > 25) continue;
    const rank = industries.indexOf(c.industry);
    if (rank < 0 || skipSubindustries.includes(c.subindustry)) continue;
    const id = makeLeadId(c.name);
    if (!id || done.has(id)) continue;
    matched.add(id);
    const recent = Date.now() / 1000 - c.launched_at < 2 * 31536000;
    const info = {
      company: c.name, website: c.website, ycUrl: c.url, source, teamSize: c.team_size, launchedAt: c.launched_at,
      summary: `[${c.batch}] ${c.one_liner}`, category: c.subindustry || c.industry,
      score: 80 - rank * 10 + (c.team_size <= 10 ? 10 : 0) + (recent ? 10 : 0),
    };
    if (db[id]) Object.assign(db[id], info);
    else db[id] = { id, ...info, status: 'new', founders: [], emails: [], socials: [], platform: '', target: '', name: '', message: '' };
  }
  report.YC = `${hiring.length} fetched`;
  report['Launch HN'] = `${hn.length} posts, ${hn.filter((h) => directory.has(makeLeadId(h.company))).length} found in YC directory`;
  // Drop untouched leads that no longer match; anything you worked on stays
  for (const [id, l] of Object.entries(db)) if (l.status === 'new' && l.ycUrl && !matched.has(id)) delete db[id];
  await save(); // show YC leads before the slower sources
  log('Checking SEC, UK and India');
  for (const c of await registries()) {
    const id = makeLeadId(c.company);
    if (id && !db[id] && !done.has(id)) db[id] = { id, ...c, website: '', status: 'new', founders: [], emails: [], socials: [], platform: '', target: '', name: '', message: '' };
  }
  await save();
}

const report = {};
// Sources without company websites, filtered by their own industry codes
async function registries() {
  // Records what each source returned, so an empty one is never silent
  const safe = (name, p) => p.then((rows) => (report[name] = `${rows.length} fetched`, rows), (e) => (report[name] = `failed: ${e.message}`, console.error(name, e.message), []));
  const uk = (await safe('UK', fetchUkCompaniesHouse(14, 30))) // already filtered by SIC code at the API
    .map((c) => ({ ...c, record: c.website, category: 'Software/IT (SIC)', score: 40 }));
  const since = new Date(Date.now() - 2 * 31536000000).toISOString().slice(0, 10);
  const india = (await safe('India', fetchIndiaMCA(500)))
    .filter((c) => /CIN: [LU](62|63)/.test(c.summary) && (c.summary.match(/\d{4}-\d\d-\d\d/)?.[0] || '') >= since)
    .map((c) => ({ ...c, category: 'Software/IT (CIN)', score: 35 }));
  const sec = [];
  for (const c of await safe('SEC', fetchSecFormD(7, 100))) {
    const [accession, file] = String(c.filingId).split(':');
    const xml = await get(`https://www.sec.gov/Archives/edgar/data/${Number(c.cik)}/${accession.replace(/-/g, '')}/${file}`, process.env.SEC_USER_AGENT || 'OutReacher contact@joyalgeorgekj.com').catch(() => '');
    const group = xml.match(/<industryGroupType>([^<]+)</)?.[1];
    if (!['Other Technology', 'Computers'].includes(group)) continue;
    const officers = [...xml.matchAll(/<firstName>([^<]+)<\/firstName>[\s\S]*?<lastName>([^<]+)<\/lastName>/g)].map((m) => ({ name: `${m[1]} ${m[2]}` }));
    sec.push({ ...c, record: c.website, officers, category: group, score: 45 });
  }
  if (!process.env.UK_CH_API_KEY) report.UK = 'off (no UK_CH_API_KEY)';
  else report.UK += `, ${uk.length} kept`;
  if (!process.env.DATA_GOV_IN_API_KEY) report.India = 'off (no DATA_GOV_IN_API_KEY)';
  else report.India += `, ${india.length} kept`;
  report.SEC += `, ${sec.length} in tech industry groups`;
  return [...uk, ...india, ...sec];
}

async function find(l) {
  l.searched = false;
  l.founders = [...(l.officers || [])];
  if (l.ycUrl) {
    const html = await get(l.ycUrl).catch(() => '');
    const raw = html.match(/data-page="([^"]+)"/)?.[1];
    if (raw) l.founders = (JSON.parse(decode(raw)).props?.company?.founders || [])
      .map((f) => ({ name: f.full_name, linkedin: f.linkedin_url, x: f.twitter_url }));
  }
  const emails = new Set(), socials = new Set();
  if (l.website && !l.website.includes('ycombinator.com')) {
    const base = new URL(l.website);
    for (const path of ['/', '/about', '/contact', '/team']) {
      const html = decode(await get(new URL(path, base)).catch(() => ''));
      for (const [, e] of html.matchAll(/mailto:([\w.+-]+@[\w-]+\.[\w.-]+)/g)) emails.add(e.toLowerCase());
      for (const [u] of html.matchAll(/https?:\/\/(?:www\.)?(?:linkedin\.com\/(?:in|company)|x\.com|twitter\.com|instagram\.com|github\.com)\/[\w.-]+/g)) socials.add(u);
    }
  }
  l.emails = [...emails];
  l.socials = [...socials];

  const f = l.founders[0];
  const first = f?.name?.split(' ')[0].toLowerCase().replace(/[^a-z]/g, '');
  const personal = first && l.emails.find((e) => e.split('@')[0].includes(first));
  const li = f?.linkedin || l.socials.find((u) => u.includes('linkedin.com/in/'));
  let [platform, target] = personal ? ['email', personal] : li ? ['linkedin', li] : l.emails[0] ? ['email', l.emails[0]] : f?.x ? ['x', f.x] : ['', ''];
  l.guess = '';
  if (first && l.website) {
    const domain = new URL(l.website).hostname.replace(/^www\./, '');
    if ((await dns.resolveMx(domain).catch(() => [])).length) l.guess = `${first}@${domain}`;
  }
  l.warning = platform === 'email' ? (personal ? '' : `No personal email for the founder. ${target} is a general inbox.`)
    : platform ? `No email found. Channel set to ${platform}.` : 'No email or profile found.';
  Object.assign(l, { platform, target, name: f?.name || '', status: target ? 'found' : 'no_contact' });
}

async function draft(l) {
  if (!process.env.GEMINI_API_KEY) throw new Error('Set GEMINI_API_KEY in .env');
  if (!l.platform || !l.target) throw new Error('Pick a channel and target first');
  const profile = JSON.parse(await fs.readFile('data/profile.json', 'utf8'));
  const html = l.website ? await get(l.website).catch(() => '') : '';
  l.about = decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 1500);
  const input = { ...l, contact: { platform: l.platform, founderName: l.name.split(' ')[0] } };
  l.message = await createDraft(input, profile);
  l.note = input.note;
  l.status = 'draft';
}

// Share of 3-word phrases two messages have in common (0 to 1)
function overlap(a, b) {
  const grams = (s) => { const w = s.toLowerCase().match(/\w+/g) || []; return new Set(w.slice(2).map((_, i) => w.slice(i, i + 3).join(' '))); };
  const x = grams(a), y = grams(b);
  return [...x].filter((g) => y.has(g)).length / (Math.min(x.size, y.size) || 1);
}

let progress = '', lastError = '', running = null;
const log = (message) => { progress = message; console.log(`[${new Date().toLocaleTimeString()}] ${message}`); };

// One run at a time; a second click joins the run already going
function daily() {
  running ||= collect()
    .then(() => { log('Done'); console.log(report); })
    .catch((e) => { lastError = `Fetch failed: ${e.message}${e.cause ? ` (${e.cause.message})` : ''}`; console.error(e); })
    .finally(() => { running = null; progress = ''; });
  return running;
}

async function collect() {
  lastError = '';
  await refresh();
  const todo = Object.values(db).filter((l) => l.status === 'new').sort((a, b) => b.score - a.score).slice(0, DAILY_DRAFTS);
  for (const [i, l] of todo.entries()) {
    log(`Finding contacts ${i + 1} of ${todo.length}: ${l.company}`);
    try { await find(l); if (l.platform === 'email') await draft(l); } // fallbacks wait for you
    catch (e) { l.error = e.message; console.error(`${l.company}: ${e.message}`); }
    await save();
  }
}

const GAP = Number(process.env.SEND_GAP_SECONDS ?? 120) * 1000, RECHECK = 12 * 3600000;
let lastDone = 0, paused = false, lastPoll = 0, dryRun = null;
const order = (a, b) => !!b.force - !!a.force || a.queuedAt - b.queuedAt;
const usedToday = (p) => Object.values(db).flatMap((l) => (l.platform === p ? l.actions || [] : [])).filter((t) => new Date(t).toDateString() === new Date().toDateString()).length;

function nextJob() {
  const all = Object.values(db);
  if (all.some((l) => ['sending', 'manual'].includes(l.status))) return null;
  const free = (l) => usedToday(l.platform) < CAPS[l.platform];
  const l = all.filter((x) => x.status === 'approved' && free(x)).sort(order)[0];
  // "Send now" skips the gap and the pause, never the daily limit
  const next = l?.force ? l : paused || Date.now() - lastDone < GAP ? null : l || all.find((x) => x.status === 'waiting' && x.nextCheck <= Date.now() && free(x));
  if (!next) return null;
  next.mode = next.status === 'waiting' ? 'accept' : 'send';
  Object.assign(next, { status: 'sending', force: false });
  return next;
}

// Google lookups run in your browser, slowly, to avoid CAPTCHAs
const SEARCH_GAP = 120000, SEARCH_CAP = 20;
let lastSearch = 0, blockedUntil = 0, searches = [];
const bare = (name) => name.replace(/\b(private|pvt|limited|ltd|llc|llp|inc|corp)\b\.?|,/gi, '').replace(/\s+/g, ' ').trim();

function nextSearch() {
  searches = searches.filter((t) => Date.now() - t < 86400000);
  if (paused || Date.now() < blockedUntil || Date.now() - lastSearch < SEARCH_GAP || searches.length >= SEARCH_CAP) return null;
  const l = Object.values(db).filter((x) => !x.searched && (x.status === 'no_contact' || (x.status === 'found' && x.platform !== 'linkedin'))).sort((a, b) => b.score - a.score)[0];
  if (!l) return null;
  searches.push((lastSearch = Date.now()));
  return { id: l.id, mode: 'search', query: `site:linkedin.com/in "${bare(l.company)}" (founder OR CEO OR CTO OR "founding engineer")` };
}

function status() {
  const all = Object.values(db);
  const seen = {};
  const queue = all.filter((l) => l.status === 'approved').sort(order).map((l, i) => {
    seen[l.platform] = (seen[l.platform] || 0) + 1;
    const capped = usedToday(l.platform) + seen[l.platform] > CAPS[l.platform];
    return { id: l.id, company: l.company, platform: l.platform, eta: capped ? null : l.force ? Date.now() : Math.max(Date.now(), lastDone + GAP) + i * GAP };
  });
  return { report, progress, fetching: !!running, lastError, manual: all.filter((l) => l.status === 'manual').length, paused, lastPoll, dryRun, queue, caps: CAPS, used: { email: usedToday('email'), linkedin: usedToday('linkedin') },
    sending: all.find((l) => l.status === 'sending')?.company || '',
    waiting: all.filter((l) => l.status === 'waiting').map((l) => ({ company: l.company, nextCheck: l.nextCheck })) };
}

async function handle(route, b) {
  if (route === '/api/refresh') { daily(); return; } // progress is shown by /api/status
  if (route === '/api/pause') { paused = !paused; return; }
  if (route === '/api/job') { lastPoll = Date.now(); dryRun = b.dry; const job = nextJob() || nextSearch(); await save(); return job; }
  const l = db[b.id];
  if (!l) throw new Error('Unknown lead');
  if (route === '/api/search-result') {
    if (b.blocked) { blockedUntil = Date.now() + 43200000; return; }
    l.searched = true;
    const want = bare(l.company).toLowerCase();
    l.candidates = (b.results || []).filter((r) => /^https:\/\/([a-z]+\.)?linkedin\.com\/in\//.test(r.url) && r.title.toLowerCase().includes(want) && /founder|ceo|cto|chief|director|founding/i.test(r.title)).slice(0, 3);
    const top = l.candidates[0];
    if (top && ['found', 'no_contact'].includes(l.status)) {
      Object.assign(l, { platform: 'linkedin', target: top.url.replace(/\/\/[a-z]+\.linkedin/, '//www.linkedin'), name: top.title.split(/ [-–|] /)[0], status: 'found', warning: 'Found by Google search. Check this is the right person before sending.' });
    }
    return save();
  }
  if (route === '/api/move') {
    const q = Object.values(db).filter((x) => x.status === 'approved').sort(order);
    const i = q.indexOf(l), j = i + Number(b.dir);
    if (i >= 0 && q[j]) { [q[i], q[j]] = [q[j], q[i]]; q.forEach((x, n) => Object.assign(x, { queuedAt: n, force: false })); }
    return save();
  }
  if (route === '/api/done') {
    if (['sent', 'sending'].includes(l.status)) throw new Error('Already sent or sending now');
    if (!b.sent) l.status = 'draft';
    else {
      (l.actions ||= []).push(Date.now());
      lastDone = l.sentAt = Date.now();
      l.status = b.kind === 'note' ? 'waiting' : 'sent';
      l.nextCheck = Date.now() + RECHECK;
      l.error = '';
    }
  } else if (route === '/api/result') {
    l.kind = b.kind || '';
    const accept = l.mode === 'accept';
    l.status = accept && ['failed', 'tested'].includes(b.status) ? 'waiting' : b.status;
    l.error = b.error || '';
    lastDone = Date.now();
    if (b.counted) (l.actions ||= []).push(Date.now());
    if (l.status === 'waiting') l.nextCheck = Date.now() + RECHECK;
  } else {
    if (l.status === 'sending') throw new Error('Sending now');
    for (const k of ['name', 'platform', 'target', 'message', 'note']) if (k in b) l[k] = String(b[k]).trim();
    if ('inmail' in b) l.inmail = !!b.inmail;
    l.error = '';
    if (route === '/api/find') await find(l);
    if (route === '/api/draft') await draft(l);
    if (route === '/api/save') l.status = l.message ? 'draft' : l.target ? 'found' : 'no_contact';
    if (route === '/api/skip') l.status = 'skipped';
    if (route === '/api/approve' || route === '/api/now') {
      if (['sent', 'waiting'].includes(l.status)) throw new Error('Already sent or waiting for connection');
      if (!CAPS[l.platform]) throw new Error('Auto-send supports email and LinkedIn only');
      const ok = l.platform === 'email' ? /^\S+@\S+\.\S+$/.test(l.target) : /^https:\/\/(www\.)?linkedin\.com\/in\//.test(l.target);
      if (!ok || !l.message) throw new Error('Needs a valid target and a message');
      if ((l.note || '').length > 200) throw new Error('Connection note is over 200 characters');
      const twin = Object.values(db).find((o) => o !== l && ['approved', 'sending', 'manual', 'waiting', 'sent', 'check'].includes(o.status) && overlap(l.message, o.message) > 0.4);
      if (twin) throw new Error(`Too similar to the message for ${twin.company}. Edit it first.`);
      if (route === '/api/now' && usedToday(l.platform) >= CAPS[l.platform]) throw new Error(`Daily ${l.platform} limit reached`);
      Object.assign(l, { status: 'approved', queuedAt: l.queuedAt && l.status === 'approved' ? l.queuedAt : Date.now(), force: route === '/api/now' });
    }
  }
  await save();
}

// GitHub Actions mode: one issue listing new companies. Public data only, no contacts.
async function digest() {
  const SEEN = 'data/seen.json';
  const seen = new Set(await fs.readFile(SEEN, 'utf8').then(JSON.parse, () => []));
  db = {};
  await refresh();
  const fresh = Object.values(db).filter((l) => !seen.has(l.id)).sort((a, b) => b.score - a.score);
  if (!fresh.length) return console.log('Nothing new');
  const clean = (t) => String(t || '').replace(/@/g, '@\u200b').replace(/[\r\n|]+/g, ' ');
  const rows = fresh.slice(0, 30).map((l) => `| ${clean(l.company)} | ${clean(l.summary)} | ${l.score} | ${[l.website, l.ycUrl].filter(Boolean).map((u, n) => `[${n ? 'YC' : 'site'}](${encodeURI(u)})`).join(' ')} |`);
  const { GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_OWNER: owner, GITHUB_TOKEN: token } = process.env;
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    body: JSON.stringify({
      title: `${fresh.length} new companies, ${new Date().toISOString().slice(0, 10)}`,
      body: `@${owner} here are the new companies (top ${rows.length} of ${fresh.length}). Open your dashboard to find contacts and send.\n\n| Company | What they do | Score | Links |\n|---|---|---|---|\n${rows.join('\n')}`,
    }),
  });
  if (!res.ok) throw new Error(`Issue failed: ${res.status} ${await res.text()}`);
  await fs.writeFile(SEEN, JSON.stringify([...seen, ...fresh.map((l) => l.id)]));
}

if (process.argv[2] === 'digest') await digest();
else http.createServer(async (req, res) => {
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
  try {
    // Block other websites from reading or driving this server
    if (HOST === '127.0.0.1' && ![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return send(403, '{}');
    if (req.method === 'GET' && req.url === '/') return send(200, await fs.readFile('src/dashboard.html'), 'text/html; charset=utf-8');
    if (req.url.startsWith('/api/') && req.headers['x-or'] !== KEY) return send(401, '{"error":"Wrong access key"}');
    if (req.method === 'GET' && req.url === '/api/leads') return send(200, JSON.stringify(Object.values(db)));
    if (req.method === 'GET' && req.url === '/api/status') return send(200, JSON.stringify(status()));
    if (req.method !== 'POST') return send(404, '{}');
    let body = '';
    for await (const chunk of req) body += chunk;
    send(200, JSON.stringify((await handle(req.url, JSON.parse(body || '{}'))) ?? null));
  } catch (e) {
    send(400, JSON.stringify({ error: e.message }));
  }
}).listen(PORT, HOST, () => {
  console.log(`Dashboard: http://localhost:${PORT}`);
  const run = () => daily();
  run();
  setInterval(run, 86400000);
});
