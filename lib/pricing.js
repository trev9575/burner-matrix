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
    out.push({ id, name, price: Math.round(p * 100) / 100, note: txt(a.note, 300) });
  }
  return { list: out };
}
// one burner's stored pricing, whatever shape it was saved in (a plain list = configurations only, from before adders)
const entry = v => Array.isArray(v) ? { configs: v, adders: [] } : { configs: Array.isArray(v && v.configs) ? v.configs : [], adders: Array.isArray(v && v.adders) ? v.adders : [] };

module.exports = { FIELDS, choices, clean, cleanAdders, entry, match, tubeClass, ctlClass };
