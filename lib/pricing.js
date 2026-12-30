// Burner pricing: each burner has a list of "configurations" (its voltage and phase, 50/60 Hz where it comes in both, and firing mode on gas burners) with a flat
// price, and "cost adders" for everything else (control, pump, valve, air tube, firing mode, gas trains, extras...). When a quote is
// made, the RFQ's voltage (and firing mode) picks the configuration and its other choices put the matching cost adders on.
'use strict';
const crypto = require('crypto');
const Schema = require('../html/schema.js');

const CFIELDS = ['power', 'hz', 'mode']; // what a configuration is made of (mode: gas burners only)
const { VOLD, V240, V220, VOLD3, V208 } = Schema;
const FIELDS = ['power', 'hz', 'mode', 'ul', 'ctl', 'tube', 'pump', 'xv']; // everything an RFQ's choices are read for (cost adder rules use them all)
const LABEL = { power: 'Voltage', hz: 'Frequency', mode: 'Firing mode', ul: 'UL class', ctl: 'Control', tube: 'Air tube length', pump: 'Pump type', xv: 'External valve' };
const CTL = ['with', 'without'], TUBE = ['short', 'long']; // tube: short = 9" or less, long = over 9"
// pump types to choose from: the list in Settings, unless the burner's own RFQ form gives its own
const PUMPS = ['1 – Single-Stage Pump (Without Solenoid Valve)', 'C – CleanCut Pump (With Solenoid Valve)', '2 – Two-Stage Pump (Without Solenoid Valve)', '3 – Two-Stage Pump (With Solenoid Valve)', '4 – Two-Step Pump (Low-High)'], OTHERV = 'Other (see notes)';
// the pumps and controls a burner's RFQ offers: from the catalog (lib/catalog.js), or the burner's own RFQ form
let picks = () => [];
const usePicks = fn => { picks = fn; };
const pumpsOf = b => b ? picks(b, 'pump') : [], controlsOf = b => b ? picks(b, 'ctln') : [];
// the names used before the pump codes; still understood on saved RFQs and older Excel sheets
const OLDPUMPS = { 'single stage': PUMPS[0], 'cleancut single stage': PUMPS[1], 'two stage': PUMPS[2], 'cleancut two stage': PUMPS[3] };
const findPump = (v, list) => { const n = x => String(x).toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim(), t = n(v), old = OLDPUMPS[t];
  return list.find(p => n(p) === t) || (old && list.find(p => p === old)) || list.find(p => n(p).startsWith(t + ' - ')) || ''; }; // the code alone (1, C, 2...) works too
// an air tube length as typed on an RFQ ("9 in (std)", "13", "7-1/4") -> short / long; '' if there's no number
function tubeClass(t) {
  const m = String(t || '').match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+)\/(\d+))?/); if (!m) return '';
  const n = Number(m[1]) + (m[2] && Number(m[3]) ? Number(m[2]) / Number(m[3]) : 0);
  return n > 0 ? (n <= 9 ? 'short' : 'long') : '';
}
// what an RFQ says about the control: the dropdown, or else the free-text "Controls / Panel" box
function ctlClass(pick, text) {
  if (/^with(?!out)/i.test(pick || '')) return 'with'; if (/^without/i.test(pick || '')) return 'without';
  const t = String(text || '').trim(); if (!t) return '';
  return /^(none|no\b|n\/?a\b|without|less control|w\/o)/i.test(t) ? 'without' : 'with';
}
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

const hasXV = b => b.fuel === 'oil' || Schema.gasValve(b); // oil: external valve; CG4 / RG4: gas valve
// what each field can be set to for this burner ('' = any)
function choices(b) {
  const power = (b.power || []).filter(p => p !== 'no power');
  const hz50 = b.hz50 === true ? power.filter(p => Schema.HZ50.includes(p)) : Array.isArray(b.hz50) ? b.hz50 : [];
  const ul = Array.isArray(b.variants) && b.variants.length ? b.variants.map(v => v.ul) : Schema.UL_CLASSES.slice();
  return { power, hz: hz50.length ? ['60', '50'] : [], hz50, mode: (b.modes || []).slice(), ul, ctl: CTL.slice(), tube: TUBE.slice(), pump: pumpsOf(b), xv: hasXV(b) ? CTL.slice() : [] };
}

