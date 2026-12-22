// Burner pricing: each burner has a list of "configurations" (a set of choices from its own settings:
// power, 50/60 Hz, firing mode, UL class, with/without control, air tube 9" or less / over 9") with a flat price. When a quote is made, the RFQ's
// choices are matched to the closest configuration so the price can be filled in automatically.
'use strict';
const crypto = require('crypto');
const Schema = require('../html/schema.js');

const FIELDS = ['power', 'hz', 'mode', 'ul', 'ctl', 'tube', 'pump', 'xv']; // pump, xv (external oil valve): oil burners only
const LABEL = { power: 'Power', hz: 'Frequency', mode: 'Firing mode', ul: 'UL class', ctl: 'Control', tube: 'Air tube length', pump: 'Pump type', xv: 'External valve' };
const CTL = ['with', 'without'], TUBE = ['short', 'long']; // tube: short = 9" or less, long = over 9"
// pump types to choose from: the list in Settings, unless the burner's own RFQ form gives its own
const PUMPS = ['1 – Single-Stage Pump (Without Solenoid Valve)', 'C – CleanCut Pump (With Solenoid Valve)', '2 – Two-Stage Pump (Without Solenoid Valve)', '3 – Two-Stage Pump (With Solenoid Valve)', '4 – Two-Step Pump (Low-High)'], OTHERV = 'Other (see notes)';
let pumpList = () => PUMPS;
const usePumps = fn => { pumpList = fn; };
const pumpsOf = b => { if (!b || b.fuel !== 'oil') return []; const bx = b.rfqForm && b.rfqForm.boxes && b.rfqForm.boxes['q-pump']; return ((bx && bx.options) || pumpList()).filter(p => p !== OTHERV); };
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
function clean(b, list, cols, pn) {
  if (!Array.isArray(list) || list.length > 300) return { error: 'Send the list of configurations' };
  const ch = choices(b), out = [], seen = new Map(), ids = new Set(), cc = cleanCols(b, cols), hide = new Set(cc.hide);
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
    o.mode = txt(c.mode, 30); if (o.mode && !ch.mode.includes(o.mode)) return { error: `${name}: “${o.mode}” isn't one of this burner's firing modes` };
    o.ul = txt(c.ul, 30); if (o.ul && !ch.ul.includes(o.ul)) return { error: `${name}: this burner isn't sold ${o.ul}` };
    if (o.ul && o.power && Array.isArray(b.variants) && b.variants.length) {
      const v = b.variants.find(x => x.ul === o.ul); if (v && !v.power.includes(o.power)) return { error: `${name}: the ${o.ul} version doesn't come in ${o.power}` };
    }
    o.ctl = CTL.includes(c.ctl) ? c.ctl : '';
    o.pump = b.fuel === 'oil' ? txt(c.pump, 60) : ''; o.xv = hasXV(b) && CTL.includes(c.xv) ? c.xv : '';
    o.tube = TUBE.includes(c.tube) ? c.tube : tubeClass(c.tube); // (older saves had an exact length)
    if (c.price === '' || c.price == null) o.price = null;
    else {
      const p = Number(String(c.price).replace(/[$,\s]/g, ''));
      if (!isFinite(p) || p < 0 || p > 1e8) return { error: `${name}: the price must be a dollar amount` };
      o.price = Math.round(p * 100) / 100;
    }
    o.note = txt(c.note, 300);
    for (const f of hide) o[f] = ''; // a column taken off this burner's table counts as Any
    const x = {}; for (const e of cc.extra) { const v = txt(c.x && c.x[e.f], 160); if (v) x[e.f] = v; } if (Object.keys(x).length) o.x = x;
    if (auto) { o.name = Schema.autoName(b, pn, o, cc.extra.map(e => e.f)); o.auto = 1; } // follows the settings
    const sig = FIELDS.map(f => o[f]).join('|') + '|' + cc.extra.map(e => x[e.f] || '').join('|');
    if (seen.has(sig)) return { error: `“${seen.get(sig)}” and “${o.name}” have exactly the same settings. Change one of them or delete it.` };
    seen.set(sig, o.name); out.push(o);
  }
  return { list: out };
}

