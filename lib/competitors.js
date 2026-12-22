// Other makers' burners, and the matcher that suggests what we sell instead (Admin → Cross-reference → Suggested matches).
// Published firing rates only: oil in GPH, gas in MBH. lo/hi = lowest fire to highest fire; hl = the lowest HIGH fire, where the maker gives it.
// lo null = the maker publishes only a maximum. Left out on purpose: premix burners (Carlin G3B, Power Flame Nova Plus, Riello premix), gas/oil
// combination burners (Carlin 702G/O, Riello RLS, Power Flame C-GO) and DC burners.
'use strict';
const ON = ['on/off'], LHL = ['low-high-low'], MOD = ['low-high-low', 'modulating'], ALL = ['on/off', 'low-high-low', 'modulating'];
const S = {
  cat: ['Carlin catalog 49', 'https://carlincombustion.com/wp-content/uploads/2013/10/CATALOG49_052013.pdf'],
  c102: ['Carlin 102CRD page', 'https://carlincombustion.com/products/102crd-residential-oil-burner/'],
  ez: ['Carlin EZ page', 'https://carlincombustion.com/products/ez-1-residential-oil-burner/'],
  c601: ['Carlin 601CRD data sheet', 'https://carlincombustion.com/wp-content/uploads/MN601C-090711.pdf'],
  c702: ['Carlin 702CRD page', 'https://carlincombustion.com/702crd/'],
  ezg: ['Carlin EZGas Pro brochure', 'https://carlincombustion.com/wp-content/uploads/EZ-Gas-Pro-Brochure-web-033020.pdf'],
  g201: ['Carlin 201GAS page', 'https://carlincombustion.com/gas-oil-burner-products/commercial-burners-gas-fired/201-gas-burner/'],
  g301: ['Carlin 301GAS page', 'https://carlincombustion.com/301-gas/'],
  rf3: ['Riello 40 F3/F5 manual', 'https://cdn.shopify.com/s/files/1/0785/5895/3645/files/Riello_40_F3_F5.pdf'],
  rf10: ['Riello 40 F10 manual', 'https://www.sidharvey.com/documents/UNI-79694_Inst.pdf'],
  rf15: ['Riello 40-Series ratings (SupplyHouse)', 'https://www.supplyhouse.com/Riello-F-3-Oil-Burner-B-3-B-4-4190000-p'],
  rf20: ['Riello 40 F20 manual', 'https://www.sidharvey.com/documents/3726512.pdf'],
  rbf: ['Riello BF3/BF5 manual', 'https://www.riello.com/north-america/products/burners?action=download&id=C8511399-c1840e198ec7f30287ce9739d4525b71'],
  rg: ['Riello 40-Series gas sheet', 'https://www.sidharvey.com/documents/C8554115.pdf'],
  rl: ['Riello RL 28-38-50 manual', 'http://www.peconet.com/products/RielloEclipseBulletins/RL28-38-50_manual-2.pdf'],
  rlb: ['Riello RL 70-100-130 manual', 'http://peconet.com/products/RielloEclipseBulletins/RL70-100-130_manual-2.pdf'],
  rlm: ['Riello RL 28-38-50/M manual', 'https://www.riello.com/north-america/products/burners?action=download&id=C9512310-a9c10b5bc9c9778c486b4f09bcefd74d'],
  rlbm: ['Riello RL 70-100-130/M manual', 'https://www.riello.com/north-america/products/burners?action=download&id=C9515210-c184456e2a6c54b93da349f68d14ae17'],
  rs: ['Riello RS/M product range', 'https://device.report/riello/rs-28'],
  rsb: ['Riello RS 70-100-130/M manual', 'http://www.peconet.com/products/RielloEclipseBulletins/RS70-100-130M_manual.pdf'],
  pc: ['Power Flame C manual', 'https://powerflame.com/wp-content/uploads/2023/04/C-Installation.pdf'],
  pj: ['Power Flame JA manual', 'https://powerflame.com/wp-content/uploads/2023/04/JA-Installation.pdf'],
};
const C = (brand, model, fuel, lo, hi, modes, src, o) => ({ brand, model, fuel, lo, hi, modes, src: S[src], ...o });
const LIST = [
  C('Carlin', 'EZ-1', 'oil', 0.5, 1.65, ON, 'ez'), C('Carlin', 'EZ-2', 'oil', 1.5, 2.25, ON, 'ez'), C('Carlin', 'EZ-3', 'oil', 2, 2.5, ON, 'ez'),
  C('Carlin', '99FRD', 'oil', 0.5, 3, ON, 'cat'), C('Carlin', '100CRD', 'oil', 0.5, 2.25, ON, 'cat'), C('Carlin', '102CRD', 'oil', 2, 4.5, ON, 'c102'),
  C('Carlin', '201CRD', 'oil', 2.5, 5.5, ON, 'cat'), C('Carlin', '301CRD', 'oil', 3, 7, ON, 'cat'), C('Carlin', '601CRD', 'oil', 6, 13.2, ON, 'c601'),
  C('Carlin', '701CRD', 'oil', 3.6, 13.2, LHL, 'cat', { hl: 6 }), C('Carlin', '702CRD', 'oil', 3.5, 13, LHL, 'c702', { hl: 6 }), C('Carlin', '801CRD', 'oil', 6.6, 19.8, LHL, 'cat', { hl: 11.4 }),
  C('Carlin', '1050FFD', 'oil', 9, 25, LHL, 'cat', { hl: 15 }), C('Carlin', '1150FFD', 'oil', 12, 35, LHL, 'cat', { hl: 20 }),
  C('Carlin', 'EZGas Pro', 'gas', 50, 275, ON, 'ezg', { also: ['EZ-Gas', 'EZGas'], conv: true }), C('Carlin', '201GAS', 'gas', 150, 399, ON, 'g201'), C('Carlin', '301GAS', 'gas', 401, 1100, ON, 'g301'),
  C('Carlin', '601GAS', 'gas', 700, 1500, ON, 'cat'), C('Carlin', '702GAS', 'gas', 490, 1600, LHL, 'cat', { hl: 840 }),
  C('Riello', '40 F3', 'oil', 0.5, 0.95, ON, 'rf3', { also: ['F3'] }), C('Riello', '40 F5', 'oil', 0.75, 1.65, ON, 'rf3', { also: ['F5'] }), C('Riello', '40 F10', 'oil', 1.45, 2.95, ON, 'rf10', { also: ['F10'] }),
  C('Riello', '40 F15', 'oil', 2.55, 5.75, ON, 'rf15', { also: ['F15'] }), C('Riello', '40 F20', 'oil', 3.5, 6.4, ON, 'rf20', { also: ['F20'] }),
  C('Riello', '40 BF3', 'oil', 0.5, 0.95, ON, 'rbf', { also: ['BF3'] }), C('Riello', '40 BF5', 'oil', 0.75, 1.65, ON, 'rbf', { also: ['BF5'] }),
  C('Riello', 'RL 28/2', 'oil', 2.6, 9, LHL, 'rl', { hl: 4.5, also: ['RL28'] }), C('Riello', 'RL 38/2', 'oil', 3.2, 12.2, LHL, 'rl', { hl: 6.4, also: ['RL38'] }), C('Riello', 'RL 50/2', 'oil', 4, 16, LHL, 'rl', { hl: 8, also: ['RL50'] }),
  C('Riello', 'RL 70/2', 'oil', 6.9, 22.4, LHL, 'rlb', { hl: 12.8, also: ['RL70'] }), C('Riello', 'RL 100/2', 'oil', 9.6, 32, LHL, 'rlb', { hl: 19.2, also: ['RL100'] }), C('Riello', 'RL 130/2', 'oil', 13.1, 41.6, LHL, 'rlb', { hl: 25.6, also: ['RL130'] }),
  C('Riello', 'RL 28/M', 'oil', 2.4, 9, MOD, 'rlm', { hl: 4.5 }), C('Riello', 'RL 38/M', 'oil', 2.7, 12.2, MOD, 'rlm', { hl: 6.4 }), C('Riello', 'RL 50/M', 'oil', 3.5, 16, MOD, 'rlm', { hl: 8 }),
  C('Riello', 'RL 70/M', 'oil', 5.4, 22.4, MOD, 'rlbm', { hl: 12.8 }), C('Riello', 'RL 100/M', 'oil', 9, 32, MOD, 'rlbm', { hl: 19.2 }), C('Riello', 'RL 130/M', 'oil', 11.2, 41.6, MOD, 'rlbm', { hl: 25.6 }),
  C('Riello', '40 G120', 'gas', 38, 120, ON, 'rg', { also: ['G120'] }), C('Riello', '40 G200', 'gas', 70, 200, ON, 'rg', { also: ['G200'] }), C('Riello', '40 G400', 'gas', 170, 400, ON, 'rg', { also: ['G400'] }),
  C('Riello', '40 G750', 'gas', 250, 750, ON, 'rg', { also: ['G750'] }), C('Riello', '40 G900', 'gas', 250, 900, LHL, 'rg', { hl: 360, also: ['G900'] }),
  C('Riello', 'RS 28/M', 'gas', 198, 1232, MOD, 'rs', { also: ['RS28'] }), C('Riello', 'RS 38/M', 'gas', 266, 1665, MOD, 'rs', { also: ['RS38'] }), C('Riello', 'RS 50/M', 'gas', 321, 2201, MOD, 'rs', { also: ['RS50'] }),
  C('Riello', 'RS 70/M', 'gas', 512, 3084, MOD, 'rsb', { hl: 1761, also: ['RS70'] }), C('Riello', 'RS 100/M', 'gas', 568, 4405, MOD, 'rsb', { hl: 2644, also: ['RS100'] }), C('Riello', 'RS 130/M', 'gas', 607, 5545, MOD, 'rsb', { hl: 3521, also: ['RS130'] }),
  ...[['J15A-10', 700], ['J30A-10', 1075], ['J30A-12', 1260], ['J50A-15', 2200]].map(([m, hi]) => C('Power Flame', `${m} / JR${m.slice(1)}`, 'gas', null, hi, ALL, 'pj', { also: [m, 'JR' + m.slice(1), m.split('-')[0], 'JR' + m.slice(1).split('-')[0]] })),
  ...[['C1-G-10', 980], ['C1-G-12', 1360], ['C2-G-15', 2200], ['C2-G-20A', 2500], ['C2-G-20B', 3080], ['C3-G-20', 4200], ['C3-G-25', 4718], ['C3-G-25B', 5250], ['C4-G-25', 6300], ['C4-G-30', 7840], ['C5-G-30', 10500], ['C6-G-30', 14215], ['C7-G-30', 17000], ['C8-G-30', 19100]]
    .map(([m, hi]) => C('Power Flame', m, 'gas', null, hi, ALL, 'pc')),
  ...[['C1-O', 9.7], ['C2-OA', 15.7], ['C2-OB', 22], ['C3-O', 33.7], ['C3-OB', 37.5], ['C4-OA', 45], ['C4-OB', 56], ['C5-O', 75], ['C6-O', 101.5], ['C7-O', 121.4], ['C8-O', 136.4]]
    .map(([m, hi]) => C('Power Flame', m, 'oil', null, hi, ALL, 'pc', { also: [m + 'S'] })),
];

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const key = c => norm(c.brand) + '|' + norm(c.model);
// already in the cross-reference list? A listed model can name several ("F3 / F5")
const listed = (c, xs) => { const names = new Set([c.model, ...(c.also || [])].map(norm));
  return xs.some(x => norm(x.brand).startsWith(norm(c.brand)) && [x.model, ...String(x.model).split(/,|&| \/ | or /)].some(m => names.has(norm(m)))); };