// tidy and check one burner's configurations; returns { list } or { error }
function clean(b, list, pn) {
  if (!Array.isArray(list) || list.length > 300) return { error: 'Send the list of configurations' };
  const ch = choices(b), out = [], seen = new Map(), ids = new Set();
  for (const [i, c0] of list.entries()) {
    const c = c0 && typeof c0 === 'object' ? c0 : {};
    const auto = !txt(c.name, 80), name = txt(c.name, 80) || `Configuration ${i + 1}`;
    const o = { id: typeof c.id === 'string' && /^[a-f0-9]{8,16}$/.test(c.id) && !ids.has(c.id) ? c.id : crypto.randomBytes(5).toString('hex'), name };
    ids.add(o.id);
    o.power = txt(c.power, 30); if (o.power && !ch.power.includes(o.power)) return { error: `${name}: ${o.power} isn't one of this burner's power options` };
    o.hz = ['50', '60'].includes(String(c.hz)) ? String(c.hz) : '';
    if (o.hz === '50') {
      if (!ch.hz50.length) return { error: `${name}: this burner has no 50 Hz version` };
      if (o.power && !ch.hz50.includes(o.power)) return { error: `${name}: 50 Hz isn't available on ${o.power}` };
    }
    if (Schema.cfgModes(b).length) { o.mode = txt(c.mode, 20); if (o.mode && !ch.mode.includes(o.mode)) return { error: `${name}: ${MODEW[o.mode] || o.mode} isn't one of this burner's firing modes` }; if (!o.mode && ch.mode.length === 1) o.mode = ch.mode[0]; }
    pin(o, ch);
    if (c.price === '' || c.price == null) o.price = null;
    else {
      const p = Number(String(c.price).replace(/[$,\s]/g, ''));
      if (!isFinite(p) || p < 0 || p > 1e8) return { error: `${name}: the price must be a dollar amount` };
      o.price = Math.round(p * 100) / 100;
    }
    o.note = txt(c.note, 300);
    if (auto) { o.name = Schema.autoName(b, pn, o); o.auto = 1; } // follows the settings
    const sig = CFIELDS.map(f => o[f] || '').join('|');
    if (seen.has(sig)) return { error: `“${seen.get(sig)}” and “${o.name}” are the same voltage${Schema.cfgModes(b).length > 1 ? ' and firing mode' : ''}. Change one of them or delete it.` };
    seen.set(sig, o.name); out.push(o);
  }
  return { list: out };
}

