// The cost adder catalog (Pricing → Cost Adders): categories, and the parts in them. A part is kept once: part number, description,
// standard price, the burners it's used on and its rule. A burner stores only what's different there ("own": its price, part number,
// note or rule). Everything a page or a quote needs is worked out from those when prices are read (materialize).
//
// pricing.json v3: { v: 3, cats: [{ id, name, kind, ask?, none? }], defs: { "<brand>|<name>": { "<cat id>": "<item id>" | 'none' } },
//   items: [{ id, cat, part, name, price, note, used, not?, also?, key?, rule?, def? }],
//   now: { "<brand>|<name>": { configs, own: { "<item id>": { price?, part?, note?, name?, rule? } }, margin?, pn?, at? } },
//   (every "price" in this file is what it COSTS us; margin = % of the price that is profit, per burner. Trade price = Schema.trade(cost, margin).)
//   next: { effective, note, by, at, ip: { "<item id>": price }, prices: { same as now } } | null }
// kind: 'ctln' = the RFQ's Control choices, 'pump' = its Pump Type choices, 'gt' = gas trains (from the Gas Trains tab), '' = anything else.
// ask: a category of the admin's own that's a dropdown on the RFQ (box id q-x + its id). def on an item = picked by default on new RFQs (the first
// one the burner offers); none on a category = its "No control" / "None" is the default; defs = a burner's own default.
// key: a built-in option ('xv:with', 'tube:long', 'mode:modulating'...) or a gas train ('gt:HGT13'); it can't be deleted.
// used: 'all' | 'oil' | 'gas' | [burner keys]; not / also = burners taken off / added on top of all / oil / gas.
// rule: missing = the usual one (control, pumps and options go on when picked; others by hand), null = by hand.
'use strict';
const crypto = require('crypto');
const Schema = require('../html/schema.js');
const Pricing = require('./pricing.js');

const h = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10), rid = () => crypto.randomBytes(5).toString('hex');
const low = s => String(s == null ? '' : s).trim().toLowerCase(), clone = o => JSON.parse(JSON.stringify(o));
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const keyOf = b => (b.brand + '|' + b.name).toLowerCase();
const BUILT = [['c-ctln', 'Control', 'ctln'], ['c-pump', 'Pump Type', 'pump'], ['c-xv', 'External Valve', ''], ['c-gv', 'Gas Valve', ''], ['c-tube', 'Air Tube', ''], ['c-mode', 'Firing Mode', ''], ['c-gt', 'Gas Trains', 'gt']];
const catFor = key => ({ ctl: 'c-ctln', xv: 'c-xv', gv: 'c-gv', tube: 'c-tube', mode: 'c-mode', gt: 'c-gt' })[key.split(':')[0]];
const askOf = c => c.kind === 'ctln' || c.kind === 'pump' ? c.kind : c.ask && !c.kind ? 'pick' : ''; // is it a choice on the RFQ
const kindOf = (pf, it) => { if (it.key) return ''; const c = pf.cats.find(x => x.id === it.cat); return c ? askOf(c) || c.kind : ''; };
const boxId = c => c.kind === 'ctln' ? 'q-ctlw' : c.kind === 'pump' ? 'q-pump' : 'q-x' + c.id;
// a dollar amount as typed: number, null when blank, NaN when it isn't one
const money = v => { const t = String(v ?? '').replace(/[$,\s]/g, '').replace(/^[−–]/, '-').replace(/^\((.*)\)$/, '-$1'); if (!t) return null; const n = Number(t); return isFinite(n) && Math.abs(n) <= 1e8 ? Math.round(n * 100) / 100 : NaN; };
const priceIn = (pf, which, it) => which === 'next' && pf.next && it.id in pf.next.ip ? pf.next.ip[it.id] : it.price;
const setPrice = (pf, which, it, p) => { if (which === 'next' && pf.next) pf.next.ip[it.id] = p; else it.price = p; };

// ---------- which burners a part is on ----------
const hides = (b, box) => ((b.rfqForm && b.rfqForm.hide) || []).includes(box);
const ownList = (b, box) => { const x = b.rfqForm && b.rfqForm.boxes && b.rfqForm.boxes[box]; return x && x.options ? x.options : null; }; // the burner's RFQ form has its own choices for this box
// the control or pump names a burner's RFQ offers
function picks(pf, b, kind) {
  if (kind === 'pump' ? b.fuel !== 'oil' || hides(b, 'q-pump') : hides(b, 'q-ctlw')) return [];
  const own = ownList(b, kind === 'pump' ? 'q-pump' : 'q-ctlw');
  if (own) return own.filter(o => o !== 'Other (see notes)' && (kind === 'pump' || (Pricing.ctlClass(o, o) === 'with' && !/^with control$/i.test(o))));
  return pf.items.filter(it => kindOf(pf, it) === kind && Schema.usedOn(it, b)).map(it => it.name);
}
const defRule = (pf, it) => { const k = kindOf(pf, it), one = (f, v) => ({ when: 'all', conds: [{ f, op: 'is', v }] });
  if (k === 'ctln' || k === 'pump') return one(k, it.name); if (k === 'pick') return one('q-x' + it.cat, it.name); if (!it.key || it.key.startsWith('gt:')) return null;
  const i = it.key.indexOf(':'), f = it.key.slice(0, i); return one(f === 'gv' ? 'xv' : f, it.key.slice(i + 1)); };
const itemRule = (pf, it) => 'rule' in it ? it.rule : defRule(pf, it);

// the RFQ's choices from the catalog, for the RFQ page: categories with their parts, who uses them and the defaults
const forRFQ = pf => ({ cats: pf.cats.filter(askOf).map(c => ({ id: c.id, box: boxId(c), kind: askOf(c), name: c.name, ...(c.multi ? { multi: true, ...(c.addon ? { addon: true } : {}) } : {}), ...(c.none ? { none: true } : {}), items: pf.items.filter(it => it.cat === c.id && !it.key).map(it => ({ id: it.id, name: it.name, used: it.used, ...(it.not ? { not: it.not } : {}), ...(it.also ? { also: it.also } : {}), ...(it.def ? { def: true } : {}), ...(it.volt ? { volt: it.volt } : {}) })) })), defs: pf.defs });
// two categories every price list starts with: put in once, after that they're the admin's own to change or delete (pf.seed remembers)
const SEED = [[{ id: 'cheadshield', name: 'Head Shield', kind: '', ask: true, multi: true }, [['Ceramic', 'all']]],
  [{ id: 'caddons', name: 'Add-Ons', kind: '', ask: true, multi: true, addon: true }, [['Chamber Blanket', 'all'], ['AquaSmart', 'all'], ['Nozzles', 'oil']]]];
