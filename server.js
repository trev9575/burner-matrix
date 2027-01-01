// Burner Selection Matrix server: public page + login-protected admin.
// No dependencies; Node 20+.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const Schema = require('./html/schema.js');
const LabForm = require('./html/labform.js');
const Mail = require('./lib/mail.js');
const { renderPDF, chromeFindPdf } = require('./lib/pdf.js');
const XLSX = require('./lib/xlsx.js');
const Push = require('./lib/push.js');
const Specs = require('./lib/specs.js');
const Manuals = require('./lib/manuals.js');
const Pricing = require('./lib/pricing.js');
const Catalog = require('./lib/catalog.js');
const Costs = require('./lib/costs');
const Sell = require('./lib/sell.js');
const XRead = require('./lib/xlsxread.js');
const Competitors = require('./lib/competitors.js');
const Parts = require('./lib/parts.js');
const PartsXl = require('./lib/partsxl.js');
const LabTests = require('./lib/labtests.js');
const LabJobs = require('./lib/labjobs.js');

const PORT = +process.env.PORT || 8080;
const DATA = process.env.DATA_DIR || '/data';
const HTML = path.join(__dirname, 'html');
const COOKIE_SECURE = /^true$/i.test(process.env.COOKIE_SECURE || '');
const TRUST_PROXY = /^true$/i.test(process.env.TRUST_PROXY || '');
const SESSION_HOURS = +process.env.SESSION_HOURS || 12;
const REMEMBER_DAYS = +process.env.REMEMBER_DAYS || 30; // "Keep me signed in"
const HISTORY_KEEP = 200;
const RFQ_TO_ENV = process.env.RFQ_TO || '';   // fallback default "send to" address(es) for RFQ PDFs
// Admin settings (Admin → Settings) override the container variables
const getSettings = () => readJSON(F.settings, {});
const rfqTo = () => { const s = getSettings(); return typeof s.rfqTo === 'string' && s.rfqTo.trim() ? s.rfqTo : RFQ_TO_ENV; };
// quotes: how long a quote stays good, the terms printed on the quote PDF, and customer price tiers (% off the trade price)
const quoteDays = () => { const d = getSettings().quoteDays; return Number.isInteger(d) && d >= 0 && d <= 365 ? d : 30; }; // 0 = quotes don't expire
// ---------- quote numbers ----------
// A new quote gets the number after the last one given: Q-2041 -> Q-2042, 26-0117 -> 26-0118, starting at Q-1001. Typing another number (say Q-5000)
// carries on from there. A number is what comes before the digits at its end, and those digits; one with a revision after it (Q-2041-R2) isn't counted from
const splitQno = v => { const x = /^(\S{0,16}?)(\d{1,12})$/.exec(String(v || '').trim()); return x && !(/\d/.test(x[1]) && x[2].length < 3) ? { pre: x[1], n: Number(x[2]), len: x[2].length } : null; };
const quoteNos = r => [...(r.quoteLog || []).map(q => ({ no: q.no, at: q.at })), ...(r.quote ? [{ no: r.quote.no, at: r.quote.at }] : [])].filter(x => x.no);
function nextQuoteNo() {
  const all = allRfqs().flatMap(quoteNos).map(x => ({ ...splitQno(x.no), at: String(x.at || '') })).filter(x => x.len), kept = splitQno(getSettings().lastQuoteNo); // kept: so a deleted RFQ's number isn't given again
  const last = kept || all.sort((a, b) => b.at.localeCompare(a.at))[0]; if (!last) return 'Q-1001';
  const n = Math.max(last.n, ...all.filter(x => x.pre.toLowerCase() === last.pre.toLowerCase()).map(x => x.n)) + 1; return last.pre + String(n).padStart(last.len, '0');
}
function keepQuoteNo(no) { const x = splitQno(no), s = getSettings(), o = splitQno(s.lastQuoteNo); if (!x || (o && o.pre.toLowerCase() === x.pre.toLowerCase() && o.n >= x.n)) return; s.lastQuoteNo = no; writeJSON(F.settings, s); }
const quoteTerms = () => String(getSettings().quoteTerms || '');
const priceLevels = () => { const l = getSettings().priceLevels; return Array.isArray(l) ? l.filter(x => x && x.id && x.name && typeof x.pct === 'number') : []; };
// quantity breaks and customer special pricing (lib/sell.js)
const qtyBreaks = () => { const q = getSettings().qtyBreaks; return q && Array.isArray(q.at) && Array.isArray(q.all) && q.by ? q : { at: [], all: [], by: {} }; };
const getSpecials = () => { const l = readJSON(F.specials, []); return Array.isArray(l) ? l.filter(x => x && x.id && typeof x.co === 'string') : []; };
const saveSpecials = l => writeJSON(F.specials, l);
const specialsFor = co => { const k = custKey(co), t = dayStr(new Date()); return k ? getSpecials().filter(x => custKey(x.co) === k && (!x.until || x.until >= t)) : []; };
function moveSpecials(from, to) { // a customer was renamed or merged into another ('' = deleted): the other one's own special prices win
  const l = getSpecials(), k = custKey(from), tk = custKey(to); if (!l.some(x => custKey(x.co) === k)) return; const sig = x => x.k + '|' + x.cfg, have = new Set(tk && tk !== k ? l.filter(x => custKey(x.co) === tk).map(sig) : []);
  saveSpecials(l.flatMap(x => custKey(x.co) !== k ? [x] : tk && !have.has(sig(x)) ? [{ ...x, co: to }] : []));
}
const addDays = (n, d = new Date()) => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toLocaleDateString('en-CA'); };
const followUpDays = () => { const d = getSettings().followUpDays; return Number.isInteger(d) && d >= 0 && d <= 90 ? d : 7; }; // 0 = off
// pump types offered on oil burners' RFQs and price tables (Settings)
// pump types and controls from before the cost adder catalog (only read to bring old price files over)
const oldPumps = () => { const l = getSettings().pumpTypes; return Array.isArray(l) && l.length ? l : Pricing.PUMPS; };
const oldControls = () => { const l = getSettings().controls; return (Array.isArray(l) ? l : []).filter(c => c && c.name).map(c => ({ name: String(c.name), fuel: c.fuel === 'oil' || c.fuel === 'gas' ? c.fuel : '' })); };
const stepDownWarn = () => getSettings().stepDownWarn !== false; // default on
const LOST_REASONS = ['Price', 'Lead time', 'Went with a competitor', 'Job cancelled / on hold', 'Technical fit', 'No response', 'Other'];

const F = {
  burners: path.join(DATA, 'burners.json'),
  users: path.join(DATA, 'users.json'),
  secret: path.join(DATA, '.secret'),
  history: path.join(DATA, 'history'),
  photos: path.join(DATA, 'photos'),
  rfqs: path.join(DATA, 'rfqs'),
  settings: path.join(DATA, 'settings.json'),
  customers: path.join(DATA, 'customers.json'),
  xref: path.join(DATA, 'xref.json'),
  ranges: path.join(DATA, 'ranges.json'),
  gastrains: path.join(DATA, 'gastrains.json'),
  pricing: path.join(DATA, 'pricing.json'),
  acats: path.join(DATA, 'adder-categories.json'),
  gtprices: path.join(DATA, 'gastrain-prices.json'),
  costs: path.join(DATA, 'cost-import.json'), // which item numbers the last cost file had
  xmiss: path.join(DATA, 'xref-misses.json'),
  xsug: path.join(DATA, 'xref-suggest-dismissed.json'),
  quotes: path.join(DATA, 'quotes'),
  vapid: path.join(DATA, '.vapid.json'),
  push: path.join(DATA, 'push.json'),
  specs: path.join(DATA, 'specs'),
  smiss: path.join(DATA, 'specs-misses.json'),
  qtpl: path.join(DATA, 'quote-templates.json'),
  custHidden: path.join(DATA, 'customers-hidden.json'),
  lab: path.join(DATA, 'lab'), // application lab requests, one file each; what's attached to them is in lab/files
  specials: path.join(DATA, 'customer-prices.json'), // customer special pricing, see lib/sell.js
  activity: path.join(DATA, 'activity.jsonl'),
  parts: path.join(DATA, 'parts.json'), // the lab's burner parts library, see lib/parts.js
  partImgs: path.join(DATA, 'part-images'),
  partHist: path.join(DATA, 'parts-history.jsonl'), // every change to the parts library, so it can be undone
  labRules: path.join(DATA, 'lab-rules.json'), // what each column of the test log takes (admins), see lib/labtests.js
  labJobs: path.join(DATA, 'lab-jobs.json'), // schedule, test plans and appliances, see lib/labjobs.js
  labTests: path.join(DATA, 'lab-tests.json'), // the lab's test log, see lib/labtests.js
};