// a burner that comes one way: say so on its rows, so "Any" and "120 VAC" aren't two different prices
const pin = (o, ch) => { if (!o.power && ch.power.length === 1) o.power = ch.power[0]; if (!ch.hz50.length || (o.power && !ch.hz50.includes(o.power))) o.hz = ''; return o; };
// Prices from before options were cost adders: rows that differ only in an option (control, pump, firing mode...) become one row per
// voltage. The price is kept when it's clear: the row with no options set, or the one price they all have. When they disagree it's
// left blank, and the old rows and prices go in the note. Safe to run again: it only touches rows that still have an old setting.
const oldF = b => FIELDS.filter(f => !CFIELDS.includes(f) || (f === 'mode' && !Schema.cfgModes(b).length)), hasOld = (b, c) => oldF(b).some(f => f in c) || 'x' in c;
function collapse(b, e) {
  if (!e.configs.some(c => hasOld(b, c))) return false;
  const OLDF = oldF(b), gm = Schema.cfgModes(b).length > 0 && e.configs.some(c => 'mode' in c), ch = choices(b), by = new Map();
  for (const c of e.configs) { const o = pin({ power: c.power || '', hz: c.hz || '' }, ch), m = gm ? c.mode || (ch.mode.length === 1 ? ch.mode[0] : '') : '', k = o.power + '|' + o.hz + '|' + m; if (!by.has(k)) by.set(k, { ...o, ...(gm ? { mode: m } : {}), rows: [] }); by.get(k).rows.push(c); }
  e.configs = [...by.values()].map(g => {
    const set = c => OLDF.some(f => c[f]) || !!(c.x && Object.keys(c.x).length), base = g.rows.filter(c => !set(c)), opt = g.rows.filter(set), has = g.rows.filter(c => c.price != null), ps = [...new Set(has.map(c => c.price))], bp = base.find(c => c.price != null);
    const price = bp ? bp.price : ps.length === 1 ? ps[0] : null, keep = base[0], old = opt.filter(c => c.price != null).map(c => `${c.name} $${c.price}`);
    const note = [[...new Set(g.rows.map(c => c.note).filter(Boolean))].join('; '), old.length ? 'Before: ' + old.join(', ') : ''].filter(Boolean).join(' | ');
    const custom = keep && !keep.auto && keep.name && ![Schema.describe(b, g), 'Any configuration', oldWords(keep)].includes(keep.name);
    return { id: (keep || g.rows[0]).id, name: custom ? keep.name : '', power: g.power, hz: g.hz, ...(gm ? { mode: g.mode } : {}), price, note: note.length > 300 ? note.slice(0, 299) + '…' : note, ...(custom ? {} : { auto: 1 }) }; });
  return true;
}
// Gas burners' rows from before firing mode was part of the configuration: one row per firing mode instead. addOn(mode) = what its firing
// mode cost adder cost: a number, or null when it had none yet. The total stays the same; a cost that isn't known is left blank, with the
// old one in the note. Old prices listed in the note go to their own firing mode. Safe to run again: new rows always have a mode
const OLDM = { ON: 'on/off', LFS: 'on/off-lfs', LH: 'low-high-low', LHL: 'low-high-low', MOD: 'modulating' };
function splitModes(b, e, addOn, id) {
  const ms = Schema.cfgModes(b); if (!ms.length || e.configs.every(c => 'mode' in c)) return false;
  const noteFor = (note, m) => { const i = note.indexOf('Before: '); if (i < 0) return note; const l = note.slice(i + 8).split(', '), at = x => OLDM[(/-([A-Z]+) \$/.exec(x) || [])[1]]; if (!l.every(at)) return note; const mine = l.filter(x => at(x) === m);
    return (note.slice(0, i) + (mine.length ? 'Before: ' + mine.join(', ') : '')).replace(/ \| $/, ''); };
  e.configs = e.configs.flatMap(c => 'mode' in c ? [c] : ms.length === 1 ? [{ ...c, mode: ms[0] }] : ms.map((m, i) => { const a = typeof c.price !== 'number' ? null : addOn(m), price = a === null ? null : Math.round((c.price + a) * 100) / 100, ok = price !== null && price >= 0;
    return { ...c, id: i ? id(c.id + m) : c.id, ...(c.auto ? {} : { name: `${c.name}-${Schema.PN_MODE[m]}`.slice(0, 80) }), mode: m, price: ok ? price : null, note: [noteFor(String(c.note || ''), m), c.price != null && !ok ? `Was $${c.price} before firing mode` : ''].filter(Boolean).join(' | ').slice(0, 300) }; }));
  return true;
}
// Rows from before 208-240 VAC 1P was split: a 60 Hz row is now 240 VAC, a 50 Hz row 220 VAC, and a row for either becomes one of each with the
// same cost (220 only on burners that come in it). Safe to run again
function splitVolts(b, e, id) {
  for (const c of e.configs) if (c.power === VOLD3) c.power = V208; // only its name changed
  if ((b.power || []).includes(V220) && b.hz50 !== true && !(b.hz50 || []).length) for (const c of e.configs) // "any voltage, 50 Hz" can only be its 220
    if (!c.power && c.hz === '50' && !e.configs.some(x => x !== c && (x.power === V220 || (x.power === VOLD && x.hz !== '60')) && (x.mode || '') === (c.mode || ''))) { c.power = V220; c.hz = ''; }
  if (!e.configs.some(c => c.power === VOLD)) return false; const has220 = (b.power || []).includes(V220), m = c => c.mode || '', old = e.configs.filter(c => c.power === VOLD), has = (c, v, hz) => e.configs.some(x => m(x) === m(c) && (x.power === v || (x.power === VOLD && x.hz === hz)));
  const used = new Set(e.configs.filter(c => c.power === V240 || c.power === V220).map(c => c.power + '|' + m(c))), out = [], put = (c, v, o) => { const k = v + '|' + m(c); if (used.has(k)) return; used.add(k); out.push([c, { ...c, power: v, hz: '', ...o }]); };
  for (const c of old) if (c.hz === '60') put(c, V240, {}); else if (c.hz === '50') { if (has220) put(c, V220, {}); }
  for (const c of old) if (c.hz !== '60' && c.hz !== '50') { const a = !has(c, V240, '60'); if (a) put(c, V240, {}); if (has220 && !has(c, V220, '50')) put(c, V220, a ? { id: id(c.id), ...(c.auto ? {} : { name: (c.name + '-50HZ').slice(0, 80) }) } : {}); }
  e.configs = e.configs.flatMap(c => c.power !== VOLD ? [c] : out.filter(x => x[0] === c).map(x => x[1])); return true;
}
// and the rules that look for it: either of the two
function splitVoltRule(r) { let n = false; if (r && Array.isArray(r.conds)) for (const c of r.conds) if (c && c.f === 'power' && [VOLD, VOLD3].some(o => [].concat(c.v).includes(o))) { const l = [...new Set([].concat(c.v).flatMap(v => v === VOLD ? [V240, V220] : v === VOLD3 ? [V208] : [v]))]; c.v = l.length > 1 ? l : l[0]; n = true; } return n; }
// sel: the RFQ's choices, { power, hz, mode, ul, tube }; '' = not known.
// A configuration fits if none of its settings contradicts the RFQ. The best one is the most specific
// configuration that needs no guessing (every setting it has is confirmed by the RFQ).
function match(list, sel, burner, pn) {
  const s = {}; for (const f of FIELDS) s[f] = txt(sel && sel[f], 40);
  if (s.tube && !TUBE.includes(s.tube)) s.tube = tubeClass(s.tube);
  if (s.ctl && !CTL.includes(s.ctl)) s.ctl = ctlClass(s.ctl, s.ctl);
  { const t = txt(sel && sel.ctl, 80).toLowerCase(); s.ctln = (t && burner && controlsOf(burner).find(c => c.toLowerCase() === t)) || ''; if (s.ctln) s.ctl = 'with'; } // which control
  s.pump = txt(sel && sel.pump, 60); if (s.pump === OTHERV) s.pump = ''; if (s.pump && burner) s.pump = findPump(s.pump, pumpsOf(burner)) || s.pump; if (s.xv && !CTL.includes(s.xv)) s.xv = ctlClass(s.xv, '');
  if (burner) { // fill in what the burner's own settings pin down
    const ch = choices(burner);
    if (!s.ul && s.power && Array.isArray(burner.variants) && burner.variants.length) { const v = burner.variants.filter(x => x.power.includes(s.power)); if (v.length === 1) s.ul = v[0].ul; }
    if (!s.ul && ch.ul.length === 1) s.ul = ch.ul[0];
    if (!s.mode && ch.mode.length === 1) s.mode = ch.mode[0];
    if (!s.power && ch.power.length === 1) s.power = ch.power[0];
    if (s.power === VOLD3) s.power = V208; if (s.power === VOLD) s.power = s.hz === '50' && ch.power.includes(V220) ? V220 : V240; // RFQs from before the voltage was split
    if (s.power === V220) s.hz = '50'; else if (s.power === V240) s.hz = '60'; // these two say their frequency
    if (!s.hz && !ch.hz50.length && s.power) s.hz = '60';
  }
  const fits = [];
  for (const c of list || []) {
    let hit = 0, unk = [], bad = false;
    for (const f of CFIELDS) {
      if (!c[f]) continue;
      if (!s[f]) { unk.push(LABEL[f]); continue; }
      if (c[f] === s[f]) hit++; else { bad = true; break; }
    }
    if (bad) continue;
    let name = c.name; // a row for any voltage takes the RFQ's
    if (c.auto && burner) { const no = Schema.partNo(burner, pn, c); if (no.includes('*') && name.startsWith(no)) name = Schema.partNo(burner, pn, Object.fromEntries(CFIELDS.map(f => [f, c[f] || s[f]]))) + name.slice(no.length); }
    fits.push({ ...c, name, hit, unknown: unk });
  }
  fits.sort((a, b) => a.unknown.length - b.unknown.length || b.hit - a.hit || (a.price == null) - (b.price == null));
  const top = fits[0] || null;
  const exact = !!(top && !top.unknown.length);
  // two equally good fits with different prices: say so rather than pick one
  const tie = top && fits.filter(x => x.unknown.length === top.unknown.length && x.hit === top.hit && x.price !== top.price).length > 0;
  const m = top && exact && !tie ? top : null;
  // more specific configurations that might apply if the unknown settings were known: shown so a too-general price isn't trusted blindly
  const alts = m ? fits.filter(x => x.unknown.length && x.price !== m.price).slice(0, 5) : [];
  return { match: m, exact, tie: !!tie, alts, candidates: fits.slice(0, 6), total: (list || []).length, sel: s };
}