function seed(pf) { if (pf.seed) return; pf.seed = 1;
  for (const [c, items] of SEED) { if (pf.cats.some(x => x.id === c.id || low(x.name).replace(/[^a-z]/g, '') === low(c.name).replace(/[^a-z]/g, ''))) continue; pf.cats.push({ ...c });
    for (const [name, used] of items) { const id = h('seed:' + c.id + ':' + name); pf.items.push({ id, cat: c.id, part: '', name, price: null, note: '', used }); if (pf.next) pf.next.ip[id] = null; } } }
// makes sure every built-in option and gas train has a part, in both price lists
function ensure(pf, burners, trains) {
  for (const [id, name, kind] of BUILT) if (!pf.cats.some(c => c.id === id) && (kind || pf.items.some(it => it.cat === id))) { let n = name; for (let i = 2; pf.cats.some(c => low(c.name) === low(n)); i++) n = `${name} ${i}`; pf.cats.push({ id, name: n, kind }); }
  const have = new Set(pf.items.map(it => it.key).filter(Boolean)), addCat = id => { if (pf.cats.some(c => c.id === id)) return; const [, name, kind] = BUILT.find(c => c[0] === id); let n = name; for (let i = 2; pf.cats.some(c => low(c.name) === low(n)); i++) n = `${name} ${i}`; pf.cats.push({ id, name: n, kind }); };
  const put = (key, name) => { if (have.has(key)) return; have.add(key); addCat(catFor(key)); pf.items.push({ id: h('key:' + key), cat: catFor(key), part: '', name, price: null, note: '', used: 'all', key }); };
  for (const b of burners) for (const d of Schema.optAdders(b)) put(d.key, d.name);
  for (const t of trains) put('gt:' + t.code, t.code);
  const cats = new Set(pf.cats.map(c => c.id)); for (const it of pf.items) if (it.cat && !cats.has(it.cat)) it.cat = '';
  const gt = pf.items.filter(it => it.key && it.key.startsWith('gt:')).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })); let i = 0;
  pf.items = pf.items.map(it => it.key && it.key.startsWith('gt:') ? gt[i++] : it); // trains stay in A–Z order
  return pf;
}
// UL class used to be a built-in cost adder and something a rule could look at. It doesn't change the price, so both are taken out of older files
const noUL = r => { if (!r || !Array.isArray(r.conds) || !r.conds.some(c => c.f === 'ul')) return true; r.conds = r.conds.filter(c => c.f !== 'ul'); return r.conds.length > 0; };
function dropUL(pf) {
  const gone = new Set(pf.items.filter(it => it.key && it.key.startsWith('ul:')).map(it => it.id)); if (gone.size) pf.items = pf.items.filter(it => !gone.has(it.id));
  if (!pf.items.some(it => it.cat === 'c-ul')) pf.cats = pf.cats.filter(c => c.id !== 'c-ul'); for (const it of pf.items) if (!noUL(it.rule)) delete it.rule;
  for (const all of [pf.now, pf.next && pf.next.prices]) for (const e of Object.values(all || {})) for (const [id, o] of Object.entries(e.own || {})) { if (gone.has(id)) { delete e.own[id]; continue; } if (o && !noUL(o.rule)) { delete o.rule; if (!Object.keys(o).length) delete e.own[id]; } }
  if (pf.next) for (const id of gone) delete pf.next.ip[id];
}
// each burner's cost adders, from the catalog and what's different on that burner
function materialize(pf, burners, trains) {
  dropUL(pf); seed(pf); ensure(pf, burners, trains); for (const it of pf.items) Pricing.splitVoltRule(it.rule);
  const order = new Map(pf.cats.map((c, i) => [c.id, i])), cname = new Map(pf.cats.map(c => [c.id, c.name])), sorted = pf.items.map((it, i) => [it, i]).sort((a, b) => (order.get(a[0].cat) ?? 1e6) - (order.get(b[0].cat) ?? 1e6) || a[1] - b[1]).map(x => x[0]);
  const live = new Set(trains.map(t => t.code)), count = new Map();
  for (const which of ['now', 'next']) { const all = which === 'next' ? pf.next && pf.next.prices : pf.now; if (!all) continue;
    for (const b of burners) { const k = keyOf(b), e = all[k] || { configs: [], own: {} }, out = [], opts = new Set(Schema.optAdders(b, picks(pf, b, 'ctln').length > 0).map(d => d.key));
      Pricing.splitVolts(b, e, s => h('volt:' + s)); for (const o of Object.values(e.own || {})) if (o) Pricing.splitVoltRule(o.rule);
      Pricing.splitModes(b, e, m => { const it = pf.items.find(x => x.key === 'mode:' + m); if (!it) return null; if ((it.not || []).includes(k)) return 0; return (e.own[it.id] || {}).price ?? priceIn(pf, which, it) ?? null; }, s => h('mode:' + s));
      const names = { ctln: picks(pf, b, 'ctln'), pump: picks(pf, b, 'pump') }, got = { ctln: new Set(), pump: new Set() };
      const make = (it, extra) => { const o = e.own[it.id] || {}, lp = extra ? null : priceIn(pf, which, it), gt = it.key && it.key.startsWith('gt:') ? it.key.slice(3) : '', base = extra ? extra.rule : itemRule(pf, it), rule = 'rule' in o ? o.rule : base;
        const usual = extra ? extra.rule : defRule(pf, it);
        return { id: it.id, ...(o.part || it.part ? { part: o.part || it.part } : {}), name: o.name || it.name, price: o.price ?? lp ?? null, lp, note: o.note || it.note || '', ...(it.cat ? { cat: cname.get(it.cat) } : {}), ...(gt ? { gt } : {}), ...(usual ? { opt: true } : {}), ...(rule ? { rule: clone(rule) } : {}), ...(usual && JSON.stringify(rule) === JSON.stringify(usual) ? { usual: true } : {}), ...('rule' in o ? { ownRule: true } : {}), ...(extra ? { only: true } : {}), own: clone(o) }; };
      for (const it of sorted) { const kind = kindOf(pf, it);
        if (kind === 'ctln' || kind === 'pump') { const n = names[kind].find(x => low(x) === low(it.name)); if (!n) continue; got[kind].add(low(n)); if ((it.not || []).includes(k)) continue; }
        else if (it.key ? it.key.startsWith('gt:') ? b.fuel !== 'gas' || !(b.gasTrains || []).includes(it.key.slice(3)) || !live.has(it.key.slice(3)) : !opts.has(it.key) || (it.not || []).includes(k) : !Schema.usedOn(it, b)) continue;
        out.push(make(it)); if (which === 'now') count.set(it.id, (count.get(it.id) || 0) + 1); }
      for (const kind of ['ctln', 'pump']) for (const n of names[kind]) if (!got[kind].has(low(n))) { // a choice only this burner's RFQ form has
        const cat = 'c-' + kind; out.push(make({ id: h('only:' + k + ':' + kind + ':' + n), cat, name: n, part: '', note: '' }, { rule: { when: 'all', conds: [{ f: kind, op: 'is', v: n }] } })); }
      const at = a => { const i = pf.cats.findIndex(c => c.name === a.cat); return i < 0 ? 1e6 : i; }; out.sort((x, y) => at(x) - at(y)); // a choice only this burner has sits with its category
      e.adders = out; if (e.configs.length || out.length) all[k] = e; } }
  pf.count = count; pf.live = live;
  return pf;
}
// what goes in the file
const strip = pf => { const ids = new Set(pf.items.map(i => i.id)); for (const [k, m] of Object.entries(pf.defs)) { for (const [c, v] of Object.entries(m)) if (typeof v !== 'string' || (c !== 'xv' && (!pf.cats.some(x => x.id === c) || (v !== 'none' && v[0] !== '=' && !ids.has(v))))) delete m[c]; if (!Object.keys(m).length) delete pf.defs[k]; }
  const ent = m => Object.fromEntries(Object.entries(m).filter(([, e]) => e.configs.length || Object.keys(e.own).length || e.pn || typeof e.margin === 'number').map(([k, e]) => [k, { configs: e.configs, own: e.own, ...(typeof e.margin === 'number' ? { margin: e.margin } : {}), ...(e.pn ? { pn: e.pn } : {}), ...(e.at ? { at: e.at } : {}) }]));
  return { v: 3, ...(pf.seed ? { seed: pf.seed } : {}), cats: pf.cats, defs: pf.defs, items: pf.items, now: ent(pf.now), next: pf.next ? { effective: pf.next.effective, note: pf.next.note, by: pf.next.by, at: pf.next.at, ip: pf.next.ip, prices: ent(pf.next.prices) } : null }; };
