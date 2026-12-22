// Burner Selection Matrix server: public page + login-protected admin.
// No dependencies; Node 20+.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const Schema = require('./html/schema.js');
const Mail = require('./lib/mail.js');
const { renderPDF, chromeFindPdf } = require('./lib/pdf.js');
const XLSX = require('./lib/xlsx.js');
const Push = require('./lib/push.js');
const Specs = require('./lib/specs.js');
const Manuals = require('./lib/manuals.js');
const Pricing = require('./lib/pricing.js');
const XRead = require('./lib/xlsxread.js');
const Competitors = require('./lib/competitors.js');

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
// quotes: how long a quote stays good, the terms printed on the quote PDF, and customer price levels (discount off list)
const quoteDays = () => { const d = getSettings().quoteDays; return Number.isInteger(d) && d >= 0 && d <= 365 ? d : 30; }; // 0 = quotes don't expire
const quoteTerms = () => String(getSettings().quoteTerms || '');
const priceLevels = () => { const l = getSettings().priceLevels; return Array.isArray(l) ? l.filter(x => x && x.id && x.name && typeof x.pct === 'number') : []; };
const addDays = (n, d = new Date()) => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toLocaleDateString('en-CA'); };
const followUpDays = () => { const d = getSettings().followUpDays; return Number.isInteger(d) && d >= 0 && d <= 90 ? d : 7; }; // 0 = off
// pump types offered on oil burners' RFQs and price tables (Settings)
const pumpTypes = () => { const l = getSettings().pumpTypes; return Array.isArray(l) && l.length ? l : Pricing.PUMPS; };
Pricing.usePumps(pumpTypes);
const getControls = () => { const l = getSettings().controls; return (Array.isArray(l) ? l : []).filter(c => c && c.name).map(c => ({ name: String(c.name), fuel: c.fuel === 'oil' || c.fuel === 'gas' ? c.fuel : '' })); };
Pricing.useControls(getControls);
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
  xmiss: path.join(DATA, 'xref-misses.json'),
  xsug: path.join(DATA, 'xref-suggest-dismissed.json'),
  quotes: path.join(DATA, 'quotes'),
  vapid: path.join(DATA, '.vapid.json'),
  push: path.join(DATA, 'push.json'),
  specs: path.join(DATA, 'specs'),
  smiss: path.join(DATA, 'specs-misses.json'),
  qtpl: path.join(DATA, 'quote-templates.json'),
  custHidden: path.join(DATA, 'customers-hidden.json'),
  activity: path.join(DATA, 'activity.jsonl'),
};

// ---------- storage ----------
fs.mkdirSync(F.history, { recursive: true });
const PHIST = path.join(DATA, 'pricing-history'); fs.mkdirSync(PHIST, { recursive: true }); // price-list snapshots for History / Undo
fs.mkdirSync(F.quotes, { recursive: true });
fs.mkdirSync(F.photos, { recursive: true });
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
const makeToken = (name, ver, ms = SESSION_HOURS * 3600e3) => {
  const body = Buffer.from(JSON.stringify({ n: name, v: ver, e: Date.now() + ms })).toString('base64url');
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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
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
const VERSIONED = ['schema.js', 'favicon.svg'];
const ver = f => { try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(HTML, f))).digest('hex').slice(0, 10); } catch { return '0'; } };
const VER = Object.fromEntries(VERSIONED.map(f => [f, ver(f)]));
// app version = hash of the page files; a new version makes installed apps refresh their offline copy
const APP_VER = crypto.createHash('sha1').update(['index.html', 'login.html', 'schema.js', 'sw.js', 'manifest.webmanifest']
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
const ROLES = ['rep', 'quoter', 'editor', 'admin'];
const canEditData = u => u.role === 'editor' || u.role === 'admin'; // burners, cross-reference, history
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
  for (const b of list) gasOnly(b);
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
    if (e === 'photos' || e === 'quotes' || e === 'manuals') { // these files are never changed in place, so hard-link them instead of copying 14 times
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
// each train's specs: high gas pressure limit (psi), pipe size (in), valve voltage(s), the firing modes and approvals it suits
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
// pricing.json: { v: 2, now: { "<brand>|<name>": { configs, adders } }, next: { effective: 'YYYY-MM-DD', note, by, at, prices } | null }
// (older files were just the "now" map). "next" is a price list prepared ahead of time; it replaces "now" on its start date.
const dayStr = d => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in the server's time zone
const normMap = o => { const out = {}; if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) out[k] = Pricing.entry(v); return out; };
// std: the standard price and part number of each control and pump type (Pricing → Controls & Pumps), { 'pump:<name>' | 'ctln:<name>': { price, part } }.
// A burner's own price for that option (its cost adder) wins over it
const cleanStd = o => Object.fromEntries(Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {}).filter(([k, v]) => /^(pump|ctln):./.test(k) && v && typeof v === 'object').map(([k, v]) => [k, { price: typeof v.price === 'number' ? v.price : null, part: String(v.part || '').slice(0, 40) }]));
const stdOf = (pf, which) => (which === 'next' ? pf.next && pf.next.std : pf.std) || {};
const toPF = o => o && o.v === 2 ? { v: 2, std: cleanStd(o.std), now: normMap(o.now),
  next: o.next && typeof o.next === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(o.next.effective || '')) ? { effective: o.next.effective, note: String(o.next.note || '').slice(0, 300), by: o.next.by || '', at: o.next.at || '', std: cleanStd(o.next.std), prices: normMap(o.next.prices) } : null }
  : { v: 2, std: {}, now: normMap(o), next: null };
// cost adder categories: the admin's own list, in order. A category used on an adder but missing here (an undo, an import) is added at the end
const readCats = () => { const l = readJSON(F.acats, []), seen = new Set(); return (Array.isArray(l) ? l : []).map(Pricing.cleanCat).filter(c => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())); };
const allAdders = pf => [pf.now, pf.next ? pf.next.prices : {}].flatMap(m => Object.values(m).flatMap(e => e.adders));
const getCats = pf => { const l = readCats(), has = new Set(l.map(c => c.toLowerCase())); for (const a of allAdders(pf)) if (a.cat && !has.has(a.cat.toLowerCase())) { has.add(a.cat.toLowerCase()); l.push(a.cat); } return l; };
const syncCats = pf => { // one spelling per category, and new ones join the list
  const l = getCats(pf), by = new Map(l.map(c => [c.toLowerCase(), c])); for (const a of allAdders(pf)) if (a.cat) a.cat = by.get(a.cat.toLowerCase());
  if (JSON.stringify(l) !== JSON.stringify(readCats())) writeJSON(F.acats, l); };
// gas trains as cost adders: every train ticked for a burner (Gas trains tab) is an adder on it (gt = its part number), one shared adder per train.
// Worked out when prices are read and stored with the next save. gastrain-prices.json remembers a train's price while no burner has it.
const gtId = code => crypto.createHash('sha1').update('gastrain:' + code).digest('hex').slice(0, 10);
const gtMem = () => { const m = readJSON(F.gtprices, {}); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; };
const syncGT = pf => { let mem = null; const burners = getBurners();
  for (const all of [pf.now, pf.next && pf.next.prices]) if (all) for (const b of burners) { const k = keyOf(b), e = all[k] || { configs: [], adders: [] };
    try { Pricing.collapse(b, e); Pricing.syncNames(b, e); Pricing.syncOpts(b, k, e); } catch (err) { console.error(`Prices for ${b.brand} ${b.name}:`, err.message); } // old rows combined, part numbers follow the voltage, options are cost adders
    if (e.configs.length || e.adders.length || e.off) all[k] = e; }
  for (const all of [pf.now, pf.next && pf.next.prices]) { if (!all) continue;
    const by = new Map(), ids = new Set(); let cat = null; for (const e of Object.values(all)) for (const a of e.adders) { ids.add(a.id); if (a.gt) { if (!by.has(a.gt)) by.set(a.gt, a); if (cat === null) cat = a.cat || ''; } }
    for (const b of burners) { const k = keyOf(b), want = b.fuel === 'gas' && Array.isArray(b.gasTrains) ? b.gasTrains : [], e = all[k]; if (!e && !want.length) continue;
      const cur = e || { configs: [], adders: [] }, has = new Set(want), keep = cur.adders.filter(a => !a.gt || has.has(a.gt)), have = new Set(keep.map(a => a.name.toUpperCase())); // an adder typed in by hand under the same name stays as it is
      const add = want.filter(c => !have.has(c)); if (!add.length && keep.length === cur.adders.length) continue;
      for (const code of add) { let a = by.get(code);
        if (!a) { mem = mem || gtMem(); const m = mem[code]; let id = gtId(code); for (let i = 2; ids.has(id); i++) id = gtId(code + '#' + i); ids.add(id); const ct = m ? m.cat || '' : cat === null ? 'Gas trains' : cat;
          a = { id, name: code, price: m && m.price != null ? m.price : null, note: m && m.note || '', ...(ct ? { cat: ct } : {}), gt: code, ...(m && m.rule ? { rule: m.rule } : {}) }; by.set(code, a); }
        keep.push(JSON.parse(JSON.stringify(a))); }
      const ne = { ...cur, adders: keep }; if (ne.configs.length || keep.length || ne.off || ne.pn) all[k] = ne; else delete all[k]; } }
  return pf; };