// ---------- cost adder rules: when an adder is put on a quote automatically ----------
// What a rule can look at. 'sel' fields come from the matched RFQ choices (same as the configurations); 'q' fields are the RFQ
// form boxes by id. Choice lists mirror the RFQ form's dropdowns (html/index.html DD); burner-specific ones (power, mode,
// Hz) are filled in by the admin page from the burner. UL class is not one of them: it doesn't change the price.
const OTHER = 'Other (see notes)';
const RULE_FIELDS = [
  { f: 'power', label: 'Power', type: 'choice', src: 'sel', burner: true },
  { f: 'hz', label: 'Frequency', type: 'choice', src: 'sel', burner: true },
  { f: 'mode', label: 'Firing mode', type: 'choice', src: 'sel', burner: true },
  { f: 'ctln', label: 'Control', type: 'choice', src: 'sel', burner: true },
  { f: 'ctl', label: 'Control (with / without)', type: 'choice', src: 'sel', opts: CTL },
  { f: 'tube', label: 'Air tube (9″ or less / over 9″)', type: 'choice', src: 'sel', opts: TUBE },
  { f: 'pump', label: 'Pump type', type: 'choice', src: 'sel', burner: true },
  { f: 'xv', label: 'External valve', type: 'choice', src: 'sel', burner: true },
  { f: 'tubeIn', label: 'Air tube length (in)', type: 'number', src: 'q', q: 'q-tube' },
  { f: 'ins', label: 'Insertion depth (in)', type: 'number', src: 'q', q: 'q-ins' },
  { f: 'qty', label: 'Quantity', type: 'number', src: 'q', q: 'q-qty' },
  { f: 'alt', label: 'Altitude (ft)', type: 'number', src: 'q', q: 'q-alt' },
  { f: 'of', label: 'Overfire pressure (in. WC)', type: 'number', src: 'q', q: 'q-of' },
  { f: 'type', label: 'Appliance type', type: 'choice', src: 'q', q: 'q-type', opts: ['Hot water boiler', 'Steam boiler', 'Warm air furnace', 'Water heater', 'Oven / process heat', 'Pressure washer / mobile equipment', OTHER] },
  { f: 'fuel', label: 'Fuel', type: 'choice', src: 'q', q: 'q-fuel', opts: ['#2 heating oil', '#1 oil / kerosene', 'Bioheat blend (B5–B20)', 'Biodiesel (B100)', 'Renewable diesel (R100)', 'Natural gas', 'LP / propane', OTHER] },
  { f: 'oilsup', label: 'Oil supply', type: 'choice', src: 'q', q: 'q-ol', opts: ['One-pipe (gravity feed)', 'Two-pipe', 'One-pipe with deaerator', 'Lift (tank below burner)', OTHER] },
  { f: 'vent', label: 'Venting / draft', type: 'choice', src: 'q', q: 'q-vent', opts: ['Natural draft (chimney)', 'Power vent / induced draft', 'Direct vent / sealed combustion', 'Positive pressure (forced draft)', OTHER] },
  { f: 'mount', label: 'Mounting', type: 'choice', src: 'q', q: 'q-mount', opts: ['Adjustable flange', 'Welded flange'] },
  { f: 'ctltxt', label: 'Controls / Panel text', type: 'text', src: 'q', q: 'q-ctl' },
  { f: 'opt', label: 'Other options text', type: 'text', src: 'q', q: 'q-opt' },
  { f: 'notes', label: 'Notes', type: 'text', src: 'q', q: 'q-notes' },
  { f: 'addr', label: 'Site address', type: 'text', src: 'q', q: 'q-addr' },
  { f: 'co', label: 'Company', type: 'text', src: 'q', q: 'q-co' },
  { f: 'app', label: 'Appliance make / model', type: 'text', src: 'q', q: 'q-app' },
];
const OPS = { choice: ['is', 'not'], number: ['>', '>=', '<', '<=', '='], text: ['has', 'lacks', 'filled', 'empty'] };
const RF = Object.fromEntries(RULE_FIELDS.map(x => [x.f, x]));
const num = v => { const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?(?:\s*-\s*(\d+)\/(\d+))?/); if (!m) return null;
  const n = parseFloat(m[0]) + (m[1] && Number(m[2]) ? Number(m[1]) / Number(m[2]) : 0); return isFinite(n) ? n : null; };
