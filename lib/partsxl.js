// The parts library as an Excel workbook: a Parts sheet and an ATCs sheet. Downloading it gives what's in the library now (so it's the template
// too); importing one adds what's new and updates what's there. A blank cell never erases anything, and nothing is ever deleted.
'use strict';
const Parts = require('./parts.js');
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''), one = s => norm(s).replace(/([^s])s$/, '$1'), cell = v => String(v ?? '').trim();
const num = n => +(+n).toFixed(4), isNone = v => /^(none|n\/a|na)$/i.test(v), key = r => r ? `${num(r.min)}|${num(r.max)}|${r.unit}` : '';
const nameOf = p => p.pn || p.desc.split('\n')[0].slice(0, 60);

// burners: [{ key, name, brand, fuel }]
function sheets(db, burners) {
  const bn = k => { const b = burners.find(x => x.key === k); return b ? (burners.filter(x => norm(x.name) === norm(b.name)).length > 1 ? `${b.brand} ${b.name}` : b.name) : ''; }, by = (a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
  const rows = [];
  for (const c of db.cats) for (const p of db.parts.filter(x => x.cat === c.id).sort(by)) {
    // one row for each different range, with the burners it's for
    const own = p.ranges || {}, groups = new Map(), rest = p.burners.filter(k => !own[k]); if (rest.length || p.range || !Object.keys(own).length) groups.set('', { r: p.range, ks: rest });
    for (const k of p.burners) if (own[k]) { const g = groups.get(key(own[k])) || { r: own[k], ks: [] }; g.ks.push(k); groups.set(key(own[k]), g); }
    [...groups.values()].forEach((g, i) => rows.push([c.name, p.pn, i ? '' : p.desc, g.ks.map(bn).filter(Boolean).join(', '), g.r ? g.r.min : '', g.r ? g.r.max : '', g.r ? g.r.unit : '']));
  }
  const ar = db.atcs.slice().sort((a, b) => a.burner.localeCompare(b.burner) || a.code.localeCompare(b.code, undefined, { numeric: true })).filter(a => bn(a.burner)).map(a => [bn(a.burner), a.code,
    ...db.cats.map(c => { const p = db.parts.find(x => x.cat === c.id && a.parts.includes(x.id)); return p ? nameOf(p) : (a.none || []).includes(c.id) ? 'None' : ''; }), a.range ? a.range.min : '', a.range ? a.range.max : '', a.note || '']);
  return [{ name: 'Parts', cols: [['Category', 20], ['Part Number', 18], ['Description', 44], ['Burners', 40], ['UL Min', 10], ['UL Max', 10], ['Unit', 8]], rows },
    { name: 'ATCs', cols: [['Burner', 16], ['ATC Code', 14], ...db.cats.map(c => [c.name.replace(/([^s])s$/i, '$1'), 18]), ['UL Min', 10], ['UL Max', 10], ['Notes', 40]], rows: ar },
    { name: 'How To', cols: [['How to fill this in', 110]], rows: [
      ['Parts: one row per part. Burners is a list with commas between them, like AF, AFG, SF.'],
      ['If a head has a different UL range on another burner, give it another row with the same part number, that burner and its range.'],
      ['ATCs: one row per code and burner. Under each category put the part number, or None if the ATC doesn’t use one. Blank means not filled in yet.'],
      ['ATCs: leave UL Min and UL Max blank to use the head’s own range. To add the same code to several burners, list them with commas.'],
      ['A part number on the ATCs sheet that isn’t in the library yet is added, and labeled for that burner.'],
      ['Blank cells never erase what’s already in the library, and rows you leave out aren’t deleted.']] }];
}

// sheets: [{ name, rows: [[text]] }] -> { db (changed copy), parts: {add, change, same}, atcs: {...}, cats, unused, errors }
function plan(book, db0, burners) {
  const db = structuredClone(db0), fuel = new Map(burners.map(b => [b.key, b.fuel])), fuelOf = k => fuel.get(k), keys = burners.map(b => b.key), errors = [], cats = [], unused = new Set(), ids = new Set(db0.parts.map(p => p.id)), aids = new Set(db0.atcs.map(a => a.id));
  const before = new Map([...db0.parts, ...db0.atcs].map(x => [x.id, JSON.stringify(x)])), findCat = n => db.cats.find(c => one(c.name) === one(n));
  const findB = s => { const n = norm(s), l = burners.filter(b => norm(b.name) === n || norm(b.brand + b.name) === n); return l.length === 1 ? l[0].key : l.length ? 2 : null; };
  const bList = s => { const out = [], bad = []; for (const x of cell(s).split(/[,;\n]+/).map(y => y.trim()).filter(Boolean)) { const k = findB(x); if (typeof k === 'string') out.push(k); else bad.push(k ? `${x} is made by more than one brand; write the brand too` : `${x} isn’t a burner in the matrix`); } return { out: [...new Set(out)], bad }; };
  const put = (p, body) => { const r = Parts.clean({ ...p, ...body }, db, p.id ? p : null, keys, () => true, fuelOf); if (r.error) return r.error; const n = { ...p, ...r.part }; for (const k of ['range', 'ranges']) if (!r.part[k]) delete n[k]; if (!p.id) { n.id = Parts.id(); db.parts.push(n); } else db.parts[db.parts.indexOf(p)] = n; return n; };
  const find = (rows, want) => { for (let i = 0; i < Math.min(rows.length, 15); i++) { const h = (rows[i] || []).map(norm); if (want(h)) return { i, h }; } return null; };
  const col = (h, ...re) => { for (const r of re) { const i = h.findIndex(x => r.test(x)); if (i >= 0) return i; } return -1; };
  const PN = /^(part(number|no|num)?|pn|itemnumber)$/, CODE = /^(atc(code)?|code|airtubecombination(code)?)$/, BUR = /^(fits)?(these)?burners?$/, MIN = /^(ul(approved)?(range)?)?min(imum)?(gph|mbh)?$/, MAX = /^(ul(approved)?(range)?)?max(imum)?(gph|mbh)?$/;
  let used = 0; const todo = [];
  for (const s of book) {
    const a = find(s.rows, h => h.some(x => CODE.test(x)) && h.some(x => BUR.test(x))), p = !a && find(s.rows, h => h.some(x => PN.test(x)) && (h.includes('category') || findCat(s.name)));
    if (a || p) { used++; todo.push({ s, atc: !!a, ...(a || p) }); }
  }
  if (!used) return { error: 'Couldn’t find a Parts or ATCs sheet. Parts need the headings Category and Part Number; ATCs need Burner and ATC Code. Download the spreadsheet here to see the layout.' };
  for (const { s, i, h } of todo.filter(t => !t.atc)) {
    const c = { cat: h.indexOf('category'), pn: col(h, PN), desc: col(h, /^desc(ription)?$/, /^name$/), b: col(h, BUR), min: col(h, MIN), max: col(h, MAX), unit: col(h, /^units?$/) }, seen = new Set(Object.values(c)); h.forEach((x, n) => { if (x && !seen.has(n)) unused.add(cell(s.rows[i][n])); });
    for (let r = i + 1; r < Math.min(s.rows.length, 5001); r++) {
      const row = s.rows[r] || [], g = k => c[k] < 0 ? '' : cell(row[c[k]]); if (!row.some(x => cell(x))) continue; const err = m => errors.push({ sheet: s.name, row: r + 1, msg: m });
      const pn = g('pn'), desc = g('desc'), cn = g('cat') || (c.cat < 0 ? s.name : ''), bl = bList(g('b')); if (!pn && !desc) { err('No part number or description'); continue; } if (bl.bad.length) { err(bl.bad.join('. ')); continue; }
      const rg = Parts.range({ min: g('min'), max: g('max') }, /mbh/i.test(g('unit')) ? 'MBH' : 'GPH'); if (typeof rg === 'string') { err(rg); continue; }
      let cat = cn && findCat(cn), old = pn ? db.parts.find(x => x.pn.toLowerCase() === pn.toLowerCase()) : db.parts.find(x => !x.pn && cat && x.cat === cat.id && x.desc.trim().toLowerCase() === desc.toLowerCase());
      if (!cat && !old && !cn) { err(`${pn || desc}: no category`); continue; }
      if (!cat && cn) { cat = { id: Parts.id(), name: cn.slice(0, 60) }; db.cats.push(cat); cats.push(cat.name); }
      const body = { cat: cat ? cat.id : old.cat, pn, burners: [...new Set([...(old ? old.burners : []), ...bl.out])] }; if (desc) body.desc = desc; else if (!old) body.desc = '';
      if (rg) { if (!bl.out.length) body.range = rg; else { body.ranges = { ...((old && old.ranges) || {}) }; for (const k of bl.out) { const u = fuelOf(k) === 'gas' ? 'MBH' : 'GPH', want = { ...rg, unit: u }, cur = old && ((old.ranges || {})[k] || (old.burners.includes(k) && old.range && old.range.unit === u ? old.range : null)); if (key(cur) !== key(want)) body.ranges[k] = want; } } }
      const res = put(old || { images: [] }, body); if (typeof res === 'string') err(`${pn || desc}: ${res}`);
    }
  }
  for (const { s, i, h } of todo.filter(t => t.atc)) {
    const c = { b: col(h, BUR), code: col(h, CODE), min: col(h, MIN), max: col(h, MAX), note: col(h, /^notes?$/) }, seen = new Set(Object.values(c)), cc = []; h.forEach((x, n) => { if (!x || seen.has(n)) return; const k = findCat(s.rows[i][n]); if (k && !cc.some(y => y[1] === k)) cc.push([n, k]); else unused.add(cell(s.rows[i][n])); });
    for (let r = i + 1; r < Math.min(s.rows.length, 5001); r++) {
      const row = s.rows[r] || [], g = k => c[k] < 0 ? '' : cell(row[c[k]]); if (!row.some(x => cell(x))) continue; const err = m => errors.push({ sheet: s.name, row: r + 1, msg: m });
      const code = g('code').toUpperCase(), bl = bList(g('b')); if (!code) { err('No ATC code'); continue; } if (bl.bad.length) { err(`${code}: ${bl.bad.join('. ')}`); continue; } if (!bl.out.length) { err(`${code}: no burner`); continue; }
      const cells = cc.map(([n, k]) => [k, cell(row[n])]).filter(([, v]) => v && !/^[-–—]+$/.test(v)), look = v => db.parts.find(p => nameOf(p).toLowerCase() === v.toLowerCase() || p.pn.toLowerCase() === v.toLowerCase()) || (/\s[-–]\s/.test(v) ? db.parts.find(p => p.pn && p.pn.toLowerCase() === v.split(/\s[-–]\s/)[0].trim().toLowerCase()) : null);
      const wrong = cells.map(([k, v]) => { const p = !isNone(v) && look(v); return p && p.cat !== k.id ? `${v} is in ${(db.cats.find(x => x.id === p.cat) || {}).name}, not ${k.name}` : ''; }).filter(Boolean); if (wrong.length) { err(`${code}: ${wrong.join('. ')}`); continue; }
      const rg = Parts.range({ min: g('min'), max: g('max') }, 'GPH'); if (typeof rg === 'string') { err(`${code}: ${rg}`); continue; }
      for (const k of bl.out) {
        const old = db.atcs.find(a => a.burner === k && a.code.toLowerCase() === code.toLowerCase()); if (!old && !cells.some(([, v]) => !isNone(v))) { err(`${code}: needs at least one part`); continue; }
        const pick = new Map((old ? old.parts : []).map(x => [(db.parts.find(p => p.id === x) || {}).cat, x])), none = new Set((old && old.none) || []); let bad = '';
        for (const [ct, v] of cells) { if (isNone(v)) { pick.delete(ct.id); none.add(ct.id); continue; } none.delete(ct.id);
          let p = look(v); const n = !p ? put({ images: [] }, { cat: ct.id, pn: v, desc: '', burners: [k] }) : p.burners.includes(k) ? p : put(p, { burners: [...p.burners, k] }); if (typeof n === 'string') { bad = n; break; } pick.set(ct.id, n.id); }
        if (bad) { err(`${code}: ${bad}`); continue; }
        const ps = [...pick.values()], unit = fuelOf(k) === 'gas' ? 'MBH' : 'GPH', hr = ps.map(x => db.parts.find(p => p.id === x)).map(p => p && ((p.ranges || {})[k] || (p.range && p.range.unit === unit ? p.range : null))).find(Boolean), want = rg && { ...rg, unit };
        const res = Parts.cleanAtc({ burner: k, code: old ? old.code : code, parts: ps, none: [...none], note: g('note') || (old ? old.note : ''), range: want ? (key(want) === key(hr) && !(old && old.range) ? null : want) : old && old.range }, db, old || null, fuelOf);
        if (res.error) { err(`${code}: ${res.error}`); continue; }
        if (old) { const n = { ...old, ...res.atc }; if (!res.atc.range) delete n.range; if (!res.atc.none) delete n.none; db.atcs[db.atcs.indexOf(old)] = n; } else db.atcs.push({ id: Parts.id(), ...res.atc });
      }
    }
  }
  const sortKeys = o => JSON.stringify(Object.fromEntries(Object.entries(o).sort())), moved = x => before.has(x.id) && sortKeys(JSON.parse(before.get(x.id))) !== sortKeys(x), sum = (l, had, lab) => ({ add: l.filter(x => !had.has(x.id)).map(lab), change: l.filter(moved).map(lab) });
  const touched = new Set([...db.parts, ...db.atcs].filter(x => !before.has(x.id) || moved(x)).map(x => x.id)), bn = k => (burners.find(b => b.key === k) || { name: k }).name;
  return { db, touched, cats, errors: errors.slice(0, 300), unused: [...unused].filter(Boolean).slice(0, 20), parts: sum(db.parts, ids, nameOf), atcs: sum(db.atcs, aids, a => `${a.code} (${bn(a.burner)})`) };
}
module.exports = { sheets, plan };