// what the Cost Adders page edits
const view = (pf, which) => ({ cats: pf.cats.map(c => ({ ...c })), items: pf.items.filter(it => !it.key || (it.key.startsWith('gt:') ? pf.live.has(it.key.slice(3)) : pf.count.get(it.id) || (it.not || []).length)).map(it => ({ id: it.id, cat: it.cat, part: it.part || '', name: it.name, price: priceIn(pf, which, it) ?? null, note: it.note || '', used: it.used, ...(it.not && it.not.length ? { not: it.not } : {}), ...(it.also && it.also.length ? { also: it.also } : {}), ...(it.key ? { key: it.key } : {}), ...(it.def ? { def: true } : {}), ...(it.volt ? { volt: it.volt } : {}), rule: itemRule(pf, it), n: pf.count.get(it.id) || 0 })) });
const rev = v => h(JSON.stringify(v));

// ---------- reading the file ----------
const obj = o => o && typeof o === 'object' && !Array.isArray(o) ? o : {}, arr = a => Array.isArray(a) ? a : [];
const okMargin = v => typeof v === 'number' && v >= 0 && v <= 95;
// a margin as typed: number, null when blank, NaN when it isn't 0 to 95
const margin = v => { const t = String(v ?? '').replace(/[%\s]/g, ''); if (!t) return null; const n = Math.round(Number(t) * 100) / 100; return okMargin(n) ? n : NaN; };
const entries = m => Object.fromEntries(Object.entries(obj(m)).filter(([, e]) => e && typeof e === 'object').map(([k, e]) => [k, { configs: arr(e.configs).filter(c => c && typeof c === 'object'), own: Object.fromEntries(Object.entries(obj(e.own)).filter(([, x]) => x && typeof x === 'object')), ...(okMargin(e.margin) ? { margin: e.margin } : {}), ...(e.pn && typeof e.pn === 'object' ? { pn: e.pn } : {}), ...(typeof e.at === 'string' ? { at: e.at } : {}) }]));
const S = v => typeof v === 'string' ? v : v == null || typeof v === 'object' ? '' : String(v), rok = r => r === null || (r && typeof r === 'object' && Array.isArray(r.conds) && r.conds.every(c => c && typeof c === 'object' && typeof c.f === 'string'));
const voltOK = v => Schema.PART_VOLTS.includes(v) || v === Schema.NOVOLT; // the voltage a control or a pump's solenoid works at
const item = it => { const o = { ...it, id: S(it.id), name: S(it.name), cat: S(it.cat), part: S(it.part), note: S(it.note), price: typeof it.price === 'number' && isFinite(it.price) ? it.price : null, used: ['all', 'oil', 'gas'].includes(it.used) ? it.used : Array.isArray(it.used) ? it.used.filter(x => typeof x === 'string') : 'all' };
  for (const f of ['not', 'also']) if (f in o && !(Array.isArray(o[f]) && o[f].length)) delete o[f]; if (typeof o.key !== 'string' || !o.key) delete o.key; if (o.def !== true) delete o.def; if (!voltOK(o.volt)) delete o.volt; if ('rule' in o && !rok(o.rule)) delete o.rule; return o; };
const load = (o, ctx) => { if (!o || o.v !== 3) return upgrade(o, ctx);
  return { v: 3, ...(o.seed ? { seed: 1 } : {}), cats: arr(o.cats).filter(c => c && typeof c.id === 'string' && c.id && typeof c.name === 'string' && c.name), defs: Object.fromEntries(Object.entries(obj(o.defs)).filter(([, m]) => m && typeof m === 'object' && !Array.isArray(m))), items: arr(o.items).filter(it => it && it.id && it.name).map(item).filter(it => it.id && it.name), now: entries(o.now), next: o.next && /^\d{4}-\d{2}-\d{2}$/.test(String(o.next.effective || '')) ? { effective: o.next.effective, note: String(o.next.note || '').slice(0, 300), by: o.next.by || '', at: o.next.at || '', ip: obj(o.next.ip), prices: entries(o.next.prices) } : null }; };