// how well a firing mode of ours stands in for one of theirs
const FIT = { 'on/off': { 'on/off': 1, 'on/off-lfs': 1, 'low-high-low': .75, modulating: .65 }, 'low-high-low': { 'on/off': .6, 'on/off-lfs': .65, 'low-high-low': 1, modulating: .9 }, modulating: { 'on/off': .45, 'on/off-lfs': .5, 'low-high-low': .7, modulating: 1 } };
const modeFit = (theirs, ours) => theirs.reduce((t, m) => t + Math.max(0, ...ours.map(o => (FIT[m] || {})[o] || 0)), 0) / theirs.length;
const RES = /residential|conversion/, COM = /commercial|industrial/; // our application tags
const r1 = n => Math.round(n * 100) / 100, u = f => f === 'oil' ? 'GPH' : 'MBH', nf = n => r1(n).toLocaleString('en-US');

function match(c, burners, keyOf) {
  const lo = c.hl || c.lo || c.hi / 2, hi = c.hi, L = Math.log, span = L(hi / lo), small = hi <= (c.fuel === 'oil' ? 3 : 300);
  const cover = list => { let t = 0, at = lo; for (const b of [...list].sort((x, y) => x.min - y.min)) { const a = Math.max(at, b.min), z = Math.min(hi, b.max); if (z > a) { t += L(z / a); at = z; } } return t / span; };
  const cand = burners.filter(b => b.fuel === c.fuel && !b.discontinued && !b.phaseOut && b.min > 0 && b.max > b.min
      && (b.power || []).some(p => /VAC/.test(p)) && (b.applications || []).some(a => RES.test(a) || COM.test(a)))
    .map(b => { const cov = cover([b]), mode = modeFit(c.modes, b.modes || []), ap = b.applications || [];
      const app = (small ? ap.some(a => RES.test(a)) : ap.some(a => COM.test(a))) ? 1 : .8, first = (small && /wash|road/.test(ap[0] || '')) || /^comet\b/i.test(b.name) ? .85 : 1, /* a Comet's head type isn't confirmed, so it ranks lower */ conv = c.conv && ap.includes('oil-to-gas conversion') ? 1.1 : 1;
      return { b, k: keyOf(b), cov, mode, score: (cov * .55 + Math.min(1, b.max / hi) * .2 + Math.min(1, hi / b.max) * .25) * mode * app * first * conv }; })
    .filter(x => x.cov >= .3 && (x.b.max >= hi * .8 || burners.some(b => b.fuel === c.fuel && b.max >= hi * .8))).sort((x, y) => y.score - x.score);
  if (!cand.length || !cand.some(x => x.b.max >= hi * .8)) { /* more than 20% short isn't a replacement */ const big = Math.max(0, ...burners.filter(b => b.fuel === c.fuel).map(b => b.max));
    return { none: true, options: [], pick: [], fit: 'none', why: [hi > big ? `Fires up to ${nf(hi)} ${u(c.fuel)}; our largest ${c.fuel} burner stops at ${nf(big)}` : 'Nothing we sell covers its firing range'] }; }
  const pick = [cand[0]];
  if (cand[0].cov < .75) { const more = cand.slice(1).map(x => ({ x, add: cover([cand[0].b, x.b]) - cand[0].cov })).filter(y => y.add >= .12 && y.x.mode >= cand[0].mode - .25).sort((p, q) => q.add - p.add || q.x.score - p.x.score)[0]; if (more) pick.push(more.x); }
  const tot = cover(pick.map(x => x.b)), why = [], top = Math.max(...pick.map(x => x.b.max)), bot = Math.min(...pick.map(x => x.b.min)), modes = new Set(pick.flatMap(x => x.b.modes || []));
  if (top < hi * .97) why.push(`Ours stops at ${nf(top)} ${u(c.fuel)}; theirs goes to ${nf(hi)}`);
  if (c.lo && bot > lo * 1.1) why.push(`Ours starts at ${nf(bot)} ${u(c.fuel)}; ${c.hl ? 'their high fire starts at' : 'theirs fires down to'} ${nf(lo)}`);
  if (c.modes.includes('modulating') && !modes.has('modulating')) why.push(`Theirs ${c.modes.includes('on/off') ? 'can modulate' : 'modulates'}; ours is ${modes.has('low-high-low') ? 'low-high-low' : 'on/off'}`);
  else if (c.modes.includes('low-high-low') && !modes.has('low-high-low') && !modes.has('modulating')) why.push(`Theirs ${c.modes.includes('on/off') ? 'can be' : 'is'} low-high-low; ours is on/off`);
  else if (c.modes.length === 1 && c.modes[0] === 'on/off' && !modes.has('on/off') && !modes.has('on/off-lfs')) why.push('Theirs is on/off; ours is low-high-low or modulating');
  if (!c.lo) why.push('Matched on its maximum: the maker doesn’t publish a minimum');
  if (pick.some(x => /^comet\b/i.test(x.b.name))) why.push('Check the Comet’s head type: its maker’s pages don’t say if it’s premix');
  return { none: false, pick: pick.map(x => x.k), options: [...new Set([...pick, ...cand.slice(0, 4)])].slice(0, 5).map(x => x.k), fit: tot >= .93 && !why.length ? 'good' : 'check', why };
}
function suggest(burners, xs, keyOf) {
  return LIST.filter(c => !listed(c, xs)).map(c => ({ key: key(c), brand: c.brand, model: c.model, fuel: c.fuel, lo: c.lo, hi: c.hi, modes: c.modes, src: c.src, ...match(c, burners, keyOf) }));
}
module.exports = { LIST, suggest, key };