// rule: { when: 'all' | 'any', conds: [{ f, op, v }] }; no conditions = never automatic. Returns { rule } or { error }.
// a burner's own RFQ boxes (Admin → Burners → RFQ form) can be used in rules too: f is the box id (q-x…)
const BOXT = { dropdown: 'choice', number: 'number', text: 'text', long: 'text', table: 'table' };
const boxOf = (burner, f) => ((burner && burner.rfqForm && burner.rfqForm.extra) || []).find(x => x.id === f);
OPS.table = ['is', 'not', 'inc', 'exc'];
// a choice condition can hold several values: "is" = any of them, "is not" = none of them
const vals = (v, n = 120) => [...new Set((Array.isArray(v) ? v : [v]).slice(0, 40).map(x => txt(x, n)).filter(Boolean))];
const many = op => op === 'is' || op === 'not';
function cleanRule(r0, name) {
  if (r0 == null || r0 === '') return { rule: null };
  const r = typeof r0 === 'object' ? r0 : {}, conds = [];
  for (const c of Array.isArray(r.conds) ? r.conds.slice(0, 20) : []) {
    if (c && typeof c.f === 'string' && /^q-x[a-z0-9]{3,12}$/.test(c.f)) { // one of the burner's own boxes
      const all = [...new Set(Object.values(OPS).flat())]; if (!all.includes(c.op)) return { error: `${name}: pick how the box is checked` };
      const vs = vals(c.v), v = many(c.op) && vs.length > 1 ? vs : vs[0] || ''; if (!vs.length && c.op !== 'filled' && c.op !== 'empty') return { error: `${name}: a condition on an RFQ box needs a value` };
      conds.push(c.op === 'filled' || c.op === 'empty' ? { f: c.f, op: c.op } : { f: c.f, op: c.op, v }); continue;
    }
    const d = RF[c && c.f]; if (!d) return { error: `${name}: pick what each rule checks` };
    if (!OPS[d.type].includes(c.op)) return { error: `${name}: pick how “${d.label}” is checked` };
    let v = d.type === 'choice' ? (vals(c.v).length > 1 && many(c.op) ? vals(c.v) : vals(c.v)[0] || '') : txt(Array.isArray(c.v) ? c.v[0] : c.v, 120);
    if (d.type === 'number') { if (num(v) == null) return { error: `${name}: “${d.label}” needs a number to compare with` }; v = String(num(v)); }
    else if (d.type === 'choice' && !v) return { error: `${name}: pick the ${d.label.toLowerCase()} the rule looks for` };
    else if (d.type === 'text' && (c.op === 'has' || c.op === 'lacks') && !v) return { error: `${name}: type the words “${d.label}” should contain` };
    conds.push(d.type === 'text' && (c.op === 'filled' || c.op === 'empty') ? { f: d.f, op: c.op } : { f: d.f, op: c.op, v });
  }
  return { rule: conds.length ? { when: r.when === 'any' ? 'any' : 'all', conds } : null };
}
// does the rule hold for this RFQ? s = resolved choices (from match()), fields = RFQ form boxes
function ruleHolds(rule, s, fields, burner) {
  if (!rule || !rule.conds || !rule.conds.length) return false;
  const f = fields && typeof fields === 'object' ? fields : {};
  const one = c => {
    if (/^q-x/.test(c.f)) { const b = boxOf(burner, c.f); if (!b) return false; const raw = String(f[c.f] ?? '').trim(), t = BOXT[b.type] || 'text';
      if (c.op === 'filled') return !!raw; if (c.op === 'empty') return !raw; if (!raw) return false;
      if (t === 'table') { const part = (b.table.rows.find(r => raw === r.part || raw.startsWith(r.part + ' ') || raw.startsWith(r.part + '(')) || {}).part || '';
        const feats = (raw.match(/\(([^()]*)\)\s*$/) || [, ''])[1].split(', ');
        const vs = Array.isArray(c.v) ? c.v : [c.v];
        return c.op === 'is' ? vs.includes(part) : c.op === 'not' ? !vs.includes(part) : c.op === 'inc' ? feats.includes(vs[0]) : !feats.includes(vs[0]); }
      if (t === 'number') { const n = num(raw), v = Number(c.v); if (n == null) return false;
        return c.op === '>' ? n > v : c.op === '>=' ? n >= v : c.op === '<' ? n < v : c.op === '<=' ? n <= v : n === v; }
      if (b.multi) { const on = Schema.multiVals(raw), hit = (Array.isArray(c.v) ? c.v : [c.v]).some(v => on.includes(v)); return c.op === 'is' ? hit : !hit; } // several can be ticked
      if (t === 'choice') { const vs = Array.isArray(c.v) ? c.v : [c.v]; return c.op === 'is' ? vs.includes(raw) : !vs.includes(raw); }
      return c.op === 'has' ? raw.toLowerCase().includes(String(c.v).toLowerCase()) : !raw.toLowerCase().includes(String(c.v).toLowerCase()); }
    const d = RF[c.f]; if (!d) return false;
    const raw = d.src === 'sel' ? (s || {})[d.f] || '' : String(f[d.q] ?? '').replace(/\s*\(std\)\s*$/, '').trim();
    if (d.type === 'choice') { if (!raw) return false; const vs = Array.isArray(c.v) ? c.v : [c.v]; return c.op === 'is' ? vs.includes(raw) : !vs.includes(raw); }
    if (d.type === 'number') { const n = num(raw), v = Number(c.v); if (n == null) return false;
      return c.op === '>' ? n > v : c.op === '>=' ? n >= v : c.op === '<' ? n < v : c.op === '<=' ? n <= v : n === v; }
    const t = raw.toLowerCase();
    return c.op === 'filled' ? !!t : c.op === 'empty' ? !t : c.op === 'has' ? t.includes(String(c.v).toLowerCase()) : !t.includes(String(c.v).toLowerCase());
  };
  return rule.when === 'any' ? rule.conds.some(one) : rule.conds.every(one);
}
// The burner's cost already includes its standard pump and its standard external / gas valve (not its control). So on an RFQ the standard one
// adds nothing, and another one adds only the difference: one line, with the standard one's cost in lessCost.
// adders: the burner's; kind(a): 'pump' | 'valve' | ''; std: { pump: name, valve: 'with' | 'without' } ('' = no standard: nothing changes);
// pick: { pump: name ('' = not picked yet, OTHERV = Other), valve: 'with' | 'without' | '' }
// -> { adders, included: [names], cantLess: [standard parts with no cost to take off], other: true when the pump is Other }
function withStandards(adders, kind, std, pick) {
  const out = [], included = [], cantLess = []; let other = false; const g = { pump: adders.filter(a => kind(a) === 'pump'), valve: adders.filter(a => kind(a) === 'valve') };
  const sp = std.pump && g.pump.find(a => a.name === std.pump), pp = sp && pick.pump && pick.pump !== OTHERV ? g.pump.find(a => a.name === pick.pump) : null, v = g.valve[0];
  for (const a of adders) { const k = kind(a);
    if (k === 'pump' && sp) { if (a !== (pp && pp !== sp ? pp : null)) continue; if (a.price != null && sp.price == null) cantLess.push(sp.name); out.push({ ...a, picked: true, ...(a.price != null && sp.price ? { lessCost: sp.price } : {}) }); }
    else if (k === 'valve' && std.valve) { if (std.valve === 'with') { if (pick.valve === 'without' && a === v) { if (a.price == null) cantLess.push(a.name); else if (a.price) out.push({ id: 'less:' + a.id, name: a.name.replace(/^with /i, 'Without '), ...(a.cat ? { cat: a.cat } : {}), price: 0, picked: true, lessCost: a.price }); } } else if (pick.valve === 'with') out.push({ ...a, picked: true }); }
    else out.push(a); }
  if (sp && (!pp || pp === sp)) { included.push(sp.name); other = pick.pump === OTHERV; }
  if (std.valve === 'with' && v && pick.valve !== 'without') included.push(v.name);
  return { adders: out, included, cantLess, other };
}
const OPW = { inc: 'includes', exc: 'doesn’t include', is: 'is', not: 'is not', '>': '>', '>=': '≥', '<': '<', '<=': '≤', '=': '=', has: 'contains', lacks: 'doesn’t contain', filled: 'is filled in', empty: 'is empty' };
const VALW = { ctl: { with: 'With control', without: 'Without control' }, xv: { with: 'with', without: 'without' }, tube: { short: '9″ or less', long: 'over 9″' }, hz: { 50: '50 Hz', 60: '60 Hz' } };
const describeRule = (r, burner) => !r || !r.conds || !r.conds.length ? '' : r.conds.map(c => { const bx = boxOf(burner, c.f), d = RF[c.f] || (bx ? { label: bx.label, type: BOXT[bx.type] } : { label: c.f });
  const one = v => (VALW[c.f] || {})[v] || (d.type === 'text' ? `“${v}”` : v), list = Array.isArray(c.v) ? c.v.map(one) : null;
  return list ? (c.op === 'not' ? (list.length === 2 ? `${d.label} is neither ${list[0]} nor ${list[1]}` : `${d.label} is none of ${list.join(', ')}`) : `${d.label} is ${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`) : `${d.label} ${OPW[c.op] || c.op}${c.v != null ? ' ' + one(c.v) : ''}`; }).join(r.when === 'any' ? ' or ' : ' and ');

