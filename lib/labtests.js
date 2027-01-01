// The lab's test log (lab-tests.json): one record per combination tried on an appliance. The readings are the points the application program
// looks for (trace of smoke, factory air setting, full air), kept as typed, so "Trace" or "<50" is fine.
'use strict';
const line = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const READ = [['l', 'Reading'], ['air', 'Air Setting'], ['co2', 'CO₂ %'], ['o2', 'O₂ %'], ['co', 'CO ppm'], ['sm', 'Smoke #'], ['of', 'Overfire Draft'], ['br', 'Breech Draft'], ['st', 'Stack °F']];
const pos = (v, what) => { const s = String(v ?? '').trim().replace(',', '.'); if (!s) return null; if (!/^\d*\.?\d+$|^\d+\.$/.test(s) || !(Number(s) > 0) || Number(s) > 1e5) throw new Error(`${what} has to be a number above zero`); return Number(s); };
// ---------- cell rules: what admins let each column take. { mode: 'list', list } | { mode: 'lib' } (ATCs in the library, people with an account) | { mode: 'num', min, max }
const RCOL = [['atc', 'ATC', 'lib'], ['model', 'Appliance'], ['fuel', 'Fuel'], ['target', 'Target Rate'], ['psi', 'Pump PSI'], ['noz', 'Nozzle GPH'], ['nozType', 'Nozzle Type'], ['rate', 'Firing Rate'], ['mp', 'Manifold Pressure'], ['head', 'Head Setting'], ...READ, ['tester', 'Tested By', 'lib']];
function cleanRules(b) {
  const rules = {};
  for (const [k, n, lib] of RCOL) {
    const u = b && b[k]; if (!u || !u.mode) continue;
    if (u.mode === 'lib' && lib) rules[k] = { mode: 'lib' };
    else if (u.mode === 'list') {
      const seen = new Set(), list = (Array.isArray(u.list) ? u.list : []).map(x => line(x, k === 'model' ? 200 : 60)).filter(x => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, 500);
      if (!list.length) return { error: `${n}: enter at least one thing that’s allowed, or set it back to Anything` };
      const bad = ['target', 'psi', 'noz', 'rate'].includes(k) && list.find(x => !(Number(x) > 0)); if (bad) return { error: `${n}: “${bad}” has to be a number above zero` };
      rules[k] = { mode: 'list', list };
    } else if (u.mode === 'num') {
      const g = v => { const t = String(v ?? '').trim().replace(',', '.'); return t === '' ? null : /^-?\d*\.?\d+$/.test(t) ? Number(t) : NaN; }, min = g(u.min), max = g(u.max);
      if (Number.isNaN(min) || Number.isNaN(max)) return { error: `${n}: the lowest and highest have to be numbers` };
      if (min !== null && max !== null && min > max) return { error: `${n}: the lowest is above the highest` };
      rules[k] = { mode: 'num', min, max };
    } else return { error: `${n}: pick what’s allowed` };
  }
  return { rules };
}
// "Trace" is between 0 and 1 smoke; "<50" counts as 50. The page reads them the same way (rdNum)
const rdNum = s => { s = String(s).trim().replace(',', '.'); if (/^trace$|^tr\.?$/i.test(s)) return .5; const m = /^[#<>~=≤≥ ]*(-?\d*\.?\d+)\s*(%|ppm)?$/i.exec(s); return m ? +m[1] : null; };
// holds a test to the rules, except for what was already in it. Returns what's wrong, or ''
function enforce(t, old, rules, lib) {
  const nm = new Map(RCOL.map(c => [c[0], c[1]])), one = (k, v) => {
    const u = rules[k]; if (!u || v === undefined || v === null || v === '') return { v };
    if (u.mode === 'num') { const n = rdNum(v), a = u.min, b = u.max; return n === null || a !== null && n < a || b !== null && n > b ? { e: `${nm.get(k)} has to be a number${a !== null && b !== null ? ` from ${a} to ${b}` : a !== null ? ` of ${a} or more` : b !== null ? ` of ${b} or less` : ''}` } : { v }; }
    const num = typeof v === 'number', m = (u.mode === 'lib' ? lib(k) : u.list).find(x => num ? Number(x) === v : x.toLowerCase() === String(v).toLowerCase());
    return m === undefined ? { e: `${nm.get(k)}: “${v}” isn’t one of the choices` } : { v: num ? v : m };
  };
  for (const [k] of RCOL) {
    if (READ.some(c => c[0] === k)) {
      const had = new Set(((old && old.read) || []).map(r => r[k]));
      for (const r of t.read) if (r[k] && !had.has(r[k])) { const q = one(k, r[k]); if (q.e) return q.e; r[k] = q.v; }
    } else if (k === 'atc') {
      if (t.atc && !(old && old.atc && old.atc.code === t.atc.code && old.burner === t.burner)) { const q = one(k, t.atc.code); if (q.e) return q.e; if (rules.atc && rules.atc.mode === 'lib' && !t.atc.id) return 'Pick the ATC from the library'; }
    } else if (t[k] && !(old && old[k] === t[k])) { const q = one(k, t[k]); if (q.e) return q.e; t[k] = q.v; }
  }
  return '';
}
// what was typed -> { test } or { error }. ctx: { fuelOf, atc(id), part(id), cat(id), req(id), hasImg, rules, lib(k, burner) }
function clean(b, old, ctx) {
  const burner = String(b.burner || '').toLowerCase(), t = { burner }; if (!ctx.fuelOf(burner) && !(old && old.burner === burner)) return { error: 'Pick a burner' };
  const gas = ctx.fuelOf(burner) === 'gas'; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) return { error: 'Enter the date of the test' }; t.date = b.date;
  for (const [k, n] of [['tester', 80], ['model', 200], ['fuel', 60], ['head', 80]]) t[k] = line(b[k], n);
  if (b.atcId) { if (old && old.atc && old.atc.id === b.atcId) t.atc = old.atc; // what was in it on the day stays, even if the combination is changed later
    else { const a = ctx.atc(String(b.atcId)); if (!a) return { error: 'That combination was deleted. Pick another.' }; if (a.burner !== burner) return { error: 'That combination is for a different burner' }; t.atc = { id: a.id, code: a.code, parts: a.parts.map(ctx.part).filter(Boolean).map(p => [ctx.cat(p.cat), p.pn || p.desc.split('\n')[0].slice(0, 60)]) }; } }
  else if (line(b.atcText, 60)) t.atc = { code: line(b.atcText, 60), parts: [] };
  if (b.req && b.req.id) { const r = old && old.req && old.req.id === b.req.id ? old.req : ctx.req(String(b.req.id)); if (!r) return { error: 'That lab request was deleted' }; t.req = { id: r.id, no: r.no }; }
  try { t.target = pos(b.target, 'The target firing rate'); if (gas) { t.rate = pos(b.rate, 'The firing rate'); t.mp = line(b.mp, 30); } else { t.noz = pos(b.noz, 'The nozzle size'); t.nozType = line(b.nozType, 60); t.nozN = [1, 2, 3].includes(Number(b.nozN)) ? Number(b.nozN) : 1; t.psi = pos(b.psi, 'The pump pressure'); } } catch (e) { return { error: e.message }; }
  t.read = (Array.isArray(b.read) ? b.read : []).slice(0, 30).map(r => Object.fromEntries(READ.map(([k]) => [k, line(r && r[k], k === 'l' || k === 'air' ? 60 : 20)]))).filter(r => b.sheet || READ.some(([k]) => k !== 'l' && r[k])); // the sheet keeps the rows that aren't filled in yet
  t.result = ['pass', 'fail'].includes(b.result) ? b.result : ''; t.notes = text(b.notes, 4000);
  const had = new Set(old ? old.images : []); t.images = [...new Set((Array.isArray(b.images) ? b.images : []).map(String))].filter(f => had.has(f) || ctx.hasImg(f)).slice(0, 12);
  for (const k of Object.keys(t)) if (t[k] === null) delete t[k];
  const why = enforce(t, old, ctx.rules || {}, k => ctx.lib(k, burner)); if (why) return { error: why };
  return { test: t };
}
const rate = t => t.noz && t.psi ? t.noz * (t.nozN || 1) * Math.sqrt(t.psi / 100) : t.rate || null;
// the same columns in the same order as the sheet on the page, so rows can be copied from one to the other
function sheet(tests, bn) {
  const any = r => READ.some(([k]) => k !== 'l' && r[k]);
  const rows = tests.flatMap(t => (t.read.some(any) ? t.read.filter(any) : [{}]).map(r => [t.date, bn(t.burner), t.atc ? t.atc.code : '', t.req ? t.req.no : '', t.model, t.fuel, t.target || '', t.psi || '', t.noz || '', t.nozN || '', t.nozType || '', rate(t) ? +rate(t).toFixed(2) : '', t.mp || '', t.head, ...READ.map(([k]) => r[k] || ''), { pass: 'Pass', fail: 'Fail' }[t.result] || '', t.notes, t.tester]));
  return { name: 'Tests', rows, cols: [['Date', 12], ['Burner', 12], ['ATC', 12], ['Lab Request', 15], ['Appliance', 24], ['Fuel', 14], ['Target Rate', 11], ['Pump PSI', 10], ['Nozzle GPH', 11], ['Nozzles', 9], ['Nozzle Type', 16], ['Firing Rate', 11], ['Manifold Pressure', 17], ['Head Setting', 14], ...READ.map(([k, n]) => [n, k === 'l' ? 26 : 13]), ['Result', 9], ['Notes', 44], ['Tested By', 18]] };
}
module.exports = { clean, cleanRules, sheet, READ };
