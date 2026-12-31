// The burner parts library (lab.burnerselection.com): the constituent parts of a burner, by category, with photos and the burners each one fits.
// Kept in parts.json { cats: [{id, name}], parts: [...] }; the photos are in part-images/ (a big one and a small one each).
'use strict';
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const START = ['Static Plates', 'Air Bands', 'Shutters', 'Air Guides'];
const id = () => crypto.randomBytes(5).toString('hex');
const line = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const IMG = /^[a-f0-9]{16}\.(jpg|png|webp)$/, small = f => f.replace('.', '_s.'), MAX_IMGS = 12;

function load(o) {
  if (!o || !Array.isArray(o.cats)) return { cats: START.map((name, i) => ({ id: 'start' + i, name })), parts: [] };
  return { cats: o.cats.filter(c => c && c.id && c.name), parts: (Array.isArray(o.parts) ? o.parts : []).filter(p => p && p.id) };
}
// a part as typed -> { part } or { error }. old = the part being changed; burners = the keys of the burners in the matrix
function clean(b, db, old, burners, hasImg) {
  const pn = line(b.pn, 60), desc = text(b.desc, 3000), cat = String(b.cat || '');
  if (!db.cats.some(c => c.id === cat)) return { error: 'Pick a category' };
  if (!pn && !desc) return { error: 'Enter a part number or a description' };
  const dup = pn && db.parts.find(p => (!old || p.id !== old.id) && same(p.pn, pn));
  if (dup) return { error: `Part number ${dup.pn} is already in ${(db.cats.find(c => c.id === dup.cat) || { name: 'the library' }).name}`, dup: dup.id };
  // a burner that has since left the matrix stays on the parts that already had it
  const ok = new Set([...burners, ...(old ? old.burners : [])]), had = new Set(old ? old.images : []);
  return { part: { pn, desc, cat, burners: [...new Set((Array.isArray(b.burners) ? b.burners : []).map(k => String(k).toLowerCase()))].filter(k => ok.has(k)),
    images: [...new Set((Array.isArray(b.images) ? b.images : []).map(String))].filter(f => IMG.test(f) && (had.has(f) || hasImg(f))).slice(0, MAX_IMGS) } };
}
// the category list as edited -> { cats } or { error }. known = the ids that page had, so one somebody else just added isn't dropped
function cleanCats(list, known, db) {
  const cats = [], kn = new Set(Array.isArray(known) ? known.map(String) : []);
  for (const c of Array.isArray(list) ? list.slice(0, 200) : []) {
    const name = line(c && c.name, 60); if (!name) return { error: 'Every category needs a name' };
    if (cats.some(x => same(x.name, name))) return { error: `There are two categories called ${name}` };
    const cur = db.cats.find(x => x.id === (c && c.id)); cats.push({ id: cur ? cur.id : id(), name });
  }
  for (const c of db.cats) if (!cats.some(x => x.id === c.id)) {
    const n = db.parts.filter(p => p.cat === c.id).length;
    if (n || !kn.has(c.id)) { if (n && kn.has(c.id)) return { error: `${c.name} has ${n} part${n === 1 ? '' : 's'} in it. Move or delete ${n === 1 ? 'it' : 'them'} first.` }; cats.push(c); }
  }
  return cats.length ? { cats } : { error: 'Keep at least one category' };
}
// photos nobody uses any more (a form that was closed without saving, or taken off a part), once they're a day old
function sweep(dir, db) {
  const used = new Set(db.parts.flatMap(p => p.images).flatMap(f => [f, small(f)])); let n = 0;
  for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (!used.has(f) && Date.now() - fs.statSync(p).mtimeMs > 864e5) { fs.rmSync(p, { force: true }); n++; } }
  return n;
}
function renameBurner(db, from, to) { let n = 0; for (const p of db.parts) if (p.burners.includes(from)) { p.burners = [...new Set(p.burners.map(k => k === from ? to : k))]; n++; } return n; }
module.exports = { load, clean, cleanCats, sweep, renameBurner, small, id, IMG };
