// Burner pricing: each burner has a list of "configurations" (a set of choices from its own settings:
// power, 50/60 Hz, firing mode, UL class, with/without control, air tube 9" or less / over 9") with a flat price. When a quote is made, the RFQ's
// choices are matched to the closest configuration so the price can be filled in automatically.
'use strict';
const crypto = require('crypto');
const Schema = require('../html/schema.js');

const FIELDS = ['power', 'hz', 'mode', 'ul', 'ctl', 'tube'];
const LABEL = { power: 'Power', hz: 'Frequency', mode: 'Firing mode', ul: 'UL class', ctl: 'Control', tube: 'Air tube length' };
const CTL = ['with', 'without'], TUBE = ['short', 'long']; // tube: short = 9" or less, long = over 9"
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

// what each field can be set to for this burner ('' = any)
function choices(b) {
  const power = (b.power || []).filter(p => p !== 'no power');
  const hz50 = b.hz50 === true ? power.filter(p => Schema.HZ50.includes(p)) : Array.isArray(b.hz50) ? b.hz50 : [];
  const ul = Array.isArray(b.variants) && b.variants.length ? b.variants.map(v => v.ul) : Schema.UL_CLASSES.slice();
  return { power, hz: hz50.length ? ['60', '50'] : [], hz50, mode: (b.modes || []).slice(), ul, ctl: CTL.slice(), tube: TUBE.slice() };
}

// tidy and check one burner's configurations; returns { list } or { error }
function clean(b, list) {
  if (!Array.isArray(list) || list.length > 300) return { error: 'Send the list of configurations' };
  const ch = choices(b), out = [], seen = new Map(), ids = new Set();
  for (const [i, c0] of list.entries()) {
    const c = c0 && typeof c0 === 'object' ? c0 : {};
    const name = txt(c.name, 80) || `Configuration ${i + 1}`;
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
    o.tube = TUBE.includes(c.tube) ? c.tube : tubeClass(c.tube); // (older saves had an exact length)
    if (c.price === '' || c.price == null) o.price = null;
    else {
      const p = Number(String(c.price).replace(/[$,\s]/g, ''));
      if (!isFinite(p) || p < 0 || p > 1e8) return { error: `${name}: the price must be a dollar amount` };
      o.price = Math.round(p * 100) / 100;
    }
    o.note = txt(c.note, 300);
    const sig = FIELDS.map(f => o[f]).join('|');
    if (seen.has(sig)) return { error: `“${seen.get(sig)}” and “${name}” have exactly the same settings. Change one of them or delete it.` };
    seen.set(sig, name); out.push(o);
  }
  return { list: out };
}

