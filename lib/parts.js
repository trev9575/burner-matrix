// The burner parts library (lab.burnerselection.com): the constituent parts of a burner, by category, with photos and the burners each one fits.
// and the air tube combinations (ATCs) built from them for each burner.
// Kept in parts.json { cats: [{id, name, range?}], parts: [...], atcs: [{id, code, burner, parts: [part ids], range?, note}] }; the photos are in part-images/ (a big one and a small one each).
'use strict';
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const START = ['Static Plates', 'Air Bands', 'Shutters', 'Air Guides'];
const id = () => crypto.randomBytes(5).toString('hex');
const line = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const IMG = /^[a-f0-9]{16}\.(jpg|png|webp)$/, small = f => f.replace('.', '_s.'), MAX_IMGS = 12;

// range on a category: its parts have a UL approved range (heads)
function load(o) {
  const db = !o || !Array.isArray(o.cats) ? { cats: START.map((name, i) => ({ id: 'start' + i, name })), parts: [] }
    : { cats: o.cats.filter(c => c && c.id && c.name), parts: (Array.isArray(o.parts) ? o.parts : []).filter(p => p && p.id) };
  db.atcs = (o && Array.isArray(o.atcs) ? o.atcs : []).filter(a => a && a.id && a.burner && Array.isArray(a.parts)); db.v = 2;
  if (!o || !(o.v >= 2)) { const h = db.cats.find(c => /\bheads?$/i.test(c.name)); if (h) h.range = true; else db.cats.unshift({ id: 'heads', name: 'Heads', range: true }); } // once
  return db;
}
// a UL approved range as typed -> null (left blank), { min, max, unit } or a message
function range(r, unit) {
  const n = v => { const s = String(v ?? '').trim().replace(',', '.'); return s === '' ? null : /^\d*\.?\d+$|^\d+\.$/.test(s) && Number(s) <= 1e5 ? Number(s) : NaN; }, a = n(r && r.min), b = n(r && r.max);
  if (a === null && b === null) return null; if (a === null || b === null) return 'Enter both the min and the max of the UL approved range';
  if (!(a >= 0) || !(b > 0)) return 'The UL approved range has to be numbers'; if (a > b) return 'The min of the UL approved range is higher than the max';
  return { min: a, max: b, unit: unit === 'MBH' ? 'MBH' : 'GPH' };
}
// an air tube combination as typed -> { atc } or { error }. fuelOf: burner key -> 'oil' / 'gas', or undefined when it isn't in the matrix
function cleanAtc(b, db, old, fuelOf) {
  const code = line(b.code, 30).toUpperCase(), burner = String(b.burner || '').toLowerCase(), note = text(b.note, 1000), short = burner.split('|').pop().toUpperCase();
  if (!fuelOf(burner) && !(old && old.burner === burner)) return { error: 'Pick a burner' };
  if (!code) return { error: 'Enter the ATC code' };
  if (db.atcs.some(a => a.burner === burner && same(a.code, code) && (!old || a.id !== old.id))) return { error: `${short} already has a combination called ${code}` };
  const seen = new Set(), parts = [];
  for (const id of new Set((Array.isArray(b.parts) ? b.parts : []).map(String))) { const p = db.parts.find(x => x.id === id); if (!p) return { error: 'One of those parts was deleted. Close this and open it again.' };
    if (!p.burners.includes(burner) && !(old && old.burner === burner && old.parts.includes(id))) return { error: `${p.pn || 'That part'} isn’t labeled for the ${short}` };
    if (seen.has(p.cat)) return { error: 'Pick one part from each category' }; seen.add(p.cat); parts.push(id); }
  if (!parts.length) return { error: 'Pick at least one part' };
  const r = range(b.range, fuelOf(burner) === 'gas' ? 'MBH' : 'GPH'); if (typeof r === 'string') return { error: r };
  // none: categories marked None on purpose (this ATC has no static plate), as opposed to not filled in yet
  const none = [...new Set((Array.isArray(b.none) ? b.none : (old && old.none) || []).map(String))].filter(c => !seen.has(c) && db.cats.some(x => x.id === c));
  return { atc: { code, burner, parts, ...(none.length ? { none } : {}), note, ...(r ? { range: r } : {}) } };
}
const usedIn = (db, id) => db.atcs.filter(a => a.parts.includes(id));
// a part as typed -> { part } or { error }. old = the part being changed; burners = the keys of the burners in the matrix
function clean(b, db, old, burners, hasImg, fuelOf = () => undefined) {
  const pn = line(b.pn, 60), desc = text(b.desc, 3000), cat = String(b.cat || '');
  if (!db.cats.some(c => c.id === cat)) return { error: 'Pick a category' };
  if (!pn && !desc) return { error: 'Enter a part number or a description' };
  const dup = pn && db.parts.find(p => (!old || p.id !== old.id) && same(p.pn, pn));
  if (dup) return { error: `Part number ${dup.pn} is already in ${(db.cats.find(c => c.id === dup.cat) || { name: 'the library' }).name}`, dup: dup.id };
  // a burner that has since left the matrix stays on the parts that already had it
  const r = range(b.range, b.range && b.range.unit); if (typeof r === 'string') return { error: r };
  if (old && cat !== old.cat && usedIn(db, old.id).some(a => a.parts.some(i => i !== old.id && (db.parts.find(p => p.id === i) || {}).cat === cat))) return { error: 'It’s in an air tube combination that already has a part from that category' };
  const ok = new Set([...burners, ...(old ? old.burners : [])]), had = new Set(old ? old.images : []);
  // ranges: where the UL approved range is different on one burner; range is for all the others
  const on = [...new Set((Array.isArray(b.burners) ? b.burners : []).map(k => String(k).toLowerCase()))].filter(k => ok.has(k)), was = (old && old.ranges) || {}, src = b.ranges && typeof b.ranges === 'object' ? b.ranges : was, ranges = {};
  for (const k of on) if (Object.hasOwn(src, k)) { const f = fuelOf(k), x = range(src[k], f ? (f === 'gas' ? 'MBH' : 'GPH') : (was[k] || {}).unit); if (typeof x === 'string') return { error: `${k.split('|').pop().toUpperCase()}: ${x[0].toLowerCase() + x.slice(1)}` }; if (x) ranges[k] = x; }
  return { part: { pn, desc, cat, ...(r ? { range: r } : {}), ...(Object.keys(ranges).length ? { ranges } : {}), burners: on,
    images: [...new Set((Array.isArray(b.images) ? b.images : []).map(String))].filter(f => IMG.test(f) && (had.has(f) || hasImg(f))).slice(0, MAX_IMGS) } };
}
// the category list as edited -> { cats } or { error }. known = the ids that page had, so one somebody else just added isn't dropped
function cleanCats(list, known, db) {
  const cats = [], kn = new Set(Array.isArray(known) ? known.map(String) : []);
  for (const c of Array.isArray(list) ? list.slice(0, 200) : []) {
    const name = line(c && c.name, 60); if (!name) return { error: 'Every category needs a name' };
    if (cats.some(x => same(x.name, name))) return { error: `There are two categories called ${name}` };
    const cur = db.cats.find(x => x.id === (c && c.id)); const rg = c.range === undefined ? cur && cur.range : c.range === true; cats.push({ id: cur ? cur.id : id(), name, ...(rg ? { range: true } : {}) });
  }
  for (const c of db.cats) if (!cats.some(x => x.id === c.id)) {
    const n = db.parts.filter(p => p.cat === c.id).length;
    if (n || !kn.has(c.id)) { if (n && kn.has(c.id)) return { error: `${c.name} has ${n} part${n === 1 ? '' : 's'} in it. Move or delete ${n === 1 ? 'it' : 'them'} first.` }; cats.push(c); }
  }
  return cats.length ? { cats } : { error: 'Keep at least one category' };
}
// photos nobody uses any more (a form that was closed without saving, or taken off a part), once they're a day old
function sweep(dir, db, more = []) {
  const used = new Set([...db.parts.flatMap(p => p.images), ...more].flatMap(f => [f, small(f)])); let n = 0;
  for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (!used.has(f) && Date.now() - fs.statSync(p).mtimeMs > 864e5) { fs.rmSync(p, { force: true }); n++; } }
  return n;
}
function renameBurner(db, from, to) { let n = 0; for (const p of db.parts) if (p.burners.includes(from)) { p.burners = [...new Set(p.burners.map(k => k === from ? to : k))]; if (p.ranges && p.ranges[from]) { p.ranges[to] = p.ranges[from]; delete p.ranges[from]; } n++; } for (const a of db.atcs) if (a.burner === from) { a.burner = to; n++; } return n; }
module.exports = { load, range, clean, cleanAtc, usedIn, cleanCats, sweep, renameBurner, small, id, IMG };