// ---------- a burner's own table columns ----------
// cols: { hide: built-in settings taken off this burner's table, extra: [{ f }] RFQ boxes added as columns }. An extra column is a
// dropdown on the RFQ: one of the standard ones (appliance type, fuel, oil supply, venting, mounting) or one of the burner's own
// dropdowns / option tables (for a table, the part picked). Configurations store their value for it in x[f]; blank = any.
const colSources = b => [
  ...RULE_FIELDS.filter(d => d.src === 'q' && d.type === 'choice').map(d => ({ f: d.f, label: d.label, opts: d.opts })),
  ...(((b && b.rfqForm && b.rfqForm.extra) || []).filter(e => e.type === 'dropdown' || e.type === 'table')
    .map(e => ({ f: e.id, label: e.label, own: true, opts: e.type === 'table' ? ((e.table && e.table.rows) || []).map(r => r.part) : [...(e.options || [])] })))];
function cleanCols(b, c) {
  const src = colSources(b), hide = [], extra = [];
  for (const f of Array.isArray(c && c.hide) ? c.hide : []) if (FIELDS.includes(f) && !hide.includes(f)) hide.push(f);
  for (const e of Array.isArray(c && c.extra) ? c.extra.slice(0, 12) : []) { const f = e && e.f; if (typeof f !== 'string' || extra.some(x => x.f === f)) continue;
    if (src.some(x => x.f === f) || /^q-x[a-z0-9]{3,12}$/.test(f)) extra.push({ f }); } // (a box the burner lost is kept so Data check can point it out)
  return { hide, extra };
}
const colLabel = (b, f) => (colSources(b).find(x => x.f === f) || {}).label || f;
// what an RFQ says for an extra column
function extraVal(f, fields, b) {
  const v = fields && typeof fields === 'object' ? fields : {}, d = RULE_FIELDS.find(x => x.f === f);
  if (d) return String(v[d.q] ?? '').replace(/\s*\(std\)\s*$/, '').trim();
  const raw = String(v[f] ?? '').trim(), box = ((b && b.rfqForm && b.rfqForm.extra) || []).find(x => x.id === f);
  if (raw && box && box.type === 'table') return (((box.table && box.table.rows) || []).find(r => raw === r.part || raw.startsWith(r.part + ' ') || raw.startsWith(r.part + '(')) || {}).part || '';
  return raw;
}

// sel: the RFQ's choices, { power, hz, mode, ul, tube }; '' = not known.
// A configuration fits if none of its settings contradicts the RFQ. The best one is the most specific
// configuration that needs no guessing (every setting it has is confirmed by the RFQ).
function match(list, sel, burner, fields, cols, pn) {
  const s = {}, ex = cleanCols(burner, cols).extra.map(e => ({ f: e.f, label: colLabel(burner, e.f), v: extraVal(e.f, fields, burner) })); for (const f of FIELDS) s[f] = txt(sel && sel[f], 40);
  if (s.tube && !TUBE.includes(s.tube)) s.tube = tubeClass(s.tube);
  if (s.ctl && !CTL.includes(s.ctl)) s.ctl = ctlClass(s.ctl, s.ctl);
  s.pump = txt(sel && sel.pump, 60); if (s.pump === OTHERV) s.pump = ''; if (s.pump && burner) s.pump = findPump(s.pump, pumpsOf(burner)) || s.pump; if (s.xv && !CTL.includes(s.xv)) s.xv = ctlClass(s.xv, '');
  if (burner) { // fill in what the burner's own settings pin down
    const ch = choices(burner);
    if (!s.ul && s.power && Array.isArray(burner.variants) && burner.variants.length) { const v = burner.variants.filter(x => x.power.includes(s.power)); if (v.length === 1) s.ul = v[0].ul; }
    if (!s.ul && ch.ul.length === 1) s.ul = ch.ul[0];
    if (!s.mode && ch.mode.length === 1) s.mode = ch.mode[0];
    if (!s.power && ch.power.length === 1) s.power = ch.power[0];
    if (!s.hz && !ch.hz50.length && s.power) s.hz = '60';
  }
  const fits = [];
  for (const c of list || []) {
    let hit = 0, unk = [], bad = false;
    for (const f of FIELDS) {
      if (!c[f]) continue;
      if (!s[f]) { unk.push(LABEL[f]); continue; }
      if (c[f] === s[f]) hit++; else { bad = true; break; }
    }
    if (!bad) for (const e of ex) { const want = c.x && c.x[e.f]; if (!want) continue;
      if (!e.v) { unk.push(e.label); continue; } if (want === e.v) hit++; else { bad = true; break; } }
    if (bad) continue;
    let name = c.name; // fill in the parts of the number the price doesn't depend on from what the RFQ says
    if (c.auto && burner) { const no = Schema.partNo(burner, pn, c); if (no.includes('*') && name.startsWith(no)) name = Schema.partNo(burner, pn, Object.fromEntries(FIELDS.map(f => [f, c[f] || s[f]]))) + name.slice(no.length); }
    fits.push({ ...c, name, hit, unknown: unk.map(u => u === LABEL.xv && Schema.gasValve(burner) ? 'Gas valve' : u) });
  }
  fits.sort((a, b) => a.unknown.length - b.unknown.length || b.hit - a.hit || (a.price == null) - (b.price == null));
  const top = fits[0] || null;
  const exact = !!(top && !top.unknown.length);
  // two equally good fits with different prices: say so rather than pick one
  const tie = top && fits.filter(x => x.unknown.length === top.unknown.length && x.hit === top.hit && x.price !== top.price).length > 0;
  const m = top && exact && !tie ? top : null;
  // more specific configurations that might apply if the unknown settings were known: shown so a too-general price isn't trusted blindly
  const alts = m ? fits.filter(x => x.unknown.length && x.price !== m.price).slice(0, 5) : [];
  return { match: m, exact, tie: !!tie, alts, candidates: fits.slice(0, 6), total: (list || []).length, sel: { ...s, ...Object.fromEntries(ex.map(e => [e.f, e.v])) } };
}