// one burner's stored pricing, whatever shape it was saved in (a plain list = configurations only, from before adders)
const entry = v => Array.isArray(v) ? { configs: v, adders: [] } : { configs: Array.isArray(v && v.configs) ? v.configs : [], adders: Array.isArray(v && v.adders) ? v.adders : [], ...(v && v.pn && typeof v.pn === 'object' ? { pn: v.pn } : {}), ...(v && Array.isArray(v.off) && v.off.length ? { off: v.off.filter(x => typeof x === 'string') } : {}), ...(v && typeof v.at === 'string' ? { at: v.at } : {}) }; // at: when its prices last changed

// the burner's part number settings, only when they differ from the legend's; null = nothing to store
const cleanPN = (b, pn) => { const d = Schema.pnSet(b, null), p = Schema.pnSet(b, pn), o = {}; if (p.model !== d.model) o.model = p.model; if (p.v1 !== d.v1) o.v1 = p.v1; return Object.keys(o).length ? o : null; };
// names that build themselves are brought up to date with the settings; a name someone typed is left alone.
// (rows saved before part numbers have no mark: theirs is a built one if it is just the settings in words)
function syncNames(b, e) {
  for (const c of e.configs) { if (!c.auto && c.name !== (Schema.describe(b, c) || 'Any configuration')) continue; const n = Schema.autoName(b, e.pn, c); if (c.name !== n) c.name = n; if (!c.auto) c.auto = 1; }
}
const oldWords = c => FIELDS.map(f => c[f] ? LABELS[f](c[f]) : '').filter(Boolean).join(' · ');