// ---------- storage ----------
fs.mkdirSync(F.history, { recursive: true });
const PHIST = path.join(DATA, 'pricing-history'); fs.mkdirSync(PHIST, { recursive: true }); // price-list snapshots for History / Undo
fs.mkdirSync(F.quotes, { recursive: true });
fs.mkdirSync(path.join(F.lab, 'files'), { recursive: true });
fs.mkdirSync(F.photos, { recursive: true });
fs.mkdirSync(F.partImgs, { recursive: true });
fs.mkdirSync(F.rfqs, { recursive: true });
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v, pretty) => {
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, pretty ? '[\n' + v.map(o => '  ' + JSON.stringify(o)).join(',\n') + '\n]\n' : JSON.stringify(v, null, 2));
  fs.renameSync(tmp, f);
  if (path.dirname(f) === F.rfqs && typeof RFQ_CACHE !== 'undefined') RFQ_CACHE.delete(path.basename(f)); // never serve an older copy
};
if (!fs.existsSync(F.burners)) fs.copyFileSync(path.join(HTML, 'burners.json'), F.burners);
if (!fs.existsSync(F.secret)) fs.writeFileSync(F.secret, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const SECRET = fs.readFileSync(F.secret, 'utf8').trim();
// ---------- phone notifications (web push) ----------
const VAPID = Push.loadKeys(F.vapid);
const pushContact = () => process.env.PUSH_CONTACT || (Mail.isEmail(Mail.config().from) ? 'mailto:' + Mail.config().from : 'mailto:burner-matrix@example.com');
const getSubs = () => { const l = readJSON(F.push, []); return Array.isArray(l) ? l.filter(s => s && s.user && s.endpoint && s.keys) : []; };
// tell these users on every device they turned notifications on; never blocks the request that caused it
function notify(names, data) {
  const want = new Set(names.filter(Boolean)), subs = getSubs().filter(s => want.has(s.user));
  if (!subs.length) return;
  Promise.all(subs.map(s => Push.send(VAPID, pushContact(), s, data).then(r => { if (!r.ok) console.warn(`Push to ${s.user} failed: HTTP ${r.status}`); return r.gone ? s.endpoint : null; },
    e => { console.warn(`Push to ${s.user} failed: ${e.message}`); return null; })))
    .then(gone => { const g = new Set(gone.filter(Boolean)); if (g.size) writeJSON(F.push, getSubs().filter(s => !g.has(s.endpoint))); });
}
const SPECS = Specs.store(F.specs); // appliance spec guides, any number per burner brand
// latest Beckett / Wayne burner manuals, downloaded from their websites (admins only)
const MANUALS = Manuals.create({ dir: path.join(DATA, 'manuals'), index: path.join(DATA, 'manuals.json'),
  beckettBase: process.env.MANUALS_BECKETT_BASE || undefined, wayneUrl: process.env.MANUALS_WAYNE_URL || undefined, log: m => console.warn('Manuals:', m),
  findPdf: urls => chromeFindPdf(urls) }); // Beckett's HubSpot buttons may only redirect a real browser
async function checkManuals(who) {
  const r = await MANUALS.check(who);
  if (r && !r.busy) {
    const msg = `Checked burner manuals: ${r.added} new, ${r.updated} updated${r.removed ? `, ${r.removed} no longer listed` : ''}${r.errors.length ? `, ${r.errors.length} problem${r.errors.length > 1 ? 's' : ''}` : ''}`;
    logAct(who, msg); console.log(msg); if (r.errors.length) console.warn('Manuals:', r.errors.join('; '));
  }
  return r;
}
// ---------- activity log: who changed what (one JSON line per change; trimmed to the newest 5,000) ----------
function logAct(who, text, hist) { // hist: the burner-history snapshot this change made, so History can offer Undo on it
  try {
    fs.appendFileSync(F.activity, JSON.stringify({ at: new Date().toISOString(), by: who, t: String(text).slice(0, 300), ...(hist ? { h: hist } : {}) }) + '\n');
    if (fs.statSync(F.activity).size > 1.5e6) { const l = fs.readFileSync(F.activity, 'utf8').trim().split('\n').slice(-5000); fs.writeFileSync(F.activity + '.tmp', l.join('\n') + '\n'); fs.renameSync(F.activity + '.tmp', F.activity); }
  } catch (e) { console.warn('Activity log:', e.message); }
}
const readAct = () => { try { return fs.readFileSync(F.activity, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const getTpl = () => { const l = readJSON(F.qtpl, []); return Array.isArray(l) ? l : []; };
const getSMiss = () => { const m = readJSON(F.smiss, {}); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; };
const quoters = () => users.filter(u => u.role === 'quoter').map(u => u.name);

// ---------- users ----------
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const checkPw = (pw, stored) => {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
let users = readJSON(F.users, []);
const saveUsers = () => writeJSON(F.users, users);
if (!users.length) {
  const u = (process.env.ADMIN_USER || '').trim().toLowerCase();
  const p = process.env.ADMIN_PASSWORD || '';
  if (u && p.length >= 8) {
    users.push({ name: u, role: 'admin', hash: hashPw(p), created: new Date().toISOString() });
    saveUsers();
    console.log(`Created admin user "${u}".`);
  } else {
    console.warn('No users yet. Set ADMIN_USER and ADMIN_PASSWORD (8+ characters) and restart to create the first admin.');
  }
}
const validName = n => /^[a-z0-9._-]{2,32}$/.test(n) || (n.length <= 100 && Mail.isEmail(n));

// ---------- sessions (signed cookie) ----------
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const isLabSite = req => /^lab\./i.test(String(req.headers.host || ''));
// Lab Personnel sign in to the parts library on lab.… with just a username. That sign-in (s: 'parts') opens the parts library and nothing else
const PARTS_ONLY = (req, p) => /^\/api\/parts(\/|$)/.test(p) || p === '/api/me' || (p === '/api/burners' && req.method === 'GET') || p === '/parts' || (p === '/' && isLabSite(req));
const makeToken = (name, ver, ms = SESSION_HOURS * 3600e3, scope) => {
  const body = Buffer.from(JSON.stringify({ n: name, v: ver, e: Date.now() + ms, ...(scope ? { s: scope } : {}) })).toString('base64url');
  return body + '.' + sign(body);
};
const readSession = req => {
  const m = /(?:^|;\s*)bm_s=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  if (!body || !sig) return null;
  const good = sign(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { return null; }
  if (!p || p.e < Date.now()) return null;
  const u = users.find(x => x.name === p.n);
  if (!u || (u.ver || 0) !== p.v) return null; // password change / removal logs out
  if (p.s) { if (p.s !== 'parts' || u.role !== 'lab' || !PARTS_ONLY(req, new URL(req.url, 'http://x').pathname)) return null; req.partsOnly = true; }
  return u;
};
const cookie = (val, maxAge) =>
  `bm_s=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;

// ---------- login rate limit ----------
const attempts = new Map();
const clientIp = req => (TRUST_PROXY && (req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
// wrong passwords: 8 for one username from one address locks that username there for 15 minutes; 40 from one address (any
// usernames) locks the address. Per username so one person's typos don't lock out a whole office behind one address or proxy.
const over = (k, max) => { const a = attempts.get(k); return !!a && Date.now() - a.t <= 15 * 60e3 && a.n >= max; };
const limited = (ip, name) => over('u|' + ip + '|' + name, 8) || over('ip|' + ip, 40);
const bump = k => { const a = attempts.get(k), now = Date.now(); if (!a || now - a.t > 15 * 60e3) attempts.set(k, { n: 1, t: now }); else a.n++; };
const failed = (ip, name) => { bump('u|' + ip + '|' + name); bump('ip|' + ip); if (attempts.size > 5000) for (const [k, a] of attempts) if (Date.now() - a.t > 15 * 60e3) attempts.delete(k); };

// ---------- helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
// text gets gzipped when the browser accepts it (pages, JSON, scripts shrink to about a quarter)
const ZTYPE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg)/;
const wantsGzip = res => { const r = res.req; return !!(r && /\bgzip\b/.test(String(r.headers['accept-encoding'] || ''))); };
const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
  let buf = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const h = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
  if (code === 200 && ZTYPE.test(type) && Buffer.byteLength(buf) >= 1024 && wantsGzip(res)) {
    buf = h.gz || zlib.gzipSync(buf, { level: 6 }); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  delete h.gz;
  res.writeHead(code, h);
  res.end(buf);
};
// HTML pages get versioned script/style links so browsers never use a stale copy after an update.
const VERSIONED = ['schema.js', 'labform.js', 'favicon.svg'];
const ver = f => { try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(HTML, f))).digest('hex').slice(0, 10); } catch { return '0'; } };
const VER = Object.fromEntries(VERSIONED.map(f => [f, ver(f)]));
// app version = hash of the page files; a new version makes installed apps refresh their offline copy
const APP_VER = crypto.createHash('sha1').update(['index.html', 'login.html', 'schema.js', 'labform.js', 'sw.js', 'manifest.webmanifest']
  .map(f => { try { return fs.readFileSync(path.join(HTML, f)); } catch { return ''; } }).join('|')).digest('hex').slice(0, 12);
const SW_JS = (() => { try { return fs.readFileSync(path.join(HTML, 'sw.js'), 'utf8').replace('__VERSION__', APP_VER); } catch { return ''; } })();
// pages are built once (versioned links, gzipped copy, ETag) and rebuilt only when the file changes
const PAGES = new Map();
const sendPage = (res, file) => fs.stat(file, (err, st) => {
  if (err) return send(res, 404, 'Not found', 'text/plain');
  let pg = PAGES.get(file);
  if (!pg || pg.m !== st.mtimeMs) {
    let html = fs.readFileSync(file, 'utf8');
    for (const f of VERSIONED) html = html.split(`="${f}"`).join(`="${f}?v=${VER[f]}"`);
    const tag = '"' + crypto.createHash('sha1').update(html).digest('hex').slice(0, 16) + '"';
    pg = { m: st.mtimeMs, html, gz: zlib.gzipSync(html, { level: 9 }), tag }; PAGES.set(file, pg);
  }
  const h = { ETag: pg.tag, 'Cache-Control': 'private, no-cache', Vary: 'Accept-Encoding' };
  if (res.req && res.req.headers['if-none-match'] === pg.tag) { res.writeHead(304, h); return res.end(); }
  send(res, 200, pg.html, 'text/html; charset=utf-8', { ...h, gz: pg.gz });
});
// static files: ETag so a repeat visit gets a tiny "not modified" instead of the file; text is gzipped on the way out
const sendFile = (res, file, cache) => {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found', 'text/plain');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', tag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const h = { 'Content-Type': type, 'Cache-Control': cache || 'no-cache', 'X-Content-Type-Options': 'nosniff', ETag: tag };
    if (res.req && res.req.headers['if-none-match'] === tag) { res.writeHead(304, h); return res.end(); }
    if (ZTYPE.test(type) && st.size >= 1024 && wantsGzip(res)) {
      res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      return res.req && res.req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size });
    if (res.req && res.req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
};
const readBody = (req, limit = 8 * 1024 * 1024) => new Promise((ok, bad) => {
  let n = 0; const chunks = [];
  req.on('data', c => { n += c.length; if (n > limit) { bad(Object.assign(new Error('Too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { const v = n ? JSON.parse(Buffer.concat(chunks).toString()) : {}; ok(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { bad(Object.assign(new Error('Bad JSON'), { code: 400 })); } });
  req.on('error', bad);
});
const ROLES = ['rep', 'lab', 'quoter', 'editor', 'admin'];
const canEditData = u => u.role === 'editor' || u.role === 'admin'; // burners, cross-reference, history
const canPrice = u => ['editor', 'quoter', 'admin'].includes(u.role); // see the Price panel on an RFQ (trade prices only, worked out on the server). Never reps
const canQuote = u => u.role === 'quoter' || u.role === 'admin';     // attach quotes to RFQs
const normRole = r => ROLES.includes(r) ? r : 'rep';
const clip = v => String(v ?? '').trim().slice(0, 100);
const contact = (u, b) => { for (const k of ['full', 'phone', 'email']) if (b[k] !== undefined) u[k] = clip(b[k]); };
const pub = u => ({ name: u.name, role: u.role, full: u.full || '', phone: u.phone || '', email: u.email || '', created: u.created });
const keyOf = b => (b.brand + '|' + b.name).toLowerCase();

// ---------- burners + history ----------
const getBurners = () => readJSON(F.burners, []);
const HMETA = new Map(); // history file -> {id, at, by, action}
let LAST_HIST = null; // id of the burner-history snapshot the last saveBurners made (read right after, in the same tick)
// gas-only fields go when a burner turns oil (editor, bulk edit, import), and a standard gas train must be one of its trains
const gasOnly = b => { if (!b || typeof b !== 'object') return b; if (b.fuel !== 'gas') { delete b.gasTrain; delete b.gasTrains; delete b.gasTrainStd; }
  if (b.gasTrainStd && !(Array.isArray(b.gasTrains) && b.gasTrains.includes(b.gasTrainStd))) delete b.gasTrainStd; return b; };
const saveBurners = (list, who, action) => {
  for (const b of list) if (b && typeof b === 'object') { delete b.parts; delete b.service; } // dropped fields: older files, undos and imports may still carry them
  for (const b of list) { gasOnly(b); Schema.dropLists(b); Schema.splitVolt(b); }
  const errs = Schema.checkAll(list);
  if (errs.length) return errs;
  const stamp = new Date().toISOString();
  const prev = fs.readFileSync(F.burners);
  LAST_HIST = stamp.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(F.history, LAST_HIST + '.json'),
    JSON.stringify({ at: stamp, by: who, action, burners: JSON.parse(prev) }));
  writeJSON(F.burners, list, true);
  const hs = fs.readdirSync(F.history).filter(f => f.endsWith('.json')).sort();
  hs.slice(0, Math.max(0, hs.length - HISTORY_KEEP)).forEach(f => fs.unlinkSync(path.join(F.history, f)));
  return null;
};

// ---------- photos: keep a local copy of any web-hosted burner photo ----------
const IMG_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const sniff = buf => buf[0] === 0xff && buf[1] === 0xd8 ? '.jpg' : buf.slice(1, 4).toString() === 'PNG' ? '.png'
  : buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' ? '.webp' : null;
async function fetchImage(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
      Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8', Referer: new URL(url).origin + '/' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 6 * 1024 * 1024) throw new Error('too large');
    const ext = sniff(buf) || IMG_TYPES[(r.headers.get('content-type') || '').split(';')[0]];
    if (!ext || !sniff(buf)) throw new Error('not an image');
    return { buf, ext };
  } finally { clearTimeout(t); }
}
let localizing = null;
function localizePhotos(who = 'server') {
  if (localizing) return localizing;
  localizing = (async () => {
    const list = getBurners(), done = new Map(), failed = [];
    let stored = 0;
    for (const b of list) {
      if (!/^https?:\/\//i.test(b.image || '')) continue;
      const url = b.image;
      if (!done.has(url)) {
        try {
          const { buf, ext } = await fetchImage(url);
          const base = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'photo').replace(/\.[a-z0-9]+$/i, '')
            .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'photo';
          const brand = String(b.brand).toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const file = `${brand}-${base}-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 6)}${ext}`;
          fs.writeFileSync(path.join(F.photos, file), buf);
          done.set(url, 'photos/' + file);
        } catch (e) { done.set(url, null); console.warn(`Photo for ${b.brand} ${b.name} not stored (${e.message}): ${url}`); }
      }
      if (done.get(url)) { b.image = done.get(url); stored++; } else failed.push(`${b.brand} ${b.name}`);
    }
    if (stored) {
      const cur = getBurners(); // apply to the current list in case it changed while downloading
      for (const c of cur) { const n = list.find(x => keyOf(x) === keyOf(c)); if (n && c.image && done.get(c.image)) c.image = done.get(c.image); }
      const errs = saveBurners(cur, who, `Stored ${stored} web photo${stored === 1 ? '' : 's'} on the server`);
      if (errs) { console.warn('Photos downloaded but the burner list could not be saved:', errs.join('; ')); return { stored: 0, failed: list.map(b => `${b.brand} ${b.name}`) }; }
      console.log(`Stored ${stored} web photos locally.`);
    }
    return { stored, failed };
  })().finally(() => { localizing = null; });
  return localizing;
}

// ---------- nightly backup (1:00 a.m. server time) ----------
const BACKUP_DIR = path.join(DATA, 'backups'), BACKUP_KEEP = 14;
const listBackups = () => { try { return fs.readdirSync(BACKUP_DIR).filter(n => /^\d{4}-\d{2}-\d{2}_\d{4}$/.test(n)).sort().reverse(); } catch { return []; } };
function runBackup(why) {
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const name = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
  const dest = path.join(BACKUP_DIR, name), tmp = dest + '.partial';
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const e of fs.readdirSync(DATA)) { // everything except the backups folder itself (and half-written .tmp files)
    if (e === 'backups' || e.endsWith('.tmp')) continue;
    if (e === 'photos' || e === 'quotes' || e === 'manuals' || e === 'part-images') { // these files are never changed in place, so hard-link them instead of copying 14 times
      fs.mkdirSync(path.join(tmp, e), { recursive: true });
      for (const f of fs.readdirSync(path.join(DATA, e))) {
        const src = path.join(DATA, e, f), dst = path.join(tmp, e, f);
        if (f.endsWith('.tmp') || !fs.statSync(src).isFile()) continue;
        try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
      }
      continue;
    }
    fs.cpSync(path.join(DATA, e), path.join(tmp, e), { recursive: true, filter: src => !src.endsWith('.tmp') });
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  for (const old of listBackups().slice(BACKUP_KEEP)) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
  const s = getSettings(); s.lastBackup = { at: d.toISOString(), name, why }; writeJSON(F.settings, s);
  console.log(`Backup saved: backups/${name} (${why})`);
  return s.lastBackup;
}
function scheduleBackup() {
  const now = new Date(), next = new Date(now); next.setHours(1, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  console.log(`Next backup: ${next.toString()}`);
  setTimeout(() => { try { runBackup('nightly'); } catch (e) { console.error('Nightly backup failed:', e.message); } scheduleBackup(); }, next - now);
}

// ---------- RFQs ----------
const rfqFile = id => path.join(F.rfqs, id + '.json');
// After any await (reading an upload, building a PDF, sending mail) re-read the RFQ before changing it, so a change
// someone else saved in the meantime (a comment, a status, a quote) isn't overwritten by our older copy.
const reloadRfq = r => { const cur = readJSON(rfqFile(r.id), null); if (!cur) throw Object.assign(new Error('RFQ not found'), { code: 404 });
  for (const k of Object.keys(r)) delete r[k]; return Object.assign(r, cur); };
const getRfq = id => /^[a-f0-9]{12}$/.test(id) ? readJSON(rfqFile(id), null) : null;
// Parsed RFQs are kept in memory and only re-read when a file's size or time changes (or it's new), so lists,
// Jobs and Customers stay fast with thousands of RFQs even on slow array disks. Treat the results as read-only:
// anything that changes an RFQ reads its own fresh copy with getRfq().
var RFQ_CACHE = new Map(); // file name -> { m: mtimeMs, s: size, i: inode, r: record }
const allRfqs = () => {
  const names = fs.readdirSync(F.rfqs).filter(f => f.endsWith('.json')), live = new Set(names), out = [];
  for (const f of names) {
    let st; try { st = fs.statSync(path.join(F.rfqs, f)); } catch { continue; }
    let c = RFQ_CACHE.get(f);
    if (!c || c.m !== st.mtimeMs || c.s !== st.size || c.i !== st.ino) { c = { m: st.mtimeMs, s: st.size, i: st.ino, r: readJSON(path.join(F.rfqs, f), null) }; RFQ_CACHE.set(f, c); }
    if (c.r && c.r.burner && c.r.fields) out.push(c.r);
  }
  for (const f of RFQ_CACHE.keys()) if (!live.has(f)) RFQ_CACHE.delete(f);
  return out;
};
// cross-reference: another maker's (or an old) burner model -> the Beckett/Wayne burner(s) to replace it with
// firing-rate ranges (e.g. "Gas up to 200 MBH"), in display order; each lists its burners with an optional good / better / best / custom rating
const TIERS = ['good', 'better', 'best', 'custom'];
const getRanges = () => {
  const l = readJSON(F.ranges, []); if (!Array.isArray(l)) return [];
  // ranges saved before ids were fixed have none: give them one (and save) instead of hiding them
  let fix = false; for (const r of l) if (r && r.name && Array.isArray(r.burners) && !(typeof r.id === 'string' && r.id)) { r.id = crypto.randomBytes(6).toString('hex'); fix = true; }
  if (fix) writeJSON(F.ranges, l, true);
  // AC or DC: ranges saved before this was asked are DC when every burner in them runs on DC only, otherwise AC
  return l.filter(r => r && r.id && r.name && Array.isArray(r.burners)).map(r => r.power === 'ac' || r.power === 'dc' ? r : { ...r, power: guessPower(r.burners) });
};
const guessPower = members => { const bs = new Map(getBurners().map(b => [`${b.brand}|${b.name}`.toLowerCase(), b]));
  return members.length && members.every(x => { const b = bs.get(x.k); return b && Array.isArray(b.power) && b.power.length && b.power.every(p => /VDC$/.test(p)); }) ? 'dc' : 'ac'; };
// gas trains (e.g. HGT04): the list of part numbers, in display order, each with an optional note. Which burners take which train is
// kept on the burner itself (gasTrains: [codes]) so it follows renames, undo and history like any other burner field.
const GT_SEED = ["HGT04", "SGT01", "HGT67L", "HGT67H", "HGT69", "ASGT01", "HGT73", "HGT13", "SGT02", "HGT17", "HGT20L", "HGT20H", "HGT22", "HGT24", "HGT26", "HGT30", "SGT03", "HGT34", "HGT37L", "HGT37H", "HGT38", "ASGT02", "HGT40", "HGT42", "HGT46", "SGT04", "HGT50", "HGT54", "ASGT03", "HGT56", "HGT58", "HGT60", "SGT05", "HGT61", "HGT63", "ASGT04", "HGT64", "HGTSP03", "HGT76L", "HGT77", "HGT79", "HGT80", "HGT81"];
const GT_RE = /^[A-Z0-9][A-Z0-9-]{0,23}$/;
// each train's specs: the firing rates it works at (min / max, MBH; either can be blank), high gas pressure limit (psi), pipe size (in), valve voltage(s), the firing modes and approvals it suits
const GT_PIPE = ['1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3', '4'], GT_VOLTS = ['24 VAC', '120 VAC', '208-240 VAC', '12 VDC', '24 VDC'], GT_APPR = ['UL Listed', 'UL Recognized', 'CSA', 'Mass Code Approved', 'CSD-1', 'FM'];
const gtPick = (v, all) => Array.isArray(v) ? all.filter(x => v.includes(x)) : [];
const gtSort = l => l.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })); // A–Z, numbers in number order (HGT04 before HGT13)
const getGasTrains = () => { const l = readJSON(F.gastrains, null); return gtSort(Array.isArray(l) ? l.filter(t => t && GT_RE.test(t.code)) : GT_SEED.map(code => ({ code, note: '' }))); };
function cleanGasTrains(list) {
  if (!Array.isArray(list) || list.length > 500) return { error: 'Send the list of gas trains' };
  const out = [], seen = new Set(), ren = new Map();
  for (const t of list) {
    const code = String(t && t.code || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!code) return { error: 'Every gas train needs a part number' };
    if (!GT_RE.test(code)) return { error: `${code.slice(0, 30)}: use letters, numbers and dashes only (up to 24)` };
    if (seen.has(code)) return { error: `${code} is listed twice` }; seen.add(code);
    const note = String(typeof t.note === 'string' ? t.note : '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
    const from = typeof t.from === 'string' ? t.from.toUpperCase() : ''; if (from && from !== code) ren.set(from, code);
    const o = { code, note }, psi = t.psi === '' || t.psi == null ? null : Number(t.psi);
    if (psi != null) { if (!(psi > 0 && psi <= 1000)) return { error: `${code}: high gas pressure limit must be a number of psi above 0` }; o.psi = Math.round(psi * 1000) / 1000; }
    for (const [f, w] of [['min', 'lowest'], ['max', 'highest']]) { const s = String(t[f] ?? '').replace(/[,\s]/g, ''); if (!s) continue; const n = Number(s); if (!(n >= 0 && n <= 1e6) || (f === 'max' && !n)) return { error: `${code}: the ${w} MBH must be a number${f === 'max' ? ' above 0' : ''}` }; o[f] = Math.round(n * 100) / 100; }
    if (o.min != null && o.max != null && o.min > o.max) return { error: `${code}: the min MBH (${o.min}) is above the max (${o.max})` };
    if (t.pipe) { const pp = String(t.pipe).replace(/["″]/g, '').trim(); if (!GT_PIPE.includes(pp)) return { error: `${code}: pick a pipe size from the list` }; o.pipe = pp; }
    for (const [f, all] of [['volts', GT_VOLTS], ['modes', Schema.MODES], ['approvals', GT_APPR]]) { const v = gtPick(t[f], all); if (v.length) o[f] = v; }
    out.push(o);
  }
  return { list: gtSort(out), ren };
}
function cleanRanges(list) {
  if (!Array.isArray(list) || list.length > 100) return { error: 'Send the list of ranges' };
  const out = [], seen = new Set();
  for (const r of list) {
    const name = String(r && r.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
    if (!name) return { error: 'Every range needs a name' };
    if (!['oil', 'gas'].includes(r.fuel)) return { error: `${name}: pick oil or gas` };
    const min = r.min === '' || r.min == null ? 0 : Number(r.min), max = r.max === '' || r.max == null ? null : Number(r.max);
    if (!(min >= 0)) return { error: `${name}: “From” must be a number, 0 or more` };
    if (max != null && !(max > min)) return { error: `${name}: “To” must be a number above “From” (or blank for no top)` };
    const id = typeof r.id === 'string' && /^[a-z0-9]{6,16}$/.test(r.id) && !seen.has(r.id) ? r.id : crypto.randomBytes(6).toString('hex'); seen.add(id); // (.test(undefined) is true: "undefined")
    const bs = [], bk = new Set();
    for (const b of Array.isArray(r.burners) ? r.burners.slice(0, 200) : []) {
      const k = String(b && b.k || '').toLowerCase().slice(0, 120); if (!k || bk.has(k)) continue; bk.add(k);
      const why = String(b.why || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
      bs.push({ k, tier: TIERS.includes(b.tier) ? b.tier : '', ...(why ? { why } : {}) });
    }
    out.push({ id, name, fuel: r.fuel, power: r.power === 'dc' || r.power === 'ac' ? r.power : guessPower(bs), min, max, burners: bs });
  }
  return { list: out };
}
// burner pricing (admin only): { "<brand>|<name>": [configuration, ...] }, see lib/pricing.js
// pricing.json: see lib/catalog.js. "next" is a price list prepared ahead of time; it replaces "now" on its start date.
const dayStr = d => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in the server's time zone
const priceCtx = () => ({ burners: getBurners(), trains: getGasTrains(), pumps: oldPumps(), controls: oldControls(), cats: readJSON(F.acats, []), gtmem: readJSON(F.gtprices, {}) });
let CAT = null; // the catalog as last read or saved: the choices reps get on an RFQ come from it
const mat = pf => { const burners = getBurners(); CAT = pf; Catalog.materialize(pf, burners, getGasTrains());
  for (const all of [pf.now, pf.next && pf.next.prices]) if (all) for (const b of burners) { const e = all[keyOf(b)]; if (e && e.configs.length) try { Pricing.syncNames(b, e); } catch (err) { console.error(`Part numbers for ${b.brand} ${b.name}:`, err.message); } } // part numbers follow the voltage
  return pf; };
Pricing.usePicks((b, kind) => { if (!CAT) readPF(); return Catalog.picks(CAT, b, kind); });
const rfqPicks = () => { if (!CAT) readPF(); return Catalog.forRFQ(CAT); };
let LAST_PHIST = null; // the snapshot the last savePF made, for the activity entry
const savePF = (pf, who, action) => { mat(pf); // every price change keeps a copy of the file as it was before, so History can undo it
  const stamp = new Date().toISOString(), id = 'p-' + stamp.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(PHIST, id + '.json'), JSON.stringify({ at: stamp, by: who, action, pricing: readJSON(F.pricing, {}) }));
  LAST_PHIST = id; writeJSON(F.pricing, Catalog.strip(pf));
  const hs = fs.readdirSync(PHIST).filter(f => f.endsWith('.json')).sort(); hs.slice(0, Math.max(0, hs.length - HISTORY_KEEP)).forEach(f => fs.unlinkSync(path.join(PHIST, f)));
  return pf;
};
const readPF = () => { // switches to the next price list once its start date has come
  const pf = Catalog.load(readJSON(F.pricing, {}), priceCtx());
  if (pf.next && pf.next.effective <= dayStr(new Date())) {
    const t = `Price list starting ${pf.next.effective} took effect${pf.next.note ? ' (' + pf.next.note + ')' : ''}`;
    Catalog.useNext(pf); savePF(pf, 'system', t); logAct('system', t, LAST_PHIST); return pf;
  }
  return mat(pf);
};
const getPricing = () => readPF().now;
const listOf = (pf, which) => which === 'next' ? (pf.next ? pf.next.prices : null) : pf.now;
const listName = (pf, which) => which === 'next' && pf.next ? `next price list (from ${pf.next.effective})` : 'prices';
const getXref = () => { const l = readJSON(F.xref, []); return Array.isArray(l) ? l.filter(x => x && x.id && x.brand && x.model && Array.isArray(x.to)) : []; };
const cleanXref = b => {
  const str = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const brand = str(b.brand, 60), model = str(b.model, 80), note = str(b.note, 400);
  if (!brand) return { error: 'Enter the brand of the burner being replaced.' };
  if (!model) return { error: 'Enter the model being replaced.' };
  const keys = new Set(getBurners().map(keyOf));
  const to = [...new Set((Array.isArray(b.to) ? b.to : []).map(k => String(k).toLowerCase()))].slice(0, 6);
  const none = b.none === true; // "we don't currently make anything that replaces this"
  if (none) return { brand, model, note, to: [], none: true };
  if (!to.length) return { error: 'Pick at least one replacement burner, or tick “Nothing we sell replaces it”.' };
  if (to.some(k => !keys.has(k))) return { error: 'One of the replacement burners isn’t in the burner list any more.' };
  return { brand, model, note, to, none: false };
};
// searches reps made in "Replacing a burner?" that found nothing, so editors know what to add next
const xnorm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const xrefMatches = (q, list) => { const toks = String(q).toLowerCase().split(/\s+/).map(xnorm).filter(Boolean), all = xnorm(q);
  return toks.length > 0 && list.some(x => { const hay = xnorm(x.brand + ' ' + x.model); return toks.every(t => hay.includes(t)) || hay.includes(all); }); };
const getMisses = () => { const m = readJSON(F.xmiss, {}); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; };
const xrefKey = x => (x.brand + '|' + x.model).toLowerCase().replace(/[\s-]+/g, '');

// saved customers (Customers → Add customer); RFQs add to these automatically
const getCustomers = () => { const l = readJSON(F.customers, []); return Array.isArray(l) ? l.filter(c => c && typeof c.company === 'string' && Array.isArray(c.contacts)) : []; };
const saveCustomers = l => writeJSON(F.customers, l, true);
// customers deleted while they still had RFQs: hidden from the list and suggestions until a newer RFQ (or a re-add) uses the name
const getCustHidden = () => { const h = readJSON(F.custHidden, {}); return h && typeof h === 'object' && !Array.isArray(h) ? h : {}; };
const cleanCustomer = b => {
  const str = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const company = str(b.company, 120).replace(/\s+/g, ' ');
  if (!company) return { error: 'Enter a company name.' };
  const contacts = (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 20).map(x => ({ name: str(x && x.name, 80), phone: str(x && x.phone, 40), email: str(x && x.email, 120) }))
    .filter(x => x.name || x.phone || x.email);
  if (contacts.some(x => !x.name)) return { error: 'Each contact needs a name.' };
  if (contacts.some(x => x.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.email))) return { error: 'Check the contact email addresses.' };
  const seen = new Set(); for (const x of contacts) { const n = x.name.toLowerCase(); if (seen.has(n)) return { error: `${x.name} is listed twice.` }; seen.add(n); }
  return { company, address: String(b.address == null ? '' : b.address).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 300), contacts, notes: str(b.notes, 1000) };
};
const custKey = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const effSt = r => r.status || ((r.sends || []).length ? 'sent' : 'draft');
// what anyone may see about an RFQ that isn't theirs: no customer details, contacts, values or notes
const limitedRfq = r => ({ id: '', no: r.no, date: r.date, by: r.by, byFull: r.byFull || r.by, burner: `${r.burner.brand} ${r.burner.name}`, fuel: r.burner.fuel,
  status: effSt(r), sentAt: ((r.sends || []).slice(-1)[0] || {}).at || '', limited: true });
// quoters only see RFQs once they're emailed (or already have a status or quote), never someone's draft
const isDraft = r => !(r.sends || []).length && !r.status && !r.quote;
const canSee = (me, r) => !!r && (r.by === me.name || (me.role !== 'rep' && me.role !== 'lab' && !(me.role === 'quoter' && isDraft(r))));
const hiddenDraft = (me, r) => me.role === 'quoter' && r.by !== me.name && isDraft(r);
const quoteInfo = q => q ? { no: q.no || '', value: typeof q.value === 'number' ? q.value : null, qty: q.qty || 1, note: q.note || '', at: q.at, by: q.by, byFull: q.byFull || q.by, file: !!q.file, fname: q.fname || '', made: !!q.made, validUntil: q.validUntil || '', lines: q.lines || null } : null;
// quote turnaround: first time the RFQ was emailed -> first quote the office attached (later replacements don't count)
const turnaround = r => { const s = ((r.sends || [])[0] || {}).at || ''; if (!s) return { firstSent: '', firstQuoted: '', quotedBy: '' };
  const q = (r.quoteLog || []).find(x => !x.removed && x.at >= s) || (r.quote && r.quote.at >= s ? { at: r.quote.at, by: r.quote.by } : null);
  const u = q && users.find(x => x.name === q.by);
  return { firstSent: s, firstQuoted: q ? q.at : '', quotedBy: q ? (u && u.full) || q.by : '' }; };
const unreadFor = (r, me) => me ? (r.comments || []).filter(c => c.by !== me.name && c.at > ((r.seen || {})[me.name] || '')).length : 0;
const rfqSummary = (r, me) => ({ id: r.id, no: r.no, date: r.date, by: r.by, byFull: r.byFull, updated: r.updated,
  burner: `${r.burner.brand} ${r.burner.name}`, fuel: r.burner.fuel,
  company: r.fields['q-co'] || '', contact: r.fields['q-ct'] || '', job: r.fields['q-job'] || '',
  sent: (r.sends || []).slice(-1)[0] || null, status: r.status || '', statusAt: r.statusAt || '',
  value: typeof r.value === 'number' ? r.value : null, lostReason: r.status === 'lost' ? r.lostReason || '' : '', lostNote: r.status === 'lost' ? r.lostNote || '' : '',
  quote: quoteInfo(r.quote), comments: (r.comments || []).length, unread: unreadFor(r, me), ...turnaround(r),
  app: r.fields['q-app'] || '', archived: !!r.archived, claim: r.claim && !r.quote ? { by: r.claim.by, byFull: r.claim.byFull, at: r.claim.at } : null,
  // everything the RFQ search box looks through besides the columns shown
  find: [r.fields['q-app'], r.fields['q-addr'], r.fields['q-em'], r.fields['q-ph'], r.fields['q-po'], r.fields['q-notes'], r.fields['q-opt'], r.fields['q-addo'], extraBoxes(r), r.quote && r.quote.no].filter(Boolean).join(' ').slice(0, 1500),
  // the rep hasn't opened or acted on it since it was quoted (marking it Won or Lost settles it)
  newQuote: !!(me && r.quote && r.by === me.name && r.status !== 'won' && r.status !== 'lost' && r.quote.at > ((r.seen || {})[me.name] || '')),
  ...followUp(r) });
// Emailed or Quoted RFQs with no activity for N days need a follow-up. Activity = last email, status change or "followed up".
function followUp(r) {
  const st = r.status || ((r.sends || []).length ? 'sent' : 'draft'), days = followUpDays();
  if (!(st === 'sent' || st === 'quoted') || r.archived) return { followUp: false, idleDays: 0, followedUpAt: r.followedUpAt || '' }; // archived RFQs never nag
  const t = [((r.sends || []).slice(-1)[0] || {}).at, r.statusAt, r.followedUpAt].filter(Boolean).map(Date.parse).filter(isFinite);
  const idle = t.length ? Math.floor((Date.now() - Math.max(...t)) / 864e5) : 0;
  return { followUp: days > 0 && idle >= days, idleDays: idle, followedUpAt: r.followedUpAt || '' };
}
const cleanFields = f => {
  const out = {};
  for (const [k, v] of Object.entries(f && typeof f === 'object' ? f : {}))
    if (/^q-[a-z0-9-]{1,20}$/.test(k) && Object.keys(out).length < 80) out[k] = String(v ?? '').slice(0, 4000);
  return out;
};
// the burner's own RFQ boxes (Admin → Burners → RFQ form) that were filled in, as "Label: value; ..."
const extraBoxes = r => { const x = r.burner && r.burner.rfqForm && Array.isArray(r.burner.rfqForm.extra) ? r.burner.rfqForm.extra : [];
  return x.map(e => [e.label, String((r.fields || {})[e.id] || '').trim()]).filter(([, v]) => v).map(([l, v]) => `${l}: ${v.replace(/;\s*/g, ', ')}`).join('; '); };
const rfqText = r => {
  const f = r.fields, b = r.burner, L = [];
  L.push(`Burner Request for Quotation ${r.no}`, '');
  if (f['q-co'] || f['q-job']) L.push(`Customer: ${[f['q-co'], f['q-job']].filter(Boolean).join(' – ')}`);
  L.push(`Burner: ${b.brand} ${b.name}`);
  L.push(`Prepared by: ${[f['q-rep'], f['q-repp'], f['q-repe']].filter(Boolean).join(' · ') || r.byFull || r.by}`);
  if (f['q-notes']) L.push('', 'Notes:', f['q-notes']);
  L.push('', 'The full RFQ specification sheet is attached as a PDF.');
  return L.join('\n');
};
// line items saved with a quote (from the admins' price panel); totals are worked out again here
function cleanQuoteLines(l) {
  if (!l || typeof l !== 'object') return null;
  const mon = v => { const n = Number(v); return isFinite(n) && Math.abs(n) < 1e9 ? Math.round(n * 100) / 100 : null; }, txt = (x, n) => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const items = (Array.isArray(l.items) ? l.items : []).slice(0, 40).map(x => ({ kind: x && x.kind === 'adder' ? 'adder' : 'config', name: txt(x && x.name, 160), price: mon(x && x.price) })).filter(x => x.name && x.price !== null);
  if (!items.length) return null;
  const pc = v => Math.min(90, Math.max(0, mon(v) || 0)), pct = pc(l.pct), qpct = pc(l.qpct), o = { items, ...(pct ? { level: txt(l.level, 40) || 'Discount', pct, ...(l.on === 'adders' ? { on: 'adders' } : {}) } : {}), ...(qpct ? { qpct, qmin: Schema.qtyOf(l.qmin) } : {}) }, t = Schema.quoteMath(o);
  return { ...o, subtotal: t.subtotal, ...(pct ? { discount: t.discount } : {}), ...(qpct ? { qdiscount: t.qdiscount } : {}), total: t.total };
}
// the printable quote: header, customer, line items, total, good-until date, terms
function quoteSheet(r, q) {
  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const $m = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const d = x => x ? new Date(String(x).length === 10 ? x + 'T12:00:00' : x).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
  const f = r.fields || {}, brand = r.burner.brand, logo = /wayne/i.test(brand) ? 'wayne' : 'beckett', by = users.find(u => u.name === q.by) || {};
  const L = q.lines, items = L ? L.items : [{ kind: 'config', name: `${brand} ${r.burner.name} burner, as specified on RFQ ${r.no}`, price: q.value }];
  const total = q.value != null ? q.value : L ? L.total : null, diff = L && q.value != null && Math.abs(L.total - q.value) >= 0.01;
  const spec = [f['q-v'], f['q-m'], f['q-gtd'] && 'Gas train ' + String(f['q-gtd']).replace(/\s*\(std\)\s*$/, '').toLowerCase(), f['q-gt'] && (/^(no gas|other)/i.test(f['q-gt']) ? f['q-gt'] : 'Gas train ' + f['q-gt']), f['q-tube'] && 'Air tube ' + f['q-tube'], f['q-ctlw'] || f['q-ctl'], f['q-pump'] && 'Pump: ' + f['q-pump'], f['q-oval']].filter(Boolean).map(x => String(x).replace(/\s*\(std\)\s*$/, ''));
  const terms = quoteTerms(), qty = q.qty || 1, cuts = L ? Schema.quoteCuts(L) : [];
  return `<!doctype html><html><head><meta charset="utf-8"><title>Quote ${e(q.no || r.no)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet">
<style>@page{size:letter;margin:16mm 15mm}*{box-sizing:border-box}body{font:10.5pt/1.45 'IBM Plex Sans',Arial,sans-serif;color:#1f2328;margin:0}
.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #c8102e;padding-bottom:12px}.top img{height:42px}
h1{font-size:20pt;font-weight:600;margin:0;letter-spacing:.01em;text-align:right}.meta{text-align:right;color:#5c6670;margin-top:4px}.meta b{color:#1f2328;font-weight:500}
.two{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:18px 0}.lab{font-size:8.5pt;color:#5c6670;font-weight:500;margin-bottom:3px}
table{width:100%;border-collapse:collapse;margin-top:6px}th{font-size:8.5pt;font-weight:500;color:#5c6670;text-align:left;border-bottom:1px solid #c4cad1;padding:6px 0}
td{padding:7px 0;border-bottom:1px solid #e6e9ec;vertical-align:top}td.n,th.n{text-align:right;white-space:nowrap;padding-left:16px}tr.sub td{color:#5c6670}
tr.tot td{border-bottom:0;border-top:2px solid #1f2328;font-size:13pt;font-weight:600;padding-top:9px}.ad{padding-left:14px;color:#3a4148}
.note{margin-top:16px;white-space:pre-wrap}.terms{margin-top:22px;font-size:8.5pt;color:#5c6670;white-space:pre-wrap;border-top:1px solid #dde1e5;padding-top:10px}
.valid{margin-top:14px;font-weight:500}.foot{margin-top:22px;font-size:9pt;color:#5c6670}</style></head><body>
<div class="top"><img src="/logos/${logo}.png" alt="${e(brand)}"><div><h1>Quotation</h1><div class="meta">${q.no ? `Quote <b>${e(q.no)}</b><br>` : ''}RFQ <b>${e(r.no)}</b><br>Date <b>${e(d(q.at))}</b></div></div></div>
<div class="two"><div><div class="lab">Prepared for</div><b>${e(f['q-co'] || '—')}</b>${f['q-ct'] ? '<br>Attn: ' + e(f['q-ct']) : ''}${f['q-addr'] ? '<br>' + e(f['q-addr']) : ''}${f['q-em'] ? '<br>' + e(f['q-em']) : ''}${f['q-ph'] ? '<br>' + e(f['q-ph']) : ''}</div>
<div><div class="lab">Burner</div><b>${e(brand)} ${e(r.burner.name)}</b>${spec.length ? '<br>' + e(spec.join(' · ')) : ''}${f['q-app'] ? '<br>Application: ' + e(f['q-app']) : ''}${f['q-po'] ? '<br>Customer ref: ' + e(f['q-po']) : ''}</div></div>
<table><thead><tr><th>Description</th><th class="n">Amount</th></tr></thead><tbody>
${items.map(x => `<tr><td${x.kind === 'adder' ? ' class="ad"' : ''}>${e(x.name)}</td><td class="n">${x.price != null ? (x.price < 0 ? '−' + $m(-x.price) : $m(x.price)) : ''}</td></tr>`).join('')}
${cuts.length ? `<tr class="sub"><td>Subtotal</td><td class="n">${$m(L.subtotal)}</td></tr>${cuts.map(([t, v]) => `<tr class="sub"><td>${e(t)}</td><td class="n">${v < 0 ? '' : '−'}${$m(Math.abs(v))}</td></tr>`).join('')}` : ''}
${diff ? `<tr class="sub"><td>Adjustment</td><td class="n">${q.value - L.total < 0 ? '−' : ''}${$m(Math.abs(q.value - L.total))}</td></tr>` : ''}
${total != null && qty > 1 ? `<tr class="sub"><td>Price each</td><td class="n">${$m(total)}</td></tr><tr class="sub"><td>Quantity</td><td class="n">${qty.toLocaleString('en-US')}</td></tr>` : ''}
${total != null ? `<tr class="tot"><td>Total</td><td class="n">${$m(total * qty)}</td></tr>` : ''}</tbody></table>
${q.validUntil ? `<div class="valid">This quote is good until ${e(d(q.validUntil))}.</div>` : ''}
${q.note ? `<div class="note">${e(q.note)}</div>` : ''}
${terms ? `<div class="terms">${e(terms)}</div>` : ''}
<div class="foot">Quoted by ${e(q.byFull || q.by)}${by.email ? ' · ' + e(by.email) : ''}</div>
</body></html>`;
}
const rfqPdf = (r, me) => renderPDF({
  url: `http://127.0.0.1:${PORT}/?rfq=${r.id}&pdf=1`, onePage: true,
  cookie: { name: 'bm_s', value: makeToken(me.name, me.ver || 0, 120e3) },
});
const pdfName = r => `RFQ-${r.no}.pdf`.replace(/[^A-Za-z0-9._-]/g, '');

// ---------- data check: things that are missing or don't line up ----------
// a guide's burner name -> matrix burner of the same brand (same rule the matrix page uses: exact, one part of "AF/AFG", else longest prefix)
function specBurnerKey(brand, burner, list) {
  const nrm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, ''), s = nrm(burner), br = String(brand).toLowerCase(); if (!s) return null;
  const c = list.filter(b => b.brand.toLowerCase() === br).map(b => ({ b, parts: [b.name, ...b.name.split(/[\/,]/)].map(nrm).filter(Boolean) }));
  const ex = c.find(o => o.parts.includes(s)); if (ex) return keyOf(ex.b);
  let best = null, len = 0; for (const o of c) for (const p of o.parts) if (p.length >= 2 && s.startsWith(p) && p.length > len) { best = o.b; len = p.length; }
  return best ? keyOf(best) : null;
}
const lastCosts = () => { try { const v = JSON.parse(fs.readFileSync(F.costs, 'utf8')); return v && v.seen && typeof v.seen === 'object' ? v : null; } catch { return null; } };
function dataCheck() {
  const list = getBurners(), keys = new Set(list.map(keyOf)), out = [];
  const add = (area, level, title, items, fix) => { if (items.length) out.push({ area, level, title, count: items.length, items: items.slice(0, 200), fix }); };
  const nm = b => `${b.brand} ${b.name}`;
  add('Burners', 'warn', 'No photo', list.filter(b => !b.image).map(nm), 'Add a photo in the Burners tab.');
  add('Burners', 'warn', 'No dimensions', list.filter(b => !Array.isArray(b.dims)).map(b => nm(b) + (typeof b.dims === 'string' && b.dims ? ` (${b.dims})` : '')), 'Add L × W × H in the Burners tab, so the "Fits in" filters can use it.');
  add('Burners', 'info', 'No air tube lengths for the RFQ dropdown', list.filter(b => b.fuel === 'oil' && !(Array.isArray(b.airTubes) && b.airTubes.length)).map(nm), 'Add the available lengths in the Burners tab.');
  add('Burners', 'info', 'No minimum chamber size', list.filter(b => !Array.isArray(b.minChamber)).map(nm), 'Add the minimum chamber size at max rate (L × W × H) in the Burners tab, so the Combustion chamber size filter can use it.');
  add('Burners', 'warn', 'No product page link', list.filter(b => !b.link).map(nm), 'Add the product page in the Burners tab.');
  const xs = getXref();
  add('Cross-reference', 'error', 'Points at a burner that’s no longer in the matrix', xs.filter(x => x.to.some(k => !keys.has(k))).map(x => `${x.brand} ${x.model} → ${x.to.filter(k => !keys.has(k)).join(', ')}`), 'Edit the entry in the Cross-reference tab.');
  if (MANUALS.load().lastRun) add('Burners', 'warn', 'No manual on file', MANUALS.coverage(list).filter(c => !c.manuals.length && c.set !== 'none').map(c => `${c.brand} ${c.name}`), 'Settings → Burner manuals → Matrix burners: pick its manual, or “No manual” if there isn’t one. (Matched by model name from the Beckett and Wayne manual lists.)');
  { // prices (shown to admins only)
    const pf = readPF(), pr = pf.now, byK = new Map(list.map(b => [keyOf(b), b])), yearAgo = new Date(Date.now() - 365 * 864e5).toISOString();
    { const last = lastCosts(), no = Costs.without(pf, list, last), from = last ? ` Last cost file: ${last.name || 'Excel'}, ${last.at.slice(0, 10)}.` : '';
      add('Pricing', 'error', 'Cost adder without a cost', no.parts, 'Until it has one it can’t go on an RFQ’s price. Pricing → Cost Adders: give it its item number and import the cost file, or type the cost (0 if it’s included).' + from); if (no.parts.length) out[out.length - 1].flash = true;
      add('Pricing', 'error', 'Configuration without a cost', no.configs, 'Pricing → Configurations: make its number match the item number and import the cost file, or type the cost.' + from); if (no.configs.length) out[out.length - 1].flash = true; }
    add('Pricing', 'warn', 'No costs', list.filter(b => !b.discontinued && !(pr[keyOf(b)] && pr[keyOf(b)].configs.length)).map(nm), 'Add configurations in the Pricing tab, or import them from Excel.');
    add('Pricing', 'error', 'Burner with costs but no margin (no price on RFQs)', Object.entries(pr).filter(([k, e]) => byK.has(k) && e.configs.some(c => c.price != null) && typeof e.margin !== 'number').map(([k]) => nm(byK.get(k))), 'Pricing → Margins & Tiers: type its margin.');
    { const sp = getSpecials(), t = dayStr(new Date()), soon = addDays(30), nm2 = x => `${x.co}: ${x.k ? (byK.has(x.k) ? nm(byK.get(x.k)) : x.k) : 'every burner'}`, live = sp.filter(x => !x.until || x.until >= t);
      add('Pricing', 'error', 'Customer special price below cost', live.map(x => [x, Sell.specialMargin(x, pr)]).filter(([, m]) => m && m.pct < 0).map(([x, m]) => `${nm2(x)} (${m.name})`), 'Pricing → Customer Pricing: raise it, or end it.');
      add('Pricing', 'warn', 'Customer special price ends within 30 days', live.filter(x => x.until && x.until <= soon).map(x => `${nm2(x)} (${x.until})`), 'Pricing → Customer Pricing: move the end date if it’s being renewed. After it, the customer goes back to its tier.');
      add('Pricing', 'info', 'Customer special price has ended', sp.filter(x => x.until && x.until < t).map(x => `${nm2(x)} (${x.until})`), 'Pricing → Customer Pricing: renew or delete it.');
      add('Pricing', 'warn', 'Customer special price for a burner that’s no longer in the matrix', sp.filter(x => x.k && !byK.has(x.k)).map(nm2), 'Pricing → Customer Pricing: pick another burner or delete it.'); }
    add('Pricing', 'info', 'Price tier with no discount', priceLevels().filter(l => !l.pct).map(l => l.name), 'Pricing → Margins & Tiers: type its discount. Until then it’s the same as the trade price.');
    add('Pricing', 'info', 'Cost adder that no burner uses', Catalog.view(pf, 'now').items.filter(it => !it.key && !it.n).map(it => (it.part ? it.part + ' – ' : '') + it.name), 'Pricing → Cost Adders: pick its burners under Used On, or delete it.');
    add('Pricing', 'error', 'Cost adder rule checks an RFQ box the burner no longer has', Object.entries(pr).flatMap(([k, e]) => { const b = byK.get(k), ids = new Set((((b && b.stepDown ? Schema.withPanel(b, list) : b) || {}).rfqForm?.extra || []).map(x => x.id)), picks = new Set(Catalog.forRFQ(pf).cats.map(c => c.box));
      return e.adders.filter(a => a.rule && a.rule.conds.some(c => c.f === 'ctltxt' || /^q-x/.test(c.f) && !ids.has(c.f) && !picks.has(c.f))).map(a => `${b ? nm(b) : k}: ${a.name}`); }), 'Open the adder’s rule in the Pricing tab and pick another condition; the missing one never matches.');
    add('Pricing', 'error', 'Prices for a burner that’s no longer in the matrix', Object.keys(pr).filter(k => !byK.has(k) && (pr[k].configs.length || Object.keys(pr[k].own).length)), 'These prices are never used. Re-add the burner, or ignore this.');
    add('Pricing', 'info', 'Prices not changed in over a year', Object.entries(pr).filter(([k, e]) => byK.has(k) && e.at && e.at < yearAgo).map(([k, e]) => `${nm(byK.get(k))} (last changed ${e.at.slice(0, 10)})`), 'Check them against the current price sheet.');
    if (pf.next) add('Pricing', 'info', `Next price list starts ${pf.next.effective}`, [`${Object.keys(pf.next.prices).length} burners priced${pf.next.note ? ' · ' + pf.next.note : ''}`], 'It takes over by itself on that date. Edit it in the Pricing tab (Next price list).');
  }
  { const gt = new Set(getGasTrains().map(t => t.code)); add('Gas trains', 'warn', 'Burner lists a gas train that’s not in the gas train list', list.flatMap(b => (b.gasTrains || []).filter(c => !gt.has(c)).map(c => `${b.brand} ${b.name} → ${c}`)), 'Add the train in the Gas trains tab, or save the tab, which drops it from the burner.');
    const tr = new Map(getGasTrains().map(t => [t.code, t])); add('Gas trains', 'warn', 'Gas train’s MBH range is outside the burner’s firing range', list.flatMap(b => (b.gasTrains || []).map(c => tr.get(c)).filter(t => t && ((t.max != null && t.max < b.min) || (t.min != null && t.min > b.max))).map(t => `${b.brand} ${b.name} (${b.min}–${b.max} MBH) → ${t.code} (${t.min ?? 0}${t.max != null ? '–' + t.max : ' and up'} MBH)`)), 'Untick the train for that burner, or fix its min / max in the Gas Trains tab.');
    add('Gas trains', 'warn', 'Gas train suits none of the burner’s firing modes', list.flatMap(b => (b.gasTrains || []).map(c => tr.get(c)).filter(t => t && (t.modes || []).length && (b.modes || []).length && !t.modes.some(m => b.modes.includes(m))).map(t => `${b.brand} ${b.name} (${b.modes.map(Pricing.LABELS.mode).join(', ')}) → ${t.code} (${t.modes.map(Pricing.LABELS.mode).join(', ')})`)), 'Untick the train for that burner, or fix its firing modes in the Gas Trains tab.');
    add('Gas trains', 'info', 'Gas burner with no gas train mapped', gt.size ? list.filter(b => b.fuel === 'gas' && !(b.gasTrains || []).length).map(b => `${b.brand} ${b.name}`) : [], 'Tick its trains in the Gas trains tab.'); }
  add('Firing ranges', 'warn', 'Lists a burner that’s no longer in the matrix', getRanges().flatMap(r => r.burners.filter(x => !keys.has(x.k)).map(x => `${r.name} → ${x.k}`)), 'Open the range in the Firing ranges tab and save it, which drops the missing burner.');
  add('Cross-reference', 'warn', 'No replacement picked (and not marked “no current replacement”)', xs.filter(x => !x.to.length && !x.none).map(x => `${x.brand} ${x.model}`), 'Pick a replacement or tick “Nothing we sell replaces it”.');
  for (const set of SPECS.sets()) {
    const t = Specs.title(set), miss = new Map();
    for (const row of set.rows) { const bn = Specs.burnerOf(set, row); if (!specBurnerKey(set.brand, bn, list)) miss.set(bn || '(blank)', (miss.get(bn || '(blank)') || 0) + 1); }
    add('Spec guides', 'error', `${t}: burner not in the matrix (these specs can’t start an RFQ)`, [...miss].map(([b, n]) => `${b} (${n} spec${n > 1 ? 's' : ''})`), 'Add the burner in the Burners tab, or correct the burner name in the guide.');
  }
  // ----- more burner checks -----
  add('Burners', 'error', 'Photo file is missing from the server', list.filter(b => b.image && !/^https?:/i.test(b.image) && !fs.existsSync(path.join(F.photos, path.basename(b.image))) && !fs.existsSync(path.join(HTML, 'photos', path.basename(b.image)))).map(b => `${nm(b)} (${b.image})`), 'Upload the photo again in the Burners tab.');
  add('Burners', 'warn', 'Photo still loads from another website', list.filter(b => /^https?:/i.test(b.image || '')).map(nm), 'Use “Store photos on this server” in History, so the photo works offline and can’t disappear.');
  { const keys = new Set(list.map(b => `${b.brand}|${b.name}`.toLowerCase()));
    add('Burners', 'error', 'Discontinuation Notice: the recommended replacement is no longer in the matrix', list.filter(b => b.phaseOut && b.phaseOutBy && !keys.has(b.phaseOutBy.toLowerCase())).map(b => `${nm(b)} → ${b.phaseOutBy}`), 'Open the burner and pick another replacement (Power section).');
    add('Burners', 'info', 'Discontinuation Notice with no replacement picked', list.filter(b => b.phaseOut && !b.phaseOutBy).map(nm), 'Reps see the warning without a burner to switch to. Pick one in the burner’s Power section if there is one.'); }
  add('Burners', 'error', 'Step-down transformer warning on, but no power option above 120 V', list.filter(b => b.stepDown && !(b.power || []).some(p => /208|220|240|480/.test(p))).map(nm), 'Turn the warning off for these burners, or add the higher voltage they take.');
  add('Burners', 'warn', 'Standard power isn’t one of its power options', list.filter(b => b.powerStd && !(b.power || []).includes(b.powerStd)).map(b => `${nm(b)} (${b.powerStd})`), 'Pick the standard from its power options in the Burners tab.');
  add('Burners', 'info', 'Oil burner with no fuel rating (B20 etc.)', list.filter(b => b.fuel === 'oil' && !b.biofuel).map(nm), 'Add its biofuel / renewable rating, so the “Biofuel rated” filter can find it.');
  add('Burners', 'warn', 'Approvals not entered (UL Listed, UL Recognized, CSA, Mass Code)', list.filter(b => !Array.isArray(b.approvals)).map(nm), 'Tick its approvals in the Burners tab, or “None of these”. Until then it’s hidden whenever a rep ticks an approval.');
  add('Burners', 'info', 'No notes for reps', list.filter(b => !String(b.notes || '').trim()).map(nm), 'A line on when to pick this burner helps reps who don’t know the line well.');
  // ----- more spec guide checks -----
  const byKey = new Map(list.map(b => [keyOf(b), b]));
  for (const set of SPECS.sets()) {
    const t = Specs.title(set), r = set.roles, outR = [], noRate = [], seen = new Map(), dup = [];
    for (const row of set.rows) {
      const bn = Specs.burnerOf(set, row), b = byKey.get(specBurnerKey(set.brand, bn, list)), app = `${row.v[r.mfg]} ${row.v[r.model]}`;
      const v = r.rate >= 0 ? parseFloat(row.v[r.rate]) : NaN;
      if (!(v > 0)) noRate.push(`${app} (${bn})`);
      else if (b) { // the spec's firing rate, in the burner's own units (GPH for oil, MBH for gas)
        const u = set.rateUnit, x = b.fuel === 'oil' ? (u === 'gph' ? v : (u === 'btu' ? v / 1000 : v) / 140) : (u === 'gph' ? v * 140 : u === 'btu' ? v / 1000 : v);
        if (x < b.min * 0.98 || x > b.max * 1.02) outR.push(`${app}: ${row.v[r.rate]}${u === 'gph' ? ' GPH' : u === 'btu' ? ' BTU/hr' : ' MBH'} on a ${bn} (${b.min}–${b.max} ${b.fuel === 'oil' ? 'GPH' : 'MBH'})`);
      }
      const k = row.v.map(x => String(x).trim().toLowerCase()).join('|');
      if (seen.has(k)) dup.push(`${app} (${bn}${r.rate >= 0 ? ', ' + row.v[r.rate] : ''})`); else seen.set(k, 1);
    }
    add('Spec guides', 'warn', `${t}: firing rate outside the burner’s range`, outR, 'Check the rate in the guide (Settings → Find, change or add a single spec), or the burner’s range in the Burners tab.');
    add('Spec guides', 'info', `${t}: no firing rate`, noRate, 'Add the rate so reps can see it and it fills in on the RFQ.');
    add('Spec guides', 'info', `${t}: exact duplicate rows`, dup, 'Delete the extra copies (Settings → Find, change or add a single spec).');
  }
  // ----- RFQs -----
  const rf = allRfqs(), day = 864e5, now = Date.now(), rno = x => `${x.no}${x.fields['q-co'] ? ' – ' + x.fields['q-co'] : ''}`;
  const lastSend = x => (x.sends || []).slice(-1)[0];
  { const today = new Date().toLocaleDateString('en-CA'), soon = addDays(7), open = rf.filter(x => x.quote && x.quote.validUntil && !x.archived && x.status !== 'won' && x.status !== 'lost');
    add('RFQs', 'info', 'Quotes that expired with no answer', open.filter(x => x.quote.validUntil < today).map(x => `${rno(x)} (expired ${x.quote.validUntil})`), 'Follow up with the customer, or open the RFQ and re-quote it at today’s prices.');
    add('RFQs', 'info', 'Quotes expiring in the next 7 days', open.filter(x => x.quote.validUntil >= today && x.quote.validUntil <= soon).map(x => `${rno(x)} (good until ${x.quote.validUntil})`), 'A good time to follow up.'); }
  add('RFQs', 'warn', 'Emailed over a week ago and still no quote', rf.filter(x => lastSend(x) && !x.quote && !x.status && !x.archived && now - Date.parse(lastSend(x).at) > 7 * day).map(x => `${rno(x)} (${Math.floor((now - Date.parse(lastSend(x).at)) / day)} days)`), 'Quoters: add the quote, or the rep can mark it lost if the job went away.');
  add('RFQs', 'warn', 'Someone said “I’m on it” 3+ days ago, still no quote', rf.filter(x => x.claim && !x.quote && now - Date.parse(x.claim.at) > 3 * day).map(x => `${rno(x)} – ${x.claim.byFull || x.claim.by}`), 'Check in with the quoter, or let someone else take it.');
  add('RFQs', 'info', 'Won with no dollar value', rf.filter(x => x.status === 'won' && typeof x.value !== 'number').map(rno), 'Add the value so the Jobs tab totals are right.');
  add('RFQs', 'info', 'Lost with no reason', rf.filter(x => x.status === 'lost' && !x.lostReason).map(rno), 'Pick a reason so the Lost Jobs chart is complete.');
  add('RFQs', 'info', 'Drafts untouched for 30+ days', rf.filter(x => !(x.sends || []).length && !x.archived && now - Date.parse(x.updated || x.date) > 30 * day).map(x => `${rno(x)} (${x.byFull || x.by})`), 'Email, delete or archive them so the lists stay short.');
  add('RFQs', 'info', 'Burner is no longer in the matrix', rf.filter(x => x.burner && !keys.has(keyOf(x.burner)) && !x.archived && x.status !== 'won' && x.status !== 'lost').map(x => `${rno(x)} (${x.burner.brand} ${x.burner.name})`), 'Fine for old RFQs; open ones may need a new RFQ with a current burner.');
  // ----- customers -----
  const W = { heating: 'heat', htg: 'heat', plumbing: 'plumb', plbg: 'plumb', mechanical: 'mech', services: 'svc', service: 'svc', brothers: 'bros', contractors: 'contract', contracting: 'contract', systems: 'sys', supply: 'sup', supplies: 'sup' };
  const cn = c => String(c || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(inc|incorporated|llc|ltd|limited|co|corp|corporation|company|the|and)\b\.?/g, ' ').split(/[^a-z0-9]+/).filter(Boolean).map(w => W[w] || w).join('');
  const hidC = getCustHidden(), names = new Map(); for (const c of [...getCustomers().map(c => c.company), ...rf.map(x => x.fields['q-co']).filter(Boolean)]) { if (hidC[custKey(c)]) continue; const k = cn(c); if (!k) continue; if (!names.has(k)) names.set(k, new Set()); names.get(k).add(c.trim()); }
  add('Customers', 'warn', 'Same customer spelled more than one way', [...names.values()].filter(v => v.size > 1).map(v => [...v].join(' / ')), 'Pick one spelling (Customers tab) so the customer history and totals stay together.');
  add('Customers', 'info', 'Saved customers with no phone or email', getCustomers().filter(c => !c.contacts.some(k => k && (k.phone || k.email))).map(c => c.company), 'Add a contact phone or email in the Customers tab.');
  // ----- people and settings -----
  add('Users', 'warn', 'No email address (can’t get RFQ, quote or comment emails)', users.filter(u => !u.email && u.role !== 'rep').map(u => `${u.full || u.name} (${u.role === 'lab' ? 'lab personnel' : u.role})`), 'Add an email in the Users tab.');
  add('Users', 'info', 'Reps with no email or phone (blank “Prepared by” contact on RFQs)', users.filter(u => u.role === 'rep' && !u.email && !u.phone).map(u => u.full || u.name), 'Add it in the Users tab, or have them fill in My profile.');
  { const w = allLab().filter(r => r.status === 'submitted'); if (w.length && !users.some(u => u.role === 'lab')) add('Users', 'warn', 'Lab requests are waiting, but nobody is Lab Personnel', w.map(r => `${r.no} ${r.f.co || ''}`), 'Give the lab manager the Lab Personnel role in the Users tab.'); }
  if (!users.some(u => u.role === 'quoter')) add('Users', 'info', 'No quoters', ['Only admins can add quotes, and the Waiting-for-quote view and quote emails go to nobody in particular'], 'Give the people who quote RFQs the Quoter role in the Users tab.');
  if (!Mail.configured()) add('Settings', 'error', 'Email isn’t set up', ['RFQs, quotes and comments can’t be emailed'], 'Set the SMTP_* variables on the container (see the README).');
  else if (!rfqTo()) add('Settings', 'warn', 'No “Send completed RFQs to” address', ['Reps have to type the office address on every RFQ'], 'Set it in Settings.');
  const lb = (getSettings().lastBackup || {}).at;
  if (!lb) add('Settings', 'info', 'No backup yet', ['The first nightly backup runs at 1:00 a.m.'], 'Or click “Back up now” in Settings.');
  else if (now - Date.parse(lb) > 2 * day) add('Settings', 'error', 'No backup for more than 2 days', [`Last backup ${new Date(lb).toLocaleString()}`], 'Click “Back up now” in Settings, and check the container is running overnight.');
  const order = { error: 0, warn: 1, info: 2 };
  return { at: new Date().toISOString(), issues: out.sort((a, b) => order[a.level] - order[b.level]) };
}

// the price of an RFQ's choices (b: { k, sel, fields, co }) from today's prices or the next price list. Everything but `priv` is safe to send: trade
// prices only, never a cost, a margin or a note. priv has the costs, for the admin's Price Tester
function priceFor(b, which) {
  const k = String(b.k || '').toLowerCase();
    const bu = getBurners().find(x => keyOf(x) === k), pf = readPF(), e = (listOf(pf, which) || {})[k] || { configs: [], adders: [] };
    const bx = bu && Schema.withPicks(bu.stepDown ? Schema.withPanel(bu, getBurners()) : bu, rfqPicks()); // with the dropdowns the admin's own categories add
    const fields = {}; for (const [q, v] of Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {})) if (/^q-[a-z0-9-]{1,20}$/.test(q)) fields[q] = String(v ?? '').slice(0, 2000);
    const r = Pricing.match(e.configs, b.sel, bu, e.pn);
    // each adder says whether its rule puts it on this RFQ automatically
    const sp = specialsFor(b.co), levels = priceLevels(), co = custKey(b.co), cust = co ? getCustomers().find(c => custKey(c.company) === co) : null, lv = cust && levels.find(l => l.id === cust.level);
    const gt = String(fields['q-gt'] || '').trim().toUpperCase(); // the gas train picked on the RFQ decides; blank = the standard one, or the trains' rules
    const sx = bu ? Schema.stdBoxes(bu, rfqPicks()) : [], stdOf = box => { const x = sx.find(y => y.box === box); return x ? x.cur ? (x.opts.find(o => o[0] === x.cur) || [])[1] || '' : x.base : ''; }, wv = t => /^with(?!out)/i.test(t) ? 'with' : /^without/i.test(t) ? 'without' : '';
    const byId = new Map(pf.items.map(i => [i.id, i])), kindOfA = a => { const it = byId.get(a.id); return !it ? '' : it.key ? /^(xv|gv):with$/.test(it.key) ? 'valve' : '' : it.cat === 'c-pump' ? 'pump' : ''; };
    const S1 = Pricing.withStandards(e.adders, kindOfA, { pump: stdOf('q-pump'), valve: wv(stdOf('q-oval')) }, { pump: /^other/i.test(fields['q-pump'] || '') ? 'Other (see notes)' : r.sel.pump, valve: r.sel.xv });
    const sell = c => Schema.trade(c, e.margin), cfg = c => c && { id: c.id, name: c.name, unknown: c.unknown, price: sell(c.price) }; // picked field by field, so nothing else about a price can slip out
    return { priv: { e, bu, bx, r, base: r.match, adders: S1.adders }, match: cfg(r.match), alts: (r.alts || []).map(cfg), candidates: (r.candidates || []).map(cfg), tie: r.tie, total: r.total, noMargin: e.configs.length > 0 && typeof e.margin !== 'number',
      whichControl: r.sel.ctl === 'with' && !r.sel.ctln && !!bu && Pricing.controlsOf(bu).length > 0,
      included: S1.included, cantLess: S1.cantLess, otherPump: S1.other, // the standard pump and valve are in the burner's own cost
      adders: S1.adders.slice().sort((x, y) => x.gt && y.gt && bu && bu.gasTrainStd ? (y.gt === bu.gasTrainStd) - (x.gt === bu.gasTrainStd) : 0)
        .map(a => ({ id: a.id, name: a.name, ...(a.part ? { part: a.part } : {}), ...(a.cat ? { cat: a.cat } : {}), ...(a.gt ? { gt: a.gt } : {}), price: a.lessCost ? (x => x === null ? null : Math.round((x - sell(a.lessCost)) * 100) / 100)(sell(a.price)) : sell(a.price), ...(a.gt && bu && a.gt === bu.gasTrainStd ? { std: true } : {}), ...(a.picked ? { auto: true, why: 'Picked on the RFQ. Priced as the difference from the standard one, which is in the burner’s price' } : a.gt && gt ? { auto: a.gt.toUpperCase() === gt, why: 'Gas train picked on the RFQ' } : { auto: Pricing.ruleHolds(a.rule, r.sel, fields, bx), why: Pricing.describeRule(a.rule, bx) }) })),
      gtBox: !!gt,
      levels, level: lv ? lv.id : '', customer: cust ? cust.company : '',
      qty: qtyBreaks().at.map(n => Schema.qtyBreak(qtyBreaks(), k, n) || { min: n, pct: 0 }), // off the tier's price, by quantity
      specials: sp.filter(x => !x.k || x.k === k).map(x => ({ k: x.k, cfg: x.cfg, type: x.type, value: x.value, until: x.until })) }; // this customer's special prices
}
// a price sheet: final prices only, for a tier or for one customer. q: { list, tier, co, brand, fuel, qty, opts }
function sheetOf(q) {
  const which = q.get('list') === 'next' ? 'next' : 'now', pf = readPF(), prices = listOf(pf, which) || pf.now, burners = getBurners(), co = String(q.get('co') || '').trim().slice(0, 120), cust = co ? getCustomers().find(c => custKey(c.company) === custKey(co)) : null, tier = priceLevels().find(l => l.id === (co ? cust && cust.level : q.get('tier'))) || null;
  const day = which === 'next' && pf.next ? pf.next.effective : dayStr(new Date()), byId = new Map(pf.items.map(i => [i.id, i])), nice = new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const kindOf = a => { const it = byId.get(a.id); return !it ? '' : it.key ? /^(xv|gv):with$/.test(it.key) ? 'valve' : '' : it.cat === 'c-pump' ? 'pump' : ''; }, picks = Catalog.forRFQ(pf);
  const stdOf = b => { const d = Schema.pickDefaults(b, picks); return { pump: d['q-pump'] || '', valve: /^with(?!out)/i.test(d['q-oval'] || '') ? 'with' : '' }; };
  const s = Sell.sheet({ burners, prices, tier, specials: specialsFor(co).filter(x => !x.until || x.until >= day), breaks: qtyBreaks(), qty: q.get('qty') === '1', opts: q.get('opts') === '1', brand: String(q.get('brand') || ''), fuel: String(q.get('fuel') || ''), kindOf, stdOf });
  const who = cust ? cust.company : co || (tier ? tier.name : 'Trade');
  return { ...s, who, title: `${who} price list`, dated: which === 'next' && pf.next ? `Effective ${nice}` : `Prices as of ${nice}`, opts: q.get('opts') === '1', modes: s.burners.some(b => b.rows.some(r => r.mode)), heads: s.at.length ? [`1–${s.at[0] - 1}`, ...s.at.map((n, i) => s.at[i + 1] ? `${n}–${s.at[i + 1] - 1}` : `${n}+`)] : ['Price'],
    foot: 'Prices are in US dollars for each burner with its standard pump and valve. Controls, gas trains and other options are extra.', file: `Price-list-${who.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${day}` };
}
function sheetHtml(s) {
  const e = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]), $m = n => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), n = 2 + (s.modes ? 1 : 0), brands = new Set(s.burners.map(b => b.brand));
  const px = l => l.map(p => `<td class="n">${$m(p)}</td>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(s.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet">
<style>@page{size:letter;margin:14mm 13mm}*{box-sizing:border-box}body{font:9.5pt/1.4 'IBM Plex Sans',Arial,sans-serif;color:#1f2328;margin:0}
.top{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #c8102e;padding-bottom:10px;margin-bottom:10px}.top img{height:36px;margin-right:16px}h1{font-size:17pt;font-weight:600;margin:0;text-align:right}.meta{text-align:right;color:#5c6670}
table{width:100%;border-collapse:collapse}thead{display:table-header-group}th{font-size:8.5pt;font-weight:500;color:#5c6670;text-align:left;border-bottom:1px solid #c4cad1;padding:4px 0}td{padding:3.5px 10px 3.5px 0;border-bottom:1px solid #e6e9ec;vertical-align:top}td.n,th.n{text-align:right;white-space:nowrap;padding:3.5px 0 3.5px 12px}
tr{break-inside:avoid}tr.b td{font-weight:600;font-size:10.5pt;padding-top:11px;border-bottom:1px solid #1f2328;break-after:avoid}tr.b span{font-weight:400;font-size:9pt;color:#5c6670}tr.o td{color:#3a4148;font-size:9pt}tr.o td:first-child{padding-left:12px}.foot{margin-top:14px;font-size:8.5pt;color:#5c6670}</style></head><body>
<div class="top"><div>${[...brands].map(b => `<img src="/logos/${/wayne/i.test(b) ? 'wayne' : 'beckett'}.png" alt="${e(b)}">`).join('')}</div><div><h1>${e(s.title)}</h1><div class="meta">${e(s.dated)}</div></div></div>
<table><thead><tr><th>Configuration</th><th>Voltage</th>${s.modes ? '<th>Firing mode</th>' : ''}${s.heads.map(h => `<th class="n">${e(h)}</th>`).join('')}</tr></thead><tbody>
${s.burners.map(b => `<tr class="b"><td colspan="${n + s.heads.length}">${e(b.brand)} ${e(b.burner)} <span>${b.fuel === 'gas' ? 'Gas' : 'Oil'}</span></td></tr>` + b.rows.map(r => `<tr><td>${e(r.name)}</td><td>${e(r.volts.join(', '))}</td>${s.modes ? `<td>${e(r.mode)}</td>` : ''}${px(r.prices)}</tr>`).join('') + b.opts.map(o => `<tr class="o"><td colspan="${n}">${e((o.part ? o.part + ' – ' : '') + o.name)}</td>${px(o.prices)}</tr>`).join('')).join('')}
</tbody></table><p class="foot">${e(s.foot)}${s.at.length ? ' Quantity prices are for each burner when that many are ordered.' : ''}</p></body></html>`;
}

// ---------- application lab requests (Lab Request tab; the form itself is html/labform.js) ----------
const LAB_ST = { draft: 'Draft', submitted: 'Submitted', info: 'Needs Info', progress: 'In Progress', done: 'Completed', cancelled: 'Cancelled' };
const labFile = id => path.join(F.lab, id + '.json');
const getLab = id => { const r = readJSON(labFile(id), null); return r && r.id ? r : null; };
const allLab = () => fs.readdirSync(F.lab).filter(f => /^[a-f0-9]{12}\.json$/.test(f)).map(f => readJSON(path.join(F.lab, f), null)).filter(r => r && r.id);
const saveLab = r => { r.updated = new Date().toISOString(); writeJSON(labFile(r.id), r); };
const getParts = () => Parts.load(readJSON(F.parts, null));
const partHist = () => { let t = ''; try { t = fs.readFileSync(F.partHist, 'utf8'); } catch {} return t.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); };
function saveParts(db, me, file, undone) { // file: the spreadsheet it came from; undone: it puts an earlier change back
  const ch = Parts.changes(getParts(), db), batch = ch.length > 1 ? Parts.id() : ''; writeJSON(F.parts, db);
  if (ch.length) fs.appendFileSync(F.partHist, ch.map(c => JSON.stringify({ id: Parts.id(), at: new Date().toISOString(), by: me.name, byFull: me.full || me.name, ...c, ...(batch ? { batch } : {}), ...(file ? { file } : {}), ...(undone ? { undone: true } : {}) })).join('\n') + '\n');
}
const getLabRules = () => { const o = readJSON(F.labRules, null); return o && o.rules && typeof o.rules === 'object' ? o : { rules: {} }; };
const getJobs = () => { const o = readJSON(F.labJobs, null); return o && o.jobs && typeof o.jobs === 'object' ? o.jobs : {}; };
const getTests = () => { const o = readJSON(F.labTests, null); return o && Array.isArray(o.tests) ? o.tests : []; };
const isLab = u => u.role === 'lab' || u.role === 'admin'; // works the requests: status, project number
const canSeeLab = (u, r) => r.by === u.name || u.role === 'admin' || (u.role !== 'rep' && r.status !== 'draft');
const canEditLab = (u, r) => u.role === 'admin' || (r.by === u.name && ['draft', 'submitted', 'info'].includes(r.status)); // locked once the lab has started on it
const labTo = () => { const s = String(getSettings().labTo || '').trim(); return s ? Mail.splitList(s) : users.filter(u => u.role === 'lab' && Mail.isEmail(u.email)).map(u => u.email); };
const labRows = r => [1, 2, 3, 4].map(n => ({ m: r.f[`a${n}m`] || '', r: r.f[`a${n}r`] || '', b: r.f[`a${n}b`] || '' })).filter(x => x.m || x.r || x.b);
const labSum = (r, u) => ({ id: r.id, no: r.no, by: r.by, byFull: r.byFull || r.by, mine: r.by === u.name, at: r.at, sentAt: r.sentAt || '', status: r.status, co: r.f.co || '', models: labRows(r).map(x => x.m).filter(Boolean).join(', '), burners: [...new Set(labRows(r).map(x => x.b).filter(Boolean))].join(', '), need: r.f.need || '', prj: r.f.prj || '', files: (r.files || []).length, att: (r.files || []).map(({ id, name, size, by, byFull, at }) => ({ id, name, size, byFull: byFull || by, at })), notes: (r.notes || []).length });
const labView = (r, u) => ({ ...labSum(r, u), f: r.f, updated: r.updated, files: (r.files || []).map(({ id, name, size, by, byFull, at }) => ({ id, name, size, byFull: byFull || by, at, del: u.role === 'admin' || by === u.name })), notes: r.notes || [], log: r.log || [], edit: canEditLab(u, r), office: isLab(u) });
const labNext = () => { const y = String(new Date().getFullYear()).slice(2), n = allLab().reduce((a, r) => { const m = /^LAB-(\d\d)-(\d+)$/.exec(r.no); return m && m[1] === y ? Math.max(a, +m[2]) : a; }, 0); return `LAB-${y}-${String(n + 1).padStart(3, '0')}`; };
const labPdf = (r, me) => renderPDF({ url: `http://127.0.0.1:${PORT}/api/lab/${r.id}/print`, readyExpr: "document.readyState === 'complete' && document.fonts.status === 'loaded'", cookie: { name: 'bm_s', value: makeToken(me.name, me.ver || 0, 120e3) } });
const labPdfName = r => `${r.no}${r.f.co ? '-' + r.f.co.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') : ''}.pdf`;
const LAB_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv', txt: 'text/plain', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', dwg: 'application/octet-stream', dxf: 'application/octet-stream', step: 'application/octet-stream', stp: 'application/octet-stream', zip: 'application/zip' };
// tells the other side: the lab about a request, or the person who made it about the lab's answer. Push to their phones, and email when it's set up
async function labTell(r, me, toLab, title, text, attach) {
  const names = (toLab ? users.filter(u => u.role === 'lab').map(u => u.name) : [r.by]).filter(n => n !== me.name); notify(names, { title, tag: 'lab-' + r.id, url: '/?lab=' + r.id, body: `${r.no}${r.f.co ? ' – ' + r.f.co : ''}: ${text}`.slice(0, 200) });
  if (!Mail.configured()) return { mailed: null, mailError: null }; const owner = users.find(u => u.name === r.by), to = (toLab ? labTo() : [owner && owner.email]).filter(x => Mail.isEmail(x) && x !== me.email).slice(0, 10); if (!to.length) return { mailed: null, mailError: null };
  try { let att = []; if (attach) { att = [{ filename: labPdfName(r), type: 'application/pdf', content: await labPdf(r, me) }]; let n = 0; for (const x of r.files || []) { const f = path.join(F.lab, 'files', path.basename(x.file)); if (!fs.existsSync(f) || (n += x.size) > 15 * 1024 * 1024) continue; att.push({ filename: x.name, type: LAB_TYPES[x.name.split('.').pop().toLowerCase()] || 'application/octet-stream', content: fs.readFileSync(f) }); } }
    const rows = labRows(r).map(x => `  ${[x.m, x.r && x.r + ' GPH', x.b].filter(Boolean).join(', ')}`), out = await Mail.sendMail({ to, replyTo: me.email, subject: `${title}: ${r.no}${r.f.co ? ' – ' + r.f.co : ''}`, attachments: att,
      text: [`${title} (${r.no}).`, '', r.f.co ? `Customer: ${r.f.co}` : '', rows.length ? 'Appliances:\n' + rows.join('\n') : '', r.f.need ? `Requested completion: ${LabForm.day(r.f.need)}` : '', text ? '\n' + text : '', '', `From ${me.full || me.name}.`].filter((l, i, a) => l || (a[i - 1] && i < a.length - 1)).join('\n') }); return { mailed: out.to, mailError: null }; }
  catch (e) { console.error('Lab request mail:', e.message); return { mailed: null, mailError: e.message }; }
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  // all writes must be same-origin JSON with our header (CSRF guard on top of SameSite=Lax)
  if (m !== 'GET' && (req.headers['x-bm'] !== '1' || !/application\/json/.test(req.headers['content-type'] || '')))
    return send(res, 403, { error: 'Bad request' });

  if (p === '/api/login' && m === 'POST') {
    const ip = clientIp(req);
    const { name = '', password = '', remember = false } = await readBody(req, 4096), nm = String(name).trim().toLowerCase().slice(0, 120);
    if (limited(ip, nm)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const u = users.find(x => x.name === nm);
    const life0 = remember ? REMEMBER_DAYS * 86400 : SESSION_HOURS * 3600; // seconds
    if (isLabSite(req) && !password) { // the parts library: a Lab Personnel username is enough. Everyone else gets the same answer, whether the username exists or not
      if (u && u.role === 'lab') return send(res, 200, { name: u.name, role: u.role }, undefined, { 'Set-Cookie': cookie(makeToken(u.name, u.ver || 0, life0 * 1000, 'parts'), life0) });
      failed(ip, nm); return send(res, 401, { error: 'That isn’t a Lab Personnel username. Check the spelling, or enter your password if you’re an admin.', needPassword: true });
    }
    if (!u || !checkPw(String(password), u.hash)) { failed(ip, nm); return send(res, 401, { error: 'Wrong username or password' }); }
    attempts.delete('u|' + ip + '|' + nm);
    return send(res, 200, { name: u.name, role: u.role }, undefined, { 'Set-Cookie': cookie(makeToken(u.name, u.ver || 0, life0 * 1000), life0) });
  }
  if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie('', 0) });

  const me = readSession(req);
  const act = (t, h) => { if (me) req.act = { by: me.name, t, h }; }; // recorded in the activity log once the change succeeds
  const meInfo = u => ({ ...pub(u), setup: true, mail: Mail.configured(), rfqTo: rfqTo(), followUpDays: followUpDays(), stepDownWarn: stepDownWarn(), picks: rfqPicks(), gts: Object.fromEntries(getGasTrains().map(t => [t.code, { t: [t.pipe && t.pipe + ' in', ...(t.volts || [])].filter(Boolean).join(', '), ...(t.min != null ? { min: t.min } : {}), ...(t.max != null ? { max: t.max } : {}), ...((t.modes || []).length ? { m: t.modes } : {}) }]).filter(x => Object.keys(x[1]).length > 1 || x[1].t)), lostReasons: LOST_REASONS, quoteDays: quoteDays() });
  if (p === '/api/me' && me && req.partsOnly) return send(res, 200, { name: me.name, role: me.role, full: me.full || '' });
  if (p === '/api/me') return me ? send(res, 200, meInfo(me)) : send(res, 401, { error: 'Not signed in', setup: users.length > 0 });
  if (!me) return send(res, 401, { error: 'Not signed in' });

  // Lab Personnel: the matrix, customers (contact details only) and lab requests; nothing about RFQs, quotes, jobs or prices
  if (me.role === 'lab' && !p.startsWith('/api/lab') && !/^\/api\/parts(\/|$)/.test(p) && !(m === 'GET' && ['/api/burners', '/api/xref', '/api/ranges', '/api/gastrains', '/api/gastrains/options', '/api/specs/search', '/api/burners/sheet.pdf', '/api/customers', '/api/push/key'].includes(p)) && !(m === 'POST' && (p.startsWith('/api/push/') || ['/api/profile', '/api/password', '/api/specs/miss', '/api/xref/miss'].includes(p)))) return send(res, 403, { error: 'Your account can see the burner matrix, customers and lab requests' });
  // ----- burner parts library (lab.burnerselection.com, or /parts) -----
  if (/^\/api\/parts(\/|$)/.test(p)) {
    if (!isLab(me)) return send(res, 403, { error: 'The parts library is for Lab Personnel and admins' });
    const db = getParts(), who = () => ({ by: me.name, byFull: me.full || me.name, updated: new Date().toISOString() }), label = x => x.pn || x.desc.split('\n')[0].slice(0, 60), catName = c => (db.cats.find(x => x.id === c) || {}).name || '';
    if (p === '/api/parts' && m === 'GET') return send(res, 200, db);
    const im = /^\/api\/parts\/img\/([a-f0-9]{16}(?:_s)?\.(?:jpg|png|webp))$/.exec(p);
    if (im && m === 'GET') return sendFile(res, path.join(F.partImgs, im[1]), 'private, max-age=31536000, immutable');
    if (p === '/api/parts/images' && m === 'POST') { // a photo and its small copy (the page makes both); it goes on a part when that is saved
      const b = await readBody(req, 14 * 1024 * 1024), big = Buffer.from(String(b.data || ''), 'base64'), sm = Buffer.from(String(b.small || ''), 'base64'), ext = sniff(big);
      if (!ext) return send(res, 422, { error: 'That isn’t a picture that can be used. Use a JPG, PNG or WebP.' }); if (sm.length && !sniff(sm)) return send(res, 422, { error: 'That picture couldn’t be read' });
      const file = crypto.randomBytes(8).toString('hex') + ext; fs.writeFileSync(path.join(F.partImgs, file), big); fs.writeFileSync(path.join(F.partImgs, Parts.small(file)), sm.length ? sm : big); return send(res, 201, { file });
    }
    if (p === '/api/parts/cats' && m === 'PUT') { const b = await readBody(req, 128 * 1024), fresh = getParts(), r = Parts.cleanCats(b.cats, b.known, fresh); if (r.error) return send(res, 422, r); fresh.cats = r.cats; saveParts(fresh, me); act('Changed the part categories'); return send(res, 200, fresh); }
    const bList = () => getBurners().map(x => ({ key: keyOf(x), name: x.name, brand: x.brand, fuel: x.fuel })), XL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', today = () => new Date().toISOString().slice(0, 10);
    if (p === '/api/parts/export' && m === 'GET') return send(res, 200, XLSX.buildBook(PartsXl.sheets(db, bList())), XL, { 'Content-Disposition': `attachment; filename="burner-parts-library-${today()}.xlsx"` });
    if (p === '/api/parts/import' && m === 'POST') { // without apply it only says what would change
      const b = await readBody(req, 21 * 1024 * 1024), buf = Buffer.from(String(b.data || ''), 'base64'); let book; if (!buf.length) return send(res, 422, { error: 'That file is empty' });
      try { book = /\.csv$/i.test(String(b.name || '')) ? [{ name: 'File', rows: XRead.readCsv(buf.toString('utf8')) }] : XRead.readSheets(buf); } catch (e) { return send(res, 422, { error: 'That file couldn’t be read. Save it as an Excel workbook (.xlsx) and try again.' }); }
      const { db: d2, touched, ...r } = PartsXl.plan(book, getParts(), bList()); if (r.error) return send(res, 422, r);
      if (b.apply && touched.size) { for (const x of [...d2.parts, ...d2.atcs]) if (touched.has(x.id)) { if (!x.at && !x.code) x.at = new Date().toISOString(); Object.assign(x, who()); }
        saveParts(d2, me, String(b.name || 'Excel').slice(0, 60)); act(`Imported the parts library from ${String(b.name || 'Excel').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 60)}: ${r.parts.add.length} parts and ${r.atcs.add.length} ATCs added, ${r.parts.change.length + r.atcs.change.length} changed`); }
      return send(res, 200, { ...r, applied: !!b.apply });
    }
    if (p === '/api/parts/history' && m === 'GET') { const ref = url.searchParams.get('ref'), l = partHist(); return send(res, 200, (ref ? l.filter(e => e.ref === ref) : l.slice(-1500)).reverse()); }
    if (p === '/api/parts/undo' && m === 'POST') { // one change, or a whole import (batch)
      const b = await readBody(req, 1024), l = partHist(), e = l.find(x => x.id === b.id); if (!e) return send(res, 404, { error: 'That change isn’t in the history any more' });
      const d2 = getParts(), set = b.batch && e.batch ? l.filter(x => x.batch === e.batch) : [e];
      const why = Parts.undo(d2, set); if (why) return send(res, 409, { error: why }); for (const k of ['parts', 'atcs']) for (const x of d2[k]) if (set.some(s => s.ref === x.id)) Object.assign(x, who());
      saveParts(d2, me, '', true); const x = e.before || e.after; act(set.length > 1 ? `Undid ${set.length} changes to the parts library${e.file ? ' from ' + e.file : ''}` : `Undid a change to ${e.kind === 'cats' ? 'the part categories' : e.kind === 'atc' ? 'air tube combination ' + x.code : 'part ' + label(x)}`); return send(res, 200, getParts());
    }
    const jm = /^\/api\/parts\/jobs\/([a-f0-9]{12})$/.exec(p); // schedule, test plan and appliances of a lab request
    if (jm && m === 'PUT') { const r = getLab(jm[1]); if (!r || r.status === 'draft') return send(res, 404, { error: 'That lab request was deleted' }); const b = await readBody(req, 128 * 1024), jobs = getJobs(), old = jobs[r.id] || null;
      if (old && b.updated !== old.updated) return send(res, 409, { error: 'Someone else changed this since you opened it. Close it and open it again to see their changes.' });
      const d2 = getParts(), q = LabJobs.clean(b, old, i => d2.atcs.find(x => x.id === i)); if (q.error) return send(res, 422, q); jobs[r.id] = { ...q.job, ...who() }; writeJSON(F.labJobs, { jobs }); act(`Updated the lab schedule for ${r.no}`); return send(res, 200, jobs[r.id]); }
    if (p === '/api/parts/rules' && m === 'GET') return send(res, 200, getLabRules());
    if (p === '/api/parts/rules' && m === 'PUT') { if (me.role !== 'admin') return send(res, 403, { error: 'Only an admin can change the cell rules' }); const b = await readBody(req, 512 * 1024), cur = getLabRules(); if (b.updated !== cur.updated) return send(res, 409, { error: 'Another admin changed the rules since you opened them. Close this and open it again.' });
      const q = LabTests.cleanRules(b.rules); if (q.error) return send(res, 422, q); const o = { rules: q.rules, ...who() }; writeJSON(F.labRules, o); act('Changed the cell rules of the test log'); return send(res, 200, o); }
    if (p === '/api/parts/people' && m === 'GET') return send(res, 200, users.filter(u => u.role === 'lab' || u.role === 'admin').map(u => u.full || u.name));
    // lab requests a test can be for. The customer is only named to someone who signed in with a password
    if (p === '/api/parts/requests' && m === 'GET') return send(res, 200, (J => allLab().filter(r => r.status !== 'draft' && (r.status !== 'cancelled' || (J[r.id] && J[r.id].apps.length))).sort((a, b) => String(b.sentAt || b.at).localeCompare(String(a.sentAt || a.at))).map(r => ({ id: r.id, no: r.no, status: LAB_ST[r.status], open: r.status !== 'done' && r.status !== 'cancelled', need: r.f.need || '', disp: r.f['dis-ret'] ? 'return' : r.f['dis-scr'] ? 'scrap' : '', job: J[r.id] || null, ...(req.partsOnly ? {} : { co: r.f.co || '' }), rows: labRows(r), fuel: r.f['fuel-2'] ? '#2 Fuel Oil' : r.f['fuel-b100'] ? 'B100 Fuel Oil' : r.f['fuel-other'] || '' })))(getJobs()));
    const tm = /^\/api\/parts\/tests(?:\/([a-f0-9]{10}|export)(?:\/(sign|notes))?)?$/.exec(p); // the test log
    if (tm) {
      const all = getTests(), nm = t => `${t.atc ? t.atc.code + ' on the ' : ''}${t.burner.split('|').pop().toUpperCase()}${t.req ? ` (${t.req.no})` : ''}`, newest = (a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at));
      if (m === 'GET' && !tm[1]) return send(res, 200, all.sort(newest));
      if (m === 'GET' && tm[1] === 'export') { const bn = new Map(bList().map(x => [x.key, x.name])); return send(res, 200, XLSX.buildBook([LabTests.sheet(all.sort(newest), k => bn.get(k) || k.split('|').pop().toUpperCase())]), XL, { 'Content-Disposition': `attachment; filename="lab-tests-${today()}.xlsx"` }); }
      if (tm[2]) { if (m !== 'POST') return send(res, 405, { error: 'Not allowed' }); const b = await readBody(req, 16 * 1024), l = getTests(), t = l.find(x => x.id === tm[1]); if (!t) return send(res, 404, { error: 'That test was deleted' });
        if (tm[2] === 'sign') { if (t.signed) return send(res, 200, t); if (b.updated !== t.updated) return send(res, 409, { error: 'Someone else changed this test since you opened it. Look it over again before you sign it off.' }); if (!t.result) return send(res, 422, { error: 'Mark it Pass or Fail before you sign it off' }); t.signed = { by: me.name, byFull: me.full || me.name, at: new Date().toISOString() }; act(`Signed off a lab test of ${nm(t)}`); }
        else { const x = String(b.text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 2000); if (!x) return send(res, 422, { error: 'Write a note first' }); (t.adds = t.adds || []).push({ by: me.name, byFull: me.full || me.name, at: new Date().toISOString(), text: x }); act(`Added a note to a lab test of ${nm(t)}`); }
        writeJSON(F.labTests, { tests: l }); return send(res, 200, t); }
      if (m === 'DELETE' && me.role !== 'admin') return send(res, 403, { error: 'Only an admin can delete a test' });
      if (m === 'DELETE' && tm[1]) { const x = all.find(y => y.id === tm[1]); if (x) { writeJSON(F.labTests, { tests: all.filter(y => y !== x) }); act(`Deleted a lab test of ${nm(x)}`); } return send(res, 200, { ok: true }); }
      if ((m === 'POST' && !tm[1]) || (m === 'PUT' && tm[1])) {
        const b = await readBody(req, 128 * 1024), l = getTests(), d2 = getParts(), old = tm[1] ? l.find(x => x.id === tm[1]) : null; if (tm[1] && !old) return send(res, 404, { error: 'That test was deleted by someone else' });
        if (old && old.signed) return send(res, 409, { error: 'This test is signed off, so it can’t be changed. Add a note to it instead.' });
        if (old && b.updated !== old.updated) return send(res, 409, { error: 'Someone else changed this test since you opened it. Close it and open it again to see their changes.' });
        const fuel = new Map(getBurners().map(x => [keyOf(x), x.fuel])), r = LabTests.clean(b, old, { fuelOf: k => fuel.get(k), atc: i => d2.atcs.find(x => x.id === i), part: i => d2.parts.find(x => x.id === i), cat: i => (d2.cats.find(x => x.id === i) || {}).name || '', req: i => /^[a-f0-9]{12}$/.test(i) ? getLab(i) : null, hasImg: f => Parts.IMG.test(f) && fs.existsSync(path.join(F.partImgs, f)), rules: getLabRules().rules, lib: (k, bk) => k === 'atc' ? d2.atcs.filter(x => x.burner === bk).map(x => x.code) : users.filter(u => u.role === 'lab' || u.role === 'admin').map(u => u.full || u.name) });
        if (r.error) return send(res, 422, r); const t = { id: old ? old.id : Parts.id(), ...r.test, ...(old && old.adds ? { adds: old.adds } : {}), at: old ? old.at : new Date().toISOString(), ...who() }; if (old) l[l.indexOf(old)] = t; else l.push(t);
        writeJSON(F.labTests, { tests: l }); if (!old || old.by !== me.name || Date.now() - new Date(old.updated) > 30 * 60e3) /* the sheet saves as it's typed: one line in the activity log, not one per cell */ act(`${old ? 'Edited a' : 'Logged a'} lab test of ${nm(t)}${!old && t.result ? ': ' + t.result : ''}`); return send(res, old ? 200 : 201, t);
      }
      return send(res, 405, { error: 'Not allowed' });
    }
    const am = /^\/api\/parts\/atc(?:\/([a-f0-9]{10}))?$/.exec(p); // air tube combinations
    if (am) {
      const old = am[1] ? db.atcs.find(x => x.id === am[1]) : null, nm = a => `${a.code} (${a.burner.split('|').pop().toUpperCase()})`;
      if (m === 'DELETE' && am[1]) { if (old) { db.atcs = db.atcs.filter(x => x !== old); saveParts(db, me); act(`Deleted air tube combination ${nm(old)}`); } return send(res, 200, { ok: true }); }
      if (!((m === 'POST' && !am[1]) || (m === 'PUT' && am[1]))) return send(res, 405, { error: 'Not allowed' });
      const b = await readBody(req, 32 * 1024), d2 = getParts(), cur = am[1] ? d2.atcs.find(x => x.id === am[1]) : null; if (am[1] && !cur) return send(res, 404, { error: 'That combination was deleted by someone else' });
      if (cur && b.updated !== cur.updated) return send(res, 409, { error: 'Someone else changed this combination since you opened it. Close it and open it again to see their changes.' });
      const fuel = new Map(getBurners().map(x => [keyOf(x), x.fuel])), r = Parts.cleanAtc(b, d2, cur, k => fuel.get(k)); if (r.error) return send(res, 422, r);
      const atc = { id: cur ? cur.id : Parts.id(), ...r.atc, ...who() }; if (cur) d2.atcs[d2.atcs.indexOf(cur)] = atc; else d2.atcs.push(atc);
      saveParts(d2, me); act(`${cur ? 'Edited' : 'Added'} air tube combination ${nm(atc)}`); return send(res, cur ? 200 : 201, atc);
    }
    const pm = p === '/api/parts' ? ['', ''] : /^\/api\/parts\/([a-f0-9]{10})$/.exec(p); if (!pm) return send(res, 404, { error: 'Not found' });
    if ((m === 'POST' && !pm[1]) || (m === 'PUT' && pm[1])) {
      const b = await readBody(req, 128 * 1024), d2 = getParts(), old = pm[1] ? d2.parts.find(x => x.id === pm[1]) : null; if (pm[1] && !old) return send(res, 404, { error: 'That part was deleted by someone else' });
      if (old && b.updated !== old.updated) return send(res, 409, { error: 'Someone else changed this part since you opened it. Close it and open it again to see their changes.' });
      const fuel = new Map(getBurners().map(x => [keyOf(x), x.fuel])), r = Parts.clean(b, d2, old, [...fuel.keys()], f => fs.existsSync(path.join(F.partImgs, f)), k => fuel.get(k)); if (r.error) return send(res, 422, r);
      const part = { id: old ? old.id : Parts.id(), ...r.part, at: old ? old.at : new Date().toISOString(), ...who() }; if (old) d2.parts[d2.parts.indexOf(old)] = part; else d2.parts.push(part);
      saveParts(d2, me); act(`${old ? 'Edited' : 'Added'} part ${label(part)} (${catName(part.cat)})`); return send(res, old ? 200 : 201, part);
    }
    if (m === 'DELETE' && pm[1]) { const x = db.parts.find(y => y.id === pm[1]); if (!x) return send(res, 200, { ok: true }); const use = Parts.usedIn(db, x.id); if (use.length) return send(res, 409, { error: `It’s in air tube combination${use.length > 1 ? 's' : ''} ${use.map(a => a.code).join(', ')}. Take it out of ${use.length > 1 ? 'those' : 'that'} first.` }); db.parts = db.parts.filter(y => y !== x); saveParts(db, me); act(`Deleted part ${label(x)} (${catName(x.cat)})`); return send(res, 200, { ok: true }); }
    return send(res, 405, { error: 'Not allowed' });
  }
  // ----- application lab requests -----
  if (p === '/api/lab' && m === 'GET') return send(res, 200, allLab().filter(r => canSeeLab(me, r)).map(r => labSum(r, me)).sort((a, b) => String(b.sentAt || b.at).localeCompare(String(a.sentAt || a.at))));
  if (p === '/api/lab' && m === 'POST') { // a new draft
    const b = (await readBody(req, 128 * 1024)) || {}, f = LabForm.clean(b.f), r = { id: crypto.randomBytes(6).toString('hex'), no: labNext(), by: me.name, byFull: me.full || me.name, at: new Date().toISOString(), status: 'draft', f, files: [], notes: [], log: [] };
    if (!isLab(me)) delete f.prj; saveLab(r); act(`Started lab request ${r.no}${f.co ? ' for ' + f.co : ''}`); return send(res, 201, labView(r, me));
  }
  const lm = /^\/api\/lab\/([a-f0-9]{12})(?:\/(submit|status|notes|files|pdf|print)(?:\/([a-f0-9]{10}))?)?$/.exec(p);
  if (lm) {
    let r = getLab(lm[1]); if (!r || !canSeeLab(me, r)) return send(res, 404, { error: 'No such lab request' }); const what = lm[2] || '', now = new Date().toISOString();
    if (!what && m === 'GET') return send(res, 200, labView(r, me));
    if (what === 'print' && m === 'GET') return send(res, 200, `<!doctype html><html><head><meta charset="utf-8"><title>${r.no}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="${LabForm.FONTS}" rel="stylesheet"><style>@page{size:letter;margin:0}body{margin:0}${LabForm.CSS}</style></head><body>${LabForm.html(r, { print: true })}</body></html>`, 'text/html; charset=utf-8');
    if (what === 'pdf' && m === 'GET') { let pdf; try { pdf = await labPdf(r, me); } catch (e) { console.error('Lab PDF:', e.message); return send(res, 502, { error: 'Could not build the PDF: ' + e.message }); } return send(res, 200, pdf, 'application/pdf', { 'Content-Disposition': `attachment; filename="${labPdfName(r)}"` }); }
    if (!what && m === 'PUT') { // the boxes. The person who made it (until the lab starts), or an admin; the lab fills in the project number
      const b = (await readBody(req, 128 * 1024)) || {}, f = LabForm.clean(b.f); r = getLab(r.id); if (!r) return send(res, 404, { error: 'No such lab request' });
      if (!canEditLab(me, r)) { if (!isLab(me)) return send(res, 409, { error: 'The lab has started on this request, so it can’t be changed. Send them a message instead.' }); if (f.prj) r.f.prj = f.prj; else delete r.f.prj; }
      else { if (b.updated && b.updated !== r.updated) return send(res, 409, { error: 'Someone else changed this request since you opened it. Reload to see their changes.' }); if (!isLab(me)) { if (r.f.prj) f.prj = r.f.prj; else delete f.prj; } r.f = f; }
      saveLab(r); return send(res, 200, labView(r, me));
    }
    if (!what && m === 'DELETE') { if (me.role !== 'admin' && !(r.by === me.name && r.status === 'draft')) return send(res, 403, { error: 'Only an admin can delete a request that was sent to the lab' });
      for (const x of r.files || []) fs.rmSync(path.join(F.lab, 'files', path.basename(x.file)), { force: true }); fs.unlinkSync(labFile(r.id)); act(`Deleted lab request ${r.no}`); return send(res, 200, { ok: true }); }
    if (what === 'submit' && m === 'POST') { await readBody(req, 1024); if (!(r.by === me.name || me.role === 'admin')) return send(res, 403, { error: 'Only the person who made it can send it' }); if (!['draft', 'info'].includes(r.status)) return send(res, 409, { error: 'It’s already with the lab' });
      const miss = LabForm.missing(r.f); if (miss.length) return send(res, 422, { error: `Fill in ${miss.length < 2 ? miss[0] : miss.slice(0, -1).join(', ') + ' and ' + miss[miss.length - 1]} first.`, miss });
      const again = r.status === 'info'; r.status = 'submitted'; if (!r.sentAt) r.sentAt = now; (r.log = r.log || []).push({ at: now, by: me.name, byFull: me.full || me.name, status: 'submitted' }); saveLab(r); act(`${again ? 'Sent lab request ' + r.no + ' back to the lab' : 'Submitted lab request ' + r.no}${r.f.co ? ' for ' + r.f.co : ''}`);
      const t = await labTell(r, me, true, again ? 'Lab request updated' : 'New lab request', '', true); return send(res, 200, { ...labView(getLab(r.id) || r, me), ...t }); }
    if (what === 'status' && m === 'POST') { const b = (await readBody(req, 4096)) || {}, st = String(b.status || ''); if (!isLab(me)) return send(res, 403, { error: 'Only the lab can change the status' }); if (!LAB_ST[st] || st === 'draft') return send(res, 422, { error: 'Pick a status' }); if (r.status === 'draft') return send(res, 409, { error: 'It hasn’t been submitted yet' }); if (st === r.status) return send(res, 200, labView(r, me));
      r.status = st; (r.log = r.log || []).push({ at: now, by: me.name, byFull: me.full || me.name, status: st }); saveLab(r); act(`Lab request ${r.no}: ${LAB_ST[st]}`); const last = (r.notes || []).slice(-1)[0];
      const t = r.by !== me.name ? await labTell(r, me, false, { info: 'The lab needs more information', progress: 'The lab started your request', done: 'Lab request completed', cancelled: 'Lab request cancelled', submitted: 'Lab request set back to Submitted' }[st], last && last.by === me.name && (st === 'info' || st === 'done') ? last.text : '') : {}; return send(res, 200, { ...labView(r, me), ...t }); }
    if (what === 'notes' && m === 'POST') { const b = (await readBody(req, 16 * 1024)) || {}, t = String(b.text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 2000); if (!t) return send(res, 422, { error: 'Write a message first' }); r = getLab(r.id);
      (r.notes = r.notes || []).push({ id: crypto.randomBytes(4).toString('hex'), by: me.name, byFull: me.full || me.name, at: now, text: t }); r.notes = r.notes.slice(-300); saveLab(r); if (r.status !== 'draft') labTell(r, me, r.by === me.name, 'Message about a lab request', t).catch(() => {}); return send(res, 200, labView(r, me)); }
    if (what === 'files' && !lm[3] && m === 'POST') { const b = (await readBody(req, 21 * 1024 * 1024)) || {}, name = String(b.name || '').replace(/[^\w .()&+,-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(-100), ext = name.split('.').pop().toLowerCase(), buf = Buffer.from(String(b.data || ''), 'base64');
      if (!canEditLab(me, r) && !isLab(me)) return send(res, 409, { error: 'The lab has started on this request. Send them a message instead.' }); if (!name.includes('.') || !LAB_TYPES[ext]) return send(res, 422, { error: 'That kind of file can’t be attached. Use a PDF, picture, Office file, drawing or .zip.' }); if (!buf.length) return send(res, 422, { error: 'That file is empty' }); if (buf.length > 15 * 1024 * 1024) return send(res, 413, { error: 'Each file must be 15 MB or smaller' });
      r = getLab(r.id); if ((r.files || []).length >= 20) return send(res, 422, { error: '20 files is the most for one request' }); const id = crypto.randomBytes(5).toString('hex'), file = `${r.id}-${id}.${ext}`; fs.writeFileSync(path.join(F.lab, 'files', file), buf); (r.files = r.files || []).push({ id, file, name, size: buf.length, by: me.name, byFull: me.full || me.name, at: now }); saveLab(r); return send(res, 200, labView(r, me)); }
    if (what === 'files' && lm[3]) { const x = (r.files || []).find(y => y.id === lm[3]); if (!x) return send(res, 404, { error: 'No such file' }); const f = path.join(F.lab, 'files', path.basename(x.file));
      if (m === 'GET' && url.searchParams.get('table') && fs.existsSync(f)) { // a spreadsheet as rows, to look at in the page
        if (!/\.(xlsx|csv)$/i.test(x.name)) return send(res, 422, { error: 'Only .xlsx and .csv files can be shown here' }); const buf = fs.readFileSync(f);
        try { if (/xlsx$/i.test(x.name)) return send(res, 200, XRead.readBook(buf)); const rows = XRead.readCsv(buf.toString('utf8')); const num = v => /^\s*[-($]*[\d,]*\.?\d+[)%]?\s*$/.test(v), head = rows.length > 1 && rows[0].some(v => v) && !rows[0].some(v => num(v));
          return send(res, 200, { looks: [{}, { b: 1, bg: '#eef2f7' }], sheets: [{ name: x.name.replace(/\.csv$/i, ''), rows: rows.slice(0, 2000).map((r, i) => r.slice(0, 100).map(v => v === '' ? '' : head && !i ? [v, 1] : num(v) ? [v, 0, 1] : [v, 0])), total: rows.length, widths: [], hide: [], skip: [], merges: [], freeze: head, lines: true }] }); }
        catch (e) { return send(res, 422, { error: 'This spreadsheet couldn’t be read. Download it to open it in Excel.' }); } }
      if (m === 'GET') return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), LAB_TYPES[x.name.split('.').pop().toLowerCase()] || 'application/octet-stream', { 'Content-Disposition': `${url.searchParams.get('view') && /\.(pdf|png|jpe?g|gif|webp)$/i.test(x.name) ? 'inline' : 'attachment'}; filename="${x.name}"`, 'X-Content-Type-Options': 'nosniff' }) : send(res, 404, { error: 'That file is missing from the server' });
      if (m === 'DELETE') { if (me.role !== 'admin' && (x.by !== me.name || (!canEditLab(me, r) && !isLab(me)))) return send(res, 403, { error: 'Only the person who added it can remove it' }); r.files = r.files.filter(y => y !== x); fs.rmSync(f, { force: true }); saveLab(r); return send(res, 200, labView(r, me)); } }
    return send(res, 405, { error: 'Not allowed' });
  }

  if (p === '/api/push/key' && m === 'GET') return send(res, 200, { key: Push.b64u(Push.publicKey(VAPID)) });
  if (p === '/api/push/subscribe' && m === 'POST') {
    const b = await readBody(req, 8192), s = b.sub || {};
    if (!Push.okEndpoint(s.endpoint) || !s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') return send(res, 422, { error: 'Bad subscription' });
    const list = getSubs().filter(x => x.endpoint !== s.endpoint);
    list.push({ user: me.name, endpoint: String(s.endpoint).slice(0, 1000), keys: { p256dh: s.keys.p256dh.slice(0, 200), auth: s.keys.auth.slice(0, 100) },
      device: String(b.device || '').slice(0, 80), added: new Date().toISOString() });
    writeJSON(F.push, list.slice(-500)); return send(res, 200, { ok: true, devices: list.filter(x => x.user === me.name).length });
  }
  if (p === '/api/push/unsubscribe' && m === 'POST') {
    const b = await readBody(req, 4096), list = getSubs();
    writeJSON(F.push, list.filter(x => !(x.endpoint === b.endpoint && x.user === me.name))); return send(res, 200, { ok: true });
  }
  if (p === '/api/push/test' && m === 'POST') {
    const mine = getSubs().filter(s => s.user === me.name);
    if (!mine.length) return send(res, 404, { error: 'Notifications aren’t turned on for any of your devices yet' });
    const rs = await Promise.all(mine.map(s => Push.send(VAPID, pushContact(), s, { title: 'Burner Matrix', body: 'Notifications are working on this device.', url: '/' }).catch(e => ({ ok: false, error: e.message }))));
    const gone = new Set(mine.filter((s, i) => rs[i].gone).map(s => s.endpoint)); if (gone.size) writeJSON(F.push, getSubs().filter(s => !gone.has(s.endpoint)));
    const ok = rs.filter(r => r.ok).length;
    return ok ? send(res, 200, { ok, of: mine.length }) : send(res, 502, { error: 'The push service didn’t accept it' + (rs[0] && (rs[0].status ? ` (HTTP ${rs[0].status})` : rs[0].error ? ` (${rs[0].error})` : '')) });
  }
  // next RFQ sequence number for the day (shared by every rep using this server)
  if (p === '/api/rfq-seq' && m === 'POST') {
    const { date = '' } = await readBody(req, 256);
    if (!/^\d{6}$/.test(String(date))) return send(res, 400, { error: 'Bad date' });
    // one counter per day (kept for the last 14 days) so reps in different time zones near midnight never share a number
    const f = path.join(DATA, 'rfq-seq.json');
    const cur = readJSON(f, {});
    const days = cur.days && typeof cur.days === 'object' ? cur.days : (cur.date ? { [cur.date]: cur.n || 0 } : {});
    const n = (+days[date] || 0) + 1;
    days[date] = n;
    const keep = Object.keys(days).sort().slice(-14);
    writeJSON(f, { days: Object.fromEntries(keep.map(k => [k, days[k]])) });
    return send(res, 200, { date, n });
  }
  // ----- RFQs: reps see their own, editors and admins see everyone's -----
  if (p === '/api/rfqs' && m === 'GET') {
    const list = allRfqs().filter(r => canSee(me, r)).map(r => rfqSummary(r, me)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return send(res, 200, list);
  }
  if (p === '/api/rfqs/export.xlsx' && m === 'GET') { // everything the user can see, as a spreadsheet
    const all = allRfqs().filter(r => canSee(me, r)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const F_ = (r, k) => r.fields[k] || '';
    const STL = { '': 'Draft', sent: 'Emailed', quoted: 'Quoted', won: 'Won', lost: 'Lost' };
    const cols = [
      ['RFQ #', 16], ['Date', 11, 'date'], ['Rep', 18], ['Status', 10], ['Status date', 11, 'date'], ['Quote value', 13, 'money'], ['Lost reason', 20], ['Lost note', 30],
      ['Follow-up due', 13], ['Days idle', 9, 'number'], ['Emailed on', 11, 'date'], ['Emailed to', 28],
      ['Company', 28], ['Contact', 20], ['Phone', 15], ['Email', 26], ['Project / job', 28], ['Site address', 34], ['Quantity', 9], ['Required by', 13], ['Customer ref / PO', 16],
      ['Burner brand', 12], ['Burner model', 16], ['Fuel', 6], ['Appliance make / model', 24], ['Appliance type', 20], ['Required input', 20], ['Fuel type', 18], ['Power on site', 18],
      ['Voltage', 16], ['Firing mode', 12], ['Gas train', 14], ['Gas train direction', 12], ['Mounting', 16], ['Air tube length', 14], ['Insertion depth', 14], ['Control', 14], ['Pump type', 18], ['External valve', 18], ['Controls / panel', 20], ['Other options', 20], ['Burner-specific boxes', 30], ['Other add-ons', 24], ['Notes', 40],
      ['Quote #', 14], ['Quoted by', 18], ['Quoted on', 11, 'date'], ['Comments', 10, 'number'],
    ].map(([header, width, type]) => ({ header, width, type }));
    const rows = all.map(r => { const s = rfqSummary(r), last = (r.sends || []).slice(-1)[0];
      const st = r.status || (last ? 'sent' : '');
      return [r.no, r.date, r.byFull || r.by, STL[st] || st, r.statusAt || '', s.value, s.lostReason, s.lostNote,
        s.followUp ? 'Yes' : '', st === 'sent' || st === 'quoted' ? s.idleDays : '', last ? last.at : '', last ? last.to.join(', ') : '',
        F_(r, 'q-co'), F_(r, 'q-ct'), F_(r, 'q-ph'), F_(r, 'q-em'), F_(r, 'q-job'), F_(r, 'q-addr'), F_(r, 'q-qty'), F_(r, 'q-need'), F_(r, 'q-po'),
        r.burner.brand, r.burner.name, r.burner.fuel, F_(r, 'q-app'), F_(r, 'q-type'), F_(r, 'q-rate'), F_(r, 'q-fuel'), F_(r, 'q-pwr'),
        F_(r, 'q-v'), F_(r, 'q-m'), F_(r, 'q-gt'), F_(r, 'q-gtd'), F_(r, 'q-mount'), F_(r, 'q-tube'), F_(r, 'q-ins'), F_(r, 'q-ctlw'), F_(r, 'q-pump'), F_(r, 'q-oval'), F_(r, 'q-ctl'), F_(r, 'q-opt'), extraBoxes(r), F_(r, 'q-addo'), F_(r, 'q-notes'),
        r.quote ? r.quote.no || '' : '', r.quote ? r.quote.byFull || r.quote.by : '', r.quote ? r.quote.at : '', (r.comments || []).length]; });
    const name = `RFQs-${new Date().toISOString().slice(0, 10)}.xlsx`;
    return send(res, 200, XLSX.build({ sheet: 'RFQs', cols, rows }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'Content-Disposition': `attachment; filename="${name}"` });
  }
  if (p === '/api/customers' && m === 'GET') { // address book + per-customer totals: saved customers + everyone's RFQs (newest details win)
    const by = new Map(), staff = me.role !== 'rep', saved = getCustomers();
    for (const r of allRfqs().filter(r => !hiddenDraft(me, r)).sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
      const co = String(r.fields['q-co'] || '').trim(); if (!co) continue;
      const k = custKey(co), c = by.get(k) || { company: co, address: '', contacts: new Map(), rfqs: 0, won: 0, lost: 0, valueWon: 0, last: '', lastBurner: '', mine: 0 };
      c.company = co; if (r.fields['q-addr']) c.address = r.fields['q-addr'];
      const ct = String(r.fields['q-ct'] || '').trim();
      if (ct) { const p0 = c.contacts.get(ct.toLowerCase()) || {}; c.contacts.delete(ct.toLowerCase()); c.contacts.set(ct.toLowerCase(), { name: ct, phone: r.fields['q-ph'] || p0.phone || '', email: r.fields['q-em'] || p0.email || '', at: r.date }); }
      const st = effSt(r); c.rfqs++; if (st === 'won') { c.won++; if (typeof r.value === 'number' && (staff || r.by === me.name)) c.valueWon += r.value; } if (st === 'lost') c.lost++;
      c.last = r.date; c.lastBurner = `${r.burner.brand} ${r.burner.name}`; if (r.by === me.name) c.mine++;
      by.set(k, c);
    }
    const out = [...by.entries()].map(([k, c]) => ({ key: k, ...c, contacts: [...c.contacts.values()].reverse() }));
    for (const sc of saved) { // saved details: their address and contacts come first; RFQ contacts not already listed follow
      const k = custKey(sc.company); let c = out.find(x => x.key === k);
      if (!c) out.push(c = { key: k, company: sc.company, address: '', contacts: [], rfqs: 0, won: 0, lost: 0, valueWon: 0, last: '', lastBurner: '', mine: 0 });
      if (sc.address) c.address = sc.address;
      const names = new Set(sc.contacts.map(x => x.name.toLowerCase())), hid = sc.hidden && typeof sc.hidden === 'object' ? sc.hidden : {};
      c.contacts = [...sc.contacts.map(x => { const r = c.contacts.find(y => y.name.toLowerCase() === x.name.toLowerCase()) || {}; return { name: x.name, phone: x.phone || r.phone || '', email: x.email || r.email || '' }; }),
        // RFQ contacts someone removed stay hidden unless an RFQ made after the removal uses them again
        ...c.contacts.filter(x => !names.has(x.name.toLowerCase()) && !(hid[x.name.toLowerCase()] && String(x.at) <= hid[x.name.toLowerCase()]))];
      if (me.role === 'admin') c.level = sc.level || '';
      Object.assign(c, { saved: true, notes: sc.notes || '', addedBy: sc.byFull || sc.by, added: sc.added, canEdit: staff || sc.by === me.name || c.mine > 0 });
    }
    const hid = getCustHidden(); if (me.role === 'lab') for (const c of out) { for (const k of ['rfqs', 'won', 'lost', 'valueWon', 'lastBurner', 'mine', 'notes', 'level']) delete c[k]; c.canEdit = false; c.saved = true; }
    for (const c of out) { if (!c.saved) c.canEdit = true; c.hiddenAt = hid[c.key] && !(String(c.last) > hid[c.key].at || String(c.added || '') > hid[c.key].at) ? hid[c.key].at : ''; delete c.key; c.contacts = c.contacts.map(({ at, ...x }) => x); }
    return send(res, 200, out.filter(c => !c.hiddenAt).sort((a, b) => a.company.localeCompare(b.company)));
  }
  if (p === '/api/customers' && (m === 'POST' || m === 'PUT')) { // add a customer, or save/edit the details of one
    const b = (await readBody(req, 64 * 1024)) || {}, list = getCustomers();
    const v = cleanCustomer(b); if (v.error) return send(res, 422, v);
    if (me.role === 'admin' && b.level !== undefined) { const l = String(b.level || ''); if (l && !priceLevels().some(x => x.id === l)) return send(res, 422, { error: 'Pick a price tier from the list' }); v.level = l; }
    const staff = me.role !== 'rep', k = custKey(v.company), now = new Date().toISOString();
    const rfqNames = new Set(allRfqs().map(r => custKey(r.fields['q-co'])).filter(Boolean));
    if (m === 'POST') {
      const hd0 = getCustHidden();
      const ex = list.find(c => custKey(c.company) === k) || (rfqNames.has(k) && !hd0[k] && { company: String(allRfqs().find(r => custKey(r.fields['q-co']) === k).fields['q-co']).trim() });
      if (ex) return send(res, 409, { error: `${ex.company} is already in the customer list. Open it to change its details.`, company: ex.company });
      list.push({ ...v, by: me.name, byFull: me.full || me.name, added: now, updated: now });
      const hd = getCustHidden(); if (hd[k]) { delete hd[k]; writeJSON(F.custHidden, hd); }
      saveCustomers(list); act(`Added customer ${v.company}`); return send(res, 201, { ok: true, company: v.company });
    }
    const ok_ = custKey(b.original || v.company), i = list.findIndex(c => custKey(c.company) === ok_);
    if (i < 0 && !rfqNames.has(ok_)) return send(res, 404, { error: 'No such customer' });
    const quoted = k2 => allRfqs().some(r => r.by === me.name && custKey(r.fields['q-co']) === k2);
    if (i >= 0 && !staff && list[i].by !== me.name && !quoted(ok_)) return send(res, 403, { error: 'Only the person who added this customer, a rep who has quoted it, an editor or an admin can change it.' });
    if (k !== ok_) { // renaming is only for customers with no RFQs yet (RFQs keep the name they were made with)
      if (rfqNames.has(ok_)) return send(res, 409, { error: 'This customer already has RFQs, so its name can’t be changed here.' });
      if (list.some((c, j) => j !== i && custKey(c.company) === k) || rfqNames.has(k)) return send(res, 409, { error: `${v.company} is already in the customer list.` });
    }
    const hidden = { ...((i >= 0 && list[i].hidden) || {}) };
    for (const n of (Array.isArray(b.removed) ? b.removed : []).slice(0, 50)) { const k2 = String(n || '').trim().toLowerCase().slice(0, 80); if (k2) hidden[k2] = now; }
    for (const x of v.contacts) delete hidden[x.name.toLowerCase()]; // typed back in = shown again
    v.hidden = hidden;
    if (k !== ok_) moveSpecials(b.original, v.company);
    if (i >= 0) list[i] = { ...list[i], ...v, updated: now, updatedBy: me.name };
    else list.push({ ...v, by: me.name, byFull: me.full || me.name, added: now, updated: now });
    saveCustomers(list); return send(res, 200, { ok: true, company: v.company });
  }
  if (p === '/api/customers' && m === 'DELETE') { // removes the saved details only; RFQs (and the customer, if it has any) stay
    const b = (await readBody(req, 4096)) || {}, list = getCustomers(), k = custKey(b.company), i = list.findIndex(c => custKey(c.company) === k);
    if (i < 0) return send(res, 404, { error: 'No saved details for that customer' });
    if (me.role === 'rep' && list[i].by !== me.name && !allRfqs().some(r => r.by === me.name && custKey(r.fields['q-co']) === k)) return send(res, 403, { error: 'Only the person who added this customer, a rep who has quoted it, an editor or an admin can remove it.' });
    act(`Removed saved details for customer ${list[i].company}`); list.splice(i, 1); saveCustomers(list); return send(res, 200, { ok: true });
  }
  if (p === '/api/customers/delete' && m === 'POST') { // delete a customer; one with RFQs either moves them to another customer or is hidden
    const b = (await readBody(req, 4096)) || {}, co = String(b.company || '').trim(), k = custKey(co), list = getCustomers(), now = new Date().toISOString();
    if (!k) return send(res, 422, { error: 'Which customer?' });
    const rf = allRfqs().filter(r => custKey(r.fields['q-co']) === k), i = list.findIndex(c => custKey(c.company) === k);
    if (!rf.length && i < 0) return send(res, 404, { error: 'No such customer' });
    if (rf.length && !canEditData(me)) return send(res, 403, { error: `${co} has ${rf.length} RFQ${rf.length > 1 ? 's' : ''}. Only an editor or admin can delete it.` });
    if (!rf.length && me.role === 'rep' && list[i].by !== me.name) return send(res, 403, { error: 'Only the person who added this customer, an editor or an admin can delete it.' });
    let to = String(b.moveTo || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120); const tk = custKey(to);
    if (tk) { const ex = list.find(c => custKey(c.company) === tk); const exR = !ex && allRfqs().filter(r => custKey(r.fields['q-co']) === tk).sort((a, c) => String(c.date).localeCompare(String(a.date)))[0];
      if (ex) to = ex.company; else if (exR) to = String(exR.fields['q-co']).trim(); } // keep the target's own spelling
    if (to && tk === k) return send(res, 422, { error: 'Pick a different customer to move the RFQs to.' });
    let moved = 0;
    if (to) {
      for (const r0 of rf) { const r = getRfq(r0.id); if (!r) continue; (r.coLog = r.coLog || []).push({ at: now, by: me.name, from: r.fields['q-co'], to }); r.fields['q-co'] = to; writeJSON(rfqFile(r.id), r); moved++; }
      if (i >= 0) { // the saved contacts, address and notes go with them
        const src = list[i]; let j = list.findIndex(c => custKey(c.company) === tk);
        if (j < 0) { list.push({ company: to, address: '', contacts: [], notes: '', by: me.name, byFull: me.full || me.name, added: now, updated: now }); j = list.length - 1; }
        const t = list[j], have = new Set(t.contacts.map(x => x.name.toLowerCase()));
        t.contacts = [...t.contacts, ...src.contacts.filter(x => !have.has(x.name.toLowerCase()))].slice(0, 20);
        if (!t.address && src.address) t.address = src.address;
        if (src.notes && !String(t.notes || '').includes(src.notes)) t.notes = [t.notes, src.notes].filter(Boolean).join('\n').slice(0, 1000);
        t.updated = now; t.updatedBy = me.name;
      }
      const hd = getCustHidden(); if (hd[tk]) { delete hd[tk]; writeJSON(F.custHidden, hd); }
    } else if (rf.length) { const hd = getCustHidden(); hd[k] = { at: now, by: me.name, company: co }; writeJSON(F.custHidden, hd); }
    moveSpecials(co, to); if (to) for (const r of allLab()) if (custKey(r.f.co) === k) { r.f.co = to; writeJSON(labFile(r.id), r); }
    const keep = list.filter(c => custKey(c.company) !== k); if (keep.length !== list.length || to) saveCustomers(keep);
    act(`Deleted customer ${co}${to ? ` (moved ${moved} RFQ${moved === 1 ? '' : 's'} to ${to})` : rf.length ? ` (hidden; its ${rf.length} RFQ${rf.length > 1 ? 's' : ''} kept the name)` : ''}`);
    return send(res, 200, { ok: true, moved, hidden: !to && rf.length > 0 });
  }
  if (p === '/api/customers/history' && m === 'GET') { // every RFQ for one customer; others' RFQs are summary-only for reps
    const k = custKey(url.searchParams.get('company'));
    if (!k) return send(res, 400, { error: 'Missing company' });
    const rows = allRfqs().filter(r => custKey(r.fields['q-co']) === k && !hiddenDraft(me, r)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const sc = getCustomers().find(c => custKey(c.company) === k);
    if (!rows.length && !sc) return send(res, 404, { error: 'No such customer' });
    return send(res, 200, { company: rows.length ? String(rows[0].fields['q-co']).trim() : sc.company, rfqs: rows.map(r => canSee(me, r) ? { ...rfqSummary(r), open: true } : limitedRfq(r)) });
  }
  if (p === '/api/customers/recent' && m === 'GET') { // for the duplicate warning: same customer in the last 90 days
    const k = custKey(url.searchParams.get('company')), skip = url.searchParams.get('exclude') || '', since = Date.now() - 90 * 864e5;
    if (!k) return send(res, 200, []);
    return send(res, 200, allRfqs().filter(r => r.id !== skip && custKey(r.fields['q-co']) === k && Date.parse(r.date) >= since && !hiddenDraft(me, r))
      .sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 5).map(r => ({ ...limitedRfq(r), mine: r.by === me.name })));
  }
  if (p === '/api/rfqs' && m === 'POST') { // create
    const b = Schema.splitRFQ(await readBody(req, 512 * 1024) || {}); // (copies of older RFQs, or a page left open)
    const burner = b.burner && typeof b.burner === 'object' ? b.burner : null;
    if (!burner || Schema.check(burner).length) return send(res, 422, { error: 'Missing or invalid burner' });
    const no = String(b.no || '').slice(0, 40);
    if (!/^[0-9A-Za-z-]{6,40}$/.test(no)) return send(res, 422, { error: 'Bad RFQ number' });
    const now = new Date().toISOString();
    const r = { id: crypto.randomBytes(6).toString('hex'), no, date: now, updated: now, by: me.name, byFull: me.full || '',
      burner, fit: ['ok', 'min', 'max', 'out'].includes(b.fit) ? b.fit : '', fields: cleanFields(b.fields), sends: [],
      locks: Array.isArray(b.locks) ? b.locks.filter(k => /^q-[a-z0-9-]{1,20}$/.test(k)).slice(0, 10) : [] };
    // step-down transformer note: follows the voltage picked on the RFQ
    const xf = typeof b.xfmr === 'string' ? b.xfmr.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400) : '';
    if (xf) r.xfmr = xf;
    // what was ticked on the matrix that the RFQ form doesn't ask again (used to match a price): UL class and 50 Hz supplies
    const sl = b.sel && typeof b.sel === 'object' ? b.sel : {};
    r.sel = { ul: Schema.UL_CLASSES.includes(sl.ul) ? sl.ul : '', hz50: Array.isArray(sl.hz50) ? sl.hz50.filter(v => v === '120').slice(0, 1) : [] };
    if (sl.std && typeof sl.std === 'object') { const st = Object.entries(sl.std).filter(([q, v]) => /^q-[a-z0-9-]{1,20}$/.test(q) && typeof v === 'string' && v).slice(0, 40).map(([q, v]) => [q, v.slice(0, 200)]); if (st.length) r.sel.std = Object.fromEntries(st); } // which choices were this burner's standard then
    writeJSON(rfqFile(r.id), r);
    return send(res, 200, r);
  }
  if (p === '/api/rfqs/bulk' && m === 'POST') { // the same change to several RFQs at once: mark lost, followed up, archive / unarchive
    const b = (await readBody(req, 64 * 1024)) || {}, ids = Array.isArray(b.ids) ? b.ids.filter(x => typeof x === 'string').slice(0, 500) : [];
    if (!['lost', 'followup', 'archive', 'unarchive'].includes(b.action)) return send(res, 422, { error: 'Unknown action' });
    if (b.action === 'lost' && !LOST_REASONS.includes(b.lostReason)) return send(res, 422, { error: 'Pick a lost reason' });
    const now = new Date().toISOString(), out = []; let skipped = 0;
    for (const id of ids) {
      const r = /^[\w-]+$/.test(id) ? getRfq(id) : null;
      if (!canSee(me, r) || (me.role === 'rep' && r.by !== me.name)) { skipped++; continue; }
      if (b.action === 'followup') { if (!followUp(r).followUp) { skipped++; continue; } r.followedUpAt = now; (r.followLog = r.followLog || []).push({ at: now, by: me.name }); }
      else if (b.action === 'lost') { if (r.status === 'won' || r.status === 'lost') { skipped++; continue; } r.status = 'lost'; r.lostReason = b.lostReason; r.lostNote = String(b.lostNote || '').trim().slice(0, 500); r.statusAt = now; r.statusBy = me.name;
        (r.statusLog = r.statusLog || []).push({ at: now, by: me.name, status: 'lost', value: r.value, lostReason: r.lostReason }); }
      else { if (!!r.archived === (b.action === 'archive')) { skipped++; continue; } r.archived = b.action === 'archive'; }
      if (r.by === me.name) r.seen = { ...(r.seen || {}), [me.name]: now };
      writeJSON(rfqFile(r.id), r); out.push(rfqSummary(r, me));
    }
    if (out.length) act(`${{ lost: 'Marked lost (' + b.lostReason + ')', followup: 'Marked followed up', archive: 'Archived', unarchive: 'Unarchived' }[b.action]}: ${out.map(x => x.no).join(', ')}`);
    return send(res, 200, { changed: out, skipped });
  }
  if (p === '/api/quote-next' && m === 'GET') return ['admin', 'editor', 'quoter'].includes(me.role) ? send(res, 200, { no: nextQuoteNo() }) : send(res, 403, { error: 'Only people who quote can see this' });
  if (p === '/api/quote-templates') { // saved price + note for common quotes (quoters and admins)
    if (!canQuote(me)) return send(res, 403, { error: 'Only quoters and admins use quote templates' });
    if (m === 'GET') return send(res, 200, getTpl());
    const b = (await readBody(req, 16 * 1024)) || {}, list = getTpl();
    if (m === 'DELETE') { const i = list.findIndex(t => t.id === b.id); if (i < 0) return send(res, 404, { error: 'Template not found' }); act(`Deleted quote template "${list[i].name}"`); list.splice(i, 1); writeJSON(F.qtpl, list); return send(res, 200, { ok: true }); }
    if (m === 'POST') {
      const name = String(b.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
      if (!name) return send(res, 422, { error: 'Give the template a name' });
      let value = null;
      if (b.value !== undefined && b.value !== null && String(b.value).trim() !== '') { value = Number(String(b.value).replace(/[$,\s]/g, '')); if (!isFinite(value) || value < 0 || value > 1e9) return send(res, 422, { error: 'Price must be a dollar amount' }); value = Math.round(value * 100) / 100; }
      const t = { id: crypto.randomBytes(5).toString('hex'), name, burner: String(b.burner || '').toLowerCase().slice(0, 80), value,
        note: String(b.note || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000), by: me.name, at: new Date().toISOString() };
      const i = list.findIndex(x => x.id === b.id || x.name.toLowerCase() === name.toLowerCase()); if (i >= 0) { t.id = list[i].id; list[i] = t; } else list.push(t);
      list.sort((a, c) => a.name.localeCompare(c.name)); writeJSON(F.qtpl, list); act(`${i >= 0 ? 'Updated' : 'Added'} quote template "${name}"`); return send(res, 200, t);
    }
    return send(res, 405, { error: 'Method not allowed' });
  }
  const rm = /^\/api\/rfqs\/([a-f0-9]{12})(\/pdf|\/send|\/status|\/followup|\/quote|\/quote-sheet|\/comments|\/seen|\/claim)?$/.exec(p);
  if (rm) {
    const r = getRfq(rm[1]);
    if (!canSee(me, r)) return send(res, 404, { error: 'RFQ not found' });
    if (!rm[2] && m === 'GET') return send(res, 200, r);
    if (!rm[2] && m === 'PUT') {
      // A draft can be changed by the rep who made it until it's emailed. After that it's a record:
      // it opens read-only, and "Copy to new RFQ" starts a revision.
      if ((r.sends || []).length) return send(res, 409, { error: 'This RFQ was emailed, so it can’t be changed. Use “Copy to new RFQ” to make a revised one.' });
      if (r.by !== me.name) return send(res, 403, { error: 'Only the rep who made this RFQ can change it.' });
      const b = await readBody(req, 512 * 1024); reloadRfq(r);
      if ((r.sends || []).length) return send(res, 409, { error: 'This RFQ was emailed, so it can’t be changed. Use “Copy to new RFQ” to make a revised one.' });
      if (typeof b.xfmr === 'string') { const xf = b.xfmr.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400); if (xf) r.xfmr = xf; else if (r.xfmr) { delete r.xfmr; r.burner = Schema.dropPanel(r.burner, getBurners().find(x => keyOf(x) === keyOf(r.burner))); } }
      if (r.xfmr) { const w = Schema.withPanel(r.burner, getBurners()), t = Schema.panelBox(w); if (w !== r.burner && t && b.fields && t.id in b.fields) r.burner = w; } // made before a panel was asked for on this burner
      r.fields = cleanFields(b.fields); r.updated = new Date().toISOString(); r.editedBy = me.name;
      writeJSON(rfqFile(r.id), r);
      return send(res, 200, r);
    }
    if (rm[2] === '/status' && m === 'POST') { // quoted / won / lost tracking; '' = automatic (draft or emailed)
      if (r.by !== me.name && me.role === 'rep') return send(res, 403, { error: 'Only the rep who made it can change its status' });
      const b = await readBody(req, 4096), status = b.status || ''; reloadRfq(r);
      if (!['', 'quoted', 'won', 'lost'].includes(status)) return send(res, 422, { error: 'Unknown status' });
      if (b.value !== undefined && b.value !== null && b.value !== '') {
        const n = Number(String(b.value).replace(/[$,\s]/g, ''));
        if (!isFinite(n) || n < 0 || n > 1e9) return send(res, 422, { error: 'Quote value must be a dollar amount' });
        r.value = Math.round(n * 100) / 100;
      } else if (b.value === null || b.value === '') delete r.value;
      if (status === 'lost') {
        if (b.lostReason !== undefined && b.lostReason !== '' && !LOST_REASONS.includes(b.lostReason)) return send(res, 422, { error: 'Unknown lost reason' });
        if (b.lostReason !== undefined) r.lostReason = b.lostReason || '';
        if (b.lostNote !== undefined) r.lostNote = String(b.lostNote || '').trim().slice(0, 500);
      } else { delete r.lostReason; delete r.lostNote; }
      r.status = status; r.statusAt = new Date().toISOString(); r.statusBy = me.name;
      if (r.by === me.name) r.seen = { ...(r.seen || {}), [me.name]: r.statusAt }; // the rep has dealt with it
      (r.statusLog = r.statusLog || []).push({ at: r.statusAt, by: me.name, status, value: r.value, lostReason: r.lostReason });
      writeJSON(rfqFile(r.id), r);
      return send(res, 200, rfqSummary(r, me));
    }
    if (rm[2] === '/claim' && m === 'POST') { // a quoter says "I'm on it" (or lets it go), so two people don't quote the same RFQ
      if (!canQuote(me)) return send(res, 403, { error: 'Only quoters and admins can take an RFQ' });
      const b = (await readBody(req, 1024)) || {}; reloadRfq(r);
      if (b.on && r.quote) return send(res, 409, { error: 'This RFQ already has a quote' });
      if (b.on) { if (r.claim && r.claim.by !== me.name && !b.force) return send(res, 409, { error: `${r.claim.byFull || r.claim.by} is already on it` }); r.claim = { by: me.name, byFull: me.full || me.name, at: new Date().toISOString() }; }
      else { if (r.claim && r.claim.by !== me.name && me.role !== 'admin') return send(res, 403, { error: 'Only the person who took it (or an admin) can let it go' }); delete r.claim; }
      writeJSON(rfqFile(r.id), r); return send(res, 200, rfqSummary(r, me));
    }
    if (rm[2] === '/followup' && m === 'POST') { // "I followed up": restarts the follow-up clock
      if (r.by !== me.name && me.role === 'rep') return send(res, 403, { error: 'Only the rep who made it can do this' });
      r.followedUpAt = new Date().toISOString();
      if (r.by === me.name) r.seen = { ...(r.seen || {}), [me.name]: r.followedUpAt };
      (r.followLog = r.followLog || []).push({ at: r.followedUpAt, by: me.name });
      writeJSON(rfqFile(r.id), r);
      return send(res, 200, rfqSummary(r, me));
    }
    if (rm[2] === '/pdf' && m === 'GET') {
      let pdf; try { pdf = await rfqPdf(r, me); } catch (e) { console.error('PDF:', e.message); return send(res, 502, { error: 'Could not build the PDF: ' + e.message }); }
      return send(res, 200, pdf, 'application/pdf', { 'Content-Disposition': `attachment; filename="${pdfName(r)}"` });
    }
    // ----- the office's quote for this RFQ (quoters and admins) -----
    if (rm[2] === '/quote-sheet' && m === 'GET') { // the printable quote the PDF is made from (quoters, admins, and the RFQ's rep)
      if (!canQuote(me) && r.by !== me.name) return send(res, 403, { error: 'Not your RFQ' });
      const q = url.searchParams.get('draft') && canQuote(me) ? null : r.quote; if (!q) return send(res, 404, { error: 'No quote on this RFQ' });
      return send(res, 200, quoteSheet(r, q), 'text/html; charset=utf-8');
    }
    if (rm[2] === '/quote' && m === 'GET') {
      if (!r.quote || !r.quote.file) return send(res, 404, { error: 'No quote PDF on this RFQ' });
      const f = path.join(F.quotes, path.basename(r.quote.file));
      if (!fs.existsSync(f)) return send(res, 404, { error: 'The quote file is missing' });
      return send(res, 200, fs.readFileSync(f), 'application/pdf', { 'Content-Disposition': `attachment; filename="${(r.quote.fname || 'Quote-' + r.no + '.pdf').replace(/[^A-Za-z0-9._ -]/g, '')}"` });
    }
    if (rm[2] === '/quote' && (m === 'POST' || m === 'DELETE')) {
      if (!canQuote(me)) return send(res, 403, { error: 'Only quoters and admins can add quotes' });
      const old = r.quote && r.quote.file ? path.join(F.quotes, path.basename(r.quote.file)) : null;
      if (m === 'DELETE') {
        if (!r.quote) return send(res, 404, { error: 'No quote on this RFQ' });
        if (old) fs.rmSync(old, { force: true });
        (r.quoteLog = r.quoteLog || []).push({ at: new Date().toISOString(), by: me.name, removed: true });
        delete r.quote; writeJSON(rfqFile(r.id), r); act(`Removed the quote on ${r.no}`); return send(res, 200, rfqSummary(r, me));
      }
      const b = (await readBody(req, 16 * 1024 * 1024)) || {}, now = new Date().toISOString(); reloadRfq(r); delete r.claim; act(`Quoted ${r.no}`);
      let qno = String(b.no || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40), note = String(b.note || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
      let value = null;
      if (b.value !== undefined && b.value !== null && String(b.value).trim() !== '') {
        value = Number(String(b.value).replace(/[$,\s]/g, ''));
        if (!isFinite(value) || value < 0 || value > 1e9) return send(res, 422, { error: 'Price must be a dollar amount' });
        value = Math.round(value * 100) / 100;
      }
      let validUntil = '';
      if (b.validUntil === undefined || b.validUntil === null) validUntil = quoteDays() ? addDays(quoteDays()) : '';
      else if (String(b.validUntil).trim()) { validUntil = String(b.validUntil).trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || isNaN(Date.parse(validUntil))) return send(res, 422, { error: 'Valid until must be a date' }); }
      const lines = cleanQuoteLines(b.lines), qty = Schema.qtyOf(b.qty); // more than one: the price is for each
      let file = null, fname = '';
      if (b.makePdf) { /* made below, once the quote is saved */ }
      else if (b.file && b.file.data) {
        const buf = Buffer.from(String(b.file.data), 'base64');
        if (buf.length > 10 * 1024 * 1024) return send(res, 413, { error: 'The quote PDF must be 10 MB or smaller' });
        if (buf.slice(0, 5).toString() !== '%PDF-') return send(res, 422, { error: 'The quote file must be a PDF' });
        file = `${r.id}-${Date.now()}.pdf`; fname = String(b.file.name || '').replace(/[^A-Za-z0-9._ -]/g, '').slice(0, 80) || `Quote-${r.no}.pdf`;
        fs.writeFileSync(path.join(F.quotes, file), buf);
      } else if (b.keepFile && r.quote && r.quote.file) { file = r.quote.file; fname = r.quote.fname; }
      if (b.makePdf && value === null) return send(res, 422, { error: 'Enter the price to make the quote PDF.' });
      if (!b.makePdf && !file && value === null && !qno) return send(res, 422, { error: 'Add the quote PDF, a quote number or the price.' });
      // the number that was filled in was taken while the form was open: use the next one
      if (b.autoNo && qno && allRfqs().some(x => x.id !== r.id && quoteNos(x).some(q => q.no.toLowerCase() === qno.toLowerCase()))) qno = nextQuoteNo();
      if (qno && !(r.quote && r.quote.no === qno)) keepQuoteNo(qno);
      const prev = r.quote && r.quote.file ? path.join(F.quotes, path.basename(r.quote.file)) : null; // current file, after reload
      if (prev && (!file || path.basename(prev) !== file)) fs.rmSync(prev, { force: true });
      r.quote = { no: qno, value, ...(qty > 1 ? { qty } : {}), note, file, fname, by: me.name, byFull: me.full || me.name, at: now, ...(validUntil ? { validUntil } : {}), ...(lines ? { lines } : {}) };
      (r.quoteLog = r.quoteLog || []).push({ at: now, by: me.name, no: qno, value, ...(qty > 1 ? { qty } : {}) });
      if (value !== null) r.value = Math.round(value * qty * 100) / 100; // the whole order
      if (r.status !== 'won' && r.status !== 'lost') { // quoting moves it to Quoted
        r.status = 'quoted'; r.statusAt = now; r.statusBy = me.name;
        (r.statusLog = r.statusLog || []).push({ at: now, by: me.name, status: 'quoted', value: r.value });
      }
      writeJSON(rfqFile(r.id), r);
      let pdfError = null;
      if (b.makePdf) { // build the quote PDF from this quote and keep it as the quote file
        try { const pdf = await renderPDF({ url: `http://127.0.0.1:${PORT}/api/rfqs/${r.id}/quote-sheet`, readyExpr: "document.readyState === 'complete' && document.fonts.status === 'loaded'", cookie: { name: 'bm_s', value: makeToken(me.name, me.ver || 0, 120e3) } });
          file = `${r.id}-${Date.now()}.pdf`; fname = `Quote-${(qno || r.no).replace(/[^A-Za-z0-9._-]/g, '')}.pdf`; fs.writeFileSync(path.join(F.quotes, file), pdf);
          reloadRfq(r); if (r.quote && r.quote.at === now) { r.quote.file = file; r.quote.fname = fname; r.quote.made = true; writeJSON(rfqFile(r.id), r); } }
        catch (e) { console.error('Quote PDF:', e.message); pdfError = e.message; file = null; }
      }
      if (r.by !== me.name) notify([r.by], { title: 'Quote ready', tag: 'q-' + r.id, url: '/?rfq=' + r.id,
        body: `RFQ ${r.no}${r.fields['q-co'] ? ' – ' + r.fields['q-co'] : ''}${value !== null ? ': $' + value.toLocaleString('en-US') + (qty > 1 ? ` each × ${qty}` : '') : ''}${qno ? ' (' + qno + ')' : ''}` });
      let mailed = null, mailError = null;
      if (b.emailRep && Mail.configured()) { // let the rep know, with the quote attached
        const owner = users.find(u => u.name === r.by), to = [owner && owner.email, r.fields['q-repe']].filter(Mail.isEmail).slice(0, 1);
        if (to.length) {
          const lines = [`The quote for RFQ ${r.no} (${r.burner.brand} ${r.burner.name}${r.fields['q-co'] ? ', ' + r.fields['q-co'] : ''}) is ready.`, '',
            qno ? `Quote number: ${qno}` : '', validUntil ? `Good until: ${new Date(validUntil + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : '', value !== null ? `Price: $${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}${qty > 1 ? ` each, $${(value * qty).toLocaleString('en-US', { maximumFractionDigits: 2 })} for ${qty}` : ''}` : '', note ? `Note: ${note}` : '',
            '', `Quoted by ${me.full || me.name}.`].filter((l, i, a) => l || (a[i - 1] && i < a.length - 1));
          try { const out = await Mail.sendMail({ to, replyTo: me.email, subject: `Quote ready: RFQ ${r.no}` + (r.fields['q-co'] ? ` – ${r.fields['q-co']}` : ''), text: lines.join('\n'),
              attachments: file ? [{ filename: fname, type: 'application/pdf', content: fs.readFileSync(path.join(F.quotes, file)) }] : [] }); mailed = out.to; }
          catch (e) { console.error('Mail:', e.message); mailError = e.message; }
        } else mailError = 'The rep has no email address on file';
      }
      return send(res, 200, { ...rfqSummary(r, me), mailed, mailError, pdfError });
    }
    // ----- internal comments between the rep and the office (never on the PDF) -----
    if (rm[2] === '/seen' && m === 'POST') { r.seen = { ...(r.seen || {}), [me.name]: new Date().toISOString() }; writeJSON(rfqFile(r.id), r); return send(res, 200, { ok: true }); }
    if (rm[2] === '/comments' && m === 'GET') return send(res, 200, r.comments || []);
    if (rm[2] === '/comments' && m === 'POST') {
      const b = (await readBody(req, 16 * 1024)) || {}; reloadRfq(r); const text = String(b.text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 2000);
      if (!text) return send(res, 422, { error: 'Write a comment first' });
      const now = new Date().toISOString(), c = { id: crypto.randomBytes(4).toString('hex'), by: me.name, byFull: me.full || me.name, at: now, text };
      (r.comments = r.comments || []).push(c); if (r.comments.length > 300) r.comments = r.comments.slice(-300);
      r.seen = { ...(r.seen || {}), [me.name]: now }; writeJSON(rfqFile(r.id), r);
      { // phone notification to the other side: the rep, or the office people on this RFQ (or every quoter if none yet)
        let who = me.name !== r.by ? [r.by] : [...new Set([r.quote && r.quote.by, ...(r.comments || []).map(x => x.by)].filter(n => n && n !== r.by))];
        if (!who.length) who = quoters();
        notify(who.filter(n => n !== me.name), { title: `${me.full || me.name} commented`, tag: 'c-' + r.id, url: '/?rfq=' + r.id,
          body: `RFQ ${r.no}${r.fields['q-co'] ? ' – ' + r.fields['q-co'] : ''}: ${text.length > 120 ? text.slice(0, 117) + '…' : text}` });
      }
      let mailed = null, mailError = null;
      if (b.notify !== false && Mail.configured()) { // tell the other side: the rep, or the office people on this RFQ
        const emailOf = n => { const u = users.find(x => x.name === n); return u && Mail.isEmail(u.email) ? u.email : null; };
        let to;
        if (me.name !== r.by) to = [emailOf(r.by) || (Mail.isEmail(r.fields['q-repe']) ? r.fields['q-repe'] : null)];
        else { const office = new Set([r.quote && r.quote.by, ...(r.comments || []).map(x => x.by)].filter(n => n && n !== r.by));
          to = [...office].map(emailOf); if (!to.filter(Boolean).length) to = Mail.splitList(rfqTo()); }
        to = [...new Set(to.filter(Mail.isEmail))].slice(0, 10);
        if (to.length) {
          try { const out = await Mail.sendMail({ to, replyTo: me.email, subject: `Comment on RFQ ${r.no}` + (r.fields['q-co'] ? ` – ${r.fields['q-co']}` : ''),
              text: `${me.full || me.name} wrote on RFQ ${r.no} (${r.burner.brand} ${r.burner.name}):\n\n${text}\n\nOpen the RFQ in the Burner Matrix to reply.` }); mailed = out.to; }
          catch (e) { console.error('Mail:', e.message); mailError = e.message; }
        }
      }
      return send(res, 200, { comments: r.comments, mailed, mailError });
    }
    if (rm[2] === '/comments' && m === 'DELETE') {
      const b = (await readBody(req, 1024)) || {}; reloadRfq(r); const i = (r.comments || []).findIndex(c => c.id === b.id);
      if (i < 0) return send(res, 404, { error: 'Comment not found' });
      if (r.comments[i].by !== me.name && me.role !== 'admin') return send(res, 403, { error: 'You can only delete your own comments' });
      r.comments.splice(i, 1); writeJSON(rfqFile(r.id), r); return send(res, 200, { comments: r.comments });
    }
    if (rm[2] === '/send' && m === 'POST') {
      if (!Mail.configured()) return send(res, 503, { error: 'Email is not set up on the server yet (SMTP settings)' });
      const REQ = { 'q-co': 'Company', 'q-ct': 'Contact', 'q-ph': 'Phone', 'q-v': 'Voltage', 'q-m': 'Firing mode', 'q-mount': 'Mounting' };
      if (r.burner.fuel === 'gas' && /modulat/i.test(r.fields['q-m'] || '')) REQ['q-gtd'] = 'Gas Train Direction';
      if (r.burner.fuel === 'gas' && !(r.sends || []).length && !((r.burner.rfqForm || {}).hide || []).includes('q-gt') && ((r.burner.gasTrains || []).length || !Schema.gasValve(r.burner))) REQ['q-gt'] = 'Gas Train'; // (RFQs emailed before this was asked can still be sent again)
      if (Schema.valveNeeded(r.burner, r.fields['q-rate']) && !(r.sends || []).length && !/^with(?!out)/i.test(r.fields['q-oval'] || '')) return send(res, 422, { error: `An external valve is required above ${Schema.VALVE_GPH} GPH. Set External valve to With before emailing.` });
      const miss = Object.keys(REQ).filter(k => !String(r.fields[k] || '').trim());
      if (miss.length) { const n = miss.map(k => REQ[k]); return send(res, 422, { error: `Fill in ${n.length < 2 ? n[0] : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1]} before emailing.` }); }
      const b = await readBody(req, 8192);
      const to = Mail.splitList(b.to || rfqTo());
      if (!to.length || !to.every(Mail.isEmail) || to.length > 10) return send(res, 422, { error: 'Enter valid email address(es)' });
      const cc = b.ccMe && Mail.isEmail(me.email) ? [me.email] : [];
      let pdf, out;
      try { pdf = await rfqPdf(r, me); } catch (e) { console.error('PDF:', e.message); return send(res, 502, { error: 'Could not build the PDF: ' + e.message }); }
      const subj = `RFQ ${r.no} – ${r.burner.brand} ${r.burner.name}` + (r.fields['q-co'] ? ` – ${r.fields['q-co']}` : '') + (r.fields['q-job'] ? ` – ${r.fields['q-job']}` : '');
      try { out = await Mail.sendMail({ to, cc, replyTo: r.fields['q-repe'] || me.email, subject: subj, text: rfqText(r),
        attachments: [{ filename: pdfName(r), type: 'application/pdf', content: pdf }] }); }
      catch (e) { console.error('Mail:', e.message); return send(res, 502, { error: 'Email failed: ' + e.message }); }
      reloadRfq(r); // building the PDF and sending take a few seconds
      const firstSend = !(r.sends || []).length;
      (r.sends = r.sends || []).push({ at: new Date().toISOString(), by: me.name, to: out.to, cc: out.cc });
      writeJSON(rfqFile(r.id), r);
      if (firstSend) notify(quoters().filter(n => n !== me.name), { title: 'New RFQ to quote', tag: 'n-' + r.id, url: '/?rfq=' + r.id,
        body: `${r.no} – ${r.burner.brand} ${r.burner.name}${r.fields['q-co'] ? ' for ' + r.fields['q-co'] : ''} (from ${me.full || me.name})` });
      return send(res, 200, { ok: true, ...out });
    }
    if (!rm[2] && m === 'DELETE') { // admins can delete any RFQ; anyone else only their own drafts that were never emailed
      if (me.role !== 'admin') {
        if (r.by !== me.name) return send(res, 403, { error: 'Only the person who made it (or an admin) can delete it' });
        if ((r.sends || []).length) return send(res, 409, { error: 'Emailed RFQs can only be deleted by an admin' });
      }
      if (r.quote && r.quote.file) fs.rmSync(path.join(F.quotes, path.basename(r.quote.file)), { force: true });
      fs.unlinkSync(rfqFile(r.id)); act(`Deleted RFQ ${r.no}${(r.sends || []).length ? ' (emailed)' : ''}`);
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'Not allowed' });
  }
  if (p === '/api/profile' && m === 'POST') { // anyone can update their own name / phone / email
    contact(me, await readBody(req, 4096)); saveUsers(); return send(res, 200, meInfo(me));
  }
  if (p === '/api/burners' && m === 'GET') return send(res, 200, getBurners());
  if (p === '/api/xref' && m === 'GET') return send(res, 200, getXref());
  if (p === '/api/ranges' && m === 'GET') return send(res, 200, getRanges());
  if (p === '/api/gastrains' && m === 'GET') return send(res, 200, getGasTrains());
  if (p === '/api/gastrains/options' && m === 'GET') return send(res, 200, { pipe: GT_PIPE, volts: GT_VOLTS, modes: Schema.MODES, approvals: GT_APPR });
  if (p === '/api/specs/search' && m === 'GET') { // appliance spec lookup for everyone
    const q = String(url.searchParams.get('q') || '').slice(0, 100), hits = SPECS.search(q, 120);
    return send(res, 200, { guides: SPECS.sets().map(Specs.title), suggest: hits.length ? [] : SPECS.suggest(q), hits: hits.map(({ set, row }) => { const r = set.roles, v = row.v;
      return { brand: set.brand, guide: Specs.title(set), gid: set.id, id: row.id, mfg: v[r.mfg], model: v[r.model], burner: Specs.burnerOf(set, row), rate: r.rate >= 0 && parseFloat(v[r.rate]) > 0 ? v[r.rate] : '',
        rateCol: r.rate >= 0 ? set.cols[r.rate] : '', unit: set.rateUnit || '',
        f: set.cols.map((c, i) => [c, v[i]]).filter(([, x]) => x && x !== '0' && x !== '-').concat(r.burner < 0 && set.burner ? [['Burner', set.burner]] : []) }; }) });  }
  if (p === '/api/specs/miss' && m === 'POST') { // any signed-in user: an appliance lookup that found no spec
    const b = (await readBody(req, 1024)) || {}, q = String(b.q || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80), k = Specs.norm(q);
    if (k.length < 2 || SPECS.search(q, 1).length) return send(res, 200, { ok: true });
    const mm = getSMiss(), now = new Date().toISOString(), e = mm[k] || { q, n: 0, users: [], first: now };
    e.q = q; e.n++; e.last = now; delete e.dismissed; if (!e.users.includes(me.name)) e.users = [...e.users, me.name].slice(-20); mm[k] = e;
    const keys = Object.keys(mm); if (keys.length > 500) keys.sort((a, c) => String(mm[a].last).localeCompare(String(mm[c].last))).slice(0, keys.length - 500).forEach(x => delete mm[x]);
    writeJSON(F.smiss, mm); return send(res, 200, { ok: true });
  }
  if (p === '/api/burners/sheet.pdf' && m === 'GET') { // one-page spec sheet for a burner, to send to a contractor
    const k = String(url.searchParams.get('k') || '').toLowerCase(), b = getBurners().find(x => keyOf(x) === k);
    if (!b) return send(res, 404, { error: 'No such burner' });
    let pdf; try { pdf = await renderPDF({ url: `http://127.0.0.1:${PORT}/?sheet=${encodeURIComponent(k)}&pdf=1`, cookie: { name: 'bm_s', value: makeToken(me.name, me.ver || 0, 120e3) } }); }
    catch (e) { console.error('PDF:', e.message); return send(res, 502, { error: 'Could not build the PDF: ' + e.message }); }
    return send(res, 200, pdf, 'application/pdf', { 'Content-Disposition': `attachment; filename="${(b.brand + '-' + b.name + '-spec-sheet.pdf').replace(/[^A-Za-z0-9._-]+/g, '-')}"` });
  }
  if (p === '/api/xref/miss' && m === 'POST') { // any signed-in user: a lookup that matched nothing
    const b = (await readBody(req, 1024)) || {}, q = String(b.q || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80), k = xnorm(q);
    if (k.length < 2 || xrefMatches(q, getXref())) return send(res, 200, { ok: true });
    const mm = getMisses(), now = new Date().toISOString(), e = mm[k] || { q, n: 0, users: [], first: now };
    e.q = q; e.n++; e.last = now; delete e.dismissed; if (!e.users.includes(me.name)) e.users = [...e.users, me.name].slice(-20); mm[k] = e;
    const keys = Object.keys(mm); if (keys.length > 500) keys.sort((a, c) => String(mm[a].last).localeCompare(String(mm[c].last))).slice(0, keys.length - 500).forEach(x => delete mm[x]);
    writeJSON(F.xmiss, mm); return send(res, 200, { ok: true });
  }

  const priceAsk = p === '/api/pricing/match' && m === 'POST' && canPrice(me);
  if (!canEditData(me) && p !== '/api/password' && !priceAsk) return send(res, 403, { error: me.role === 'quoter' ? 'Quoters can’t change burner data' : 'Your account can view the matrix only' });
  if (p === '/api/activity' && m === 'GET') { // who changed what, newest first
    const q = String(url.searchParams.get('q') || '').toLowerCase().trim(), who = url.searchParams.get('who') || '', names = new Map(users.map(u => [u.name, u.full || u.name]));
    const kind = url.searchParams.get('kind') || '';
    // burner snapshots that can be undone; link each to its activity entry (older entries by time and person), add the rest (e.g. automatic clean-ups) as their own rows
    const hist = [...fs.readdirSync(F.history).map(f => [F.history, f]), ...fs.readdirSync(PHIST).map(f => [PHIST, f])].filter(([, f]) => f.endsWith('.json')).map(([d, f]) => { // snapshot files never change, so their headers are cached
      if (!HMETA.has(f)) { const h = readJSON(path.join(d, f), null); HMETA.set(f, h && { id: f.replace(/\.json$/, ''), at: h.at, by: h.by, action: h.action }); }
      return HMETA.get(f); }).filter(Boolean);
    const hid = new Map(hist.map(h => [h.id, h])), used = new Set(), acts = readAct();
    for (const a of acts) {
      if (a.h) { if (hid.has(a.h)) used.add(a.h); else delete a.h; continue; }
      if (!/^(Edited burner|Added burner|Deleted burner|Bulk edited|Undid burner change)/.test(a.t)) continue;
      const t = Date.parse(a.at), m = hist.find(h => !used.has(h.id) && h.by === a.by && Math.abs(Date.parse(h.at) - t) < 10000);
      if (m) { a.h = m.id; used.add(m.id); }
    }
    const all = [...acts, ...hist.filter(h => !used.has(h.id)).map(h => ({ at: h.at, by: h.by, t: h.action, h: h.id }))].sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const kindOf = a => a.h || /burner|firing range|cross-reference|^Saved pricing/i.test(a.t) ? 'burners' : /RFQ|quote|^Quoted|^Marked|archived|^Claimed|follow/i.test(a.t) ? 'rfqs'
      : /customer/i.test(a.t) ? 'customers' : /spec/i.test(a.t) ? 'specs' : /user|setting/i.test(a.t) ? 'people' : 'other';
    const list = all.filter(a => (!who || a.by === who) && (!kind || kindOf(a) === kind) && (!q || (a.t + ' ' + (names.get(a.by) || a.by)).toLowerCase().includes(q)));
    return send(res, 200, { total: all.length, people: [...new Set(all.map(a => a.by))].map(n => ({ name: n, full: names.get(n) || (n === 'system' ? 'Automatic' : n) })),
      rows: list.slice(0, 300).map(a => ({ at: a.at, by: a.by, t: a.t, h: a.h, kind: kindOf(a), undo: a.h ? (hid.get(a.h) || {}).action : undefined, byFull: names.get(a.by) || (a.by === 'system' ? 'Automatic' : a.by) })) });
  }
  if (p === '/api/data-check' && m === 'GET') { const d = dataCheck(); if (me.role !== 'admin') d.issues = d.issues.filter(x => x.area !== 'Pricing'); return send(res, 200, d); } // prices stay with admins
  if (p === '/api/standards' && m === 'GET') return send(res, 200, { picks: rfqPicks() }); // names only, no costs
  if (p === '/api/standards' && m === 'PUT') { // { set: { 'brand|name': { <category id or xv>: [was, now] } } }: what each burner's new RFQs start with (lib: Schema.stdBoxes)
    const b = (await readBody(req, 512 * 1024)) || {}, pf = readPF(), rp = rfqPicks(), burners = getBurners(), todo = [], done = new Set();
    for (const [k, m2] of Object.entries(b.set && typeof b.set === 'object' ? b.set : {})) { const bu = burners.find(x => keyOf(x) === k); if (!bu) return send(res, 409, { error: 'One of those burners was renamed or deleted. Reload the page.' });
      const bx = Schema.stdBoxes(bu, rp); for (const [c, w] of Object.entries(m2 && typeof m2 === 'object' ? m2 : {})) { const x = bx.find(y => y.id === c), [was, now] = Array.isArray(w) ? w.map(v => String(v ?? '')) : [];
        if (!x || (now && !x.opts.some(o => o[0] === now))) return send(res, 409, { error: `${bu.brand} ${bu.name}: that choice isn’t offered any more. Reload the page.` }); if (x.cur !== was) return send(res, 409, { error: `Someone else changed the standard options of ${bu.brand} ${bu.name}. Reload to see their changes.` });
        if (now !== was) { todo.push([k, c, now]); done.add(`${bu.brand} ${bu.name}`); } } }
    if (todo.length) { for (const [k, c, now] of todo) { const d = Object.prototype.hasOwnProperty.call(pf.defs, k) ? pf.defs[k] : (pf.defs[k] = {}); if (now) d[c] = now; else delete d[c]; }
      const t = `Changed the standard options of ${done.size === 1 ? [...done][0] + ' (burner)' : done.size + ' burners'}`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { picks: rfqPicks() });
  }
  if (p === '/api/gastrains' && m === 'PUT') { // { trains: [{code, note, from?, specs}], map?: { 'brand|name': [codes] }, std?: { 'brand|name': code } } -> the list, and which gas burners take which train
    const b = (await readBody(req, 512 * 1024)) || {}, out = cleanGasTrains(b.trains); if (out.error) return send(res, 422, { error: out.error });
    const codes = out.list.map(t => t.code), has = new Set(codes), map = b.map && typeof b.map === 'object' ? b.map : null;
    const list = getBurners(), pf0 = readPF(); let n = 0;
    for (const [i, o] of list.entries()) {
      let want = map && Object.prototype.hasOwnProperty.call(map, keyOf(o)) && Array.isArray(map[keyOf(o)]) ? map[keyOf(o)].map(c => String(c).toUpperCase()) : (o.gasTrains || []).map(c => out.ren.get(c) || c);
      want = o.fuel === 'gas' ? codes.filter(c => want.includes(c)) : []; // keep the list's order; drop removed trains
      const k = keyOf(o); let std = b.std && typeof b.std === 'object' && Object.prototype.hasOwnProperty.call(b.std, k) ? String(b.std[k] || '').toUpperCase() : (o.gasTrainStd ? out.ren.get(o.gasTrainStd) || o.gasTrainStd : '');
      if (!want.includes(std)) std = ''; // the standard has to be one of its trains
      if (JSON.stringify(want) === JSON.stringify(o.gasTrains || []) && std === (o.gasTrainStd || '')) continue;
      const nb = { ...o }; if (want.length) nb.gasTrains = want; else delete nb.gasTrains; if (std) nb.gasTrainStd = std; else delete nb.gasTrainStd; list[i] = nb; n++;
    }
    if (n) { const e = saveBurners(list, me.name, `Gas train mapping (${n} burner${n === 1 ? '' : 's'})`); if (e) return send(res, 422, { error: e.join('; ') }); }
    writeJSON(F.gastrains, out.list, true);
    if (out.ren.size && Catalog.renameTrains(pf0, out.ren)) savePF(pf0, me.name, 'Renamed gas trains in pricing'); // a renamed train keeps its price
    act(`Saved gas trains (${out.list.length} trains${n ? `, ${n} burner${n === 1 ? '' : 's'} remapped` : ''})`, n ? LAST_HIST : undefined);
    return send(res, 200, { trains: out.list, burners: n ? getBurners() : undefined, changed: n });
  }
  if (p === '/api/ranges' && m === 'PUT') { // replace the whole list (order matters: it's the order on the chart)
    const b = (await readBody(req, 512 * 1024)) || {}, out = cleanRanges(b.ranges); if (out.error) return send(res, 422, { error: out.error });
    writeJSON(F.ranges, out.list, true); act(`Saved firing ranges (${out.list.map(r => r.name).join(', ') || 'none'})`); return send(res, 200, out.list);
  }
  if (p === '/api/xref/misses' && m === 'GET') { // still-unmatched searches, most asked first
    const xs = getXref(), names = new Map(users.map(u => [u.name, u.full || u.name]));
    return send(res, 200, Object.entries(getMisses()).filter(([, e]) => !e.dismissed && !xrefMatches(e.q, xs))
      .map(([k, e]) => ({ k, q: e.q, n: e.n, last: e.last, first: e.first, users: e.users.map(u => names.get(u) || u) }))
      .sort((a, c) => c.n - a.n || String(c.last).localeCompare(String(a.last))));
  }
  if (p === '/api/xref/misses' && m === 'DELETE') { // dismiss one (it stays dismissed unless searched again later)
    const b = (await readBody(req, 1024)) || {}, mm = getMisses();
    if (!mm[b.k]) return send(res, 404, { error: 'Not found' });
    mm[b.k].dismissed = true; mm[b.k].n = 0; writeJSON(F.xmiss, mm); return send(res, 200, { ok: true });
  }
  if (p === '/api/xref/suggest' && m === 'GET') { // other makers' burners that aren't in the list yet, with our closest match by firing rate and type
    const no = readJSON(F.xsug, {}) || {};
    return send(res, 200, Competitors.suggest(getBurners(), getXref(), keyOf).map(x => no[x.key] ? { ...x, dismissed: true } : x));
  }
  if (p === '/api/xref/suggest' && m === 'POST') { // { key, dismiss: true | false }
    const b = (await readBody(req, 1024)) || {}, c = Competitors.LIST.find(x => Competitors.key(x) === b.key); if (!c) return send(res, 404, { error: 'Not found' });
    const no = readJSON(F.xsug, {}) || {}; if (b.dismiss === false) delete no[b.key]; else no[b.key] = { by: me.name, at: new Date().toISOString() };
    writeJSON(F.xsug, no); return send(res, 200, { ok: true });
  }
  if (p === '/api/xref/export.xlsx' && m === 'GET') { // the whole list (or ?blank=1: just the headings), in the layout the importer reads
    const names = new Map(getBurners().map(b => [keyOf(b), b.brand + ' ' + b.name])), blank = url.searchParams.get('blank') === '1';
    const cols = [['Brand', 20], ['Model', 26], ['Replace with', 44], ['Note', 60]].map(([header, width]) => ({ header, group: 'Cross-reference', type: 'text', width }));
    const rows = blank ? [] : getXref().sort((x, y) => x.brand.localeCompare(y.brand) || x.model.localeCompare(y.model, undefined, { numeric: true })).map(x => [x.brand, x.model, x.none ? 'none' : x.to.map(k => names.get(k) || k.replace('|', ' ')).join('; '), x.note || '']);
    return send(res, 200, XLSX.buildGrid({ sheet: 'Cross-reference', title: 'Cross-reference: separate several replacements with ; and put none when nothing replaces it', cols, rows }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': `attachment; filename="Cross-reference${blank ? '-template' : ''}.xlsx"` });
  }
  if (p === '/api/xref/read' && m === 'POST') { // { name, data (base64) } or { text } (pasted) -> the rows in it; nothing is saved here
    const b = (await readBody(req, 12 * 1024 * 1024)) || {};
    let grid; try {
      if (typeof b.text === 'string') { const t = b.text.replace(/\r\n?/g, '\n'); grid = t.includes('\t') ? XRead.readCsv(t, '\t') : XRead.readCsv(t); }
      else { const buf = Buffer.from(String(b.data || ''), 'base64'); grid = /\.csv$/i.test(String(b.name || '')) ? XRead.readCsv(buf.toString('utf8')) : XRead.readFirstSheet(buf); }
    } catch (e) { return send(res, 422, { error: 'Could not read that file: ' + e.message + '. Use an .xlsx or .csv.' }); }
    const cell = v => String(v ?? '').replace(/\s+/g, ' ').trim();
    let hr = -1, C = { brand: 0, model: 1, to: 2, note: 3 };
    for (let r = 0; r < Math.min(grid.length, 12) && hr < 0; r++) {
      const row = (grid[r] || []).map(x => cell(x).toLowerCase()), fi = re => row.findIndex(x => re.test(x));
      const br = fi(/^(brand|make|manufacturer|competitor|old brand|brand being replaced)$/), mo = fi(/^(model|old model|burner model|model being replaced|part number)$/), to = fi(/^(replace(d|s)? with|replacements?(\(s\))?|use instead|beckett|beckett burner|burner|new burner|sell instead)$/);
      if (br >= 0 && mo >= 0) { hr = r; C = { brand: br, model: mo, to, note: fi(/^(notes?( for reps)?|comments?)$/) }; }
    }
    const out = [];
    for (let r = hr + 1; r < grid.length; r++) {
      const row = grid[r] || [], get = k => C[k] >= 0 ? cell(row[C[k]]) : '';
      const x = { row: r + 1, brand: get('brand'), model: get('model'), to: get('to'), note: get('note') };
      if (hr < 0 && row.length > 4) x.note = row.slice(3).map(cell).filter(Boolean).join(', '); // a pasted line with commas in its note
      if (x.brand || x.model || x.to) out.push(x);
      if (out.length > 3000) return send(res, 422, { error: 'That’s over 3,000 rows: split it up' });
    }
    if (!out.length) return send(res, 422, { error: 'No rows found. Use four columns: Brand, Model, Replace with, Note (download the template to see).' });
    return send(res, 200, { rows: out });
  }
  if (p === '/api/xref/bulk' && m === 'POST') { // { rows: [{ brand, model, to, note, none }], update }: add many; update = also change ones already listed
    const b = (await readBody(req, 4 * 1024 * 1024)) || {}, rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length || rows.length > 3000) return send(res, 422, { error: 'Nothing to add' });
    const list = getXref(), now = new Date().toISOString(), at = new Map(list.map((x, i) => [xrefKey(x), i])), errors = [], names = []; let added = 0, updated = 0;
    for (const r of rows) {
      const o = r && typeof r === 'object' ? r : {}, v = cleanXref(o); if (v.error) { errors.push(`${String(o.brand || '').slice(0, 60)} ${String(o.model || '').slice(0, 80)}: ${v.error}`.trim()); continue; }
      const i = at.get(xrefKey(v));
      if (i != null) { if (b.update === true) { list[i] = { ...list[i], ...v, updated: now, updatedBy: me.name }; updated++; } else errors.push(`${v.brand} ${v.model} is already in the list.`); continue; }
      const x = { id: crypto.randomBytes(5).toString('hex'), ...v, by: me.name, added: now, updated: now };
      at.set(xrefKey(x), list.length); list.push(x); names.push(`${x.brand} ${x.model}`); added++;
    }
    if (added + updated) { writeJSON(F.xref, list, true);
      act(added + updated <= 6 && !updated ? `Added cross-reference ${names.join(', ')}` : `Imported cross-references (${added} added, ${updated} updated)`); }
    else return send(res, 422, { error: errors[0] || 'Nothing to add', errors });
    return send(res, 200, { added, updated, errors, list });
  }
  const xm = /^\/api\/xref(?:\/([a-f0-9]{10}))?$/.exec(p);
  if (xm && m !== 'GET') { // editors and admins keep the cross-reference list
    const body = m === 'DELETE' ? {} : (await readBody(req, 16 * 1024)) || {}, list = getXref(), now = new Date().toISOString();
    if (m === 'POST' && !xm[1]) {
      const v = cleanXref(body); if (v.error) return send(res, 422, v);
      const ex = list.find(x => xrefKey(x) === xrefKey(v));
      if (ex) return send(res, 409, { error: `${ex.brand} ${ex.model} is already in the list.` });
      const x = { id: crypto.randomBytes(5).toString('hex'), ...v, by: me.name, added: now, updated: now };
      list.push(x); writeJSON(F.xref, list, true); act(`Added cross-reference ${x.brand} ${x.model}`); return send(res, 201, x);
    }
    const i = xm[1] ? list.findIndex(x => x.id === xm[1]) : -1;
    if (i < 0) return send(res, 404, { error: 'Not found' });
    if (m === 'PUT') {
      const v = cleanXref(body); if (v.error) return send(res, 422, v);
      const ex = list.find((x, j) => j !== i && xrefKey(x) === xrefKey(v));
      if (ex) return send(res, 409, { error: `${ex.brand} ${ex.model} is already in the list.` });
      list[i] = { ...list[i], ...v, updated: now, updatedBy: me.name }; writeJSON(F.xref, list, true); act(`Edited cross-reference ${list[i].brand} ${list[i].model}`); return send(res, 200, list[i]);
    }
    if (m === 'DELETE') { act(`Deleted cross-reference ${list[i].brand} ${list[i].model}`); list.splice(i, 1); writeJSON(F.xref, list, true); return send(res, 200, { ok: true }); }
    return send(res, 405, { error: 'Method not allowed' });
  }
  if (p === '/api/burners' && m === 'PUT') { // save one burner (add or replace); body {original?:key, burner}
    const { original, burner } = await readBody(req);
    const list = getBurners();
    const i = original ? list.findIndex(b => keyOf(b) === String(original).toLowerCase()) : -1;
    if (original && i < 0) return send(res, 409, { error: 'That burner was changed or removed by someone else. Reload and try again.' });
    gasOnly(burner); const errs = Schema.check(burner);
    if (errs.length) return send(res, 422, { errors: errs });
    const dup = list.findIndex(b => keyOf(b) === keyOf(burner));
    if (dup >= 0 && dup !== i) return send(res, 422, { errors: [`${burner.brand} ${burner.name} already exists`] });
    if (i >= 0) list[i] = burner; else list.push(burner);
    // shared RFQ boxes: a box with the same id on other burners is the same box, so they get this version too
    const shared = []; for (const bx of (burner.rfqForm && burner.rfqForm.extra) || []) {
      let n = 0; for (const [j, o] of list.entries()) { if (o === burner) continue; const ex = o.rfqForm && o.rfqForm.extra, k = ex ? ex.findIndex(x => x.id === bx.id) : -1;
        if (k < 0 || JSON.stringify(ex[k]) === JSON.stringify(bx)) continue;
        const nb = JSON.parse(JSON.stringify(o)); nb.rfqForm.extra[k] = JSON.parse(JSON.stringify(bx)); if (Schema.check(nb).length) continue; list[j] = nb; n++; }
      if (n) shared.push(`${bx.label} on ${n} other burner${n === 1 ? '' : 's'}`); }
    if (i >= 0 && keyOf(burner) !== String(original).toLowerCase()) { const ok = String(original).toLowerCase(); // renamed: burners that name it as their replacement follow
      for (const [j, o] of list.entries()) if (o !== burner && o.phaseOutBy && o.phaseOutBy.toLowerCase() === ok) list[j] = { ...o, phaseOutBy: keyOf(burner) }; }
    const e = saveBurners(list, me.name, (i >= 0 ? 'Edited ' : 'Added ') + burner.brand + ' ' + burner.name + (shared.length ? ` (also updated shared box ${shared.join(', ')})` : '')); if (!e) act((i >= 0 ? 'Edited burner ' : 'Added burner ') + burner.brand + ' ' + burner.name, LAST_HIST);
    if (!e && i >= 0 && keyOf(burner) !== String(original).toLowerCase()) { // renamed: keep cross-references pointing at it
      const xs = getXref(), ok = String(original).toLowerCase(), nk = keyOf(burner); let ch = false;
      for (const x of xs) if (x.to.includes(ok)) { x.to = [...new Set(x.to.map(k => k === ok ? nk : k))]; ch = true; }
      if (ch) writeJSON(F.xref, xs, true);
      { const db = getParts(); if (Parts.renameBurner(db, ok, nk)) writeJSON(F.parts, db); const q = k => JSON.stringify(k), ren = t => t.split(q(ok)).join(q(nk)); for (const f of [F.partHist, F.labJobs]) if (fs.existsSync(f)) { const t = fs.readFileSync(f, 'utf8'), u = ren(t); if (u !== t) { fs.writeFileSync(f + '.tmp', u); fs.renameSync(f + '.tmp', f); } } const ts = getTests(); let n = 0; for (const t of ts) if (t.burner === ok) { t.burner = nk; n++; } if (n) writeJSON(F.labTests, { tests: ts }); } // the lab's parts and tests
      const rs = getRanges(); let rc = false; // and firing ranges
      for (const r of rs) for (const x of r.burners) if (x.k === ok) { x.k = nk; rc = true; }
      if (rc) writeJSON(F.ranges, rs, true);
      { const sp = getSpecials(); if (sp.some(x => x.k === ok)) { for (const x of sp) if (x.k === ok) x.k = nk; saveSpecials(sp); } const st = getSettings(); if (st.qtyBreaks && st.qtyBreaks.by && st.qtyBreaks.by[ok]) { st.qtyBreaks.by[nk] = st.qtyBreaks.by[ok]; delete st.qtyBreaks.by[ok]; writeJSON(F.settings, st); } }
      const pf = Catalog.load(readJSON(F.pricing, {}), priceCtx()); if (Catalog.renameBurner(pf, ok, nk)) { mat(pf); writeJSON(F.pricing, Catalog.strip(pf)); } // and its prices
    }
    if (!e && /^https?:/i.test(burner.image || '')) setTimeout(() => localizePhotos(me.name).catch(() => {}), 100);
    return e ? send(res, 422, { errors: e }) : send(res, 200, { ok: true, shared });
  }
  if (p.startsWith('/api/pricing') && me.role !== 'admin' && !priceAsk) return send(res, 403, { error: 'Admins only' }); // costs, margins and tiers stay with admins
  // everything the Pricing tab needs: both price lists with each burner's cost adders worked out, and the catalog as edited in each
  const noCost = pf => { const n = Costs.without(pf, getBurners(), null); return n.parts.length + n.configs.length; };
  const priceView = pf => { const v = { now: Catalog.view(pf, 'now'), next: pf.next ? Catalog.view(pf, 'next') : null };
    return { now: pf.now, next: pf.next && { effective: pf.next.effective, note: pf.next.note, by: pf.next.by, prices: pf.next.prices }, today: dayStr(new Date()), catalog: v, rev: { now: Catalog.rev(v.now), next: v.next && Catalog.rev(v.next) }, picks: Catalog.forRFQ(pf), tiers: priceLevels(), qty: qtyBreaks(), specials: getSpecials(), tierUse: getCustomers().reduce((o, c) => { if (c.level) o[c.level] = (o[c.level] || 0) + 1; return o; }, {}), noCost: noCost(pf) }; };
  if (p === '/api/pricing/alert' && m === 'GET') return send(res, 200, { noCost: noCost(readPF()) }); // the red count on the Data Check tab
  if (p === '/api/pricing' && m === 'GET') return send(res, 200, priceView(readPF()));
  if (p === '/api/pricing/catalog' && m === 'PUT') { // { list, rev, cats, items }: the Cost Adders page (lib/catalog.js save)
    const b = (await readBody(req, 4 * 1024 * 1024)) || {}, which = b.list === 'next' ? 'next' : 'now', pf = readPF(); if (which === 'next' && !pf.next) return send(res, 404, { error: 'There is no next price list any more. Reload the page.' });
    if (b.rev !== Catalog.rev(Catalog.view(pf, which))) return send(res, 409, { error: 'Someone else changed the cost adders since you opened this page. Reload to see their changes.' });
    const r = Catalog.save(pf, which, b.cats, b.items, getBurners()); if (r.error) return send(res, 422, { error: r.error });
    const t = `Cost adders in ${listName(pf, which)}: ${[r.added && `${r.added} added`, r.changed && `${r.changed} changed`, r.removed && `${r.removed} removed`].filter(Boolean).join(', ') || 'categories or order changed'}`;
    savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, priceView(pf));
  }
  if (p === '/api/pricing/fields' && m === 'GET') return send(res, 200, { fields: Pricing.RULE_FIELDS, ops: Pricing.OPS });
  const whichList = v => v === 'next' ? 'next' : 'now';
  const marginsOf = all => Object.fromEntries(Object.entries(all).filter(([, e]) => typeof e.margin === 'number').map(([k, e]) => [k, e.margin]));
  const canon = e => { const x = e && typeof e === 'object' ? e : {}; return JSON.stringify([x.configs || [], x.own || {}, x.pn || null, x.margin ?? null, (x.adders || []).map(a => [a.id, a.rule || null])]); }; // what a burner's page edits: its prices, its parts and their rules
  if (p === '/api/pricing' && m === 'PUT') { // one burner: { k, list, configs, adders?, defs?, pn, base? } (base = what the editor loaded, to catch someone else's save)
    const b = (await readBody(req, 1024 * 1024)) || {}, k = String(b.k || '').toLowerCase(), burner = getBurners().find(x => keyOf(x) === k), which = whichList(b.list);
    if (!burner) return send(res, 404, { error: 'That burner no longer exists. Reload the page.' });
    const pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more. Reload the page.' });
    const cur = all[k] || { configs: [], own: {}, adders: [] };
    if (b.base !== undefined && canon(cur) !== canon(b.base)) return send(res, 409, { error: 'Someone else changed this burner’s pricing since you opened it. Reload to see their changes.' });
    const pn = Pricing.cleanPN(burner, b.pn === undefined ? cur.pn : b.pn), out = Pricing.clean(burner, b.configs, pn); if (out.error) return send(res, 422, { error: out.error });
    const mg = b.margin === undefined ? cur.margin ?? null : Catalog.margin(b.margin); if (Number.isNaN(mg)) return send(res, 422, { error: 'The margin must be a number from 0 to 95' });
    all[k] = { ...cur, configs: out.list }; if (mg === null) delete all[k].margin; else all[k].margin = mg; if (pn) all[k].pn = pn; else delete all[k].pn;
    let n = 0; if (b.adders !== undefined) { const r = Catalog.saveBurner(pf, which, burner, b.adders, b.defs); if (r.error) return send(res, 422, { error: r.error }); n = r.n; }
    all[k].at = new Date().toISOString();
    const t = `Saved ${which === 'next' ? listName(pf, which) + ' ' : ''}pricing for ${burner.brand} ${burner.name} (${out.list.length} configuration${out.list.length === 1 ? '' : 's'}${n ? `, ${n} cost adder change${n === 1 ? '' : 's'}` : ''})`;
    savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, priceView(pf));
  }
  if (p === '/api/pricing/bulk' && m === 'POST') { // { list, keys, what: configs|adders|both, mode: pct|amt, value, round, apply }
    const b = (await readBody(req, 256 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    const v = Number(b.value), mode = b.mode === 'amt' ? 'amt' : 'pct', what = ['configs', 'adders', 'both'].includes(b.what) ? b.what : 'configs', cat = what === 'configs' ? '' : String(b.cat || '').toLowerCase().slice(0, 40), /* '' = every category, '-' = adders without one */ rnd = [0, 1, 5, 10, 25, 50, 100].includes(Number(b.round)) ? Number(b.round) : 0;
    if (!isFinite(v) || !v || (mode === 'pct' && (v <= -100 || v > 1000)) || Math.abs(v) > 1e7) return send(res, 422, { error: mode === 'pct' ? 'Enter the change as a percent, e.g. 4.5 or -3' : 'Enter the dollar change, e.g. 25 or -10' });
    const keys = new Set((Array.isArray(b.keys) ? b.keys : []).map(x => String(x).toLowerCase())), names = new Map(getBurners().map(x => [keyOf(x), x.brand + ' ' + x.name]));
    const fix = n => { let x = mode === 'pct' ? n * (1 + v / 100) : n + v; x = rnd ? Math.round(x / rnd) * rnd : Math.round(x * 100) / 100; return x; };
    const inCat = n => !cat || String(n || '').toLowerCase() === (cat === '-' ? '' : cat), changes = [], below = []; // configuration prices this would take to $0 or less
    for (const [k, e] of Object.entries(all)) { if (!keys.has(k)) continue;
      if (what !== 'adders') for (const c of e.configs) if (c.price != null) { const to = fix(c.price); if (to <= 0 && c.price > 0) { below.push(`${names.get(k) || k} ${c.name}`); continue; } if (to !== c.price) changes.push({ k, burner: names.get(k) || k, kind: 'Configuration', name: c.name, from: c.price, to, set: v => { c.price = v; } }); }
      if (what !== 'configs') for (const a of e.adders) { if (a.own.price == null || !inCat(a.cat)) continue; const to = fix(a.price); if (to !== a.price) changes.push({ k, burner: names.get(k) || k, kind: 'Own cost', name: a.name, from: a.price, to, set: v => { (e.own[a.id] = e.own[a.id] || {}).price = v; } }); } } // only this burner's own prices: the standard ones are shared
    if (b.std === true && what !== 'configs') for (const it of Catalog.view(pf, which).items) { // every burner: the standard prices too
      if (it.price == null || !inCat((pf.cats.find(c => c.id === it.cat) || {}).name)) continue; const to = fix(it.price); if (to !== it.price) changes.push({ k: '', burner: 'Every burner', kind: 'Standard cost', name: it.name, from: it.price, to, set: v => Catalog.setPrice(pf, which, pf.items.find(x => x.id === it.id), v) }); }
    if (below.length) return send(res, 422, { error: `That would take ${below.length} configuration cost${below.length === 1 ? '' : 's'} to $0 or less (e.g. ${below[0]}). Use a smaller change, or leave those burners out.` });
    if (b.apply) { if (!changes.length) return send(res, 422, { error: 'Nothing to change' });
      const now = new Date().toISOString(); for (const c of changes) { c.set(c.to); if (all[c.k]) all[c.k].at = now; }
      const t = `Bulk cost change in ${listName(pf, which)}: ${mode === 'pct' ? (v > 0 ? '+' : '') + v + '%' : (v > 0 ? '+$' : '−$') + Math.abs(v)} on ${what === 'both' ? 'configurations and cost adders' : what === 'adders' ? 'cost adders' : 'configurations'}${cat ? ` (${cat === '-' ? 'no category' : (pf.cats.find(c => c.name.toLowerCase() === cat) || {}).name || cat})` : ''} of ${keys.size} burner${keys.size === 1 ? '' : 's'}${rnd ? `, rounded to $${rnd}` : ''} (${changes.length} cost${changes.length === 1 ? '' : 's'})`;
      savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { changes: changes.map(({ set, ...c }) => c), applied: !!b.apply, view: b.apply ? priceView(pf) : undefined });
  }
  if (p === '/api/pricing/next' && (m === 'POST' || m === 'PUT' || m === 'DELETE')) { // prepare / edit / discard / start the next price list
    const b = m === 'DELETE' ? {} : ((await readBody(req, 8192)) || {}), pf = readPF(), today = dayStr(new Date());
    const eff = String(b.effective || ''), note = String(b.note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
    if (m === 'DELETE') { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Discarded the next price list (from ${pf.next.effective})`; pf.next = null; savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, priceView(pf)); }
    if (b.startNow) { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Started using the next price list now (was due ${pf.next.effective})`; Catalog.useNext(pf); savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, priceView(pf)); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || isNaN(Date.parse(eff + 'T12:00:00')) || eff <= today) return send(res, 422, { error: 'Pick a start date after today' });
    if (m === 'POST') { if (pf.next) return send(res, 409, { error: 'There is already a next price list. Edit or discard it first.' });
      Catalog.startNext(pf, { effective: eff, note, by: me.name, at: new Date().toISOString() }); const t = `Started a next price list from ${eff}${note ? ' (' + note + ')' : ''}, copied from today’s prices`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    else { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Next price list now starts ${eff}${note ? ' (' + note + ')' : ''}`; pf.next.effective = eff; pf.next.note = note; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, priceView(pf));
  }
  if (p === '/api/pricing/export.xlsx' && m === 'GET') { // the whole price list in one sheet, for editing in Excel and uploading back
    const which = whichList(url.searchParams.get('list')), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list' });
    const rows = Catalog.sheetRows(pf, which, getBurners());
    const cols = Catalog.COLS.map(([header, group, width]) => ({ header, group, type: header === 'Cost' ? 'money' : header === 'Type' ? 'list' : 'text', options: header === 'Type' ? Catalog.LINES : undefined, width }));
    const d = dayStr(new Date());
    return send(res, 200, XLSX.buildGrid({ sheet: 'Prices', title: `Burner prices${which === 'next' ? ' from ' + pf.next.effective : ''} ${d}`, cols, rows }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'Content-Disposition': `attachment; filename="Burner-prices-${which === 'next' ? 'from-' + pf.next.effective : d}.xlsx"` });
  }
  if (p === '/api/pricing/import' && m === 'POST') { // { list, name, data (base64), apply }: preview what the sheet changes, then apply it
    const b = (await readBody(req, 70 * 1024 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    let grid; try { const buf = Buffer.from(String(b.data || ''), 'base64'); grid = /\.csv$/i.test(String(b.name || '')) ? XRead.readCsv(buf.toString('utf8')) : XRead.readFirstSheet(buf); }
    catch (e) { return send(res, 422, { error: 'Could not read that file: ' + e.message + '. Upload the .xlsx downloaded from this page.' }); }
    const co = Costs.read(pf, which, grid, getBurners());
    if (co) { // the company's item list: only costs, matched by item number
      if (co.error) return send(res, 422, { error: co.error });
      const { apply, seen, ...plan } = co, file = String(b.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 60);
      if (b.apply) { if (plan.changes.length) { apply(); const t = `Imported costs in ${listName(pf, which)} from ${file || 'Excel'}: ${plan.changes.length} changed`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
        writeJSON(F.costs, { at: new Date().toISOString(), by: me.name, name: file, rows: plan.rows, seen }); }
      return send(res, 200, { costs: true, ...plan, applied: !!b.apply, view: b.apply ? priceView(pf) : undefined });
    }
    if (b.items) return send(res, 422, { error: 'Couldn’t find the headers on the first sheet. It needs a row with Item Number and Standard Cost (or Cost); Status, Description 1 and Description are optional.' });
    const plan = Catalog.readSheet(pf, which, grid, getBurners()); if (plan.error || plan.errors.length) CAT = null; if (plan.error) return send(res, 422, { error: plan.error });
    if (b.apply) { if (plan.errors.length) return send(res, 422, { error: 'Fix the rows listed first' }); if (!plan.changes.length) return send(res, 422, { error: 'The sheet doesn’t change anything' });
      const t = `Imported ${listName(pf, which)} from Excel${b.name ? ' (' + String(b.name).slice(0, 60) + ')' : ''}: ${plan.changes.length} change${plan.changes.length === 1 ? '' : 's'}`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    else CAT = null; // that copy was only a preview
    return send(res, 200, { changes: plan.changes, errors: plan.errors, applied: !!b.apply, view: b.apply ? priceView(pf) : undefined });
  }
  if (p === '/api/pricing/adders/template.xlsx' && m === 'GET') { // a blank sheet for cost adders, in the layout the importer reads
    const cols = [['Part number', 18, 'text'], ['Description', 34, 'text'], ['Amount', 12, 'money'], ['Category', 20, 'text'], ['Used on', 16, 'text'], ['Note', 40, 'text']].map(([header, width, type]) => ({ header, group: 'Cost adders', type, width }));
    return send(res, 200, XLSX.buildGrid({ sheet: 'Cost adders', title: 'Cost adders: one per row, description and amount (use a minus amount for a deduct, e.g. -35)', cols, rows: [] }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': 'attachment; filename="Cost-adders-template.xlsx"' });
  }
  if (p === '/api/pricing/adders/read' && m === 'POST') { // { name, data (base64), burner? } -> the cost adders in the sheet; nothing is saved here
    const b = (await readBody(req, 70 * 1024 * 1024)) || {};
    let grid; try { const buf = Buffer.from(String(b.data || ''), 'base64'); grid = /\.csv$/i.test(String(b.name || '')) ? XRead.readCsv(buf.toString('utf8')) : XRead.readFirstSheet(buf); }
    catch (e) { return send(res, 422, { error: 'Could not read that file: ' + e.message + '. Upload an .xlsx or .csv.' }); }
    { const h = Costs.header(grid), n = h && String((grid[h.row] || [])[h.item] ?? ''); // the company's whole item list belongs in Import item costs: tell the page to go there
      if (h && (h.d1 >= 0 || h.status >= 0 || (/num|no\b|#/i.test(n) && grid.length > 2000))) return send(res, 200, { itemList: true }); }
    const cell = v => String(v ?? '').trim(), money = v => { const t = cell(v).replace(/[$,\s]/g, '').replace(/^[−–]/, '-').replace(/^\((.*)\)$/, '-$1'); if (!t) return null; const n = Number(t); return isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
    // find the header row: one cell names the adder, another the amount (the template, the price-list download, or a sheet of your own)
    let hr = -1, cN = 0, cA = 1, cT = -1, cB = -1, cY = -1, cC = -1, cP = -1, cU = -1;
    for (let r = 0; r < Math.min(grid.length, 12) && hr < 0; r++) {
      const row = (grid[r] || []).map(x => cell(x).toLowerCase()), fi = re => row.findIndex(x => re.test(x));
      const d = fi(/^descriptions?$/), n = d >= 0 ? d : fi(/^(cost adders?|adders?|name|item|option)$/), a = fi(/^(amount|price|cost|list price|adder price|\$)$/);
      if (n >= 0 && a >= 0) { hr = r; cN = n; cA = a; cT = fi(/^(notes?|comments?|details?)$/); cB = fi(/^burner$/); cY = fi(/^type$/); cC = fi(/^(category|categories|group)$/); cP = fi(/^(part|p\/n|sku|(part|item) ?(numbers?|no\.?|#))$/); cU = fi(/^used on$/); }
    }
    const want = String(b.burner || '').trim().toLowerCase(), out = [], errors = [], seen = new Map();
    for (let r = hr + 1; r < grid.length; r++) {
      const row = grid[r] || [], name = cell(row[cN]).replace(/\s+/g, ' '), raw = cell(row[cA]); if (!name && !raw) continue;
      if (cY >= 0 && cell(row[cY]) && !/adder/i.test(cell(row[cY]))) continue; // the full price-list sheet: skip configurations
      if (cB >= 0 && want && cell(row[cB]) && cell(row[cB]).toLowerCase() !== want) continue; // a sheet for several burners: just this one
      const at = `Row ${r + 1}`;
      if (hr < 0 && r === 0 && money(raw) !== null && isNaN(money(raw))) continue; // an unlabelled header row
      if (!name) { errors.push(`${at}: an amount with no description`); continue; }
      if (name.length > 80) { errors.push(`${at}: “${name.slice(0, 40)}…” is over 80 characters`); continue; }
      const price = money(raw); if (price !== null && isNaN(price)) { errors.push(`${at}: “${raw}” isn’t an amount (a number; minus for a deduct)`); continue; } // blank = no price yet
      const k = (cP >= 0 ? cell(row[cP]).toLowerCase() : '') + '|' + name.toLowerCase(); if (seen.has(k)) { errors.push(`${at}: “${name}” is also on row ${seen.get(k)}`); continue; } seen.set(k, r + 1);
      out.push({ part: cP >= 0 ? cell(row[cP]).slice(0, 40) : undefined, name, price, note: cT >= 0 ? cell(row[cT]).slice(0, 300) : undefined, cat: cC >= 0 ? cell(row[cC]).replace(/\s+/g, ' ').slice(0, 40) : undefined, used: cU >= 0 ? (/^(all|oil|gas)/i.exec(cell(row[cU])) || [''])[0].toLowerCase() || undefined : undefined });
      if (out.length > 2000) return send(res, 422, { error: 'That’s over 2,000 parts to add. To update costs from your full item list instead, use Import item costs… (its headers are Item Number and Standard Cost)' });
    }
    if (!out.length && !errors.length && cY >= 0) return send(res, 422, { error: `That sheet has no cost adders${want && cB >= 0 ? ' for ' + String(b.burner).slice(0, 40) : ''}.` });
    if (!out.length && !errors.length) return send(res, 422, { error: 'No cost adders found. Put the descriptions in a “Description” column and the amounts in an “Amount” column (download the template to see).' });
    return send(res, 200, { rows: out, errors, hasNote: cT >= 0 });
  }
  if (p === '/api/pricing/margins' && m === 'PUT') { // { list, was: { margins, tiers }, margins: { "<brand>|<name>": % }, tiers: [{ id, name, pct }] }: the Margins & Tiers page
    const b = (await readBody(req, 256 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more. Reload the page.' });
    const burners = getBurners(), old = priceLevels(), cur = marginsOf(all), sorted = o => JSON.stringify(Object.entries(o || {}).sort());
    if (!b.was || sorted(b.was.margins) !== sorted(cur) || JSON.stringify(b.was.tiers) !== JSON.stringify(old) || (b.qty && JSON.stringify(b.was.qty) !== JSON.stringify(qtyBreaks()))) return send(res, 409, { error: 'Someone else changed the margins, tiers or quantity breaks since you opened this page. Reload to see their changes.' });
    const tiers = [], seen = new Set(), set = [];
    for (const x of (Array.isArray(b.tiers) ? b.tiers : []).slice(0, 30)) { const name = String((x && x.name) || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40), raw = String((x && x.pct) ?? '').replace(/[%\s]/g, ''), pct = Number(raw || 0);
      if (!name && !raw) continue; if (!name) return send(res, 422, { error: 'Every tier needs a name' }); if (/^trade( price)?$/i.test(name)) return send(res, 422, { error: '“Trade” is the price before any discount, so it can’t be a tier' });
      if (!isFinite(pct) || pct < 0 || pct > 90) return send(res, 422, { error: `${name}: the discount must be 0 to 90 %` }); if (seen.has(name.toLowerCase())) return send(res, 422, { error: `${name} is listed twice` }); seen.add(name.toLowerCase());
      tiers.push({ id: old.some(o => o.id === x.id) ? x.id : crypto.randomBytes(4).toString('hex'), name, pct: Math.round(pct * 100) / 100 }); }
    const Q = b.qty ? Sell.cleanBreaks(b.qty, new Set(burners.map(keyOf))) : null; if (Q && Q.error) return send(res, 422, { error: Q.error });
    for (const [k, v] of Object.entries(b.margins && typeof b.margins === 'object' ? b.margins : {})) { const bu = burners.find(x => keyOf(x) === k); if (!bu) continue; const n = Catalog.margin(v); if (Number.isNaN(n)) return send(res, 422, { error: `${bu.brand} ${bu.name}: the margin must be a number from 0 to 95` }); if (n !== (cur[k] ?? null)) set.push([k, n]); }
    for (const [k, n] of set) { const e = all[k] || (all[k] = { configs: [], own: {} }); if (n === null) delete e.margin; else e.margin = n; e.at = new Date().toISOString(); }
    if (set.length) { const t = `Changed the margin of ${set.length} burner${set.length === 1 ? '' : 's'} in ${listName(pf, which)}`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    if (JSON.stringify(tiers) !== JSON.stringify(old)) { const s = getSettings(); s.priceLevels = tiers; writeJSON(F.settings, s); act('Changed the price tiers'); }
    if (Q && JSON.stringify(Q.qty) !== JSON.stringify(qtyBreaks())) { const s = getSettings(); s.qtyBreaks = Q.qty; writeJSON(F.settings, s); act('Changed the quantity breaks'); }
    return send(res, 200, priceView(readPF()));
  }
  if (p === '/api/pricing/match' && m === 'POST') { // the price for an RFQ's choices. Only trade prices leave here
    const { priv, ...out } = priceFor((await readBody(req, 16 * 1024)) || {}, 'now'); return send(res, 200, out);
  }
  if (p === '/api/pricing/specials' && m === 'PUT') { // { was, rows }: the Customer Pricing page
    const b = (await readBody(req, 1024 * 1024)) || {}, old = getSpecials(), pf = readPF(); if (JSON.stringify(b.was) !== JSON.stringify(old)) return send(res, 409, { error: 'Someone else changed customer pricing since you opened this page. Reload to see their changes.' });
    const names = new Map(); for (const r of allRfqs()) { const c = String(r.fields['q-co'] || '').trim(); if (c) names.set(custKey(c), c); } for (const c of getCustomers()) names.set(custKey(c.company), c.company);
    const r = Sell.cleanSpecials(b.rows, old, { burners: getBurners(), prices: pf.now, next: pf.next && pf.next.prices, known: c => names.get(custKey(c)) || '', key: custKey, who: me.name }); if (r.error) return send(res, 422, r);
    if (JSON.stringify(r.list) !== JSON.stringify(old)) { const had = new Map(old.map(x => [x.id, JSON.stringify(x)])), ids = new Set(r.list.map(x => x.id)), cos = [...new Set([...r.list.filter(x => had.get(x.id) !== JSON.stringify(x)), ...old.filter(x => !ids.has(x.id))].map(x => x.co))]; saveSpecials(r.list); act(`Changed special pricing${cos.length ? ' for ' + cos.slice(0, 4).join(', ') + (cos.length > 4 ? ` and ${cos.length - 4} more` : '') : ''}`); }
    return send(res, 200, priceView(readPF()));
  }
  if (p === '/api/pricing/test' && m === 'POST') { // the Price Tester (admins): the same answer an RFQ gets, with the costs behind it
    const b = (await readBody(req, 16 * 1024)) || {}, which = whichList(b.list), o = priceFor(b, which), { e, r, adders } = o.priv, k = String(b.k || '').toLowerCase(), net = a => a.price == null ? null : Math.round((a.price - (a.lessCost || 0)) * 100) / 100, raw = new Map(adders.map(a => [a.id, a]));
    const all = [r.match, ...r.alts, ...r.candidates].filter(Boolean), base = (b.cfg && all.find(c => c.id === b.cfg)) || (r.match && !r.alts.length ? r.match : null), std = o.adders.find(a => a.std), on = o.adders.filter(a => a.auto);
    if (std && !o.gtBox && !on.some(a => a.gt)) on.push(std); // the burner's standard gas train goes on by itself
    const out = { configs: [...new Map(all.map(c => [c.id, { id: c.id, name: c.name }])).values()], cfg: base ? base.id : '', noMargin: o.noMargin, total: o.total, included: o.included, missing: on.filter(a => a.price === null).map(a => a.name), customer: o.customer, levels: o.levels, margin: e.margin };
    if (!base || base.price == null || o.noMargin) return send(res, 200, out);
    const rows = [{ kind: 'config', name: base.name, cost: base.price, price: Schema.trade(base.price, e.margin) }, ...on.filter(a => a.price !== null).map(a => ({ kind: 'adder', name: (a.part ? a.part + ' – ' : '') + a.name, why: a.why || (a.std ? 'The burner’s standard gas train' : ''), cost: net(raw.get(a.id)), price: a.price }))];
    const cost = Math.round(rows.reduce((t, x) => t + x.cost, 0) * 100) / 100, qty = Schema.qtyOf((b.fields || {})['q-qty']), own = o.levels.find(l => l.id === o.level) || null, sp = Schema.pickSpecial(o.specials, k, base.id), Q = qtyBreaks();
    const calc = (lv, spc, n) => { const q = spc ? null : Schema.qtyBreak(Q, k, n), items = spc && spc.type === 'price' ? rows.map(x => x.kind === 'config' ? { ...x, price: spc.value } : x) : rows, l = { items, ...(spc && spc.type === 'pct' ? { level: 'Special', pct: spc.value } : lv && lv.pct ? { level: lv.name, pct: lv.pct } : {}), ...(spc && spc.type === 'price' ? { on: 'adders' } : {}), ...(q ? { qpct: q.pct, qmin: q.min } : {}) }, t = Schema.quoteMath(l); return { ...t, cuts: Schema.quoteCuts({ ...l, ...t }) }; };
    const pick = b.level === undefined || b.level === '*' ? null : String(b.level), lv = pick === null ? own : o.levels.find(l => l.id === pick) || null, use = pick === null ? sp : null, t = calc(lv, use, qty), steps = [1, ...Q.at.filter((_, i) => Q.all[i] != null || (Q.by[k] || [])[i] != null)];
    return send(res, 200, { ...out, rows, cost, qty, ...t, level: lv ? lv.id : '', special: use ? { type: use.type, value: use.value, until: use.until } : null,
      steps, grid: [{ name: 'Trade price', lv: null }, ...o.levels.map(l => ({ name: l.name, lv: l })), ...(sp ? [{ name: o.customer || b.co, sp }] : [])].map(g => ({ name: g.name + (g.sp ? ' (special)' : ''), on: use ? !!g.sp : !g.sp && (g.lv ? g.lv.id : '') === (lv ? lv.id : ''), prices: steps.map(n => calc(g.sp ? own : g.lv, g.sp || null, n).total) })) });
  }
  if (p === '/api/pricing/sheet' && m === 'GET') return send(res, 200, sheetOf(url.searchParams));
  if (p === '/api/pricing/sheet.html' && m === 'GET') return send(res, 200, sheetHtml(sheetOf(url.searchParams)), 'text/html; charset=utf-8');
  if (p === '/api/pricing/sheet.pdf' && m === 'GET') {
    const s = sheetOf(url.searchParams); if (!s.burners.length) return send(res, 422, { error: 'Nothing to put on that price sheet' });
    let pdf; try { pdf = await renderPDF({ url: `http://127.0.0.1:${PORT}/api/pricing/sheet.html?${url.searchParams}`, readyExpr: "document.readyState === 'complete' && document.fonts.status === 'loaded'", cookie: { name: 'bm_s', value: makeToken(me.name, me.ver || 0, 120e3) } }); } catch (e) { console.error('Price sheet PDF:', e.message); return send(res, 500, { error: 'The PDF couldn’t be made: ' + e.message }); }
    act(`Made a price sheet (${s.who})`); return send(res, 200, pdf, 'application/pdf', { 'Content-Disposition': `attachment; filename="${s.file}.pdf"` });
  }
  if (p === '/api/pricing/sheet.xlsx' && m === 'GET') {
    const s = sheetOf(url.searchParams); if (!s.burners.length) return send(res, 422, { error: 'Nothing to put on that price sheet' });
    const cols = [{ header: 'Burner', width: 22 }, { header: 'Configuration', width: 30 }, { header: 'Voltage', width: 30 }, ...(s.modes ? [{ header: 'Firing mode', width: 18 }] : []), ...(s.opts ? [{ header: 'Option', width: 46 }] : []), ...s.heads.map(h => ({ header: h, width: 13, type: 'usd' }))].map((c, i, l) => ({ ...c, group: i < l.length - s.heads.length ? s.title : 'Price each' }));
    const rows = s.burners.flatMap(b => [...b.rows.map(r => [b.brand + ' ' + b.burner, r.name, r.volts.join(', '), ...(s.modes ? [r.mode] : []), ...(s.opts ? [''] : []), ...r.prices]), ...b.opts.map(o => [b.brand + ' ' + b.burner, o.part, '', ...(s.modes ? [''] : []), o.name, ...o.prices])]);
    act(`Made a price sheet (${s.who})`); return send(res, 200, XLSX.buildGrid({ sheet: 'Price sheet', title: `${s.title}. ${s.dated}. ${s.foot}`, cols, rows }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': `attachment; filename="${s.file}.xlsx"` });
  }
  if (p.startsWith('/api/manuals') && me.role !== 'admin') return send(res, 403, { error: 'Admins only' }); // kept for admins only
  if (p === '/api/manuals' && m === 'GET') { const o = MANUALS.load(); return send(res, 200, { ...o, running: MANUALS.status(), coverage: MANUALS.coverage(getBurners()) }); }
  if (p === '/api/manuals/link' && m === 'POST') { // pick a burner's manual by hand: id = a manual, 'none' = it has none, '' = match automatically
    const b = (await readBody(req, 4096)) || {}, k = String(b.k || '').toLowerCase(), v = String(b.id || '');
    const burner = getBurners().find(x => keyOf(x) === k); if (!burner) return send(res, 404, { error: 'No such burner' });
    const man = v && v !== 'none' ? MANUALS.load().items.find(x => x.id === v) : null; if (v && v !== 'none' && !man) return send(res, 404, { error: 'No such manual' });
    MANUALS.setLink(k, v); act(`Set the manual for ${burner.brand} ${burner.name}: ${man ? man.title : v === 'none' ? 'none' : 'automatic'}`);
    return send(res, 200, MANUALS.coverage([burner])[0]);
  }
  if (p === '/api/manuals/file' && m === 'GET') {
    const f = MANUALS.filePath(String(url.searchParams.get('id') || ''));
    if (!f) return send(res, 404, { error: 'Not downloaded yet' });
    const name = (f.it.brand + ' ' + f.it.title).replace(/[^\w .,()&+-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) + '.pdf';
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename="${name.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
    return fs.createReadStream(f.file).pipe(res);
  }
  if (p === '/api/manuals/check' && m === 'POST') {
    if (MANUALS.status()) return send(res, 409, { error: 'Already checking' });
    checkManuals(me.name).catch(e => console.error('Manual check failed:', e.message)); // runs in the background; the page polls
    return send(res, 202, { started: true });
  }
  if (p === '/api/manuals/include' && m === 'POST') {
    const b = (await readBody(req, 4096)) || {}, it = MANUALS.setInclude(String(b.id || ''), b.include === true);
    if (!it) return send(res, 404, { error: 'No such manual' });
    act(`${it.include ? 'Kept' : 'Stopped keeping'} the ${it.brand} manual “${it.title}”`); return send(res, 200, it);
  }
  if (p === '/api/burners/export.xlsx' && m === 'POST') { // the bulk-edit table as an Excel file, built from what the table shows
    const b = (await readBody(req, 4 * 1024 * 1024)) || {};
    const T = ['text', 'number', 'bool', 'list'], str = (v, n) => String(v == null ? '' : v).slice(0, n);
    if (!Array.isArray(b.cols) || !b.cols.length || b.cols.length > 300 || !Array.isArray(b.rows) || b.rows.length > 2000) return send(res, 400, { error: 'Nothing to export' });
    const cols = b.cols.map(c => ({ header: str(c && c.header, 80), group: str(c && c.group, 40), type: T.includes(c && c.type) ? c.type : 'text', width: Math.min(60, Math.max(6, +(c && c.width) || 0)) || undefined,
      options: Array.isArray(c && c.options) ? c.options.slice(0, 40).map(o => str(o, 60)) : undefined }));
    const rows = b.rows.map(r => r && !Array.isArray(r) && typeof r.band === 'string' ? { band: str(r.band, 120), note: str(r.note, 120), kind: r.kind === 'sec' ? 'sec' : 'grp' } : cols.map((c, i) => { const v = Array.isArray(r) ? r[i] : null;
      if (v && typeof v === 'object' && v.na) return null; // doesn't apply to this burner: shaded, like the table
      return c.type === 'bool' ? (v === true || v === false ? v : null) : c.type === 'number' ? (typeof v === 'number' && isFinite(v) ? v : '') : (v == null ? '' : str(v, 2000)); }));
    const d = new Date().toISOString().slice(0, 10);
    return send(res, 200, XLSX.buildGrid({ sheet: 'Burners', title: 'Burner matrix ' + d, cols, rows }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'Content-Disposition': `attachment; filename="Burners ${d}.xlsx"`, 'Cache-Control': 'no-store' });
  }
  if (p === '/api/burners/bulk' && m === 'POST') { // bulk edit: body {changes:[{base, burner}]}; name and brand can't change here
    const { changes } = (await readBody(req, 2 * 1024 * 1024)) || {};
    if (!Array.isArray(changes) || !changes.length || changes.length > 500) return send(res, 400, { error: 'Nothing to save' });
    const list = getBurners(), errs = [], seen = new Set(), done = [];
    for (const c of changes) {
      const b = c && c.burner, base = c && c.base;
      if (!b || !base || typeof b !== 'object' || typeof base !== 'object' || !base.name || !base.brand) { errs.push('Bad change'); continue; }
      const k = keyOf(base), i = list.findIndex(x => keyOf(x) === k);
      if (i < 0 || seen.has(k)) { errs.push(`${base.brand} ${base.name}: removed or listed twice`); continue; }
      seen.add(k);
      if (keyOf(b) !== k) { errs.push(`${base.brand} ${base.name}: rename it in the Burners tab`); continue; }
      // someone else saved it since this table was loaded
      if (JSON.stringify(list[i]) !== JSON.stringify(base)) { errs.push(`${base.brand} ${base.name} was changed by someone else since you opened the table. Click Back to single burner, then Bulk edit again to load it fresh.`); continue; }
      gasOnly(b); const e = Schema.check(b); if (e.length) { errs.push(...e.map(x => `${b.brand} ${b.name}: ${x}`)); continue; }
      if (JSON.stringify(b) !== JSON.stringify(list[i])) { list[i] = b; done.push(b.name); }
    }
    if (errs.length) return send(res, 422, { errors: errs });
    if (!done.length) return send(res, 200, { ok: true, burners: list }); // nothing actually changed: no History entry
    const e = saveBurners(list, me.name, `Bulk edited ${done.length} burner${done.length > 1 ? 's' : ''}`);
    if (e) return send(res, 422, { errors: e });
    act(`Bulk edited ${done.length} burner${done.length > 1 ? 's' : ''}: ${done.join(', ')}`.slice(0, 500), LAST_HIST);
    return send(res, 200, { ok: true, burners: list });
  }
  if (p === '/api/burners' && m === 'DELETE') {
    const { key } = await readBody(req, 4096);
    const list = getBurners(); const i = list.findIndex(b => keyOf(b) === String(key).toLowerCase());
    if (i < 0) return send(res, 404, { error: 'Not found' });
    const [gone] = list.splice(i, 1);
    if (!saveBurners(list, me.name, 'Deleted ' + gone.brand + ' ' + gone.name)) act('Deleted burner ' + gone.brand + ' ' + gone.name, LAST_HIST);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/history' && m === 'GET') {
    const out = fs.readdirSync(F.history).filter(f => f.endsWith('.json')).sort().reverse().slice(0, 100).map(f => {
      const h = readJSON(path.join(F.history, f), {}); return { id: f.replace(/\.json$/, ''), at: h.at, by: h.by, action: h.action };
    });
    return send(res, 200, out);
  }
  if (p === '/api/restore' && m === 'POST') { // restores the list as it was BEFORE the chosen change
    const { id } = await readBody(req, 4096);
    if (!/^[\w-]+$/.test(String(id))) return send(res, 400, { error: 'Bad id' });
    if (/^p-/.test(id)) { // a price change: put the whole price file back as it was before it
      if (me.role !== 'admin') return send(res, 403, { error: 'Only admins can undo price changes' });
      const h = readJSON(path.join(PHIST, id + '.json'), null); if (!h) return send(res, 404, { error: 'Not found' });
      savePF(Catalog.load(h.pricing, priceCtx()), me.name, `Undid "${h.action}" (${h.at.slice(0, 16).replace('T', ' ')})`); act(`Undid price change "${h.action}"`, LAST_PHIST);
      return send(res, 200, { ok: true });
    }
    const h = readJSON(path.join(F.history, id + '.json'), null);
    if (!h) return send(res, 404, { error: 'Not found' });
    const e = saveBurners(h.burners, me.name, `Undid "${h.action}" (${h.at.slice(0, 16).replace('T', ' ')})`); if (!e) act(`Undid burner change "${h.action}"`, LAST_HIST);
    return e ? send(res, 422, { errors: e }) : send(res, 200, { ok: true });
  }
  if (p === '/api/photos/localize' && m === 'POST') return send(res, 200, await localizePhotos(me.name));
  if (p === '/api/photo' && m === 'POST') { // {name, data: dataURL}
    const { name = '', data = '' } = await readBody(req);
    const mm = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(data);
    if (!mm) return send(res, 400, { error: 'Photo must be a JPG, PNG or WebP' });
    const buf = Buffer.from(mm[2], 'base64');
    if (buf.length > 4 * 1024 * 1024) return send(res, 413, { error: 'Photo is over 4 MB' });
    const base = String(name).toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'photo';
    const file = `${base}-${Date.now().toString(36)}.${mm[1] === 'jpeg' ? 'jpg' : mm[1]}`;
    fs.writeFileSync(path.join(F.photos, file), buf);
    return send(res, 200, { path: 'photos/' + file });
  }
  if (p === '/api/password' && m === 'POST') {
    const { current = '', next = '' } = await readBody(req, 4096);
    const pk = clientIp(req); if (limited(pk, me.name)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    if (!checkPw(String(current), me.hash)) { failed(pk, me.name); return send(res, 401, { error: 'Current password is wrong' }); }
    if (String(next).length < 8) return send(res, 422, { error: 'New password must be at least 8 characters' });
    me.hash = hashPw(String(next)); me.ver = (me.ver || 0) + 1; saveUsers();
    // keep the same kind of session (a "keep me signed in" session stays long)
    let life = SESSION_HOURS * 3600;
    try { const t = /(?:^|;\s*)bm_s=([^;.]+)/.exec(req.headers.cookie || ''); const e = JSON.parse(Buffer.from(t[1], 'base64url').toString()).e;
      if (e - Date.now() > SESSION_HOURS * 3600e3) life = REMEMBER_DAYS * 86400; } catch {}
    return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie(makeToken(me.name, me.ver, life * 1000), life) });
  }

  // ----- admin-only: appliance spec guides -----
  if (p.startsWith('/api/specs')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    const okStr = (b, n) => typeof b === 'string' && b.trim() && b.trim().length <= n;
    const meta = s => ({ id: s.id, brand: s.brand, name: s.name || '', title: Specs.title(s), count: s.rows.length, cols: s.cols, roles: s.roles, burner: s.burner || '', rateUnit: s.rateUnit || '', updated: s.updated, by: s.by, hasPrevious: SPECS.hasPrevious(s.id) });
    if (p === '/api/specs' && m === 'GET') return send(res, 200, SPECS.sets().map(meta).concat(SPECS.removed().map(r => ({ id: r.id, brand: r.brand, name: r.name, title: Specs.title(r), count: 0, removed: true, prevCount: r.count, hasPrevious: true }))));
    if (p === '/api/specs/import' && m === 'POST') { // one file = one guide; a guide with the same brand + name is replaced (and kept for Restore)
      const b = (await readBody(req, 25 * 1024 * 1024)) || {};
      if (!okStr(b.brand, 40)) return send(res, 422, { error: 'Pick the brand these specs are for' });
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 40) : Specs.guideName(b.file);
      const out = SPECS.importCSV(b.brand.trim(), name, String(b.csv || ''), me.name, typeof b.burner === 'string' ? b.burner : '', b.dryRun === true);
      if (out.error) return send(res, 422, { error: out.error, needBurner: !!out.needBurner });
      const info = b.dryRun === true ? { id: out.set.id, title: Specs.title(out.set), count: out.set.rows.length } : meta(out.set);
      if (b.dryRun !== true) act(`Loaded the ${Specs.title(out.set)} spec guide (${out.set.rows.length} specs${out.diff ? `: ${out.diff.added} added, ${out.diff.removed} removed, ${out.diff.changed} changed` : ''})`);
      return send(res, 200, { ...info, dryRun: b.dryRun === true, skipped: out.skipped, warnings: out.warnings, diff: out.diff, replaces: out.replaces });
    }
    const one = id => SPECS.get(String(id || ''));
    if (p === '/api/specs/export' && m === 'GET') {
      const s = one(url.searchParams.get('id')); if (!s) return send(res, 404, { error: 'No such spec guide' });
      return send(res, 200, Specs.toCSV(s.cols, s.rows.map(r => r.v)), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${s.id}-specs.csv"` });
    }
    if (p === '/api/specs/restore' && m === 'POST') { const b = (await readBody(req, 1024)) || {}; act(`Restored the previous version of spec guide ${String(b.id || '')}`); return SPECS.restorePrevious(String(b.id || '')) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No previous version to restore' }); }
    if (p === '/api/specs' && m === 'DELETE') { const b = (await readBody(req, 1024)) || {}; if (!one(b.id)) return send(res, 404, { error: 'No such spec guide' }); act(`Removed the ${Specs.title(one(b.id))} spec guide`); SPECS.remove(b.id); return send(res, 200, { ok: true }); }
    if (p === '/api/specs/rows' && m === 'GET') { // find rows to edit
      const s = one(url.searchParams.get('id')); if (!s) return send(res, 404, { error: 'No such spec guide' });
      const q = String(url.searchParams.get('q') || '').slice(0, 100), hits = q ? SPECS.search(q, 200, s).map(h => h.row) : s.rows.slice(0, 50);
      return send(res, 200, { cols: s.cols, roles: s.roles, burner: s.burner || '', total: s.rows.length, rows: hits.slice(0, 100) });
    }
    if (p === '/api/specs/misses' && m === 'GET') { // appliance lookups that found nothing, most asked first (drop off once a spec matches)
      const names = new Map(users.map(u => [u.name, u.full || u.name]));
      return send(res, 200, Object.entries(getSMiss()).filter(([, e]) => !e.dismissed && !SPECS.search(e.q, 1).length)
        .map(([k, e]) => ({ k, q: e.q, n: e.n, last: e.last, users: e.users.map(u => names.get(u) || u) })).sort((a, c) => c.n - a.n || String(c.last).localeCompare(String(a.last))));
    }
    if (p === '/api/specs/misses' && m === 'DELETE') { const b = (await readBody(req, 1024)) || {}, mm = getSMiss(); if (!mm[b.k]) return send(res, 404, { error: 'Not found' }); mm[b.k].dismissed = true; mm[b.k].n = 0; writeJSON(F.smiss, mm); return send(res, 200, { ok: true }); }
    if (p === '/api/specs/row' && (m === 'POST' || m === 'DELETE')) { // add / change / delete one spec
      const b = (await readBody(req, 64 * 1024)) || {}, s = one(b.guide); if (!s) return send(res, 404, { error: 'No such spec guide' });
      const i = b.id ? s.rows.findIndex(r => r.id === b.id) : -1;
      if (b.id && i < 0) return send(res, 404, { error: 'That spec was changed or removed. Search again.' });
      const cur = { ...s, rows: s.rows.slice(), updated: new Date().toISOString(), by: me.name };
      if (m === 'DELETE' && i < 0) return send(res, 404, { error: 'Which spec?' });
      if (m === 'DELETE') { act(`Deleted spec ${s.rows[i].v[s.roles.mfg]} ${s.rows[i].v[s.roles.model]} from ${Specs.title(s)}`); cur.rows.splice(i, 1); SPECS.save(cur); return send(res, 200, { ok: true, count: cur.rows.length }); }
      const v = s.cols.map((_, k) => String(Array.isArray(b.v) && b.v[k] != null ? b.v[k] : '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 1000));
      const need = ['mfg', 'model', 'burner'].filter(k => s.roles[k] >= 0 && !v[s.roles[k]]);
      if (need.length) return send(res, 422, { error: `Fill in ${need.map(k => s.cols[s.roles[k]]).join(', ')}.` });
      const row = { id: i >= 0 ? s.rows[i].id : Specs.rid(), v };
      if (i >= 0) cur.rows[i] = row; else cur.rows.unshift(row);
      act(`${i >= 0 ? 'Edited' : 'Added'} spec ${v[s.roles.mfg]} ${v[s.roles.model]} in ${Specs.title(s)}`); SPECS.save(cur); return send(res, 200, { ok: true, row, count: cur.rows.length });
    }
    return send(res, 404, { error: 'Not found' });
  }
  // ----- admin-only: settings -----
  if (p === '/api/settings') {
    if (me.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    const info = () => { const c = Mail.config(), s = getSettings(); return { rfqTo: s.rfqTo || '', labTo: s.labTo || '', labUsers: users.filter(u => u.role === 'lab').map(u => u.email || u.full || u.name), envRfqTo: RFQ_TO_ENV, effective: rfqTo(),
      mail: Mail.configured(), smtpHost: c.host, smtpFrom: c.from, followUpDays: followUpDays(), stepDownWarn: stepDownWarn(),
      quoteDays: quoteDays(), quoteTerms: quoteTerms(), priceLevels: priceLevels(),
      lastBackup: s.lastBackup || null, backups: listBackups().slice(0, 5), backupKeep: BACKUP_KEEP, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }; };
    if (m === 'GET') return send(res, 200, info());
    if (m === 'PUT') {
      const b = await readBody(req, 4096), s = getSettings();
      if (b.rfqTo !== undefined) {
        const list = Mail.splitList(b.rfqTo);
        if (!list.every(Mail.isEmail)) return send(res, 422, { error: 'Enter valid email addresses, separated by commas' });
        if (list.length > 10) return send(res, 422, { error: 'Up to 10 addresses' });
        s.rfqTo = list.join(', ');
      }
      if (b.labTo !== undefined) { const list = Mail.splitList(b.labTo); if (!list.every(Mail.isEmail)) return send(res, 422, { error: 'Send lab requests to: enter valid email addresses, separated by commas' }); if (list.length > 10) return send(res, 422, { error: 'Up to 10 addresses' }); s.labTo = list.join(', '); }
      if (b.followUpDays !== undefined) {
        const d = Number(b.followUpDays);
        if (!Number.isInteger(d) || d < 0 || d > 90) return send(res, 422, { error: 'Follow-up days must be a whole number from 0 (off) to 90' });
        s.followUpDays = d;
      }
      if (b.stepDownWarn !== undefined) s.stepDownWarn = b.stepDownWarn === true;
      if (b.quoteDays !== undefined) { const d = Number(b.quoteDays); if (!Number.isInteger(d) || d < 0 || d > 365) return send(res, 422, { error: 'Quotes good for: a whole number of days from 0 (no expiry) to 365' }); s.quoteDays = d; }
      if (b.quoteTerms !== undefined) s.quoteTerms = String(b.quoteTerms || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 3000);
      act('Changed settings');
      s.updated = new Date().toISOString(); s.updatedBy = me.name;
      writeJSON(F.settings, s);
      return send(res, 200, info());
    }
  }
  if (p === '/api/backup' && m === 'POST') {
    if (me.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    try { const b = runBackup('manual, ' + me.name); return send(res, 200, b); }
    catch (e) { console.error('Backup failed:', e.message); return send(res, 500, { error: 'Backup failed: ' + e.message }); }
  }
  // ----- admin-only: users -----
  if (p.startsWith('/api/users')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    if (m === 'GET') return send(res, 200, users.map(pub));
    const b = await readBody(req, 4096);
    const name = String(b.name || '').trim().toLowerCase();
    if (m === 'POST') {
      if (!validName(name)) return send(res, 422, { error: 'Username: an email address, or 2–32 letters, numbers, dot, dash or underscore' });
      if (users.some(u => u.name === name)) return send(res, 422, { error: 'That username exists' });
      const noPw = !b.password && b.role === 'lab'; // only uses the parts library; can't sign in to the matrix until an admin sets a password
      if (!noPw && String(b.password || '').length < 8) return send(res, 422, { error: 'Password must be at least 8 characters' });
      const nu = { name, role: normRole(b.role), hash: noPw ? '' : hashPw(String(b.password)), created: new Date().toISOString() }; contact(nu, b); if (!nu.email && Mail.isEmail(name)) nu.email = name; users.push(nu);
      saveUsers(); act(`Added user ${name} (${nu.role})`); return send(res, 200, { ok: true });
    }
    const u = users.find(x => x.name === name);
    if (!u) return send(res, 404, { error: 'No such user' });
    if (m === 'PATCH') {
      if (b.password !== undefined) { if (String(b.password).length < 8) return send(res, 422, { error: 'Password must be at least 8 characters' });
        u.hash = hashPw(String(b.password)); u.ver = (u.ver || 0) + 1; }
      if (b.role) { if (u.role === 'admin' && b.role !== 'admin' && users.filter(x => x.role === 'admin').length < 2) return send(res, 422, { error: 'Keep at least one admin' });
        u.role = normRole(b.role); }
      contact(u, b);
      saveUsers(); act(`Changed user ${u.name}${b.role ? ' (role ' + u.role + ')' : ''}${b.password !== undefined ? ' (password reset)' : ''}`); return send(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      if (u.name === me.name) return send(res, 422, { error: "You can't remove yourself" });
      if (u.role === 'admin' && users.filter(x => x.role === 'admin').length < 2) return send(res, 422, { error: 'Keep at least one admin' });
      users = users.filter(x => x !== u); saveUsers(); act(`Removed user ${u.name}`); writeJSON(F.push, getSubs().filter(s => s.user !== u.name)); return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'Not found' });
}

// ---------- routing ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p; try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad request', 'text/plain'); }
    if (p.startsWith('/api/')) { await api(req, res, url); if (req.act && res.statusCode < 400) logAct(req.act.by, req.act.t, req.act.h); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    // lab.<anything> is the parts library: the same container, port and accounts, told apart by the address it was opened with
    const labSite = isLabSite(req);
    if (labSite && /^\/(index\.html|admin\/?)$/.test(p)) return send(res, 302, '', 'text/plain', { Location: '/' });
    // public bits: the sign-in page and what it needs
    if (p === '/login' || p === '/login/') return sendPage(res, path.join(HTML, 'login.html'));
    if (p === '/sw.js') return send(res, 200, SW_JS, 'text/javascript; charset=utf-8');
    if (p === '/manifest.webmanifest') return sendFile(res, path.join(HTML, 'manifest.webmanifest'), 'no-cache');
    if (p.startsWith('/icons/')) return sendFile(res, path.join(HTML, 'icons', path.basename(p)), 'public, max-age=86400');
    if (!(p === '/favicon.svg' || p.startsWith('/logos/'))) {
      const me = readSession(req);
      if (!me) {
        if (p === '/' || p === '/index.html' || p === '/admin' || p === '/admin/' || p === '/parts')
          return send(res, 302, '', 'text/plain', { Location: '/login' + (labSite ? '' : p.startsWith('/admin') ? '?next=admin' : p === '/parts' ? '?next=parts' : '') });
        return send(res, 401, 'Sign in required', 'text/plain');
      }
      if (!canEditData(me) && p.startsWith('/admin')) return send(res, 302, '', 'text/plain', { Location: '/' });
    }
    if (p === '/burners.json') return sendFile(res, F.burners);
    if (p === '/admin/') return send(res, 302, '', 'text/plain', { Location: '/admin' }); // relative photo paths need /admin
    if (p === '/admin') return sendPage(res, path.join(HTML, 'admin.html'));
    if (p === '/parts' || (labSite && p === '/')) return sendPage(res, path.join(HTML, 'parts.html'));
    if (p === '/' || p === '/index.html') return sendPage(res, path.join(HTML, 'index.html'));
    if (p.startsWith('/photos/')) { // uploaded photos first, then the ones shipped in the image
      const name = path.basename(p);
      const up = path.join(F.photos, name);
      return sendFile(res, fs.existsSync(up) ? up : path.join(HTML, 'photos', name), 'private, max-age=3600');
    }
    const file = path.normalize(path.join(HTML, p === '/' ? 'index.html' : p));
    if (!file.startsWith(HTML + path.sep) || /\/\./.test(p) || p.endsWith('burners.json')) return send(res, 404, 'Not found', 'text/plain');
    return sendFile(res, file, /^\/(logos\/|favicon\.svg)/.test(p) ? 'public, max-age=86400' : undefined);
  } catch (e) {
    send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.code ? e.message : 'Server error' });
    if (!e.code) console.error(e);
  }
});
// one-time data updates for the live burner list (each runs once; recorded in settings.json and in History)
function migrate() {
  const st = getSettings(), done = Array.isArray(st.migrations) ? st.migrations : [];
  if (!done.includes('oil-b20')) {
    const ORDER = ['#2', 'B20', 'B100', 'R100'], rank = x => ORDER.includes(x) ? ORDER.indexOf(x) : 9;
    const list = getBurners(); let n = 0;
    for (const b of list) if (b.fuel === 'oil') {
      const have = String(b.biofuel || '').split(',').map(x => x.trim()).filter(Boolean);
      if (!have.includes('B20')) { have.push('B20'); n++; }
      b.biofuel = have.sort((a, c) => rank(a) - rank(c)).join(', ');
    }
    const err = n ? saveBurners(list, 'system', 'Added B20 fuel rating to all oil burners') : null;
    if (err) { console.warn('B20 update skipped:', err.join('; ')); return; }
    if (n) console.log(`Added B20 to ${n} oil burner(s)`);
    const s2 = getSettings(); s2.migrations = [...done, 'oil-b20']; writeJSON(F.settings, s2);
  }
  // Power notes and Air tube / insertion were taken out of the burner editor; 50 Hz went from yes/no to per supply (120 V)
  const d2 = Array.isArray(getSettings().migrations) ? getSettings().migrations : [];
  if (!d2.includes('drop-powertext-airtube')) {
    const list = getBurners(); let n = 0;
    for (const b of list) {
      for (const k of ['powerText', 'airTube']) if (k in b) { delete b[k]; n++; }
      if (b.hz50 === true) { b.hz50 = (b.power || []).filter(p => Schema.HZ50.includes(p)); if (!b.hz50.length) delete b.hz50; n++; }
    }
    const err = n ? saveBurners(list, 'system', 'Removed power notes and air tube / insertion text; 50 Hz set per supply') : null;
    if (err) { console.warn('Burner clean-up skipped:', err.join('; ')); return; }
    const s3 = getSettings(); s3.migrations = [...d2, 'drop-powertext-airtube']; writeJSON(F.settings, s3);
  }
  // flame length / width were replaced by the minimum chamber size at max rate (L × W × H)
  const d3 = Array.isArray(getSettings().migrations) ? getSettings().migrations : [];
  if (!d3.includes('drop-flame-size')) {
    const list = getBurners(); let n = 0;
    for (const b of list) for (const k of ['flameLength', 'flameWidth']) if (k in b) { delete b[k]; n++; }
    const err = n ? saveBurners(list, 'system', 'Removed flame length / width (replaced by minimum chamber size at max rate)') : null;
    if (err) { console.warn('Flame size clean-up skipped:', err.join('; ')); return; }
    const s4 = getSettings(); s4.migrations = [...d3, 'drop-flame-size']; writeJSON(F.settings, s4);
  }
  // the Propane / LP note was taken out of the burner editor
  const d4 = Array.isArray(getSettings().migrations) ? getSettings().migrations : [];
  if (!d4.includes('drop-propane')) {
    const list = getBurners(); let n = 0;
    for (const b of list) if ('propane' in b) { delete b.propane; n++; }
    const err = n ? saveBurners(list, 'system', 'Removed the Propane / LP notes') : null;
    if (err) { console.warn('Propane clean-up skipped:', err.join('; ')); return; }
    const s5 = getSettings(); s5.migrations = [...d4, 'drop-propane']; writeJSON(F.settings, s5);
  }
}
// 208-240 VAC 1P became two voltages, 240 VAC and 220 VAC 50 Hz: burners, then RFQs that haven't been emailed (ones that have stay as sent)
function migrateVolts() {
  const list = JSON.parse(JSON.stringify(getBurners())); let n = 0; for (const b of list) if (Schema.splitVolt(b)) n++;
  if (n) { const t = '208-240 VAC 1P is now 240 VAC and 220 VAC 50 Hz, and 208-240 VAC 3P is 208 VAC 3P (burners)', e = saveBurners(list, 'system', t); if (e) throw new Error(e.slice(0, 3).join('; ')); logAct('system', t, LAST_HIST); }
  for (const r of allRfqs()) if (isDraft(r)) { const o = Schema.splitRFQ(r); if (o !== r) writeJSON(rfqFile(r.id), o); }
}
try { migrateVolts(); } catch (e) { console.error('Splitting 208-240 VAC 1P failed:', e.message); }
try { migrate(); } catch (e) { console.error('Data update failed:', e.message); }
// parts availability and ease of service were dropped: clear them from saved burners once (undoable from History)
{ const l = getBurners(); if (l.some(b => 'parts' in b || 'service' in b)) { for (const b of l) { delete b.parts; delete b.service; }
  const r = saveBurners(l, 'system', 'Removed parts availability and ease of service'); if (Array.isArray(r) && r.length) console.error('Could not clear parts / service:', r.slice(0, 3)); } }
// once: the pump list in Settings changes to the coded names
function migratePumps() {
  const s = getSettings(); if (s.pumpV === 2) return;
  const old = v => Pricing.OLDPUMPS[String(v).trim().toLowerCase()];
  if (Array.isArray(s.pumpTypes) && s.pumpTypes.length) { const extra = s.pumpTypes.filter(p => !old(p) && !Pricing.PUMPS.includes(p)); if (extra.length) s.pumpTypes = [...Pricing.PUMPS, ...extra]; else delete s.pumpTypes; }
  s.pumpV = 2; writeJSON(F.settings, s);
}
// once: price files from before the cost adder catalog are brought over (lib/catalog.js upgrade). The file as it was stays in pricing-before-catalog.json
function migrateCatalog() {
  const raw = readJSON(F.pricing, null); if (raw && raw.v === 3) return;
  if (raw) { const keep = path.join(DATA, 'pricing-before-catalog.json'); if (!fs.existsSync(keep)) fs.copyFileSync(F.pricing, keep); }
  const t = 'Cost adders moved to one list of categories and parts'; savePF(readPF(), 'system', t); if (raw) logAct('system', t, LAST_PHIST);
}
try { migratePumps(); } catch (e) { console.error('Pump type update failed:', e.message); }
// once: the four usual price tiers, with no discount until one is typed in (any tiers already there stay)
function migrateTiers() { const s = getSettings(); if (s.tiersV) return; const l = priceLevels(); for (const name of ['OEM1', 'OEM2', 'OEM3', 'DISTY']) if (!l.some(x => x.name.toLowerCase() === name.toLowerCase())) l.push({ id: crypto.randomBytes(4).toString('hex'), name, pct: 0 }); s.priceLevels = l; s.tiersV = 1; writeJSON(F.settings, s); }
try { migrateTiers(); } catch (e) { console.error('Adding the price tiers failed:', e.message); }
try { migrateCatalog(); } catch (e) { console.error('Bringing the prices over failed:', e); }
// control, pump and valve lists typed into a burner's own RFQ form: those choices come from Cost Adders now. A burner's standard moves to the
// same choice there ("7565" -> "7565 (GeniSys 2.0 Oil Control)"); what was typed is noted in the activity log
function migrateVoltPrices() { if (!JSON.stringify(readJSON(F.pricing, null) || '').match(/208-240 VAC [13]P/)) return; savePF(readPF(), 'system', '208-240 VAC 1P is now 240 VAC and 220 VAC 50 Hz, and 208-240 VAC 3P is 208 VAC 3P'); }
function migrateLists() {
  const old = getBurners(), list = JSON.parse(JSON.stringify(old)), rp = rfqPicks(), log = [], std = [], all = b => Schema.stdBoxes(b, rp);
  for (const [i, b] of list.entries()) { const had = Schema.CAT_BOXES.map(id => [id, (((b.rfqForm || {}).boxes || {})[id] || {}).options]).filter(x => Array.isArray(x[1])); if (!Schema.dropLists(b)) continue;
    const was = all(old[i]), now = all(b); log.push(`${b.brand} ${b.name}: its own ${had.map(([id, l]) => `${(Schema.RFQ_BOXES.find(x => x.id === id) || {}).label.replace(/ \(.*/, '').toLowerCase()} list (${l.join(', ')})`).join(' and ')} was replaced by the choices in Cost Adders`);
    for (const [id] of had) { const w = was.find(x => x.box === id), n = now.find(x => x.box === id); if (!w || !w.cur || !n || n.cur) continue; const t = w.opts.find(o => o[0] === w.cur)[1].toLowerCase(), same = n.opts.filter(o => { const l = o[1].toLowerCase(); return l === t || l.startsWith(t + ' ') || (id === 'q-oval' && /^with(out)?\b/.exec(l)?.[0] === /^with(out)?\b/.exec(t)?.[0]); }); std.push([keyOf(b), n.id, same.length === 1 ? same[0][0] : '']); } }
  if (!log.length) return; const e = saveBurners(list, 'system', 'Control, pump and valve choices come from Cost Adders'); if (e) throw new Error(e.join('; '));
  if (std.length) { const pf = readPF(); for (const [k, c, v] of std) { if (v) (pf.defs[k] = pf.defs[k] || {})[c] = v; else if (pf.defs[k]) delete pf.defs[k][c]; } savePF(pf, 'system', 'Standard options follow the choices in Cost Adders'); }
  for (const t of log) logAct('system', t);
}
function migrateUL() { if (/"ul:|"f":"ul"|"c-ul"/.test(JSON.stringify(readJSON(F.pricing, null) || ''))) savePF(readPF(), 'system', 'UL class is no longer a cost adder'); }
try { migrateUL(); } catch (e) { console.error('Taking UL class out of the cost adders failed:', e.message); }
try { migrateVoltPrices(); } catch (e) { console.error('Splitting 208-240 VAC 1P in the prices failed:', e.message); }
try { migrateLists(); } catch (e) { console.error('Moving the burners’ own choices to Cost Adders failed:', e); }

server.listen(PORT, () => {
  console.log(`Burner matrix on port ${PORT}, data in ${DATA}`);
  setTimeout(() => localizePhotos().catch(e => console.warn('Photo download failed:', e.message)), 3000);
  // burner manuals: check the websites once a week (and soon after start if it's been longer)
  const manualsDue = () => { const l = MANUALS.load().lastRun; return !l || Date.now() - Date.parse(l.at) > 7 * 864e5; };
  if (process.env.MANUALS_AUTO !== 'off') {
    setTimeout(() => { if (manualsDue()) checkManuals('system').catch(e => console.warn('Manual check failed:', e.message)); }, 5 * 60e3).unref();
    setInterval(() => { if (manualsDue()) checkManuals('system').catch(e => console.warn('Manual check failed:', e.message)); }, 6 * 3600e3).unref();
  }
  const tidyParts = () => { try { Parts.sweep(F.partImgs, getParts(), [...getTests().flatMap(t => t.images || []), ...partHist().flatMap(e => [e.before, e.after]).flatMap(x => (x && x.images) || [])]); } catch (e) { console.warn('Part photo tidy-up:', e.message); } }; tidyParts(); setInterval(tidyParts, 864e5).unref();
  scheduleBackup();
  // missed the last 1:00 a.m. run (server was off)? take one shortly after start
  const lb = getSettings().lastBackup; if (!lb || Date.now() - Date.parse(lb.at) > 26 * 3600e3)
    setTimeout(() => { try { runBackup('catch-up after start'); } catch (e) { console.error('Backup failed:', e.message); } }, 60e3);
});