const keepGT = pf => { const mem = gtMem(), was = JSON.stringify(mem); for (const e of Object.values(pf.now)) for (const a of e.adders) if (a.gt) mem[a.gt] = { price: a.price, note: a.note, cat: a.cat || '', ...(a.rule ? { rule: a.rule } : {}) }; if (JSON.stringify(mem) !== was) writeJSON(F.gtprices, mem); };
let LAST_PHIST = null; // the snapshot the last savePF made, for the activity entry
const savePF = (pf, who, action) => { keepGT(pf); syncGT(pf); syncCats(pf); // every price change keeps a copy of the file as it was before, so History can undo it
  const stamp = new Date().toISOString(), id = 'p-' + stamp.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(PHIST, id + '.json'), JSON.stringify({ at: stamp, by: who, action, pricing: readJSON(F.pricing, {}) }));
  LAST_PHIST = id; writeJSON(F.pricing, pf);
  const hs = fs.readdirSync(PHIST).filter(f => f.endsWith('.json')).sort(); hs.slice(0, Math.max(0, hs.length - HISTORY_KEEP)).forEach(f => fs.unlinkSync(path.join(PHIST, f)));
};
const readPF = raw => { // raw = as stored, without the gas train step
  // switches to the next price list once its start date has come
  const pf = toPF(readJSON(F.pricing, {}));
  if (pf.next && pf.next.effective <= dayStr(new Date())) {
    const t = `Price list starting ${pf.next.effective} took effect${pf.next.note ? ' (' + pf.next.note + ')' : ''}`;
    savePF({ v: 2, std: pf.next.std, now: pf.next.prices, next: null }, 'system', t); logAct('system', t, LAST_PHIST); return syncGT(toPF(readJSON(F.pricing, {})));
  }
  return raw === true ? pf : syncGT(pf);
};
const getPricing = () => readPF().now;
const pcopy = o => JSON.parse(JSON.stringify(o));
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
const canSee = (me, r) => !!r && (r.by === me.name || (me.role !== 'rep' && !(me.role === 'quoter' && isDraft(r))));
const hiddenDraft = (me, r) => me.role === 'quoter' && r.by !== me.name && isDraft(r);
const quoteInfo = q => q ? { no: q.no || '', value: typeof q.value === 'number' ? q.value : null, note: q.note || '', at: q.at, by: q.by, byFull: q.byFull || q.by, file: !!q.file, fname: q.fname || '', made: !!q.made, validUntil: q.validUntil || '', lines: q.lines || null } : null;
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
  find: [r.fields['q-app'], r.fields['q-addr'], r.fields['q-em'], r.fields['q-ph'], r.fields['q-po'], r.fields['q-notes'], r.fields['q-opt'], r.quote && r.quote.no].filter(Boolean).join(' ').slice(0, 1500),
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
  return x.map(e => [e.label, String((r.fields || {})[e.id] || '').trim()]).filter(([, v]) => v).map(([l, v]) => `${l}: ${v}`).join('; '); };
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
  const subtotal = Math.round(items.reduce((t, x) => t + x.price, 0) * 100) / 100, pct = Math.min(90, Math.max(0, mon(l.pct) || 0)), discount = Math.round(subtotal * pct) / 100;
  return { items, subtotal, ...(pct ? { level: txt(l.level, 40) || 'Discount', pct, discount } : {}), total: Math.round((subtotal - (pct ? discount : 0)) * 100) / 100 };
}
// the printable quote: header, customer, line items, total, good-until date, terms
function quoteSheet(r, q) {
  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const $m = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const d = x => x ? new Date(String(x).length === 10 ? x + 'T12:00:00' : x).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
  const f = r.fields || {}, brand = r.burner.brand, logo = /wayne/i.test(brand) ? 'wayne' : 'beckett', by = users.find(u => u.name === q.by) || {};
  const L = q.lines, items = L ? L.items : [{ kind: 'config', name: `${brand} ${r.burner.name} burner, as specified on RFQ ${r.no}`, price: q.value }];
  const total = q.value != null ? q.value : L ? L.total : null, diff = L && q.value != null && Math.abs(L.total - q.value) >= 0.01;
  const spec = [f['q-v'], f['q-m'], f['q-gtd'] && 'Gas train ' + String(f['q-gtd']).replace(/\s*\(std\)\s*$/, '').toLowerCase(), f['q-tube'] && 'Air tube ' + f['q-tube'], f['q-ctlw'] || f['q-ctl'], f['q-pump'] && 'Pump: ' + f['q-pump'], f['q-oval']].filter(Boolean).map(x => String(x).replace(/\s*\(std\)\s*$/, ''));
  const terms = quoteTerms();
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
${L && L.pct ? `<tr class="sub"><td>Subtotal</td><td class="n">${$m(L.subtotal)}</td></tr><tr class="sub"><td>${e(L.level)} pricing (${L.pct}% off)</td><td class="n">−${$m(L.discount)}</td></tr>` : ''}
${diff ? `<tr class="sub"><td>Adjustment</td><td class="n">${q.value - L.total < 0 ? '−' : ''}${$m(Math.abs(q.value - L.total))}</td></tr>` : ''}
${total != null ? `<tr class="tot"><td>Total</td><td class="n">${$m(total)}</td></tr>` : ''}</tbody></table>
${q.validUntil ? `<div class="valid">This quote is good until ${e(d(q.validUntil))}.</div>` : ''}
${q.note ? `<div class="note">${e(q.note)}</div>` : ''}
${terms ? `<div class="terms">${e(terms)}</div>` : ''}
<div class="foot">Quoted by ${e(q.byFull || q.by)}${by.email ? ' · ' + e(by.email) : ''}</div>
</body></html>`;
}
const rfqPdf = (r, me) => renderPDF({
  url: `http://127.0.0.1:${PORT}/?rfq=${r.id}&pdf=1`,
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
    { const np = new Set(); for (const e of Object.values(pr)) for (const a of e.adders) if (a.gt && a.price == null) np.add(a.gt);
      add('Pricing', 'info', 'Gas train with no price', [...np].sort((x, y) => x.localeCompare(y, 'en', { numeric: true })), 'Pricing tab → Cost adders on many burners: type each train’s amount once. Until then it can’t be added to an RFQ.'); }
    add('Pricing', 'warn', 'No prices', list.filter(b => !b.discontinued && !(pr[keyOf(b)] && pr[keyOf(b)].configs.length)).map(nm), 'Add configurations in the Pricing tab, or import them from Excel.');
    add('Pricing', 'warn', 'Configuration without a price', Object.entries(pr).flatMap(([k, e]) => e.configs.filter(c => c.price == null).map(c => `${byK.has(k) ? nm(byK.get(k)) : k}: ${c.name}`)), 'Fill in the price in the Pricing tab.');
    add('Pricing', 'warn', 'Burner option with no price (on a priced burner)', Object.entries(pr).flatMap(([k, e]) => { const b = byK.get(k); if (!b || !e.configs.some(c => c.price != null)) return []; const n = e.adders.filter(a => a.opt && a.price == null && !(pf.std[a.opt] && pf.std[a.opt].price != null)); return n.length ? [`${nm(b)}: ${n.map(a => a.name).join(', ')}`] : []; }), 'Pricing tab → Controls & Pumps for one price everywhere, or Cost Adders for this burner’s own: type the amount (0 if it’s included), or take the option off that burner with ✕.');
    add('Pricing', 'error', 'Cost adder rule checks an RFQ box the burner no longer has', Object.entries(pr).flatMap(([k, e]) => { const b = byK.get(k), ids = new Set(((b && b.rfqForm && b.rfqForm.extra) || []).map(x => x.id));
      return e.adders.filter(a => a.rule && a.rule.conds.some(c => /^q-x/.test(c.f) && !ids.has(c.f))).map(a => `${b ? nm(b) : k}: ${a.name}`); }), 'Open the adder’s rule in the Pricing tab and pick another condition; the missing one never matches.');
    add('Pricing', 'error', 'Prices for a burner that’s no longer in the matrix', Object.keys(pr).filter(k => !byK.has(k) && (pr[k].configs.length || pr[k].adders.some(a => a.price != null))), 'These prices are never used. Re-add the burner, or ignore this.');
    add('Pricing', 'info', 'Prices not changed in over a year', Object.entries(pr).filter(([k, e]) => byK.has(k) && e.at && e.at < yearAgo).map(([k, e]) => `${nm(byK.get(k))} (last changed ${e.at.slice(0, 10)})`), 'Check them against the current price sheet.');
    if (pf.next) add('Pricing', 'info', `Next price list starts ${pf.next.effective}`, [`${Object.keys(pf.next.prices).length} burners priced${pf.next.note ? ' · ' + pf.next.note : ''}`], 'It takes over by itself on that date. Edit it in the Pricing tab (Next price list).');
  }
  { const gt = new Set(getGasTrains().map(t => t.code)); add('Gas trains', 'warn', 'Burner lists a gas train that’s not in the gas train list', list.flatMap(b => (b.gasTrains || []).filter(c => !gt.has(c)).map(c => `${b.brand} ${b.name} → ${c}`)), 'Add the train in the Gas trains tab, or save the tab, which drops it from the burner.');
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
  add('Burners', 'error', 'Step-down transformer warning on, but no power option above 120 V', list.filter(b => b.stepDown && !(b.power || []).some(p => /208|240|480/.test(p))).map(nm), 'Turn the warning off for these burners, or add the higher voltage they take.');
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
  add('Users', 'warn', 'No email address (can’t get RFQ, quote or comment emails)', users.filter(u => !u.email && u.role !== 'rep').map(u => `${u.full || u.name} (${u.role})`), 'Add an email in the Users tab.');
  add('Users', 'info', 'Reps with no email or phone (blank “Prepared by” contact on RFQs)', users.filter(u => u.role === 'rep' && !u.email && !u.phone).map(u => u.full || u.name), 'Add it in the Users tab, or have them fill in My profile.');
  if (!users.some(u => u.role === 'quoter')) add('Users', 'info', 'No quoters', ['Only admins can add quotes, and the Waiting-for-quote view and quote emails go to nobody in particular'], 'Give the people who quote RFQs the Quoter role in the Users tab.');
  if (!Mail.configured()) add('Settings', 'error', 'Email isn’t set up', ['RFQs, quotes and comments can’t be emailed'], 'Set the SMTP_* variables on the container (see the README).');
  else if (!rfqTo()) add('Settings', 'warn', 'No “Send completed RFQs to” address', ['Reps have to type the office address on every RFQ'], 'Set it in Settings.');
  const lb = (getSettings().lastBackup || {}).at;
  if (!lb) add('Settings', 'info', 'No backup yet', ['The first nightly backup runs at 1:00 a.m.'], 'Or click “Back up now” in Settings.');
  else if (now - Date.parse(lb) > 2 * day) add('Settings', 'error', 'No backup for more than 2 days', [`Last backup ${new Date(lb).toLocaleString()}`], 'Click “Back up now” in Settings, and check the container is running overnight.');
  const order = { error: 0, warn: 1, info: 2 };
  return { at: new Date().toISOString(), issues: out.sort((a, b) => order[a.level] - order[b.level]) };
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
    if (!u || !checkPw(String(password), u.hash)) { failed(ip, nm); return send(res, 401, { error: 'Wrong username or password' }); }
    attempts.delete('u|' + ip + '|' + nm);
    const life = remember ? REMEMBER_DAYS * 86400 : SESSION_HOURS * 3600; // seconds
    return send(res, 200, { name: u.name, role: u.role }, undefined, { 'Set-Cookie': cookie(makeToken(u.name, u.ver || 0, life * 1000), life) });
  }
  if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie('', 0) });

  const me = readSession(req);
  const act = (t, h) => { if (me) req.act = { by: me.name, t, h }; }; // recorded in the activity log once the change succeeds
  const meInfo = u => ({ ...pub(u), setup: true, mail: Mail.configured(), rfqTo: rfqTo(), followUpDays: followUpDays(), stepDownWarn: stepDownWarn(), pumpTypes: pumpTypes(), controls: getControls(), lostReasons: LOST_REASONS, quoteDays: quoteDays() });
  if (p === '/api/me') return me ? send(res, 200, meInfo(me)) : send(res, 401, { error: 'Not signed in', setup: users.length > 0 });
  if (!me) return send(res, 401, { error: 'Not signed in' });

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
      ['Voltage', 16], ['Firing mode', 12], ['Gas train direction', 12], ['Mounting', 16], ['Air tube length', 14], ['Insertion depth', 14], ['Control', 14], ['Pump type', 18], ['External valve', 18], ['Controls / panel', 20], ['Other options', 20], ['Burner-specific boxes', 30], ['Notes', 40],
      ['Quote #', 14], ['Quoted by', 18], ['Quoted on', 11, 'date'], ['Comments', 10, 'number'],
    ].map(([header, width, type]) => ({ header, width, type }));
    const rows = all.map(r => { const s = rfqSummary(r), last = (r.sends || []).slice(-1)[0];
      const st = r.status || (last ? 'sent' : '');
      return [r.no, r.date, r.byFull || r.by, STL[st] || st, r.statusAt || '', s.value, s.lostReason, s.lostNote,
        s.followUp ? 'Yes' : '', st === 'sent' || st === 'quoted' ? s.idleDays : '', last ? last.at : '', last ? last.to.join(', ') : '',
        F_(r, 'q-co'), F_(r, 'q-ct'), F_(r, 'q-ph'), F_(r, 'q-em'), F_(r, 'q-job'), F_(r, 'q-addr'), F_(r, 'q-qty'), F_(r, 'q-need'), F_(r, 'q-po'),
        r.burner.brand, r.burner.name, r.burner.fuel, F_(r, 'q-app'), F_(r, 'q-type'), F_(r, 'q-rate'), F_(r, 'q-fuel'), F_(r, 'q-pwr'),
        F_(r, 'q-v'), F_(r, 'q-m'), F_(r, 'q-gtd'), F_(r, 'q-mount'), F_(r, 'q-tube'), F_(r, 'q-ins'), F_(r, 'q-ctlw'), F_(r, 'q-pump'), F_(r, 'q-oval'), F_(r, 'q-ctl'), F_(r, 'q-opt'), extraBoxes(r), F_(r, 'q-notes'),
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
    const hid = getCustHidden();
    for (const c of out) { if (!c.saved) c.canEdit = true; c.hiddenAt = hid[c.key] && !(String(c.last) > hid[c.key].at || String(c.added || '') > hid[c.key].at) ? hid[c.key].at : ''; delete c.key; c.contacts = c.contacts.map(({ at, ...x }) => x); }
    return send(res, 200, out.filter(c => !c.hiddenAt).sort((a, b) => a.company.localeCompare(b.company)));
  }
  if (p === '/api/customers' && (m === 'POST' || m === 'PUT')) { // add a customer, or save/edit the details of one
    const b = (await readBody(req, 64 * 1024)) || {}, list = getCustomers();
    const v = cleanCustomer(b); if (v.error) return send(res, 422, v);
    if (me.role === 'admin' && b.level !== undefined) { const l = String(b.level || ''); if (l && !priceLevels().some(x => x.id === l)) return send(res, 422, { error: 'Pick a price level from the list' }); v.level = l; }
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
    const b = await readBody(req, 512 * 1024);
    const burner = b.burner && typeof b.burner === 'object' ? b.burner : null;
    if (!burner || Schema.check(burner).length) return send(res, 422, { error: 'Missing or invalid burner' });
    const no = String(b.no || '').slice(0, 40);
    if (!/^[0-9A-Za-z-]{6,40}$/.test(no)) return send(res, 422, { error: 'Bad RFQ number' });
    const now = new Date().toISOString();
    const r = { id: crypto.randomBytes(6).toString('hex'), no, date: now, updated: now, by: me.name, byFull: me.full || '',
      burner, fit: ['ok', 'min', 'max', 'out'].includes(b.fit) ? b.fit : '', fields: cleanFields(b.fields), sends: [],
      locks: Array.isArray(b.locks) ? b.locks.filter(k => /^q-[a-z0-9-]{1,20}$/.test(k)).slice(0, 10) : [] };
    // step-down transformer note: set once when the RFQ is made, never changed afterwards (PUT ignores it)
    const xf = typeof b.xfmr === 'string' ? b.xfmr.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400) : '';
    if (xf) r.xfmr = xf;
    // what was ticked on the matrix that the RFQ form doesn't ask again (used to match a price): UL class and 50 Hz supplies
    const sl = b.sel && typeof b.sel === 'object' ? b.sel : {};
    r.sel = { ul: Schema.UL_CLASSES.includes(sl.ul) ? sl.ul : '', hz50: Array.isArray(sl.hz50) ? sl.hz50.filter(v => ['120', '240'].includes(v)).slice(0, 2) : [] };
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
      const qno = String(b.no || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40), note = String(b.note || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
      let value = null;
      if (b.value !== undefined && b.value !== null && String(b.value).trim() !== '') {
        value = Number(String(b.value).replace(/[$,\s]/g, ''));
        if (!isFinite(value) || value < 0 || value > 1e9) return send(res, 422, { error: 'Price must be a dollar amount' });
        value = Math.round(value * 100) / 100;
      }
      let validUntil = '';
      if (b.validUntil === undefined || b.validUntil === null) validUntil = quoteDays() ? addDays(quoteDays()) : '';
      else if (String(b.validUntil).trim()) { validUntil = String(b.validUntil).trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || isNaN(Date.parse(validUntil))) return send(res, 422, { error: 'Valid until must be a date' }); }
      const lines = cleanQuoteLines(b.lines);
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
      const prev = r.quote && r.quote.file ? path.join(F.quotes, path.basename(r.quote.file)) : null; // current file, after reload
      if (prev && (!file || path.basename(prev) !== file)) fs.rmSync(prev, { force: true });
      r.quote = { no: qno, value, note, file, fname, by: me.name, byFull: me.full || me.name, at: now, ...(validUntil ? { validUntil } : {}), ...(lines ? { lines } : {}) };
      (r.quoteLog = r.quoteLog || []).push({ at: now, by: me.name, no: qno, value });
      if (value !== null) r.value = value;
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
        body: `RFQ ${r.no}${r.fields['q-co'] ? ' – ' + r.fields['q-co'] : ''}${value !== null ? ': $' + value.toLocaleString('en-US') : ''}${qno ? ' (' + qno + ')' : ''}` });
      let mailed = null, mailError = null;
      if (b.emailRep && Mail.configured()) { // let the rep know, with the quote attached
        const owner = users.find(u => u.name === r.by), to = [owner && owner.email, r.fields['q-repe']].filter(Mail.isEmail).slice(0, 1);
        if (to.length) {
          const lines = [`The quote for RFQ ${r.no} (${r.burner.brand} ${r.burner.name}${r.fields['q-co'] ? ', ' + r.fields['q-co'] : ''}) is ready.`, '',
            qno ? `Quote number: ${qno}` : '', validUntil ? `Good until: ${new Date(validUntil + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : '', value !== null ? `Price: $${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}` : '', note ? `Note: ${note}` : '',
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

  if (!canEditData(me) && p !== '/api/password') return send(res, 403, { error: me.role === 'quoter' ? 'Quoters can’t change burner data' : 'Your account can view the matrix only' });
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
  if (p === '/api/gastrains' && m === 'PUT') { // { trains: [{code, note, from?, specs}], map?: { 'brand|name': [codes] }, std?: { 'brand|name': code } } -> the list, and which gas burners take which train
    const b = (await readBody(req, 512 * 1024)) || {}, out = cleanGasTrains(b.trains); if (out.error) return send(res, 422, { error: out.error });
    const codes = out.list.map(t => t.code), has = new Set(codes), map = b.map && typeof b.map === 'object' ? b.map : null;
    const list = getBurners(), pf0 = readPF(); let n = 0, pn = 0;
    for (const [i, o] of list.entries()) {
      let want = map && Object.prototype.hasOwnProperty.call(map, keyOf(o)) && Array.isArray(map[keyOf(o)]) ? map[keyOf(o)].map(c => String(c).toUpperCase()) : (o.gasTrains || []).map(c => out.ren.get(c) || c);
      want = o.fuel === 'gas' ? codes.filter(c => want.includes(c)) : []; // keep the list's order; drop removed trains
      const k = keyOf(o); let std = b.std && typeof b.std === 'object' && Object.prototype.hasOwnProperty.call(b.std, k) ? String(b.std[k] || '').toUpperCase() : (o.gasTrainStd ? out.ren.get(o.gasTrainStd) || o.gasTrainStd : '');
      if (!want.includes(std)) std = ''; // the standard has to be one of its trains
      if (JSON.stringify(want) === JSON.stringify(o.gasTrains || []) && std === (o.gasTrainStd || '')) continue;
      const nb = { ...o }; if (want.length) nb.gasTrains = want; else delete nb.gasTrains; if (std) nb.gasTrainStd = std; else delete nb.gasTrainStd; list[i] = nb; n++;
    }
    if (n) { const e = saveBurners(list, me.name, `Gas train mapping (${n} burner${n === 1 ? '' : 's'})`); if (e) return send(res, 422, { error: e.join('; ') }); }
    if (out.ren.size) { for (const a of allAdders(pf0)) { const to = a.gt && out.ren.get(a.gt); if (to && to !== a.gt) { a.gt = to; a.name = to; pn++; } } // a renamed train keeps its price
      const mem = gtMem(), nm = {}; for (const [c, v] of Object.entries(mem)) nm[out.ren.get(c) || c] = v; writeJSON(F.gtprices, nm); if (pn) savePF(pf0, me.name, 'Renamed gas trains in pricing'); }
    writeJSON(F.gastrains, out.list, true); act(`Saved gas trains (${out.list.length} trains${n ? `, ${n} burner${n === 1 ? '' : 's'} remapped` : ''})`, n ? LAST_HIST : undefined);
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
      const rs = getRanges(); let rc = false; // and firing ranges
      for (const r of rs) for (const x of r.burners) if (x.k === ok) { x.k = nk; rc = true; }
      if (rc) writeJSON(F.ranges, rs, true);
      const pf = readPF(true); let pc = false; for (const mp of [pf.now, pf.next && pf.next.prices]) if (mp && mp[ok] && !mp[nk]) { mp[nk] = mp[ok]; delete mp[ok]; pc = true; } if (pc) writeJSON(F.pricing, pf); // and its prices
    }
    if (!e && /^https?:/i.test(burner.image || '')) setTimeout(() => localizePhotos(me.name).catch(() => {}), 100);
    return e ? send(res, 422, { errors: e }) : send(res, 200, { ok: true, shared });
  }
  if (p.startsWith('/api/pricing') && me.role !== 'admin') return send(res, 403, { error: 'Admins only' }); // prices stay with admins
  if (p === '/api/pricing' && m === 'GET') { const pf = readPF(); return send(res, 200, { now: pf.now, std: pf.std, next: pf.next, today: dayStr(new Date()), cats: getCats(pf), pumps: pumpTypes(), controls: getControls() }); }
  if (p === '/api/pricing/options' && m === 'PUT') { // { list, was, controls: [{ name, from?, fuel, part, price }], pumps: [{ name, from?, part, price }] }: the choices reps get, and their standard prices in this price list
    const b = (await readBody(req, 256 * 1024)) || {}, which = b.list === 'next' ? 'next' : 'now', pf = readPF(); if (which === 'next' && !pf.next) return send(res, 404, { error: 'There is no next price list any more. Reload the page.' });
    if (b.was && JSON.stringify(b.was) !== JSON.stringify({ std: stdOf(pf, which), pumps: pumpTypes(), controls: getControls() })) return send(res, 409, { error: 'Someone else changed this table since you opened it. Reload to see their changes.' });
    const t = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n), std = {}, ren = new Map(), out = { pumps: [], controls: [] };
    for (const [kind, key, what] of [['controls', 'ctln', 'control'], ['pumps', 'pump', 'pump type']]) { const seen = new Set();
      for (const x of (Array.isArray(b[kind]) ? b[kind] : []).slice(0, 60)) {
        const name = t(x && x.name, 60), part = t(x && x.part, 40), raw = t(x && x.price, 30).replace(/[$,\s]/g, '').replace(/^[−–]/, '-'), price = raw === '' ? null : Number(raw);
        if (!name) { if (part || raw) return send(res, 422, { error: `Every ${what} needs a description${part ? ` (part number ${part})` : ''}` }); continue; }
        if (seen.has(name.toLowerCase())) return send(res, 422, { error: `“${name}” is listed twice` }); seen.add(name.toLowerCase());
        if (key === 'ctln' && /^(no control|none|with(out)? control)$/i.test(name)) return send(res, 422, { error: `“${name}” can’t be used as a control: “No control” is always offered by itself` });
        if (price !== null && (!isFinite(price) || Math.abs(price) > 1e8)) return send(res, 422, { error: `${name}: the price must be a dollar amount` });
        if (price !== null || part) std[key + ':' + name] = { price: price === null ? null : Math.round(price * 100) / 100, part };
        out[kind].push(kind === 'controls' ? { name, fuel: x.fuel === 'oil' || x.fuel === 'gas' ? x.fuel : '' } : name);
        const from = t(x.from, 60); if (from && from !== name) ren.set(key + ':' + from, key + ':' + name); } }
    // a renamed one keeps its prices, everywhere
    const nk = k => ren.get(k) || k, live = new Set([...out.controls.map(c => 'ctln:' + c.name), ...out.pumps.map(x => 'pump:' + x)]), other = which === 'next' ? pf.std : pf.next && pf.next.std;
    const moved = other && Object.fromEntries(Object.entries(other).map(([k, v]) => [nk(k), v]).filter(([k]) => live.has(k)));
    for (const all of [pf.now, pf.next && pf.next.prices]) for (const e of Object.values(all || {})) { if (e.off) e.off = e.off.map(nk);
      for (const a of e.adders) { if (a.opt && ren.has(a.opt)) { const o = a.opt.slice(a.opt.indexOf(':') + 1), n = nk(a.opt); if (a.name === o) a.name = n.slice(n.indexOf(':') + 1); a.opt = n; }
        for (const c of (a.rule && a.rule.conds) || []) if (c.f === 'pump' || c.f === 'ctln') { const f = v => { const n = nk(c.f + ':' + v); return n.slice(n.indexOf(':') + 1); }; c.v = Array.isArray(c.v) ? c.v.map(f) : f(c.v); } } }
    if (which === 'next') { pf.next.std = std; pf.std = moved; } else { pf.std = std; if (pf.next) pf.next.std = moved; }
    const s = getSettings(); if (out.pumps.length) s.pumpTypes = out.pumps; else delete s.pumpTypes; s.controls = out.controls; writeJSON(F.settings, s);
    const msg = `Controls & pumps in ${listName(pf, which)}: ${out.controls.length} control${out.controls.length === 1 ? '' : 's'}, ${pumpTypes().length} pump types`; savePF(pf, me.name, msg); act(msg, LAST_PHIST);
    const r = readPF(); return send(res, 200, { now: r.now, std: r.std, next: r.next, today: dayStr(new Date()), cats: getCats(r), pumps: pumpTypes(), controls: getControls() });
  }
  if (p === '/api/pricing/fields' && m === 'GET') return send(res, 200, { fields: Pricing.RULE_FIELDS, ops: Pricing.OPS });
  const whichList = v => v === 'next' ? 'next' : 'now';
  if (p === '/api/pricing' && m === 'PUT') { // one burner: { k, list, configs, adders, base? } (base = what the editor loaded, to catch someone else's save)
    const b = (await readBody(req, 1024 * 1024)) || {}, k = String(b.k || '').toLowerCase(), burner = getBurners().find(x => keyOf(x) === k), which = whichList(b.list);
    if (!burner) return send(res, 404, { error: 'That burner no longer exists. Reload the page.' });
    const pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more. Reload the page.' });
    const cur = all[k] || { configs: [], adders: [] };
    if (b.base !== undefined && JSON.stringify(cur) !== JSON.stringify(Pricing.entry(b.base || []))) return send(res, 409, { error: 'Someone else changed this burner’s pricing since you opened it. Reload to see their changes.' });
    const pn = Pricing.cleanPN(burner, b.pn === undefined ? cur.pn : b.pn), out = Pricing.clean(burner, b.configs, pn); if (out.error) return send(res, 422, { error: out.error });
    const ad = Pricing.cleanAdders(b.adders === undefined ? cur.adders : b.adders); if (ad.error) return send(res, 422, { error: ad.error });
    const off = Pricing.optsOff(burner, ad.list);
    if (out.list.length || ad.list.length || off.length || pn) all[k] = { configs: out.list, adders: ad.list, ...(pn ? { pn } : {}), ...(off.length ? { off } : {}), at: new Date().toISOString() }; else delete all[k];
    // shared cost adders: the same adder (same id) on other burners gets this version too
    const shared = []; for (const a of ad.list) { let n = 0;
      for (const [ok, e] of Object.entries(all)) { if (ok === k) continue; const j = e.adders.findIndex(x => x.id === a.id); if (j < 0 || JSON.stringify(e.adders[j]) === JSON.stringify(a)) continue; e.adders[j] = JSON.parse(JSON.stringify(a)); e.at = new Date().toISOString(); n++; }
      if (n) shared.push(`${a.name} on ${n} other burner${n === 1 ? '' : 's'}`); }
    const t = `Saved ${which === 'next' ? listName(pf, which) + ' ' : ''}pricing for ${burner.brand} ${burner.name} (${out.list.length} configuration${out.list.length === 1 ? '' : 's'}${ad.list.length ? `, ${ad.list.length} cost adder${ad.list.length === 1 ? '' : 's'}` : ''})${shared.length ? '; also updated shared adder ' + shared.join(', ') : ''}`;
    savePF(pf, me.name, t); act(t, LAST_PHIST);
    return send(res, 200, { entry: all[k] || { configs: [], adders: [] }, shared, all });
  }
  if (p === '/api/pricing/share' && m === 'POST') { // { list, adder, keys }: put this adder on exactly these burners (adds, updates, takes off)
    const b = (await readBody(req, 256 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    const one = Pricing.cleanAdders([b.adder]); if (one.error) return send(res, 422, { error: one.error }); const a = one.list[0]; if (b.adder && b.adder.id) a.id = String(b.adder.id).replace(/[^a-f0-9]/g, '').slice(0, 16) || a.id;
    const keys = new Set((Array.isArray(b.keys) ? b.keys : []).map(x => String(x).toLowerCase())), names = new Map(getBurners().map(x => [keyOf(x), x.brand + ' ' + x.name]));
    let add = 0, rm = 0, up = 0;
    for (const k of new Set([...Object.keys(all), ...keys])) { if (!names.has(k)) continue; const e = all[k] || (all[k] = { configs: [], adders: [] }), j = e.adders.findIndex(x => x.id === a.id);
      if (keys.has(k)) { if (j < 0) { if (e.adders.some(x => x.name.toLowerCase() === a.name.toLowerCase())) return send(res, 422, { error: `${names.get(k)} already has a different cost adder called “${a.name}”` }); e.adders.push({ ...a }); add++; } else if (JSON.stringify(e.adders[j]) !== JSON.stringify(a)) { e.adders[j] = { ...a }; up++; } }
      else if (j >= 0) { e.adders.splice(j, 1); rm++; }
      if (!e.configs.length && !e.adders.length) delete all[k]; else if (keys.has(k) || j >= 0) e.at = new Date().toISOString(); }
    if (!add && !rm && !up) return send(res, 200, { all, add, rm, up });
    const t = `Cost adder “${a.name}” in ${listName(pf, which)}: ${[add && `added to ${add}`, up && `updated on ${up}`, rm && `removed from ${rm}`].filter(Boolean).join(', ')} burner${add + rm + up === 1 ? '' : 's'}`;
    savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, { all, add, rm, up });
  }
  if (p === '/api/pricing/categories' && m === 'PUT') { // { cats: [{ name, from? }] } in order: add, rename (from = its old name) and remove cost adder categories, in both price lists
    const b = (await readBody(req, 64 * 1024)) || {}, pf = readPF(); if (!Array.isArray(b.cats) || b.cats.length > 200) return send(res, 422, { error: 'Send the list of categories (up to 200)' });
    const old = getCats(pf), out = [], seen = new Set(), to = new Map();
    for (const c of b.cats) { const name = Pricing.cleanCat(c && c.name), from = Pricing.cleanCat(c && c.from).toLowerCase(); if (!name) return send(res, 422, { error: 'Every category needs a name' });
      if (seen.has(name.toLowerCase())) return send(res, 422, { error: `“${name}” is listed twice` }); seen.add(name.toLowerCase()); out.push(name); if (from) to.set(from, name); }
    for (const c of old) { const k = c.toLowerCase(); if (!to.has(k)) to.set(k, out.find(n => n.toLowerCase() === k) || ''); }
    let n = 0; const ids = new Set(); for (const a of allAdders(pf)) if (a.cat) { const nm = to.get(a.cat.toLowerCase()); if (nm === a.cat) continue; if (nm) a.cat = nm; else delete a.cat; if (!ids.has(a.id)) { ids.add(a.id); n++; } }
    if (JSON.stringify(old) !== JSON.stringify(out) || n) { writeJSON(F.acats, out); const t = `Cost adder categories: ${out.join(', ').slice(0, 300) || 'none'}${n ? ` (${n} adder${n === 1 ? '' : 's'} updated)` : ''}`; if (n) savePF(pf, me.name, t); act(t, n ? LAST_PHIST : undefined); }
    return send(res, 200, { now: pf.now, next: pf.next, cats: getCats(pf), changed: n });
  }
  if (p === '/api/pricing/adders/apply' && m === 'POST') { // { list, adders, on: [burner keys], off: [burner keys], replace }: put several adders on / take them off many burners at once
    // an adder keeps one id everywhere, so a changed amount, note or rule also goes to every burner that already has it. replace = swap out a different adder with the same name
    const b = (await readBody(req, 1024 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    const cl = Pricing.cleanAdders(b.adders); if (cl.error) return send(res, 422, { error: cl.error }); if (!cl.list.length) return send(res, 422, { error: 'Pick at least one cost adder' });
    const names = new Map(getBurners().map(x => [keyOf(x), x.brand + ' ' + x.name])), ks = l => new Set((Array.isArray(l) ? l : []).map(x => String(x).toLowerCase()).filter(k => names.has(k))), on = ks(b.on), off = ks(b.off);
    let add = 0, up = 0, rm = 0; const kept = [], touched = new Set();
    for (const k of new Set([...Object.keys(all), ...on])) { if (!names.has(k)) continue; const e = all[k] || { configs: [], adders: [] }; let ch = false;
      for (const a of cl.list) { const j = e.adders.findIndex(x => x.id === a.id);
        if (off.has(k) && !a.gt) { if (j >= 0) { e.adders.splice(j, 1); rm++; ch = true; } continue; }
        const same = e.adders.findIndex(x => x.id !== a.id && x.name.toLowerCase() === a.name.toLowerCase());
        if (j >= 0) { if (same >= 0) return send(res, 422, { error: `${names.get(k)} already has a different cost adder called “${a.name}”` }); if (JSON.stringify(e.adders[j]) !== JSON.stringify(a)) { e.adders[j] = pcopy(a); up++; ch = true; } }
        else if (on.has(k) && !a.gt) { if (same >= 0) { if (b.replace !== true) { kept.push(`${names.get(k)}: ${a.name}`); continue; } e.adders[same] = pcopy(a); } else { if (e.adders.length >= 100) return send(res, 422, { error: `${names.get(k)} already has 100 cost adders` }); e.adders.push(pcopy(a)); } add++; ch = true; } }
      if (ch) { touched.add(k); e.at = new Date().toISOString(); all[k] = e; if (!e.configs.length && !e.adders.length) delete all[k]; } }
    if (touched.size) { const nm = cl.list.length > 3 ? `${cl.list.length} cost adders` : 'Cost adder' + (cl.list.length > 1 ? 's' : '') + ' ' + cl.list.map(a => `“${a.name}”`).join(', ');
      const t = `${nm} in ${listName(pf, which)}: ${[add && `added ${add}`, up && `updated ${up}`, rm && `removed ${rm}`].filter(Boolean).join(', ')} on ${touched.size} burner${touched.size === 1 ? '' : 's'}`;
      savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { all, add, up, rm, kept, burners: touched.size });
  }
  if (p === '/api/pricing/bulk' && m === 'POST') { // { list, keys, what: configs|adders|both, mode: pct|amt, value, round, apply }
    const b = (await readBody(req, 256 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    const v = Number(b.value), mode = b.mode === 'amt' ? 'amt' : 'pct', what = ['configs', 'adders', 'both'].includes(b.what) ? b.what : 'configs', cat = what === 'configs' ? '' : String(b.cat || '').toLowerCase().slice(0, 40), /* '' = every category, '-' = adders without one */ rnd = [0, 1, 5, 10, 25, 50, 100].includes(Number(b.round)) ? Number(b.round) : 0;
    if (!isFinite(v) || !v || (mode === 'pct' && (v <= -100 || v > 1000)) || Math.abs(v) > 1e7) return send(res, 422, { error: mode === 'pct' ? 'Enter the change as a percent, e.g. 4.5 or -3' : 'Enter the dollar change, e.g. 25 or -10' });
    const keys = new Set((Array.isArray(b.keys) ? b.keys : []).map(x => String(x).toLowerCase())), names = new Map(getBurners().map(x => [keyOf(x), x.brand + ' ' + x.name]));
    const fix = n => { let x = mode === 'pct' ? n * (1 + v / 100) : n + v; x = rnd ? Math.round(x / rnd) * rnd : Math.round(x * 100) / 100; return x; };
    const changes = [], seenAdd = new Set(), below = []; // configuration prices this would take to $0 or less
    for (const [k, e] of Object.entries(all)) { if (!keys.has(k)) continue;
      if (what !== 'adders') for (const c of e.configs) if (c.price != null) { const to = fix(c.price); if (to <= 0 && c.price > 0) { below.push(`${names.get(k) || k} ${c.name}`); continue; } if (to !== c.price) changes.push({ k, burner: names.get(k) || k, kind: 'Configuration', name: c.name, from: c.price, to, ref: c }); }
      if (what !== 'configs') for (const a of e.adders) { if (cat && (a.cat || '').toLowerCase() !== (cat === '-' ? '' : cat)) continue; if (a.price == null) continue; const to = fix(a.price); if (to === a.price) continue; // a shared adder changes once, everywhere it's used
        changes.push({ k, burner: names.get(k) || k, kind: 'Cost adder', name: a.name, from: a.price, to, ref: a, dup: seenAdd.has(a.id) }); seenAdd.add(a.id); } }
    if (b.std === true && what !== 'configs') for (const [o, x] of Object.entries(stdOf(pf, which))) { // every burner: the standard control and pump prices too
      if (x.price == null || (cat && cat !== (o.startsWith('pump:') ? 'pump type' : 'control'))) continue; const to = fix(x.price); if (to !== x.price) changes.push({ k: '', burner: 'Every burner', kind: 'Standard price', name: o.slice(o.indexOf(':') + 1), from: x.price, to, ref: x }); }
    if (below.length) return send(res, 422, { error: `That would take ${below.length} configuration price${below.length === 1 ? '' : 's'} to $0 or less (e.g. ${below[0]}). Use a smaller change, or leave those burners out.` });
    if (b.apply) { if (!changes.length) return send(res, 422, { error: 'Nothing to change' });
      for (const c of changes) c.ref.price = c.to; const now = new Date().toISOString(); for (const c of changes) if (all[c.k]) all[c.k].at = now;
      for (const c of changes.filter(c => c.kind === 'Cost adder')) for (const e of Object.values(all)) for (const a of e.adders) if (a.id === c.ref.id) a.price = c.to;
      const t = `Bulk price change in ${listName(pf, which)}: ${mode === 'pct' ? (v > 0 ? '+' : '') + v + '%' : (v > 0 ? '+$' : '−$') + Math.abs(v)} on ${what === 'both' ? 'configurations and cost adders' : what === 'adders' ? 'cost adders' : 'configurations'}${cat ? ` (${cat === '-' ? 'no category' : getCats(pf).find(c => c.toLowerCase() === cat) || cat})` : ''} of ${keys.size} burner${keys.size === 1 ? '' : 's'}${rnd ? `, rounded to $${rnd}` : ''} (${changes.length} price${changes.length === 1 ? '' : 's'})`;
      savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { changes: changes.map(({ ref, ...c }) => c), applied: !!b.apply, all: b.apply ? all : undefined, std: b.apply ? stdOf(pf, which) : undefined });
  }
  if (p === '/api/pricing/next' && (m === 'POST' || m === 'PUT' || m === 'DELETE')) { // prepare / edit / discard / start the next price list
    const b = m === 'DELETE' ? {} : ((await readBody(req, 8192)) || {}), pf = readPF(), today = dayStr(new Date());
    const eff = String(b.effective || ''), note = String(b.note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
    if (m === 'DELETE') { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Discarded the next price list (from ${pf.next.effective})`; pf.next = null; savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, { now: pf.now, std: pf.std, next: null, today }); }
    if (b.startNow) { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Started using the next price list now (was due ${pf.next.effective})`; pf.now = pf.next.prices; pf.std = pf.next.std; pf.next = null; savePF(pf, me.name, t); act(t, LAST_PHIST); return send(res, 200, { now: pf.now, std: pf.std, next: null, today }); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || isNaN(Date.parse(eff + 'T12:00:00')) || eff <= today) return send(res, 422, { error: 'Pick a start date after today' });
    if (m === 'POST') { if (pf.next) return send(res, 409, { error: 'There is already a next price list. Edit or discard it first.' });
      pf.next = { effective: eff, note, by: me.name, at: new Date().toISOString(), std: pcopy(pf.std), prices: pcopy(pf.now) }; const t = `Started a next price list from ${eff}${note ? ' (' + note + ')' : ''}, copied from today’s prices`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    else { if (!pf.next) return send(res, 404, { error: 'There is no next price list' }); const t = `Next price list now starts ${eff}${note ? ' (' + note + ')' : ''}`; pf.next.effective = eff; pf.next.note = note; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { now: pf.now, std: pf.std, next: pf.next, today });
  }
  if (p === '/api/pricing/export.xlsx' && m === 'GET') { // the whole price list in one sheet, for editing in Excel and uploading back
    const which = whichList(url.searchParams.get('list')), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list' });
    const LBL = Pricing.LABELS, rows = [];
    for (const b of getBurners().slice().sort((x, y) => (x.brand + x.name).localeCompare(y.brand + y.name, undefined, { numeric: true }))) {
      const e = all[keyOf(b)]; if (!e) continue;
      for (const c of e.configs) rows.push([b.brand, b.name, 'Configuration', '', c.name, LBL.power(c.power), LBL.hz(c.hz), c.price ?? '', c.note || '', '', c.id]);
      for (const a of e.adders) rows.push([b.brand, b.name, 'Cost adder', a.gt || a.part || '', a.name, '', '', a.price ?? '', a.note || '', a.cat || '', a.id]);
    }
    const cols = [['Brand', 'Burner'], ['Burner', 'Burner'], ['Type', 'Line'], ['Part number', 'Line'], ['Name', 'Line'], ['Voltage', 'Settings (configurations only; blank = any)'], ['Frequency', 'Settings (configurations only; blank = any)'], ['Price', 'Price'], ['Note', 'Price'], ['Category', 'Cost adders only'], ['ID (leave as is)', 'Price']]
      .map(([header, group]) => ({ header, group, type: header === 'Price' ? 'money' : header === 'Type' ? 'list' : 'text', options: header === 'Type' ? ['Configuration', 'Cost adder'] : undefined, width: { Name: 34, Note: 30, Brand: 10, Burner: 14, Voltage: 18 }[header] || 13 }));
    const d = dayStr(new Date());
    return send(res, 200, XLSX.buildGrid({ sheet: 'Prices', title: `Burner prices${which === 'next' ? ' from ' + pf.next.effective : ''} ${d}`, cols, rows }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { 'Content-Disposition': `attachment; filename="Burner-prices-${which === 'next' ? 'from-' + pf.next.effective : d}.xlsx"` });
  }
  if (p === '/api/pricing/import' && m === 'POST') { // { list, name, data (base64), apply }: preview what the sheet changes, then apply it
    const b = (await readBody(req, 12 * 1024 * 1024)) || {}, which = whichList(b.list), pf = readPF(), all = listOf(pf, which); if (!all) return send(res, 404, { error: 'There is no next price list any more.' });
    let grid; try { const buf = Buffer.from(String(b.data || ''), 'base64'); grid = /\.csv$/i.test(String(b.name || '')) ? XRead.readCsv(buf.toString('utf8')) : XRead.readFirstSheet(buf); }
    catch (e) { return send(res, 422, { error: 'Could not read that file: ' + e.message + '. Upload the .xlsx downloaded from this page.' }); }
    const plan = Pricing.planImport(grid, all, getBurners(), keyOf); if (plan.error) return send(res, 422, { error: plan.error });
    if (b.apply) { if (plan.errors.length) return send(res, 422, { error: 'Fix the rows listed first' }); if (!plan.changes.length) return send(res, 422, { error: 'The sheet doesn’t change anything' });
      const now = new Date().toISOString(); for (const e of Object.values(plan.result)) e.at = now; Object.assign(all, plan.result); for (const k of Object.keys(all)) if (!all[k].configs.length && !all[k].adders.length) delete all[k];
      const t = `Imported ${listName(pf, which)} from Excel${b.name ? ' (' + String(b.name).slice(0, 60) + ')' : ''}: ${plan.changes.length} change${plan.changes.length === 1 ? '' : 's'}`; savePF(pf, me.name, t); act(t, LAST_PHIST); }
    return send(res, 200, { changes: plan.changes, errors: plan.errors, applied: !!b.apply, all: b.apply ? all : undefined });
  }
  if (p === '/api/pricing/adders/template.xlsx' && m === 'GET') { // a blank sheet for cost adders, in the layout the importer reads
    const cols = [['Part number', 18, 'text'], ['Description', 34, 'text'], ['Amount', 12, 'money'], ['Category', 20, 'text'], ['Note', 40, 'text']].map(([header, width, type]) => ({ header, group: 'Cost adders', type, width }));
    return send(res, 200, XLSX.buildGrid({ sheet: 'Cost adders', title: 'Cost adders: one per row, description and amount (use a minus amount for a deduct, e.g. -35)', cols, rows: [] }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { 'Content-Disposition': 'attachment; filename="Cost-adders-template.xlsx"' });
  }
  if (p === '/api/pricing/adders/read' && m === 'POST') { // { name, data (base64), burner? } -> the cost adders in the sheet; nothing is saved here
    const b = (await readBody(req, 12 * 1024 * 1024)) || {};
    let grid; try { const buf = Buffer.from(String(b.data || ''), 'base64'); grid = /\.csv$/i.test(String(b.name || '')) ? XRead.readCsv(buf.toString('utf8')) : XRead.readFirstSheet(buf); }
    catch (e) { return send(res, 422, { error: 'Could not read that file: ' + e.message + '. Upload an .xlsx or .csv.' }); }
    const cell = v => String(v ?? '').trim(), money = v => { const t = cell(v).replace(/[$,\s]/g, '').replace(/^[−–]/, '-').replace(/^\((.*)\)$/, '-$1'); if (!t) return null; const n = Number(t); return isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
    // find the header row: one cell names the adder, another the amount (the template, the price-list download, or a sheet of your own)
    let hr = -1, cN = 0, cA = 1, cT = -1, cB = -1, cY = -1, cC = -1, cP = -1;
    for (let r = 0; r < Math.min(grid.length, 12) && hr < 0; r++) {
      const row = (grid[r] || []).map(x => cell(x).toLowerCase()), fi = re => row.findIndex(x => re.test(x));
      const d = fi(/^descriptions?$/), n = d >= 0 ? d : fi(/^(cost adders?|adders?|name|item|option)$/), a = fi(/^(amount|price|cost|list price|adder price|\$)$/);
      if (n >= 0 && a >= 0) { hr = r; cN = n; cA = a; cT = fi(/^(notes?|comments?|details?)$/); cB = fi(/^burner$/); cY = fi(/^type$/); cC = fi(/^(category|categories|group)$/); cP = fi(/^(part|p\/n|sku|(part|item) ?(numbers?|no\.?|#))$/); }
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
      const price = money(raw); if (price === null && cY >= 0) continue; // the price-list sheet: an option or gas train still waiting for its price
      if (price === null || isNaN(price)) { errors.push(`${at}: “${name}” needs an amount (a number; minus for a deduct)`); continue; }
      const k = name.toLowerCase(); if (seen.has(k)) { errors.push(`${at}: “${name}” is also on row ${seen.get(k)}`); continue; } seen.set(k, r + 1);
      out.push({ part: cP >= 0 ? cell(row[cP]).slice(0, 40) : undefined, name, price, note: cT >= 0 ? cell(row[cT]).slice(0, 300) : undefined, cat: cC >= 0 ? Pricing.cleanCat(cell(row[cC])) : undefined });
      if (out.length > 500) return send(res, 422, { error: 'That’s over 500 cost adders: split the sheet up' });
    }
    if (!out.length && !errors.length && cY >= 0) return send(res, 422, { error: `That sheet has no cost adders${want && cB >= 0 ? ' for ' + String(b.burner).slice(0, 40) : ''}.` });
    if (!out.length && !errors.length) return send(res, 422, { error: 'No cost adders found. Put the descriptions in a “Description” column and the amounts in an “Amount” column (download the template to see).' });
    return send(res, 200, { rows: out, errors, hasNote: cT >= 0 });
  }
  if (p === '/api/pricing/match' && m === 'POST') { // the price-list price for an RFQ's choices
    const b = (await readBody(req, 16 * 1024)) || {}, k = String(b.k || '').toLowerCase();
    const bu = getBurners().find(x => keyOf(x) === k), e = getPricing()[k] || { configs: [], adders: [] }, r0 = null;
    const fields = {}; for (const [q, v] of Object.entries(b.fields && typeof b.fields === 'object' ? b.fields : {})) if (/^q-[a-z0-9-]{1,20}$/.test(q)) fields[q] = String(v ?? '').slice(0, 2000);
    const r = Pricing.match(e.configs, b.sel, bu, e.pn);
    // each adder says whether its rule puts it on this RFQ automatically
    const cs = getCats(readPF()).map(c => c.toLowerCase()), ci = a => a.cat ? cs.indexOf(a.cat.toLowerCase()) : 1e6; // listed by category, in the admin's order
    const stdNow = readPF().std; // controls and pumps without their own price here take the standard one
    const levels = priceLevels(), co = custKey(b.co), cust = co ? getCustomers().find(c => custKey(c.company) === co) : null, lv = cust && levels.find(l => l.id === cust.level);
    return send(res, 200, { ...r, whichControl: r.sel.ctl === 'with' && !r.sel.ctln && !!bu && Pricing.controlsOf(bu).length > 0, adders: e.adders.slice().sort((x, y) => ci(x) - ci(y) || (bu && bu.gasTrainStd ? (y.gt === bu.gasTrainStd) - (x.gt === bu.gasTrainStd) : 0) || (x.cat && y.cat ? x.name.localeCompare(y.name, undefined, { numeric: true }) : 0))
      .map(a => { const st = a.opt && stdNow[a.opt]; return st ? { ...a, price: a.price ?? st.price, ...(a.part || st.part ? { part: a.part || st.part } : {}) } : a; }).map(a => ({ ...a, ...(a.gt && bu && a.gt === bu.gasTrainStd ? { std: true } : {}), auto: Pricing.ruleHolds(a.rule, r.sel, fields, bu), why: Pricing.describeRule(a.rule, bu) })),
      levels, level: lv ? lv.id : '', customer: cust ? cust.company : '' });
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
      savePF(toPF(h.pricing), me.name, `Undid "${h.action}" (${h.at.slice(0, 16).replace('T', ' ')})`); act(`Undid price change "${h.action}"`, LAST_PHIST);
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
    const info = () => { const c = Mail.config(), s = getSettings(); return { rfqTo: s.rfqTo || '', envRfqTo: RFQ_TO_ENV, effective: rfqTo(),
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
      if (b.followUpDays !== undefined) {
        const d = Number(b.followUpDays);
        if (!Number.isInteger(d) || d < 0 || d > 90) return send(res, 422, { error: 'Follow-up days must be a whole number from 0 (off) to 90' });
        s.followUpDays = d;
      }
      if (b.stepDownWarn !== undefined) s.stepDownWarn = b.stepDownWarn === true;
      if (b.quoteDays !== undefined) { const d = Number(b.quoteDays); if (!Number.isInteger(d) || d < 0 || d > 365) return send(res, 422, { error: 'Quotes good for: a whole number of days from 0 (no expiry) to 365' }); s.quoteDays = d; }
      if (b.quoteTerms !== undefined) s.quoteTerms = String(b.quoteTerms || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 3000);
      if (b.priceLevels !== undefined) {
        const old = priceLevels(), seen = new Set(), out = [];
        for (const x of (Array.isArray(b.priceLevels) ? b.priceLevels : []).slice(0, 20)) {
          const name = String(x && x.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40), pct = Number(String((x && x.pct) ?? '').replace(/[%\s]/g, ''));
          if (!name && !String((x && x.pct) ?? '').trim()) continue;
          if (!name) return send(res, 422, { error: 'Each price level needs a name' });
          if (!isFinite(pct) || pct < 0 || pct > 90) return send(res, 422, { error: `${name}: the discount must be 0 to 90 %` });
          if (seen.has(name.toLowerCase())) return send(res, 422, { error: `${name} is listed twice` }); seen.add(name.toLowerCase());
          const id = typeof x.id === 'string' && /^[a-f0-9]{8}$/.test(x.id) && old.some(o => o.id === x.id) ? x.id : crypto.randomBytes(4).toString('hex');
          out.push({ id, name, pct: Math.round(pct * 100) / 100 });
        }
        s.priceLevels = out;
      }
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
      if (String(b.password || '').length < 8) return send(res, 422, { error: 'Password must be at least 8 characters' });
      const nu = { name, role: normRole(b.role), hash: hashPw(String(b.password)), created: new Date().toISOString() }; contact(nu, b); if (!nu.email && Mail.isEmail(name)) nu.email = name; users.push(nu);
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
    // public bits: the sign-in page and what it needs
    if (p === '/login' || p === '/login/') return sendPage(res, path.join(HTML, 'login.html'));
    if (p === '/sw.js') return send(res, 200, SW_JS, 'text/javascript; charset=utf-8');
    if (p === '/manifest.webmanifest') return sendFile(res, path.join(HTML, 'manifest.webmanifest'), 'no-cache');
    if (p.startsWith('/icons/')) return sendFile(res, path.join(HTML, 'icons', path.basename(p)), 'public, max-age=86400');
    if (!(p === '/favicon.svg' || p.startsWith('/logos/'))) {
      const me = readSession(req);
      if (!me) {
        if (p === '/' || p === '/index.html' || p === '/admin' || p === '/admin/')
          return send(res, 302, '', 'text/plain', { Location: '/login' + (p.startsWith('/admin') ? '?next=admin' : '') });
        return send(res, 401, 'Sign in required', 'text/plain');
      }
      if (!canEditData(me) && p.startsWith('/admin')) return send(res, 302, '', 'text/plain', { Location: '/' });
    }
    if (p === '/burners.json') return sendFile(res, F.burners);
    if (p === '/admin/') return send(res, 302, '', 'text/plain', { Location: '/admin' }); // relative photo paths need /admin
    if (p === '/admin') return sendPage(res, path.join(HTML, 'admin.html'));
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
  // Power notes and Air tube / insertion were taken out of the burner editor; 50 Hz went from yes/no to per supply (120 V, 240 V 1P)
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
try { migrate(); } catch (e) { console.error('Data update failed:', e.message); }
// parts availability and ease of service were dropped: clear them from saved burners once (undoable from History)
{ const l = getBurners(); if (l.some(b => 'parts' in b || 'service' in b)) { for (const b of l) { delete b.parts; delete b.service; }
  const r = saveBurners(l, 'system', 'Removed parts availability and ease of service'); if (Array.isArray(r) && r.length) console.error('Could not clear parts / service:', r.slice(0, 3)); } }
// once: price rows, cost adder rules and the Settings list change from the first pump names to the coded ones
function migratePumps() {
  const s = getSettings(); if (s.pumpV === 2) return;
  const old = v => Pricing.OLDPUMPS[String(v).trim().toLowerCase()];
  if (Array.isArray(s.pumpTypes) && s.pumpTypes.length) { const extra = s.pumpTypes.filter(p => !old(p) && !Pricing.PUMPS.includes(p)); if (extra.length) s.pumpTypes = [...Pricing.PUMPS, ...extra]; else delete s.pumpTypes; }
  const own = new Set(readJSON(F.burners, []).filter(b => (((b.rfqForm || {}).boxes || {})['q-pump'] || {}).options).map(b => (b.brand + '|' + b.name).toLowerCase()));
  const pf = readPF(true); let n = 0;
  for (const list of [pf.now, pf.next && pf.next.prices]) for (const [k, e] of Object.entries(list || {})) {
    if (own.has(k)) continue; // this burner has its own pump list
    for (const c of e.configs || []) if (old(c.pump)) { c.name = String(c.name || '').split(' · ').map(x => old(x) ? Pricing.LABELS.pump(old(x)) : x).join(' · '); c.pump = old(c.pump); n++; }
    for (const a of e.adders || []) for (const c of (a.rule && a.rule.conds) || []) if (c.f === 'pump') { const v = Array.isArray(c.v) ? c.v.map(x => old(x) || x) : old(c.v) || c.v; if (JSON.stringify(v) !== JSON.stringify(c.v)) { c.v = v; n++; } }
  }
  if (n) savePF(pf, 'system', 'Pump types changed to the coded names');
  s.pumpV = 2; writeJSON(F.settings, s);
}
// once: options stop being part of a configuration and become cost adders. The prices as they were stay in pricing-before-cost-adders.json
function migrateOptions() {
  const raw = readPF(true), old = [raw.now, raw.next && raw.next.prices].some(m => m && Object.values(m).some(e => e.configs.some(Pricing.hasOld))); if (!old) return;
  const keep = path.join(DATA, 'pricing-before-cost-adders.json'); if (!fs.existsSync(keep)) fs.copyFileSync(F.pricing, keep);
  const t = 'Configurations are now model, voltage and phase; control, pump, valve, air tube and firing mode became cost adders'; savePF(readPF(), 'system', t); logAct('system', t, LAST_PHIST);
}
try { migratePumps(); } catch (e) { console.error('Pump type update failed:', e.message); }
try { migrateOptions(); } catch (e) { console.error('Combining old prices failed:', e.message); }

server.listen(PORT, () => {
  console.log(`Burner matrix on port ${PORT}, data in ${DATA}`);
  setTimeout(() => localizePhotos().catch(e => console.warn('Photo download failed:', e.message)), 3000);
  // burner manuals: check the websites once a week (and soon after start if it's been longer)
  const manualsDue = () => { const l = MANUALS.load().lastRun; return !l || Date.now() - Date.parse(l.at) > 7 * 864e5; };
  if (process.env.MANUALS_AUTO !== 'off') {
    setTimeout(() => { if (manualsDue()) checkManuals('system').catch(e => console.warn('Manual check failed:', e.message)); }, 5 * 60e3).unref();
    setInterval(() => { if (manualsDue()) checkManuals('system').catch(e => console.warn('Manual check failed:', e.message)); }, 6 * 3600e3).unref();
  }
  scheduleBackup();
  // missed the last 1:00 a.m. run (server was off)? take one shortly after start
  const lb = getSettings().lastBackup; if (!lb || Date.now() - Date.parse(lb.at) > 26 * 3600e3)
    setTimeout(() => { try { runBackup('catch-up after start'); } catch (e) { console.error('Backup failed:', e.message); } }, 60e3);
});