// ---------- Excel round-trip ----------
// settings as words in the sheet, and back
const MODEW = { 'on/off': 'On/Off', 'on/off-lfs': 'On/Off with LFS', 'low-high-low': 'Lo-Hi-Lo', modulating: 'Modulating' };
const LABELS = { ul: v => v || '', power: v => v || '', hz: v => v ? v + ' Hz' : '', mode: v => MODEW[v] || v || '', ctl: v => ({ with: 'With control', without: 'Without control' })[v] || '', pump: v => String(v || '').replace(/\s*\([^()]*\)$/, ''), xv: (v, b) => v ? (v === 'with' ? 'With ' : 'Without ') + Schema.xvWord(b) : '', tube: v => ({ short: '9" or less', long: 'Over 9"' })[v] || '' };
const blank = v => !String(v ?? '').trim() || /^any$/i.test(String(v).trim());
const PARSE = {
  power: (v, b) => { if (blank(v)) return ''; if (/^208\s*[-–]\s*240 VAC 1(P|Φ)$/i.test(String(v).trim())) return (b.power || []).includes(V240) ? V240 : { bad: v }; if (/^208\s*[-–]\s*240 VAC 3(P|Φ)$/i.test(String(v).trim())) v = V208; const t = String(v).trim().toLowerCase().replace(/\s+/g, ' '), hit = (b.power || []).find(p => p.toLowerCase() === t || p.toLowerCase().replace(/\s+/g, '') === t.replace(/\s+/g, '')); return hit || { bad: v }; },
  mode: (v, b) => { if (blank(v) || !Schema.cfgModes(b).length) return ''; const n = x => String(x).toLowerCase().replace(/[^a-z]/g, ''), t = n(v), hit = Schema.cfgModes(b).find(m => [m, MODEW[m], Schema.PN_MODE[m]].some(x => n(x) === t)); return hit || { bad: v }; },
  hz: v => blank(v) ? '' : /^50/.test(String(v).trim()) ? '50' : /^60/.test(String(v).trim()) ? '60' : { bad: v },
};
module.exports = { usePicks, controlsOf, pumpsOf, cleanPN, syncNames, PUMPS, OLDPUMPS, collapse, splitModes, splitVolts, splitVoltRule, hasOld, choices, clean, cleanRule, entry, match, tubeClass, ctlClass, RULE_FIELDS, OPS, ruleHolds, withStandards, describeRule, LABELS, PARSE };