// sel: the RFQ's choices, { power, hz, mode, ul, tube }; '' = not known.
// A configuration fits if none of its settings contradicts the RFQ. The best one is the most specific
// configuration that needs no guessing (every setting it has is confirmed by the RFQ).
function match(list, sel, burner) {
  const s = {}; for (const f of FIELDS) s[f] = txt(sel && sel[f], 40);
  if (s.tube && !TUBE.includes(s.tube)) s.tube = tubeClass(s.tube);
  if (s.ctl && !CTL.includes(s.ctl)) s.ctl = ctlClass(s.ctl, s.ctl);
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
    if (!bad) fits.push({ ...c, hit, unknown: unk });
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
// UL class, Hz) are filled in by the admin page from the burner.
const OTHER = 'Other (see notes)';
const RULE_FIELDS = [
  { f: 'power', label: 'Power', type: 'choice', src: 'sel', burner: true },
  { f: 'hz', label: 'Frequency', type: 'choice', src: 'sel', burner: true },
  { f: 'mode', label: 'Firing mode', type: 'choice', src: 'sel', burner: true },
  { f: 'ul', label: 'UL class', type: 'choice', src: 'sel', burner: true },
  { f: 'ctl', label: 'Control', type: 'choice', src: 'sel', opts: CTL },
  { f: 'tube', label: 'Air tube (9″ or less / over 9″)', type: 'choice', src: 'sel', opts: TUBE },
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
function cleanRule(r0, name) {
  if (r0 == null || r0 === '') return { rule: null };
  const r = typeof r0 === 'object' ? r0 : {}, conds = [];
  for (const c of Array.isArray(r.conds) ? r.conds.slice(0, 20) : []) {
    if (c && typeof c.f === 'string' && /^q-x[a-z0-9]{3,12}$/.test(c.f)) { // one of the burner's own boxes
      const all = [...new Set(Object.values(OPS).flat())]; if (!all.includes(c.op)) return { error: `${name}: pick how the box is checked` };
      const v = txt(c.v, 120); if (!v && c.op !== 'filled' && c.op !== 'empty') return { error: `${name}: a condition on an RFQ box needs a value` };
      conds.push(c.op === 'filled' || c.op === 'empty' ? { f: c.f, op: c.op } : { f: c.f, op: c.op, v }); continue;
    }
    const d = RF[c && c.f]; if (!d) return { error: `${name}: pick what each rule checks` };
    if (!OPS[d.type].includes(c.op)) return { error: `${name}: pick how “${d.label}” is checked` };
    let v = txt(c.v, 120);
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
        return c.op === 'is' ? part === c.v : c.op === 'not' ? part !== c.v : c.op === 'inc' ? feats.includes(c.v) : !feats.includes(c.v); }
      if (t === 'number') { const n = num(raw), v = Number(c.v); if (n == null) return false;
        return c.op === '>' ? n > v : c.op === '>=' ? n >= v : c.op === '<' ? n < v : c.op === '<=' ? n <= v : n === v; }
      if (t === 'choice') return c.op === 'is' ? raw === c.v : raw !== c.v;
      return c.op === 'has' ? raw.toLowerCase().includes(String(c.v).toLowerCase()) : !raw.toLowerCase().includes(String(c.v).toLowerCase()); }
    const d = RF[c.f]; if (!d) return false;
    const raw = d.src === 'sel' ? (s || {})[d.f] || '' : String(f[d.q] ?? '').replace(/\s*\(std\)\s*$/, '').trim();
    if (d.type === 'choice') { if (!raw) return false; return c.op === 'is' ? raw === c.v : raw !== c.v; }
    if (d.type === 'number') { const n = num(raw), v = Number(c.v); if (n == null) return false;
      return c.op === '>' ? n > v : c.op === '>=' ? n >= v : c.op === '<' ? n < v : c.op === '<=' ? n <= v : n === v; }
    const t = raw.toLowerCase();
    return c.op === 'filled' ? !!t : c.op === 'empty' ? !t : c.op === 'has' ? t.includes(String(c.v).toLowerCase()) : !t.includes(String(c.v).toLowerCase());
  };
  return rule.when === 'any' ? rule.conds.some(one) : rule.conds.every(one);
}
const OPW = { inc: 'includes', exc: 'doesn’t include', is: 'is', not: 'is not', '>': '>', '>=': '≥', '<': '<', '<=': '≤', '=': '=', has: 'contains', lacks: 'doesn’t contain', filled: 'is filled in', empty: 'is empty' };
const VALW = { ctl: { with: 'With control', without: 'Without control' }, tube: { short: '9″ or less', long: 'over 9″' }, hz: { 50: '50 Hz', 60: '60 Hz' } };
const describeRule = (r, burner) => !r || !r.conds || !r.conds.length ? '' : r.conds.map(c => { const bx = boxOf(burner, c.f), d = RF[c.f] || (bx ? { label: bx.label, type: BOXT[bx.type] } : { label: c.f });
  return `${d.label} ${OPW[c.op] || c.op}${c.v != null ? ' ' + ((VALW[c.f] || {})[c.v] || (d.type === 'text' ? `“${c.v}”` : c.v)) : ''}`; }).join(r.when === 'any' ? ' or ' : ' and ');

// cost adders: extras put on top of a configuration's price (e.g. "Extended warranty", "CSD-1 controls"); { list } or { error }
function cleanAdders(list) {
  if (!Array.isArray(list) || list.length > 100) return { error: 'Send the list of cost adders' };
  const out = [], names = new Set(), ids = new Set();
  for (const a0 of list) {
    const a = a0 && typeof a0 === 'object' ? a0 : {}, name = txt(a.name, 80);
    if (!name) return { error: 'Every cost adder needs a name' };
    if (names.has(name.toLowerCase())) return { error: `There are two cost adders called “${name}”` }; names.add(name.toLowerCase());
    const p = Number(String(a.price ?? '').replace(/[$,\s]/g, ''));
    if (String(a.price ?? '').trim() === '' || !isFinite(p) || Math.abs(p) > 1e8) return { error: `${name}: enter the amount (use a minus sign for a deduct)` };
    const id = typeof a.id === 'string' && /^[a-f0-9]{8,16}$/.test(a.id) && !ids.has(a.id) ? a.id : crypto.randomBytes(5).toString('hex'); ids.add(id);
    const ru = cleanRule(a.rule, name); if (ru.error) return { error: ru.error };
    out.push({ id, name, price: Math.round(p * 100) / 100, note: txt(a.note, 300), ...(ru.rule ? { rule: ru.rule } : {}) });
  }
  return { list: out };
}
// one burner's stored pricing, whatever shape it was saved in (a plain list = configurations only, from before adders)
const entry = v => Array.isArray(v) ? { configs: v, adders: [] } : { configs: Array.isArray(v && v.configs) ? v.configs : [], adders: Array.isArray(v && v.adders) ? v.adders : [] };

module.exports = { FIELDS, choices, clean, cleanAdders, entry, match, tubeClass, ctlClass, RULE_FIELDS, OPS, ruleHolds, describeRule };