// ---------- cost adder rules: when an adder is put on a quote automatically ----------
// What a rule can look at. 'sel' fields come from the matched RFQ choices (same as the configurations); 'q' fields are the RFQ
// form boxes by id. Choice lists mirror the RFQ form's dropdowns (html/index.html DD); burner-specific ones (power, mode,
// UL class, Hz) are filled in by the admin page from the burner.
const OTHER = 'Other (see notes)';
const RULE_FIELDS = [
  { f: 'power', label: 'Power', type: 'choice', src: 'sel', burner: true },
  { f: 'hz', label: 'Frequency', type: 'choice', src: 'sel', burner: true },
  { f: 'mode', label: 'Firing mode', type: 'choice', src: 'sel', burner: true },
  { f: 'ul', label: 'UL class', type: 'choice', src: 'sel', burner: true },
  { f: 'ctl', label: 'Control', type: 'choice', src: 'sel', opts: CTL },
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
const OPW = { inc: 'includes', exc: 'doesn’t include', is: 'is', not: 'is not', '>': '>', '>=': '≥', '<': '<', '<=': '≤', '=': '=', has: 'contains', lacks: 'doesn’t contain', filled: 'is filled in', empty: 'is empty' };
const VALW = { ctl: { with: 'With control', without: 'Without control' }, xv: { with: 'with', without: 'without' }, tube: { short: '9″ or less', long: 'over 9″' }, hz: { 50: '50 Hz', 60: '60 Hz' } };
const describeRule = (r, burner) => !r || !r.conds || !r.conds.length ? '' : r.conds.map(c => { const bx = boxOf(burner, c.f), d = RF[c.f] || (bx ? { label: bx.label, type: BOXT[bx.type] } : { label: c.f });
  const one = v => (VALW[c.f] || {})[v] || (d.type === 'text' ? `“${v}”` : v), list = Array.isArray(c.v) ? c.v.map(one) : null;
  return list ? (c.op === 'not' ? (list.length === 2 ? `${d.label} is neither ${list[0]} nor ${list[1]}` : `${d.label} is none of ${list.join(', ')}`) : `${d.label} is ${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`) : `${d.label} ${OPW[c.op] || c.op}${c.v != null ? ' ' + one(c.v) : ''}`; }).join(r.when === 'any' ? ' or ' : ' and ');

// cost adders: extras put on top of a configuration's price (e.g. "Extended warranty", "CSD-1 controls"); { list } or { error }
const cleanCat = v => typeof v === 'string' ? txt(v.replace(/\s+/g, ' '), 40) : '';
function cleanAdders(list) {
  if (!Array.isArray(list) || list.length > 300) return { error: 'Send the list of cost adders (up to 300)' };
  const out = [], names = new Set(), ids = new Set();
  for (const a0 of list) {
    const a = a0 && typeof a0 === 'object' ? a0 : {}, gt = typeof a.gt === 'string' && /^[A-Z0-9][A-Z0-9-]{0,23}$/.test(a.gt) ? a.gt : '', name = gt || txt(a.name, 80); // gt: a gas train from the Gas trains tab; its name is the part number
    if (!name) return { error: 'Every cost adder needs a name' };
    if (names.has(name.toLowerCase())) return { error: `There are two cost adders called “${name}”` }; names.add(name.toLowerCase());
    const p = Number(String(a.price ?? '').replace(/[$,\s]/g, ''));
    const none = gt && String(a.price ?? '').trim() === ''; // a gas train can wait for its price
    if (!none && (String(a.price ?? '').trim() === '' || !isFinite(p) || Math.abs(p) > 1e8)) return { error: `${name}: enter the amount (use a minus sign for a deduct)` };
    const id = typeof a.id === 'string' && /^[a-f0-9]{8,16}$/.test(a.id) && !ids.has(a.id) ? a.id : crypto.randomBytes(5).toString('hex'); ids.add(id);
    const ru = cleanRule(a.rule, name); if (ru.error) return { error: ru.error };
    const cat = cleanCat(a.cat); // the category it's listed under, e.g. Panel
    out.push({ id, name, price: none ? null : Math.round(p * 100) / 100, note: txt(a.note, 300), ...(cat ? { cat } : {}), ...(gt ? { gt } : {}), ...(ru.rule ? { rule: ru.rule } : {}) });
  }
  return { list: out };
}
// one burner's stored pricing, whatever shape it was saved in (a plain list = configurations only, from before adders)
const entry = v => Array.isArray(v) ? { configs: v, adders: [] } : { configs: Array.isArray(v && v.configs) ? v.configs : [], adders: Array.isArray(v && v.adders) ? v.adders : [], ...(v && v.cols && typeof v.cols === 'object' ? { cols: v.cols } : {}), ...(v && v.pn && typeof v.pn === 'object' ? { pn: v.pn } : {}), ...(v && typeof v.at === 'string' ? { at: v.at } : {}) }; // at: when its prices last changed

// the burner's part number settings, only when they differ from the legend's; null = nothing to store
const cleanPN = (b, pn) => { const d = Schema.pnSet(b, null), p = Schema.pnSet(b, pn), o = {}; if (p.model !== d.model) o.model = p.model; if (p.v1 !== d.v1) o.v1 = p.v1; return Object.keys(o).length ? o : null; };
// names that build themselves are brought up to date with the settings; a name someone typed is left alone.
// (rows saved before part numbers have no mark: theirs is a built one if it is just the settings in words)
function syncNames(b, e) {
  const ex = cleanCols(b, e.cols).extra.map(x => x.f);
  for (const c of e.configs) { if (!c.auto && c.name !== (Schema.describe(b, c, ex) || 'Any configuration') && c.name !== oldWords(c)) continue; const n = Schema.autoName(b, e.pn, c, ex); if (c.name !== n) c.name = n; if (!c.auto) c.auto = 1; }
}
const oldWords = c => FIELDS.map(f => c[f] ? LABELS[f](c[f]) : '').filter(Boolean).join(' · ');

// ---------- Excel round-trip ----------
// settings as words in the sheet, and back
const MODEW = { 'on/off': 'On/Off', 'on/off-lfs': 'On/Off with LFS', 'low-high-low': 'Lo-Hi-Lo', modulating: 'Modulating' };
const LABELS = { ul: v => v || '', power: v => v || '', hz: v => v ? v + ' Hz' : '', mode: v => MODEW[v] || v || '', ctl: v => ({ with: 'With control', without: 'Without control' })[v] || '', pump: v => String(v || '').replace(/\s*\([^()]*\)$/, ''), xv: (v, b) => v ? (v === 'with' ? 'With ' : 'Without ') + Schema.xvWord(b) : '', tube: v => ({ short: '9" or less', long: 'Over 9"' })[v] || '' };
const blank = v => !String(v ?? '').trim() || /^any$/i.test(String(v).trim());
const PARSE = {
  power: (v, b) => { if (blank(v)) return ''; const t = String(v).trim().toLowerCase().replace(/\s+/g, ' '), hit = (b.power || []).find(p => p.toLowerCase() === t || p.toLowerCase().replace(/\s+/g, '') === t.replace(/\s+/g, '')); return hit || { bad: v }; },
  hz: v => blank(v) ? '' : /^50/.test(String(v).trim()) ? '50' : /^60/.test(String(v).trim()) ? '60' : { bad: v },
  mode: (v, b) => { if (blank(v)) return ''; const t = String(v).trim().toLowerCase(), hit = Object.entries(MODEW).find(([k, w]) => k === t || w.toLowerCase() === t || w.toLowerCase().replace(/-/g, ' ') === t.replace(/-/g, ' ')); return hit ? hit[0] : { bad: v }; },
  ul: v => { if (blank(v)) return ''; const t = String(v).trim().toLowerCase(), hit = Schema.UL_CLASSES.find(u => u.toLowerCase() === t); return hit || { bad: v }; },
  pump: (v, b) => { if (blank(v)) return ''; if (b.fuel !== 'oil') return { bad: v }; return findPump(v, pumpsOf(b)) || { bad: v }; },
  xv: (v, b) => blank(v) ? '' : !hasXV(b) ? { bad: v } : /without|^no\b/i.test(v) ? 'without' : /with|^yes\b/i.test(v) ? 'with' : { bad: v },
  ctl: v => blank(v) ? '' : /without|^no\b/i.test(v) ? 'without' : /with|^yes\b/i.test(v) ? 'with' : { bad: v },
  tube: v => { if (blank(v)) return ''; const t = String(v).toLowerCase(); return /over|more|long|>/.test(t) ? 'long' : /less|short|<|or under/.test(t) ? 'short' : tubeClass(v) || { bad: v }; },
};
const money = v => { const t = String(v ?? '').replace(/[$,\s]/g, '').replace(/^−/, '-').replace(/^\((.*)\)$/, '-$1'); if (!t) return null; const n = Number(t); return isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
function planImport(grid, all, burners, keyOf) {
  const norm = x => String(x ?? '').trim().toLowerCase();
  const hi = grid.findIndex(r => r && ['brand', 'burner', 'type', 'name', 'price'].every(h => r.some(c => norm(c) === h)));
  if (hi < 0) return { error: 'Couldn’t find the header row (Brand, Burner, Type, Name, Price). Start from the sheet downloaded from this page.' };
  const H = grid[hi].map(norm), col = h => H.findIndex(c => c === h || c.startsWith(h + ' ')), C = { brand: col('brand'), burner: col('burner'), type: col('type'), name: col('name'), power: col('power'), hz: col('frequency'), mode: col('firing mode'), ul: col('ul class'), ctl: col('control'), tube: col('air tube'), pump: col('pump'), xv: col('external valve'), price: col('price'), note: col('note'), cat: col('category'), id: col('id') };
  const byName = new Map(burners.map(b => [norm(b.brand) + '|' + norm(b.name), b])), result = {}, errors = [], changes = [], touched = new Map();
  const get = (r, k) => C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '';
  grid.slice(hi + 1).forEach((r, i) => {
    const row = hi + i + 2; if (!r || !r.some(c => String(c ?? '').trim())) return;
    const b = byName.get(norm(get(r, 'brand')) + '|' + norm(get(r, 'burner'))); if (!b) return errors.push(`Row ${row}: no burner called “${get(r, 'brand')} ${get(r, 'burner')}”`);
    const k = keyOf(b), type = /adder/i.test(get(r, 'type')) ? 'adders' : /config/i.test(get(r, 'type')) ? 'configs' : null;
    if (!type) return errors.push(`Row ${row}: Type must be “Configuration” or “Cost adder”`);
    const e = result[k] || (result[k] = JSON.parse(JSON.stringify(all[k] || { configs: [], adders: [] }))); touched.set(k, b);
    const id = get(r, 'id').replace(/[^a-f0-9]/gi, '').toLowerCase(), price = money(get(r, 'price')), name = get(r, 'name'), note = get(r, 'note');
    if (Number.isNaN(price)) return errors.push(`Row ${row}: “${get(r, 'price')}” isn’t a dollar amount`);
    const list = e[type]; let j = id ? list.findIndex(x => x.id === id) : -1; if (j < 0 && type === 'adders') j = list.findIndex(x => x.gt && norm(x.gt) === norm(name)); const label = `${b.brand} ${b.name}`;
    if (type === 'adders') {
      if (!name) return errors.push(`Row ${row}: the cost adder needs a name`); if (price === null && !(j >= 0 && list[j].gt)) return errors.push(`Row ${row}: ${name} needs an amount`);
      if (j >= 0) { const o = list[j], d = { ...o, name: o.gt || name, price, note }; if (C.cat >= 0) { const ct = cleanCat(get(r, 'cat')); if (ct) d.cat = ct; else delete d.cat; } // no Category column = leave categories alone
        if (o.price !== price) changes.push({ burner: label, kind: 'Cost adder', name, from: o.price, to: price });
        else if (o.name !== d.name || (o.note || '') !== note || (o.cat || '') !== (d.cat || '')) changes.push({ burner: label, kind: 'Cost adder', name, what: 'name, note or category' });
        list[j] = d; }
      else { list.push({ id: id || undefined, name, price, note, cat: get(r, 'cat') }); changes.push({ burner: label, kind: 'Cost adder', name, to: price, added: true }); }
      return;
    }
    const c = { name, price, note }; for (const f of FIELDS) { if (C[f] < 0) { c[f] = j >= 0 ? list[j][f] || '' : ''; continue; } /* a sheet from before this column existed */ const v = PARSE[f](get(r, f), b); if (v && typeof v === 'object') return errors.push(`Row ${row}: “${v.bad}” isn’t a ${f === 'hz' ? 'frequency' : f === 'ul' ? 'UL class' : f === 'tube' ? 'air tube choice' : f === 'pump' ? 'pump type' : f === 'xv' ? 'external valve choice' : f} this burner offers`); c[f] = v; }
    if (j >= 0) { const o = list[j], d = { ...o, ...c }; if (o.auto && name === o.name) d.name = ''; // still builds itself
      if (o.price !== price) changes.push({ burner: label, kind: 'Configuration', name: name || o.name, from: o.price, to: price });
      else if (FIELDS.some(f => (o[f] || '') !== (c[f] || '')) || o.name !== name || (o.note || '') !== note) changes.push({ burner: label, kind: 'Configuration', name: name || o.name, what: 'settings, name or note' });
      list[j] = d; }
    else { list.push({ ...c, name: name || '' }); changes.push({ burner: label, kind: 'Configuration', name: name || 'New configuration', to: price, added: true }); }
  });
  // every burner the sheet touched must still be valid
  for (const [k, b] of touched) {
    const e = result[k]; for (const c of e.configs) if (c.auto && (all[k] || { configs: [] }).configs.some(o => o.id === c.id && o.name === c.name) || c.name && (c.name === Schema.describe(b, c, []) || c.name === oldWords(c))) c.name = '';
    const cc = clean(b, e.configs, e.cols, e.pn); if (cc.error) { errors.push(`${b.brand} ${b.name}: ${cc.error}`); continue; }
    const aa = cleanAdders(e.adders); if (aa.error) { errors.push(`${b.brand} ${b.name}: ${aa.error}`); continue; }
    result[k] = { configs: cc.list, adders: aa.list, ...(e.cols ? { cols: e.cols } : {}), ...(e.pn ? { pn: e.pn } : {}) };
  }
  // a shared adder changed in the sheet changes on every burner that uses it
  const changed = new Map(), names = new Map(burners.map(b => [keyOf(b), `${b.brand} ${b.name}`]));
  for (const k of touched.keys()) for (const a of (result[k] || {}).adders || []) { const o = ((all[k] || {}).adders || []).find(x => x.id === a.id); if (!o || JSON.stringify(o) === JSON.stringify(a)) continue;
    const prev = changed.get(a.id); if (prev && JSON.stringify(prev) !== JSON.stringify(a)) errors.push(`“${a.name}” is shared by several burners but the sheet gives it different values; change it the same way on each row, or on one row only`); else changed.set(a.id, a); }
  for (const [k, e] of Object.entries(all)) {
    const cur = result[k] || e; if (!cur.adders.some(a => changed.has(a.id))) continue;
    const adders = cur.adders.map(a => { const c = changed.get(a.id); if (!c || JSON.stringify(a) === JSON.stringify(c)) return a;
      const o = e.adders.find(x => x.id === a.id); if (o && JSON.stringify(o) !== JSON.stringify(a)) return a; // changed on this row too (conflict reported above)
      changes.push({ burner: names.get(k) || k, kind: 'Cost adder', name: c.name, from: a.price, to: c.price, dup: true }); return { ...c }; });
    result[k] = { ...cur, adders };
  }
  return { changes, errors, result };
}

module.exports = { cleanPN, syncNames, PUMPS, OLDPUMPS, usePumps, pumpsOf, cleanCols, colSources, extraVal, FIELDS, choices, clean, cleanAdders, cleanCat, entry, match, tubeClass, ctlClass, RULE_FIELDS, OPS, ruleHolds, describeRule, LABELS, planImport };
