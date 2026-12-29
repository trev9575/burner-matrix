// What a customer pays, on top of the trade price (Pricing → Margins & Tiers, Customer Pricing, Price Tester, Price Sheets):
//   quantity breaks: { at: [10, 25], all: [3, 5] (null = the same as the quantity before it), by: { "<brand>|<name>": [null, 8] } }  (% off; null = the same as every burner)
//   customer special pricing: [{ id, co, k: "<brand>|<name>" or '' = every burner, cfg: configuration id or '' = any, type: 'price' | 'pct', value, until, note, by, at }]
// The math itself (Schema.quoteMath, qtyBreak, pickSpecial) is shared with the pages.
'use strict';
const crypto = require('crypto');
const Schema = require('../html/schema.js');
const Pricing = require('./pricing.js');
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const numIn = v => { const t = String(v ?? '').replace(/[$,%\s]/g, ''); return t === '' ? null : Number(t); }, r2 = n => Math.round(n * 100) / 100;

// quantity breaks as sent by the page -> { qty } or { error }. A quantity with no % anywhere is kept (it does nothing yet)
function cleanBreaks(q, keys) {
  const cols = [], seen = new Set(), at0 = Array.isArray(q && q.at) ? q.at.slice(0, 8) : [], cell = (l, i) => numIn((Array.isArray(l) ? l : [])[i]);
  for (let i = 0; i < at0.length; i++) { const n = numIn(at0[i]), any = cell(q.all, i) || Object.values(q.by || {}).some(l => cell(l, i));
    if (n === null) { if (any) return { error: 'Every quantity break needs its quantity' }; continue; }
    if (!Number.isInteger(n) || n < 2 || n > 100000) return { error: 'Quantities must be whole numbers from 2 up' }; if (seen.has(n)) return { error: `Quantity ${n} is listed twice` }; seen.add(n); cols.push([n, i]); }
  cols.sort((a, b) => a[0] - b[0]); const bad = v => v !== null && !(v >= 0 && v <= 90), err = { error: 'Quantity discounts must be 0 to 90 %' };
  const all = cols.map(([, i]) => cell(q.all, i)); if (all.some(bad)) return err; const by = {};
  for (const [k, l] of Object.entries(q && q.by && typeof q.by === 'object' ? q.by : {})) { if (!keys.has(k)) continue; const v = cols.map(([, i]) => cell(l, i)); if (v.some(bad)) return err; if (v.some(x => x !== null)) by[k] = v.map(x => x === null ? null : r2(x)); }
  return { qty: { at: cols.map(c => c[0]), all: all.map(x => x === null ? null : r2(x)), by } };
}
// special prices as sent by the page. ctx: { burners, prices (now), next, known(company) -> its saved spelling or '' , key(company), who }
function cleanSpecials(rows, old, ctx) {
  const out = [], seen = new Set(), was = new Map(old.map(x => [x.id, x]));
  for (const x of (Array.isArray(rows) ? rows : []).slice(0, 2000)) { if (!x || typeof x !== 'object') continue;
    const co0 = txt(x.co, 120), raw = txt(x.value, 20), note = txt(x.note, 200), k = txt(x.k, 160).toLowerCase(), o = was.get(x.id); if (!co0 && !raw && !note && !k) continue;
    if (!co0) return { error: 'Every special price needs a customer' }; const co = ctx.known(co0) || (o && ctx.key(o.co) === ctx.key(co0) ? o.co : ''); if (!co) return { error: `${co0} isn’t in the customer list. Check the spelling, or add it on the Customers page first.` };
    const b = k ? ctx.burners.find(y => Schema.keyOf(y) === k) : null; if (k && !b && !(o && o.k === k)) return { error: `${co}: pick the burner` };
    const e = k && ctx.prices[k], en = k && ctx.next && ctx.next[k], cfg = txt(x.cfg, 40); if (cfg && ![e, en].some(y => y && y.configs.some(c => c.id === cfg)) && !(o && o.cfg === cfg)) return { error: `${co}: that configuration isn’t there any more. Pick another.` };
    const type = x.type === 'pct' ? 'pct' : 'price', value = numIn(raw), nm = `${co}${b ? ', ' + b.name : ''}`; if (value === null || !isFinite(value)) return { error: `${nm}: type the special price` };
    if (type === 'price' && !k) return { error: `${co}: a fixed price needs a burner. For every burner, use % off.` };
    if (type === 'price' ? !(value > 0 && value <= 1e7) : !(value > 0 && value <= 90)) return { error: `${nm}: ${type === 'price' ? 'the price must be more than $0' : 'the discount must be more than 0 and up to 90 %'}` };
    const until = txt(x.until, 10); if (until && (!/^\d{4}-\d{2}-\d{2}$/.test(until) || isNaN(Date.parse(until)))) return { error: `${nm}: the end date isn’t a date` };
    const sig = [ctx.key(co), k, cfg].join('|'); if (seen.has(sig)) return { error: `${nm} is listed twice` }; seen.add(sig);
    const it = { id: o ? o.id : crypto.randomBytes(5).toString('hex'), co, k, cfg: k ? cfg : '', type, value: r2(value), until, note }, same = o && ['co', 'k', 'cfg', 'type', 'value', 'until', 'note'].every(f => o[f] === it[f]);
    out.push({ ...it, by: same ? o.by : ctx.who, at: same ? o.at : new Date().toISOString() }); }
  return { list: out };
}
// the lowest margin (%) a special leaves on the configurations it covers, and the one it's on; null = nothing with a cost to compare
function specialMargin(x, prices) {
  let low = null; for (const [k, e] of Object.entries(prices)) { if (x.k && x.k !== k) continue;
    for (const c of e.configs) { if (c.price == null || (x.cfg && c.id !== x.cfg)) continue; const t = x.type === 'price' ? x.value : (v => v == null ? null : v * (1 - x.value / 100))(Schema.trade(c.price, e.margin)); if (!t) continue; const m = (t - c.price) / t * 100; if (!low || m < low.pct) low = { pct: m, k, name: c.name }; } }
  return low;
}
// ---------- price sheets ----------
// every configuration a burner is sold in, as an RFQ would find it. o: { burners, prices, tier: { name, pct } | null, specials (this customer's, still good), breaks, qty, opts, brand, fuel, kindOf(adder), stdOf(burner) }
function sheet(o) {
  const all = o.burners.filter(b => !b.discontinued && (!o.brand || b.brand === o.brand) && (!o.fuel || b.fuel === o.fuel)).sort((a, b) => a.brand.localeCompare(b.brand) || (a.fuel === 'gas') - (b.fuel === 'gas') || a.name.localeCompare(b.name, 'en', { numeric: true }));
  const at = o.qty ? o.breaks.at.filter((_, i) => o.breaks.all[i] != null || all.some(b => ((o.breaks.by[Schema.keyOf(b)] || [])[i]))) : [], out = [], left = [];
  for (const b of all) { const k = Schema.keyOf(b), e = o.prices[k], rows = new Map(); if (!e || typeof e.margin !== 'number') { left.push(`${b.brand} ${b.name}`); continue; }
    const steps = [1, ...at], tierPct = o.tier ? o.tier.pct : 0;
    for (const mode of Schema.cfgModes(b).length ? Schema.cfgModes(b) : ['']) for (const p of (b.power || []).length ? b.power : ['']) for (const hz of (Array.isArray(b.hz50) ? b.hz50.includes(p) : b.hz50 && Schema.HZ50.includes(p)) ? ['60', '50'] : ['']) {
      const m = Pricing.match(e.configs, { power: p === 'no power' ? '' : p, hz, mode }, b, e.pn).match; if (!m || m.price == null) continue;
      const volt = p + (hz === '50' ? ' 50 Hz' : ''), id = m.id + '|' + m.name + '|' + (m.mode || ''), had = rows.get(id); if (had) { if (!had.volts.includes(volt)) had.volts.push(volt); continue; }
      const sp = Schema.pickSpecial(o.specials, k, m.id), t = Schema.trade(m.price, e.margin);
      rows.set(id, { name: m.name, volts: [volt], mode: m.mode ? Pricing.LABELS.mode(m.mode) : '', special: !!sp, prices: steps.map(n => sp && sp.type === 'price' ? sp.value : Schema.quoteMath({ items: [{ price: t }], pct: sp ? sp.value : tierPct, qpct: sp ? 0 : (Schema.qtyBreak(o.breaks, k, n) || {}).pct || 0 }).total) }); }
    if (!rows.size) { left.push(`${b.brand} ${b.name}`); continue; }
    const opts = []; if (o.opts) { const std = o.stdOf(b), pump = e.adders.find(a => std.pump && o.kindOf(a) === 'pump' && a.name === std.pump), sp = Schema.pickSpecial(o.specials, k, ''), sell = c => Schema.trade(c, e.margin);
      for (const a of e.adders) { if (a.price == null) continue; const kind = o.kindOf(a); let name = a.name, v = sell(a.price); if (a === pump) continue; if (kind === 'pump' && pump) { if (pump.price == null) continue; v = r2(v - sell(pump.price)); }
        if (kind === 'valve' && std.valve === 'with') { name = a.name.replace(/^with /i, 'Without '); v = -v; } if (a.gt) name = 'Gas train ' + a.name + (a.gt === b.gasTrainStd ? ' (std)' : '');
        const pct = sp && sp.type === 'pct' ? sp.value : tierPct; opts.push({ part: a.part || '', name, cat: a.cat || '', prices: steps.map(n => Schema.quoteMath({ items: [{ price: v }], pct, qpct: sp ? 0 : (Schema.qtyBreak(o.breaks, k, n) || {}).pct || 0 }).total) }); } }
    out.push({ brand: b.brand, burner: b.name, fuel: b.fuel, rows: [...rows.values()], opts }); }
  return { at, burners: out, left };
}
module.exports = { cleanBreaks, cleanSpecials, specialMargin, sheet };