// ---------- from the older files (each burner had its own list of adders) ----------
// Nothing is lost: an adder that was shared by several burners becomes one part; one with a different price, part number, note or rule
// on some burner keeps it as that burner's own. ctx: { burners, trains, pumps, controls, cats, gtmem }
function upgrade(o0, ctx) {
  const o = obj(o0), v2 = o.v === 2, lists = { now: obj(v2 ? o.now : o), next: v2 && o.next && /^\d{4}-\d{2}-\d{2}$/.test(String(o.next.effective || '')) ? obj(o.next.prices) : null }, std = { now: obj(v2 && o.std), next: obj(v2 && o.next && o.next.std) };
  const E = {}; for (const w of ['now', 'next']) if (lists[w]) { E[w] = Object.fromEntries(Object.entries(lists[w]).map(([k, v]) => [k, { ...Pricing.entry(clone(v ?? null)) }])); for (const e of Object.values(E[w])) { e.configs = e.configs.filter(c => c && typeof c === 'object'); e.adders = e.adders.filter(a => a && typeof a === 'object' && S(a.name).trim()).map(a => { const x = { ...a, name: S(a.name), part: S(a.part), note: S(a.note), cat: S(a.cat) }; if (typeof x.gt !== 'string' || !x.gt) delete x.gt; if (!rok(x.rule === undefined ? null : x.rule)) delete x.rule; return x; }); }
    for (const b of ctx.burners) { const e = E[w][keyOf(b)]; if (e) try { Pricing.collapse(b, e); } catch (x) { console.error('Old prices of ' + keyOf(b) + ':', x.message); } } }
  const byB = new Map(ctx.burners.map(b => [keyOf(b), b])), rows = []; // every adder on every burner, in both lists
  for (const w of ['now', 'next']) for (const [k, e] of Object.entries(E[w] || {})) for (const a of e.adders) if (a && a.name && !String(a.opt || '').startsWith('ul:')) rows.push({ w, k, a, b: byB.get(k) });
  for (const { a } of rows) for (const c of (a.rule && a.rule.conds) || []) if (c.f === 'pump') { const f = v => Pricing.OLDPUMPS[low(v)] || v; c.v = Array.isArray(c.v) ? c.v.map(f) : f(c.v); } // the first pump names
  const most = l => { const m = new Map(); for (const x of l) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0]; };
  // categories: their order and names as the admin had them
  const okey = r => r.a.gt ? 'gt:' + r.a.gt : typeof r.a.opt === 'string' ? r.a.opt === 'xv:with' && r.b && Schema.gasValve(r.b) ? 'gv:with' : r.a.opt : '';
  const cidOf = key => key.startsWith('ctln:') ? 'c-ctln' : key.startsWith('pump:') ? 'c-pump' : catFor(key), cats = [];
  for (const [id, name, kind] of BUILT) { const n = most(rows.filter(r => r.a.cat && okey(r) && cidOf(okey(r)) === id).map(r => txt(r.a.cat, 40))) || name; cats.push({ id, name: cats.some(c => low(c.name) === low(n)) ? name : n, kind }); }
  const cat = name => { const n = txt(name, 40); if (!n) return ''; let c = cats.find(x => low(x.name) === low(n)); if (!c) cats.push(c = { id: 'c' + h('cat:' + low(n)), name: n, kind: '' }); return c.id; };
  arr(ctx.cats).forEach(cat); const seq = new Map(arr(ctx.cats).map((n, i) => [low(n), i])); rows.forEach(r => cat(r.a.cat));
  const pos = new Map(cats.map((c, i) => [c.id, i])); cats.sort((a, b) => (seq.get(low(a.name)) ?? 1000 + pos.get(a.id)) - (seq.get(low(b.name)) ?? 1000 + pos.get(b.id)));
  const pf = { v: 3, cats, defs: {}, items: [], now: {}, next: null }, ip = {}, add = it => { pf.items.push(it); return it; };
  const stdP = (w, key) => { const s = std[w][key]; return s && typeof s.price === 'number' ? s.price : null; }, stdPart = key => (std.now[key] && std.now[key].part) || (std.next[key] && std.next[key].part) || '';
  for (const c of arr(ctx.controls)) { const key = 'ctln:' + c.name, it = add({ id: h('ctln:' + c.name), cat: 'c-ctln', part: stdPart(key), name: c.name, price: stdP('now', key), note: '', used: c.fuel || 'all' }); ip[it.id] = stdP('next', key); }
  for (const n of arr(ctx.pumps)) { const key = 'pump:' + n, it = add({ id: h('pump:' + n), cat: 'c-pump', part: stdPart(key), name: n, price: stdP('now', key), note: '', used: 'oil' }); ip[it.id] = stdP('next', key); }
  ensure(pf, ctx.burners, ctx.trains);
  const byKey = key => key.startsWith('ctln:') || key.startsWith('pump:') ? pf.items.find(it => !it.key && it.cat === cidOf(key) && low(it.name) === low(key.slice(5))) : pf.items.find(it => it.key === key);
  const price = v => v === '' || v == null || !isFinite(Number(v)) ? null : Number(v), own = { now: {}, next: {} };
  const setOwn = (r, it, x) => { const m = own[r.w][r.k] || (own[r.w][r.k] = {}); m[it.id] = { ...(m[it.id] || {}), ...x }; };
  const ruleOf = a => a.rule && Array.isArray(a.rule.conds) && a.rule.conds.length ? a.rule : null, J = JSON.stringify;
  // what a burner's adder says that its part doesn't
  const differ = (r, it, lp) => { const x = {}, a = r.a, p = price(a.price); if (p !== null && p !== lp) x.price = p; if (a.part && a.part !== it.part) x.part = txt(a.part, 40); if (a.note && a.note !== it.note) x.note = txt(a.note, 300); if (txt(a.name, 80) && !a.gt && low(a.name) !== low(it.name)) x.name = txt(a.name, 80); if (J(ruleOf(a)) !== J(itemRule(pf, it))) x.rule = ruleOf(a); if (Object.keys(x).length) setOwn(r, it, x); };
  // gas trains: one price each
  for (const it of pf.items.filter(x => x.key && x.key.startsWith('gt:'))) { const code = it.key.slice(3), rs = rows.filter(r => r.a.gt === code), nw = rs.filter(r => r.w === 'now'), nx = rs.filter(r => r.w === 'next'), mem = obj(obj(ctx.gtmem)[code]), a = (nw[0] || nx[0] || {}).a || mem;
    it.price = nw.length ? price(nw[0].a.price) : price(mem.price); ip[it.id] = nx.length ? price(nx[0].a.price) : it.price; it.note = txt(a.note, 300); if (ruleOf(a)) it.rule = ruleOf(a); for (const r of rs) differ(r, it, r.w === 'next' ? ip[it.id] : it.price); }
  // the burner's own options, and hand-typed adders with the same name as one
  const rest = [];
  for (const r of rows) { if (r.a.gt) { if (!byKey('gt:' + r.a.gt)) rest.push(r); continue; } const key = okey(r); let it = key && byKey(key);
    if (!key && r.b) { const opts = new Set(Schema.optAdders(r.b, picks(pf, r.b, 'ctln').length > 0).map(d => d.key)), pk = [...picks(pf, r.b, 'ctln'), ...picks(pf, r.b, 'pump')].map(low); it = pf.items.find(x => low(x.name) === low(r.a.name) && (x.key ? opts.has(x.key) : pk.includes(low(x.name)))); }
    if (key && !it) { if (price(r.a.price) !== null || r.a.part || r.a.note) { const kind = key.slice(0, key.indexOf(':')); setOwn(r, { id: h('only:' + r.k + ':' + kind + ':' + key.slice(key.indexOf(':') + 1)) }, { ...(price(r.a.price) !== null ? { price: price(r.a.price) } : {}), ...(r.a.part ? { part: r.a.part } : {}), ...(r.a.note ? { note: r.a.note } : {}) }); } continue; }
    if (!it) { rest.push(r); continue; } r.it = it; }
  for (const it of pf.items) { const rs = rows.filter(r => r.it === it); if (!rs.length) continue; const pt = most(rs.map(r => r.a.part).filter(Boolean)); if (!it.part && pt) it.part = txt(pt, 40);
    for (const w of ['now', 'next']) { const ps = rs.filter(r => r.w === w).map(r => price(r.a.price)); if ((w === 'now' ? it.price : ip[it.id]) == null && ps.length > 1 && ps[0] !== null && ps.every(p => p === ps[0])) { if (w === 'now') it.price = ps[0]; else ip[it.id] = ps[0]; } } // the same price on every burner is the standard price
    for (const r of rs) differ(r, it, r.w === 'next' ? ip[it.id] ?? null : it.price); }
  // everything else: adders with one id were one shared adder; the same name with the same rule is one part too
  const g = new Map(); for (const r of rest) { const key = low(r.a.gt || r.a.name) + '\n' + J(ruleOf(r.a)); if (!g.has(key)) g.set(key, []); g.get(key).push(r); }
  const used = new Set(pf.items.filter(it => it.key !== 'ctl:with').map(it => low(it.name)));
  for (const rs of g.values()) { const nw = rs.filter(r => r.w === 'now'), nx = rs.filter(r => r.w === 'next'), a = (nw[0] || nx[0]).a; let name = txt(a.gt || a.name, 80); for (let i = 2; used.has(low(name)); i++) name = `${txt(a.name, 74)} (${i})`; used.add(low(name));
    const it = add({ id: h('part:' + low(name)), cat: cat(most(rs.map(r => r.a.cat || ''))), part: txt(most(rs.map(r => r.a.part || '').filter(Boolean)), 40), name, price: nw.length ? price(most(nw.map(r => r.a.price ?? ''))) : null, note: txt(most(rs.map(r => r.a.note || '').filter(Boolean)), 300), used: [...new Set(rs.map(r => r.k))] });
    if (['c-ctln', 'c-pump', 'c-gt'].includes(it.cat)) { it.cat = ''; } // a hand-typed adder is not a choice on the RFQ
    if (ruleOf(a)) it.rule = ruleOf(a); ip[it.id] = nx.length ? price(most(nx.map(r => r.a.price ?? ''))) : it.price;
    for (const r of rs) differ({ ...r, a: { ...r.a, name: it.name } }, it, r.w === 'next' ? ip[it.id] : it.price); }
  // options taken off a burner
  for (const w of ['now', 'next']) for (const [k, e] of Object.entries(E[w] || {})) for (let key of arr(e.off)) { const b = byB.get(k); if (key === 'xv:with' && b && Schema.gasValve(b)) key = 'gv:with'; const it = byKey(key); if (it && !(it.not || []).includes(k)) it.not = [...(it.not || []), k]; }
  for (const w of ['now', 'next']) if (E[w]) { const out = {}; for (const [k, e] of Object.entries(E[w])) out[k] = { configs: e.configs, own: own[w][k] || {}, ...(e.pn ? { pn: e.pn } : {}), ...(e.at ? { at: e.at } : {}) };
    for (const [k, m] of Object.entries(own[w])) if (!out[k]) out[k] = { configs: [], own: m }; if (w === 'now') pf.now = out; else pf.next = { effective: o.next.effective, note: String(o.next.note || '').slice(0, 300), by: o.next.by || '', at: o.next.at || '', ip, prices: out }; }
  return pf;
}

