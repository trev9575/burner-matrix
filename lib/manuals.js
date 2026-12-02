'use strict';
// Keeps a copy of the latest Beckett and Wayne burner manuals (PDFs) on this server, for admins only.
//
// Beckett: the "Manuals and Guides" category on beckettcorp.com (WordPress). Each post titled "Burner Manual: …" has
//   HubSpot buttons (cta-redirect.hubspot.com/cta/redirect/<portal>/<guid>) that redirect to the PDF in HubSpot's
//   file storage. Posts are read from WordPress's JSON feed; the buttons are followed to find the PDF.
// Wayne: waynecombustion.com/product-downloads lists every download under <h2> headings; burner manuals are under
//   "Product Manuals". Each link carries ?v=<timestamp>, which changes when the file is replaced.
//
// A check lists what's on both sites, then downloads any manual that's new or changed (conditional GET, so an
// unchanged file isn't downloaded again). Files go in <data>/manuals/, the list in <data>/manuals.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UA = 'BurnerMatrix/1.0 (manual library; +internal Beckett tool)';
const MAX_BYTES = 80 * 1024 * 1024;

function create({ dir, index, beckettBase = 'https://www.beckettcorp.com', wayneUrl = 'https://waynecombustion.com/product-downloads', log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true });
  const load = () => { try { const o = JSON.parse(fs.readFileSync(index, 'utf8')); return o && Array.isArray(o.items) ? o : { items: [] }; } catch { return { items: [] }; } };
  const save = o => { const t = index + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 2)); fs.renameSync(t, index); };
  let running = null; // { started, step } while a check runs

  const get = async (url, opt = {}, ms = 60000) => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try { return await fetch(url, { ...opt, signal: ctl.signal, headers: { 'User-Agent': UA, ...(opt.headers || {}) } }); }
    finally { clearTimeout(t); }
  };
  const text = async url => { const r = await get(url); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.text(); };
  const json = async url => { const r = await get(url); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); };
  const unent = s => String(s).replace(/<[^>]*>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  // follow redirects by hand, so the PDF itself isn't downloaded just to learn where it lives
  async function resolve(url) {
    for (let i = 0; i < 6; i++) {
      const r = await get(url, { redirect: 'manual' }, 30000);
      try { await r.body?.cancel(); } catch { /* ignore */ }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url).href; continue; }
      if (!r.ok) throw new Error(`${url} answered ${r.status}`);
      return url;
    }
    throw new Error('Too many redirects');
  }
  const pdfPath = u => { try { return /\.pdf$/i.test(new URL(u).pathname); } catch { return false; } };
  const clean = u => { const x = new URL(u); for (const k of [...x.searchParams.keys()]) if (/^(__hs|hsCta|utm_|_hs)/i.test(k)) x.searchParams.delete(k); return x.href; };

  async function listBeckett(prev) {
    const cats = await json(`${beckettBase}/wp-json/wp/v2/categories?slug=manuals-and-guides&_fields=id`);
    if (!cats.length) throw new Error('Beckett: the Manuals and Guides category is gone');
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const r = await get(`${beckettBase}/wp-json/wp/v2/posts?categories=${cats[0].id}&per_page=100&page=${page}&_fields=id,title,link,modified,content`);
      if (!r.ok) { if (page > 1) break; throw new Error(`Beckett answered ${r.status}`); }
      const posts = await r.json();
      for (const p of posts) {
        const title = unent(p.title && p.title.rendered);
        if (!/burner manual/i.test(title)) continue;
        const c = (p.content && p.content.rendered) || '';
        const ctas = [...new Set([...c.matchAll(/https?:\/\/[a-z0-9.:-]+\/cta\/redirect\/\d+\/[0-9a-f-]{36}/gi)].map(m => m[0]))]; // cta-redirect.hubspot.com
        const direct = [...new Set([...c.matchAll(/https?:\/\/[^"'\s<>]+\.pdf/gi)].map(m => unent(m[0])))];
        // a post that hasn't changed keeps the PDFs found last time; otherwise follow its buttons again
        const known = prev.filter(x => x.post === p.id && x.postModified === p.modified && x.url);
        let pdfs = known.map(x => x.url);
        if (!known.length) {
          pdfs = [...direct];
          for (const cta of ctas) { try { const u = await resolve(cta); if (pdfPath(u)) pdfs.push(clean(u)); } catch (e) { log(`Beckett ${title}: ${e.message}`); } }
          pdfs = [...new Set(pdfs)];
        }
        if (!pdfs.length) out.push({ id: `beckett-${p.id}`, brand: 'Beckett', title, page: p.link, post: p.id, postModified: p.modified, url: '', error: 'No PDF found on the page' });
        pdfs.forEach((u, i) => {
          const file = decodeURIComponent(new URL(u).pathname.split('/').pop());
          out.push({ id: `beckett-${p.id}${pdfs.length > 1 ? '-' + crypto.createHash('sha1').update(file).digest('hex').slice(0, 6) : ''}`, brand: 'Beckett',
            title: pdfs.length > 1 ? `${title} (${file})` : title, page: p.link, post: p.id, postModified: p.modified, url: u, version: p.modified });
        });
      }
      if (posts.length < 100) break;
    }
    return out;
  }

  async function listWayne() {
    const html = await text(wayneUrl), out = [];
    // split the page at each <h2>: the heading names the section, then its download links follow
    const parts = html.split(/<h2\b[^>]*>/i).slice(1);
    for (const part of parts) {
      const section = unent(part.slice(0, part.search(/<\/h2>/i)));
      if (!/^product manuals$/i.test(section)) continue;
      for (const m of part.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*download-link[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const href = unent(m[1]), t = m[2].match(/class="download-title"[^>]*>([\s\S]*?)<\/span>/i), title = unent(t ? t[1] : m[2]);
        let u; try { u = new URL(href, wayneUrl); } catch { continue; }
        if (!/\.pdf$/i.test(u.pathname)) continue;
        const version = u.searchParams.get('v') || '', file = decodeURIComponent(u.pathname.split('/').pop());
        out.push({ id: 'wayne-' + file.toLowerCase().replace(/\.pdf$/, '').replace(/[^a-z0-9]+/g, '-').slice(0, 80), brand: 'Wayne', title, page: wayneUrl, section, url: u.href, version });
      }
    }
    if (!out.length) throw new Error('Wayne: no manuals found under “Product Manuals” (has the page changed?)');
    return out;
  }

  // burner manuals are kept by default; Wayne's list also has iHeat control enclosures, which aren't burners
  const autoInclude = x => !(x.brand === 'Wayne' && /iheat|enclosure/i.test(x.title));

  async function download(it) {
    // same link and same version stamp (Wayne's ?v=, Beckett's post date) and no ETag to ask with: nothing to fetch
    if (!it.etag && it.version && it.version === it.fetchedVersion && it.fetchedUrl === it.url && it.file && fs.existsSync(path.join(dir, it.file))) return false;
    const h = {};
    if (it.etag && it.file && fs.existsSync(path.join(dir, it.file)) && it.fetchedUrl === it.url) h['If-None-Match'] = it.etag;
    if (it.lastModified && h['If-None-Match']) h['If-Modified-Since'] = it.lastModified;
    const r = await get(it.url, { headers: h }, 120000);
    if (r.status === 304) { it.fetchedVersion = it.version || ''; return false; }
    if (!r.ok) throw new Error(`answered ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('file is too big');
    if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('not a PDF');
    const sha = crypto.createHash('sha1').update(buf).digest('hex');
    const file = it.id + '.pdf', dst = path.join(dir, file), tmp = dst + '.tmp';
    const same = sha === it.sha1 && fs.existsSync(dst);
    if (!same) { fs.writeFileSync(tmp, buf); fs.renameSync(tmp, dst); } // a new file (not an in-place edit), so backups can hard-link it
    Object.assign(it, { file, size: buf.length, sha1: sha, etag: r.headers.get('etag') || '', lastModified: r.headers.get('last-modified') || '', fetchedUrl: it.url, fetchedVersion: it.version || '' });
    return !same;
  }

  async function check(who) {
    if (running) return { busy: true };
    running = { started: new Date().toISOString(), who, step: 'Listing manuals' };
    const idx = load(), prev = idx.items, errors = [], now = new Date().toISOString();
    let added = 0, updated = 0, removed = 0;
    try {
      const found = [];
      for (const [name, fn] of [['Beckett', () => listBeckett(prev)], ['Wayne', listWayne]]) {
        try { found.push(...await fn()); } catch (e) { errors.push(`${name}: ${e.message}`); found.push(...prev.filter(x => x.brand === name)); } // keep last list if a site fails
      }
      const byId = new Map(prev.map(x => [x.id, x])), items = [];
      for (const f of found) {
        const o = byId.get(f.id), it = o ? { ...o, ...f } : { ...f, include: autoInclude(f), addedAt: now };
        if (o && o.url !== f.url) it.changedSource = true;
        delete it.error; if (f.error) it.error = f.error;
        items.push(it); byId.delete(f.id);
      }
      for (const gone of byId.values()) { // no longer on the site: keep the file, mark it
        if (!gone.removedAt) { gone.removedAt = now; removed++; }
        items.push(gone);
      }
      for (const it of items) if (it.removedAt && found.some(f => f.id === it.id)) delete it.removedAt;
      let n = 0;
      for (const it of items) {
        if (!it.include || !it.url || it.removedAt) continue;
        running.step = `Downloading ${++n}: ${it.title}`;
        const had = !!it.file;
        try {
          const changed = await download(it);
          if (changed) { it.updatedAt = now; had ? updated++ : added++; }
          it.checkedAt = now; delete it.changedSource;
        } catch (e) { it.error = `Download failed: ${e.message}`; errors.push(`${it.brand} ${it.title}: ${e.message}`); }
      }
      const out = { items, lastRun: { at: now, who, added, updated, removed, errors } };
      save(out);
      return out.lastRun;
    } finally { running = null; }
  }

  function setInclude(id, include) {
    const idx = load(), it = idx.items.find(x => x.id === id);
    if (!it) return false;
    it.include = !!include; save(idx); return it;
  }
  const filePath = id => { const it = load().items.find(x => x.id === id); return it && it.file && fs.existsSync(path.join(dir, it.file)) ? { file: path.join(dir, it.file), it } : null; };
  return { load, check, setInclude, filePath, status: () => running };
}

module.exports = { create };
