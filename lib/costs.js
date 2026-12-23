// The company's full item list from Excel (Item Number, Standard Cost, Status, Description 1, Description): finds the items used in
// Pricing by their item number and takes their cost. Every other row is ignored; nothing is ever added or removed.
'use strict';
const Catalog = require('./catalog');

const H = v => String(v ?? '').replace(/[\u00a0\s]+/g, ' ').trim().toLowerCase().replace(/[.:#]+$/, '').trim();
const num = v => String(v ?? '').replace(/[\u00a0\s\u200b]+/g, ' ').trim().toUpperCase();
const bare = n => /^0*\d+$/.test(n) ? n.replace(/^0+(?=\d)/, '') : n; // Excel drops the zeros in front of an all-digit number
const COST = ['standard cost', 'std cost', 'cost', 'unit cost', 'item cost', 'total cost'];

// -> { row, item, cost, status, d1, d2 } or null when the sheet isn't an item list
function header(grid) {
  for (let r = 0; r < Math.min(grid.length, 25); r++) {
    const h = (grid[r] || []).map(H), item = h.findIndex(c => /^item(?: ?(?:number|num|no|code|id))?$/.test(c)); if (item < 0) continue;
    const cost = COST.map(c => h.indexOf(c)).find(i => i >= 0); if (cost === undefined) continue;
    return { row: r, item, cost, status: h.findIndex(c => c === 'status' || c === 'item status'), d1: h.findIndex(c => /^desc(?:ription)? ?1$/.test(c)), d2: h.findIndex(c => /^desc(?:ription)?(?: ?2)?$/.test(c)) };
  }
  return null;
}

// everything in Pricing that has an item number: { num, what, name, from, set }
function targets(pf, which, burners) {
  const all = which === 'next' ? pf.next.prices : pf.now, out = [], special = [], blank = [], at = new Date().toISOString();
  for (const it of Catalog.view(pf, which).items) {
    const gt = it.key && it.key.startsWith('gt:'), n = num(gt ? it.name : it.part), t = { what: 'Cost adder', name: it.name, from: it.price };
    if (n) out.push({ ...t, num: n, set: v => Catalog.setPrice(pf, which, pf.items.find(x => x.id === it.id), v) }); else if (it.n || gt) blank.push(t);
  }
  for (const b of burners) { const e = all[Catalog.keyOf(b)]; if (!e) continue; const bn = `${b.brand} ${b.name}`;
    for (const c of e.configs) { out.push({ num: num(c.name), what: bn, name: c.name, from: c.price, set: v => { c.price = v; e.at = at; } }); }
    for (const a of e.adders || []) { const own = a.own || {};
      if (own.part) out.push({ num: num(own.part), what: bn, name: a.name, from: a.price, set: v => { (e.own[a.id] = e.own[a.id] || {}).price = v; e.at = at; } });
      else if (own.price != null && a.part) special.push({ num: num(a.part), what: bn, name: a.name, from: a.price }); } }
  return { out, special, blank };
}

// grid -> the plan. Nothing is changed until apply() is called
function read(pf, which, grid, burners) {
  const C = header(grid); if (!C) return null;
  const { out, special, blank } = targets(pf, which, burners), want = new Set(), loose = new Map();
  for (const { num: n } of out) if (n) { want.add(n); loose.set(bare(n), loose.has(bare(n)) && loose.get(bare(n)) !== n ? null : n); }
  const hit = new Map(); let rows = 0; // only the rows that matter are kept
  const near = new Map();
  for (let r = C.row + 1; r < grid.length; r++) { const g = grid[r], n = g && num(g[C.item]); if (!n) continue; rows++;
    const exact = want.has(n), m = exact ? n : loose.get(bare(n)); if (!m) continue;
    const to = exact ? hit : near; if (!to.has(m)) to.set(m, []);
    to.get(m).push({ cost: Catalog.money(g[C.cost]), status: C.status >= 0 ? String(g[C.status] ?? '').trim().slice(0, 20) : '', desc: [C.d1, C.d2].filter(i => i >= 0).map(i => String(g[i] ?? '').trim()).filter(Boolean).join(' – ').slice(0, 120) }); }
  if (!rows) return { error: 'There are no items under the headers in that sheet.' };
  for (const [m, l] of near) if (!hit.has(m)) hit.set(m, l); // 00123 on the site, 123 in Excel
  // one cost per item: a row in active status wins, then one with a cost
  const items = new Map();
  for (const [n, l] of hit) { const good = l.filter(x => x.cost > 0), act = good.filter(x => /^a(ctive)?$/i.test(x.status)), use = act.length ? act : good, costs = new Set(use.map(x => x.cost));
    items.set(n, costs.size === 1 ? { ...use[0], st: 'ok' } : { ...(use[0] || l[0]), st: costs.size ? 'many' : 'zero', costs: [...costs] }); }
  const changes = [], zero = [], many = [], missing = []; let same = 0; const sets = [];
  for (const t of out) { const x = items.get(t.num), row = { num: t.num, what: t.what, name: t.name, from: t.from ?? null };
    if (!x) { missing.push(row); continue; } Object.assign(row, { desc: x.desc, status: x.status });
    if (x.st === 'zero') zero.push(row); else if (x.st === 'many') many.push({ ...row, costs: x.costs }); else if (x.cost === t.from) same++; else { changes.push({ ...row, to: x.cost }); sets.push(() => t.set(x.cost)); } }
  const seen = {}; for (const { num: n } of out) if (n) seen[n] = items.has(n) ? items.get(n).st : 'none';
  return { rows, same, changes, zero, many, missing, blank: blank.map(t => ({ what: t.what, name: t.name, from: t.from ?? null })), special: special.filter(t => items.has(t.num) && items.get(t.num).cost !== t.from).map(t => ({ ...t, to: items.get(t.num).st === 'ok' ? items.get(t.num).cost : null })), seen, apply: () => sets.forEach(f => f()) };
}

// everything sold that has no cost yet, for Data Check: [{ text, kind }]. last = the last cost file ({ seen: { "<number>": ok|zero|many|none } })
function without(pf, burners, last) {
  const why = n => { if (!n) return 'no part number'; const s = last && last.seen && last.seen[n]; return !last ? n : s === 'none' ? `${n}, not in the cost file` : s === 'zero' ? `${n}, $0 in the cost file` : s === 'many' ? `${n}, more than one cost in the cost file` : s === 'ok' ? n : `${n}, not looked up yet: import the cost file again`; };
  const out = [], by = new Map();
  for (const b of burners) { if (b.discontinued) continue; const e = pf.now[Catalog.keyOf(b)]; if (!e) continue; const bn = `${b.brand} ${b.name}`;
    for (const c of e.configs) if (c.price == null) { const n = num(c.name), s = (last && last.seen || {})[n]; out.push(`${bn}: ${c.name}${s && s !== 'ok' ? ` (${why(n).slice(n.length + 2)})` : ''}`); }
    for (const a of e.adders || []) { const key = a.id + '|' + num(a.part), g = by.get(key) || { a, all: 0, no: [] }; by.set(key, g); g.all++; if (a.price == null) g.no.push(bn); } }
  const parts = [...by.values()].filter(g => g.no.length).map(g => `${g.a.name} (${why(num(g.a.gt || g.a.part))})${g.no.length < g.all ? ` on ${g.no.join(', ')}` : ''}`);
  return { parts, configs: out };
}
module.exports = { read, without, header };