// ---------- saving the Cost Adders page ----------
// cats: [{ id, name }] and items: [{ id, cat, part, name, price, note, used, not, also }] as edited, in order; a new one has an id starting "new".
// The parts, categories and who uses them are the same in both price lists; only prices differ. Returns { error } or { added, removed, changed }
function save(pf, which, cats0, items0, burners) {
  const keys = new Set(burners.map(keyOf)), cid = new Map(), cats = [], names = new Set();
  if (!Array.isArray(cats0) || !Array.isArray(items0) || cats0.length > 200 || items0.length > 3000) return { error: 'That’s too many: up to 200 categories and 3,000 parts' };
  for (const c0 of cats0) { const c = obj(c0), name = txt(c.name, 40), old = pf.cats.find(x => x.id === c.id); if (!name) return { error: 'Every category needs a name' };
    if (names.has(low(name))) return { error: `There are two categories called “${name}”` }; names.add(low(name)); const id = old ? old.id : 'c' + rid(); cid.set(String(c.id), id); const kind = old ? old.kind : '', built = BUILT.some(x => x[0] === id), ask = !kind && !built && c.ask === true; cats.push({ id, name, kind, ...(ask ? { ask: true, ...(c.multi === true ? { multi: true, ...(c.addon === true ? { addon: true } : {}) } : {}) } : {}), ...(c.none === true && (ask && c.multi !== true || kind === 'ctln') ? { none: true } : {}) }); }
  for (const c of pf.cats) if (c.kind && !cats.some(x => x.id === c.id)) return { error: `The ${c.name} category can’t be deleted: the app needs it` };
  const kind = id => { const c = cats.find(x => x.id === id); return c ? askOf(c) || c.kind : ''; }, items = [], seen = new Map(), prices = new Map(), ren = new Map(); let added = 0, changed = 0;
  for (const x0 of items0) { const x = obj(x0), old = pf.items.find(i => i.id === x.id), gt = !!(old && old.key && old.key.startsWith('gt:')), cat = gt ? old.cat : cid.get(String(x.cat)) || '', k = kind(cat);
    const part = gt ? '' : txt(x.part, 40), name = gt ? old.name : txt(x.name, k ? 60 : 80), price = money(x.price), note = txt(x.note, 300);
    if (!name) { if (!old && !part && price === null && !note) continue; return { error: `Every part needs a description${part ? ` (part number ${part})` : ''}` }; }
    if (Number.isNaN(price)) return { error: `${name}: the cost must be a dollar amount` };
    if (k === 'gt' && !gt) return { error: `${name}: gas trains are added in the Gas Trains tab` };
    if (k && old && old.key && !gt && old.key !== 'ctl:with') return { error: `${name} can’t be moved to ${cats.find(c => c.id === cat).name}` };
    if (k === 'ctln' && !(old && old.key) && /^(no control|none|with(out)? control)$/i.test(name)) return { error: `“${name}” can’t be used as a control: “No control” is always offered by itself` };
    if (k === 'pick' && /^none$/i.test(name)) return { error: `“${name}” can’t be used as a part here: “None” is always offered by itself` };
    if (k === 'pick' && cats.find(c => c.id === cat).multi && name.includes(';')) return { error: `${name}: take out the semicolon. It’s what separates the choices when several are picked` };
    const sig = k ? k + '|' + cat + '|' + low(name) : low(part) + '|' + low(name); if (seen.has(sig)) return { error: `“${name}”${part && !k ? ` (${part})` : ''} is listed twice` }; seen.set(sig, 1);
    const used = Array.isArray(x.used) ? [...new Set(x.used.map(low))].filter(u => keys.has(u)) : ['all', 'oil', 'gas'].includes(x.used) ? x.used : 'all', list = l => [...new Set(arr(l).map(low))].filter(u => keys.has(u)), not = list(x.not), also = list(x.also);
    const it = { id: old ? old.id : rid(), cat, part, name, price: old ? old.price : price, note, used: old && old.key ? old.used : k === 'pump' && used === 'all' ? 'oil' : used, ...(not.length ? { not } : {}), ...(also.length ? { also } : {}), ...(old && old.key ? { key: old.key } : {}), ...(x.def === true && k && k !== 'gt' && !(cats.find(c => c.id === cat) || {}).multi && !(old && old.key) ? { def: true } : {}), ...((k === 'pump' || k === 'ctln' && x.volt !== Schema.NOVOLT) && !(old && old.key) && voltOK(x.volt) ? { volt: x.volt } : {}), ...(old && 'rule' in old && !(k && k !== 'gt' && kindOf(pf, old) !== k) ? { rule: old.rule } : {}) }; // a part that becomes a choice on the RFQ goes on when it's picked
    prices.set(it.id, price); if (!old) added++; else { if (JSON.stringify(old) !== JSON.stringify(it) || priceIn(pf, which, old) !== price) changed++; const ok = kindOf(pf, old); if (ok && ok === k && old.name !== name) ren.set((ok === 'pick' ? 'q-x' + cat : ok) + ':' + old.name, name); }
    items.push(it); }
  const kept = new Set(items.map(i => i.id)); for (const it of pf.items) if (it.key && !kept.has(it.id)) { items.push(cats.some(c => c.id === it.cat) ? it : { ...it, cat: '' }); kept.add(it.id); } // built-in options and trains always stay
  const gone = pf.items.filter(i => !kept.has(i.id)).map(i => i.id);
  pf.cats = cats; pf.items = items; for (const it of items) if (prices.has(it.id)) { if (pf.next && !(it.id in pf.next.ip)) pf.next.ip[it.id] = prices.get(it.id); setPrice(pf, which, it, prices.get(it.id)); }
  const rules = [...items.map(i => i.rule)]; for (const all of [pf.now, pf.next && pf.next.prices]) for (const e of Object.values(all || {})) { for (const id of gone) delete e.own[id]; for (const o of Object.values(e.own)) rules.push(o.rule); }
  if (pf.next) for (const id of gone) delete pf.next.ip[id];
  if (ren.size) for (const r of rules) for (const c of (r && r.conds) || []) { const f = v => ren.get(c.f + ':' + v) ?? v; if (c.v != null) c.v = Array.isArray(c.v) ? c.v.map(f) : f(c.v); } // rules that look for a renamed control or pump
  return { added, removed: gone.length, changed };
}

// ---------- saving one burner's Cost Adder Rules ----------
// list: [{ id, price, part, note, rule, every }] = every part that should be on the burner. price / part / note blank = the standard one.
// every: the rule goes on the part itself (every burner that has it), otherwise only on this burner
function saveBurner(pf, which, b, list, defs) {
  const k = keyOf(b), all = which === 'next' ? pf.next.prices : pf.now, e = all[k] || (all[k] = { configs: [], own: {}, adders: [] }), cur = new Map((e.adders || []).map(a => [a.id, a])), want = new Set(); let n = 0;
  if (!Array.isArray(list) || list.length > 3000) return { error: 'Send the list of cost adders' };
  const todo = []; for (const a0 of list) { const a = obj(a0), it = pf.items.find(i => i.id === a.id), c = cur.get(a.id); if (!it && !c) return { error: 'One of those parts was deleted from Cost Adders. Reload the page.' }; const name = (c || it).name;
    const price = money(a.price); if (Number.isNaN(price)) return { error: `${name}: enter the amount as a number (use a minus sign for a deduct)` }; const ru = Pricing.cleanRule(a.rule, name); if (ru.error) return { error: ru.error }; want.add(a.id); todo.push({ a, it, c, price, rule: ru.rule }); }
  for (const { a, it, c, price, rule } of todo) {
    if (!c) { n++; if (Array.isArray(it.used)) it.used.push(k); else if ((it.not || []).includes(k)) { it.not = it.not.filter(x => x !== k); if (!it.not.length) delete it.not; } else it.also = [...new Set([...(it.also || []), k])]; }
    const o = { ...(e.own[a.id] || {}) }, lp = it ? priceIn(pf, which, it) ?? null : null, set = (f, v, std) => { if (v === null || v === '' || v === std) delete o[f]; else o[f] = v; };
    set('price', price, lp); if (!(it && it.key && it.key.startsWith('gt:'))) set('part', txt(a.part, 40), it ? it.part || '' : ''); set('note', txt(a.note, 300), it ? it.note || '' : '');
    const J = JSON.stringify, was = c ? c.rule || null : it ? itemRule(pf, it) : null, every = !!it && a.every !== false;
    if (J(rule) !== J(was) || (c && it && !!c.ownRule === every)) { if (every) { if (J(rule) !== J(itemRule(pf, it))) { if (J(rule) === J(defRule(pf, it))) delete it.rule; else it.rule = rule; } delete o.rule; } else if (it && J(rule) === J(itemRule(pf, it))) delete o.rule; else o.rule = rule; }
    if (J(o) !== J(e.own[a.id] || {})) { n++; if (Object.keys(o).length) e.own[a.id] = o; else delete e.own[a.id]; } }
  for (const id of cur.keys()) { if (want.has(id)) continue; const it = pf.items.find(i => i.id === id); if (!it || (it.key && it.key.startsWith('gt:'))) continue; n++; delete e.own[id];
    const kd = kindOf(pf, it), listed = kd && ownList(b, kd === 'pump' ? 'q-pump' : 'q-ctlw'); // named in this burner's own RFQ choices
    if (Array.isArray(it.used) && !listed) it.used = it.used.filter(x => x !== k); else if ((it.also || []).includes(k)) { it.also = it.also.filter(x => x !== k); if (!it.also.length) delete it.also; } else it.not = [...new Set([...(it.not || []), k])]; }
  if (defs && typeof defs === 'object') { const m = {}; for (const [c, v] of Object.entries(defs)) if (c === 'xv' ? typeof v === 'string' && v.length <= 130 : pf.cats.some(x => x.id === c && askOf(x)) && (v === 'none' || (typeof v === 'string' && v[0] === '=' && v.length <= 130) || pf.items.some(i => i.id === v && i.cat === c))) m[c] = v; if (JSON.stringify(m) !== JSON.stringify(pf.defs[k] || {})) { n++; if (Object.keys(m).length) pf.defs[k] = m; else delete pf.defs[k]; } } // this burner's own defaults
  return { n };
}
// a burner was renamed: its prices and the parts that name it follow
function renameBurner(pf, from, to) { let n = 0; if (pf.defs[from]) { pf.defs[to] = pf.defs[from]; delete pf.defs[from]; n++; } for (const m of [pf.now, pf.next && pf.next.prices]) if (m && m[from] && !(m[to] && (m[to].configs.length || Object.keys(m[to].own).length || m[to].margin != null))) { m[to] = m[from]; delete m[from]; n++; }
  for (const it of pf.items) for (const f of ['used', 'not', 'also']) if (Array.isArray(it[f]) && it[f].includes(from)) { it[f] = [...new Set(it[f].map(x => x === from ? to : x))]; n++; } return n; }
// gas trains renamed: they keep their price
function renameTrains(pf, ren) { let n = 0; for (const it of pf.items) { const c = it.key && it.key.startsWith('gt:') && ren.get(it.key.slice(3)); if (c && 'gt:' + c !== it.key) { it.nk = c; n++; } }
  if (n) { const to = new Set(pf.items.filter(i => i.nk).map(i => 'gt:' + i.nk)); pf.items = pf.items.filter(i => i.nk || !to.has(i.key)); for (const it of pf.items) if (it.nk) { it.key = 'gt:' + it.nk; it.name = it.nk; delete it.nk; } } return n; }
// the next price list takes over
const useNext = pf => { for (const it of pf.items) if (it.id in pf.next.ip) it.price = pf.next.ip[it.id]; pf.now = pf.next.prices; pf.next = null; };
const startNext = (pf, o) => { pf.next = { ...o, ip: Object.fromEntries(pf.items.map(it => [it.id, it.price ?? null])), prices: clone(pf.now) }; };

// ---------- Excel ----------
const USED = { all: 'All burners', oil: 'Oil burners', gas: 'Gas burners' };
const usedWord = it => it.key ? '' : Array.isArray(it.used) ? 'Selected burners' : USED[it.used] || USED.all;
const usedOf = w => { const t = low(w); return /^all/.test(t) ? 'all' : /^oil/.test(t) ? 'oil' : /^gas/.test(t) ? 'gas' : null; };
const LINES = ['Configuration', 'Cost adder', 'Burner’s own cost'];
// the whole price list: configurations, then every part with its standard cost, then the costs that differ on a burner
function sheetRows(pf, which, burners) {
  const all = which === 'next' ? pf.next.prices : pf.now, cn = new Map(pf.cats.map(c => [c.id, c.name])), rows = [], own = [];
  for (const b of burners.slice().sort((x, y) => (x.brand + x.name).localeCompare(y.brand + y.name, undefined, { numeric: true }))) { const e = all[keyOf(b)]; if (!e) continue;
    for (const c of e.configs) rows.push([b.brand, b.name, LINES[0], '', c.name, c.power || '', c.hz ? c.hz + ' Hz' : '', c.mode ? Pricing.LABELS.mode(c.mode) : '', c.price ?? '', c.note || '', '', '', c.id]);
    for (const a of e.adders || []) if (a.own.price != null || a.only) own.push([b.brand, b.name, LINES[2], a.gt || a.part || '', a.name, '', '', '', a.own.price ?? '', a.own.note || '', a.cat || '', '', a.id]); }
  const v = view(pf, which), ord = new Map(pf.cats.map((c, i) => [c.id, i]));
  const parts = v.items.map((it, i) => [it, i]).sort((a, b) => (ord.get(a[0].cat) ?? 1e6) - (ord.get(b[0].cat) ?? 1e6) || a[1] - b[1]).map(([it]) => ['', '', LINES[1], it.key && it.key.startsWith('gt:') ? it.name : it.part, it.name, '', '', '', it.price ?? '', it.note, cn.get(it.cat) || '', usedWord(it), it.id]);
  return [...rows, ...parts, ...own];
}
const COLS = [['Brand', 'Burner', 10], ['Burner', 'Burner', 14], ['Type', 'Line', 18], ['Part number', 'Line', 16], ['Name', 'Line', 38], ['Voltage', 'Configurations', 18], ['Frequency', 'Configurations', 12], ['Firing mode', 'Configurations', 16], ['Cost', 'Cost & note', 12], ['Note', 'Cost & note', 30], ['Category', 'Parts', 18], ['Used on', 'Parts', 16], ['ID (leave as is)', 'Parts', 14]];
// reads that sheet back onto pf (a copy the caller can throw away). Returns { changes, errors } or { error }
function readSheet(pf, which, grid, burners) {
  const N = x => low(x), hi = grid.findIndex(r => r && ['brand', 'burner', 'type', 'name'].every(q => r.some(c => N(c) === q)) && r.some(c => N(c) === 'cost' || N(c) === 'price'));
  if (hi < 0) return { error: 'Couldn’t find the header row (Brand, Burner, Type, Name, Cost). Start from the sheet downloaded from this page.' };
  const H = grid[hi].map(N), col = q => H.findIndex(c => c === q || c.startsWith(q + ' ')), C = { brand: col('brand'), burner: col('burner'), type: col('type'), part: col('part number'), name: col('name'), power: col('voltage') >= 0 ? col('voltage') : col('power'), hz: col('frequency'), mode: col('firing mode'), price: H.indexOf('cost') >= 0 ? H.indexOf('cost') : col('price'), note: col('note'), cat: col('category'), used: col('used on'), id: col('id') };
  if (['control', 'air tube', 'pump', 'external valve'].some(q => col(q) >= 0) || C.used < 0 && grid.slice(hi + 1).some(r => r && /adder/i.test(String(r[C.type] ?? '')))) return { error: 'This sheet is from before cost adders had their own list. Download a new one from this page and copy your costs into it.' };
  const get = (r, q) => C[q] >= 0 ? String(r[C[q]] ?? '').trim() : '', byN = new Map(burners.map(b => [N(b.brand) + '|' + N(b.name), b])), all = which === 'next' ? pf.next.prices : pf.now;
  const errors = [], changes = [], touched = new Map(), cats = pf.cats.map(c => ({ ...c })), items = view(pf, which).items, at = new Map(items.map(it => [it.id, it])); let dirty = false, nid = 0;
  grid.slice(hi + 1).forEach((r, i) => { const row = hi + i + 2; if (!r || !r.some(c => String(c ?? '').trim())) return;
    const id = N(get(r, 'id')).replace(/[^a-z0-9-]/g, ''), price = money(get(r, 'price')), name = get(r, 'name'), note = get(r, 'note'), type = N(get(r, 'type'));
    if (Number.isNaN(price)) return errors.push(`Row ${row}: “${get(r, 'price')}” isn’t a dollar amount`);
    if (/^cost adder/.test(type) && !get(r, 'brand') && !get(r, 'burner')) { // a part and its standard cost
      let it = at.get(id) || (!id && items.find(x => N(x.name) === N(name) && N(x.part) === N(get(r, 'part')))); const gt = it && it.key && it.key.startsWith('gt:');
      if (id && !it) return errors.push(`Row ${row}: “${name}” was deleted from Cost Adders. Clear its ID to add it again.`); if (!name && !gt) return errors.push(`Row ${row}: the cost adder needs a name`);
      const cn = get(r, 'cat').slice(0, 40); let cat = it ? it.cat : ''; if (C.cat >= 0 && !gt) { cat = ''; if (cn) { let c = cats.find(x => N(x.name) === N(cn)); if (!c) { c = { id: 'new' + ++nid, name: cn }; cats.push(c); } cat = c.id; } }
      const used = usedOf(get(r, 'used')), d = { cat, note, ...(gt ? {} : { part: C.part >= 0 ? get(r, 'part').slice(0, 40) : it ? it.part : '', name }), ...(used && !(it && it.key) ? { used } : {}) };
      if (!it) { it = { id: 'new' + ++nid, part: '', used: 'all', ...d, price }; items.push(it); at.set(it.id, it); changes.push({ burner: 'Cost adders', kind: 'Part', name, to: price, added: true }); dirty = true; return; }
      const diff = Object.keys(d).some(f => JSON.stringify(it[f] ?? '') !== JSON.stringify(d[f] ?? '')); if (it.price !== price) changes.push({ burner: 'Cost adders', kind: 'Part', name: name || it.name, from: it.price, to: price }); else if (diff) changes.push({ burner: 'Cost adders', kind: 'Part', name: name || it.name, what: 'part number, name, note, category or used on' }); else return;
      Object.assign(it, d, { price }); dirty = true; return; }
    const b = byN.get(N(get(r, 'brand')) + '|' + N(get(r, 'burner'))); if (!b) return errors.push(`Row ${row}: no burner called “${get(r, 'brand')} ${get(r, 'burner')}”`);
    const k = keyOf(b), label = `${b.brand} ${b.name}`, e = all[k] || (all[k] = { configs: [], own: {}, adders: [] });
    if (/^burner|own (price|cost)|adder/.test(type)) { const a = (e.adders || []).find(x => x.id === id) || (e.adders || []).find(x => !id && N(x.name) === N(name)); if (!a) return errors.push(`Row ${row}: ${label} doesn’t have “${name}”. Add it under Cost Adders first.`);
      const from = a.own.price ?? null; if (from === price) return; const o = { ...(e.own[a.id] || {}) }; if (price === null) delete o.price; else o.price = price; if (Object.keys(o).length) e.own[a.id] = o; else delete e.own[a.id];
      changes.push({ burner: label, kind: 'Own cost', name: a.name, from: from ?? a.lp, to: price ?? a.lp }); e.at = new Date().toISOString(); return; }
    if (!/config/.test(type)) return errors.push(`Row ${row}: Type must be “${LINES.join('”, “')}”`);
    const list = e.configs, j = id ? list.findIndex(x => x.id === id) : -1, c = { name, price, note };
    for (const f of ['power', 'hz', ...(Schema.cfgModes(b).length ? ['mode'] : [])]) { if (C[f] < 0) { c[f] = j >= 0 ? list[j][f] || '' : ''; continue; } const v = Pricing.PARSE[f](get(r, f), b); if (v && typeof v === 'object') return errors.push(`Row ${row}: “${v.bad}” isn’t a ${f === 'hz' ? 'frequency' : f === 'mode' ? 'firing mode' : 'voltage'} this burner offers`); c[f] = v; }
    if (c.hz && (c.power === Schema.V240 || c.power === Schema.V220)) { if (c.hz === '50' && /^208/.test(String(get(r, 'power') ?? '').trim())) { if (!(b.power || []).includes(Schema.V220)) return errors.push(`Row ${row}: this burner doesn’t come in 220 VAC 50 Hz`); c.power = Schema.V220; c.hz = ''; } else if (c.hz === (c.power === Schema.V220 ? '50' : '60')) c.hz = ''; } // sheets from before the voltage was split
    if (j >= 0) { const o = list[j]; if (o.price !== price) changes.push({ burner: label, kind: 'Configuration', name: name || o.name, from: o.price, to: price }); else if ((o.power || '') !== c.power || (o.hz || '') !== c.hz || (o.mode || '') !== (c.mode || '') || o.name !== name || (o.note || '') !== note) changes.push({ burner: label, kind: 'Configuration', name: name || o.name, what: 'voltage, firing mode, name or note' }); else return;
      list[j] = { ...o, ...c, name: o.auto && name === o.name ? '' : name }; }
    else { list.push(c); changes.push({ burner: label, kind: 'Configuration', name: name || 'New configuration', to: price, added: true }); } touched.set(k, b); });
  for (const [k, b] of touched) { const e = all[k]; for (const c of e.configs) if (c.auto || c.name === Schema.describe(b, c)) c.name = ''; const cc = Pricing.clean(b, e.configs, e.pn); if (cc.error) errors.push(`${b.brand} ${b.name}: ${cc.error}`); else { e.configs = cc.list; e.at = new Date().toISOString(); } }
  if (dirty && !errors.length) { const s = save(pf, which, cats, items, burners); if (s.error) errors.push(s.error); }
  return { changes, errors };
}

module.exports = { margin, forRFQ, sheetRows, readSheet, COLS, LINES, load, strip, materialize, view, rev, picks, save, saveBurner, renameBurner, renameTrains, useNext, startNext, priceIn, setPrice, kindOf, money, keyOf };
