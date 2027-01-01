// Minimal .xlsx reader (no dependencies): the first worksheet as rows of cell text.
// Handles what Excel, LibreOffice and Google Sheets write: zip with deflate, shared strings, inline strings, numbers, booleans.
'use strict';
const zlib = require('zlib');

function unzip(buf) { // -> Map(name -> Buffer)
  const files = new Map();
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not an Excel (.xlsx) file');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged .xlsx file');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28), data = buf.slice(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
    if (/\.(xml|rels)$/.test(name)) files.set(name, method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 200 * 1024 * 1024 }) : data);
    p += 46 + nlen + xlen + clen;
  }
  return files;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
const texts = x => [...x.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join('');
const colIdx = ref => { const m = /^([A-Z]+)/.exec(ref); let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

function readFirstSheet(buf) {
  const f = unzip(buf);
  const ss = f.has('xl/sharedStrings.xml') ? [...f.get('xl/sharedStrings.xml').toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1])) : [];
  // the first sheet in workbook order
  let sheet = 'xl/worksheets/sheet1.xml';
  try {
    const wb = f.get('xl/workbook.xml').toString('utf8'), rels = f.get('xl/_rels/workbook.xml.rels').toString('utf8');
    const rid = (/<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || [])[1], tgt = rid && (new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels) || new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels) || [])[1];
    if (tgt) sheet = tgt.startsWith('/') ? tgt.slice(1) : 'xl/' + tgt.replace(/^\.\//, '');
  } catch {}
  if (!f.has(sheet)) throw new Error('No worksheet found in the file');
  return sheetRows(f.get(sheet).toString('utf8'), ss);
}
function sheetRows(xml, ss) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rn = +((/\br="(\d+)"/.exec(rm[1] || rm[3] || '') || [])[1] || rows.length + 1), row = [];
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1], body = cm[2] || '', ref = (/\br="([A-Z]+\d+)"/.exec(a) || [])[1], t = (/\bt="(\w+)"/.exec(a) || [])[1] || 'n';
      const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
      let val = '';
      if (t === 's') val = ss[+v] ?? ''; else if (t === 'inlineStr') val = texts(body); else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE'; else if (v !== undefined) val = unxml(v);
      row[ref ? colIdx(ref) : row.length] = val;
    }
    rows[rn - 1] = Array.from(row, x => x ?? '');
  }
  return Array.from(rows, r => r || []);
}
// every visible sheet as plain values, numbers as they're stored (not as they're shown) -> [{ name, rows }]
function readSheets(buf) {
  const f = unzip(buf), str = n => f.has(n) ? f.get(n).toString('utf8') : '', at = (s, a) => unxml((new RegExp(`(?:^|\\s)${a}="([^"]*)"`).exec(s) || [])[1] || ''), ss = [...str('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]));
  const rels = new Map([...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map(m => [at(m[0], 'Id'), at(m[0], 'Target')])), out = [];
  for (const m of str('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) { if (/state="(very)?hidden"/i.test(m[0]) || out.length >= 40) continue; const t = rels.get(at(m[0], 'r:id')) || '', file = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); if (f.has(file)) out.push({ name: at(m[0], 'name'), rows: sheetRows(str(file), ss) }); }
  if (!out.length) throw new Error('No worksheet found in the file'); return out;
}
// CSV (in case someone saves the sheet as CSV), or tab-separated text pasted from Excel. A quote only opens a quoted cell at its start (7" tube is just text)
function readCsv(text, sep = ',') {
  const rows = []; let row = [], cell = '', q = false; text = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true; else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
// Every visible sheet for looking at on screen: numbers, dates, money and percents shown the way the workbook formats them. -> [{ name, rows, total }]
const DATES = new Set([14, 15, 16, 17, 22]), TIMES = new Set([18, 19, 20, 21, 45, 46, 47]), BUILTIN = { 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '$#,##0', 6: '$#,##0', 7: '$#,##0.00', 8: '$#,##0.00', 9: '0%', 10: '0.00%', 37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 44: '$#,##0.00' };
function show(v, id, code, d1904) {
  const n = Number(v); if (v === '' || !isFinite(n)) return v; const c = String(code || BUILTIN[id] || '').split(';')[0], bare = c.replace(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*./g, '');
  const date = DATES.has(id) || /[yd]/i.test(bare) || (/m/i.test(bare) && !/[h0#]/i.test(bare)), time = id === 22 || TIMES.has(id) || /[hs]/i.test(bare);
  if ((date || time) && n >= 0 && n < 2958466) { const t = new Date(Math.round((n + (d1904 ? 1462 : 0) - 25569) * 86400) * 1000), h = t.getUTCHours(), mm = String(t.getUTCMinutes()).padStart(2, '0'), ds = `${t.getUTCMonth() + 1}/${t.getUTCDate()}/${t.getUTCFullYear()}`, ts = `${h % 12 || 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`; return date && time ? `${ds} ${ts}` : date ? ds : ts; }
  if (!/[0#]/.test(bare)) return String(Number(n.toPrecision(12)));
  const dec = (/\.([0#?]+)/.exec(bare) || [, ''])[1], pc = /%/.test(bare), o = { minimumFractionDigits: Math.min(20, dec.replace(/[^0]/g, '').length), maximumFractionDigits: Math.min(20, dec.length), useGrouping: /,/.test(bare) }; if (/E[+-]/i.test(bare)) return String(n);
  const cur = (/\[\$([^\]-]*)/.exec(c) || [])[1] || (/\$/.test(bare) || /"\$"|\\\$/.test(c) ? '$' : ''), x = pc ? n * 100 : n; return (x < 0 ? '-' : '') + cur + Math.abs(x).toLocaleString('en-US', o) + (pc ? '%' : '');
}
// colors: rgb, one of the theme's (with a tint) or the old numbered palette -> '#rrggbb' or ''
const PALETTE = '000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 800000 008000 000080 808000 800080 008080 c0c0c0 808080 9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff 000080 ff00ff ffff00 00ffff 800080 800000 008080 0000ff 00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99 3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(' ');
const attr = (s, a) => unxml((new RegExp(`(?:^|[\\s])${a}="([^"]*)"`).exec(s) || [])[1] || '');
function color(tag, theme) {
  if (!tag) return ''; let h = attr(tag, 'rgb').slice(-6) || (attr(tag, 'theme') !== '' ? theme[+attr(tag, 'theme')] : PALETTE[+attr(tag, 'indexed')]); if (attr(tag, 'auto') || !/^[0-9a-f]{6}$/i.test(h || '')) return '';
  const t = +attr(tag, 'tint') || 0; if (t) h = [0, 2, 4].map(i => { const v = parseInt(h.slice(i, i + 2), 16); return Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t).toString(16).padStart(2, '0'); }).join(''); return '#' + h.toLowerCase();
}
// -> [{ name, rows: [[cell]], total, widths: [px], hide: [col], skip: [row], merges: [[row, col, rows, cols]], freeze }] and the looks the cells point at.
// A cell is '' or [text, look, 1 when it's a number]
function readBook(buf, maxRows = 2000, maxCols = 100) {
  const f = unzip(buf), str = n => f.has(n) ? f.get(n).toString('utf8') : '', wb = str('xl/workbook.xml'), rels = new Map([...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')])), all = (x, re) => [...(x || '').matchAll(re)], block = (x, t) => (new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`).exec(x) || [])[1] || '';
  const ss = all(str('xl/sharedStrings.xml'), /<si\b[^>]*>([\s\S]*?)<\/si>/g).map(m => texts(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''))), st = str('xl/styles.xml'), codes = new Map(all(st, /<numFmt\b[^>]*>/g).map(m => [+attr(m[0], 'numFmtId'), attr(m[0], 'formatCode')])), d1904 = /date1904="(1|true)"/.test(wb);
  const th = block(str('xl/theme/theme1.xml'), 'a:clrScheme'), tc = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map(k => { const b = block(th, 'a:' + k); return (/<a:srgbClr val="(\w{6})"/.exec(b) || /lastClr="(\w{6})"/.exec(b) || [])[1] || (k === 'lt1' ? 'ffffff' : '000000'); });
  const fonts = all(block(st, 'fonts'), /<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g).map(m => { const x = m[1] || '', on = t => new RegExp(`<${t}(\\s*/|>|\\s+val="(?!0|false|none))`).test(x), sz = +attr((/<sz\b[^>]*>/.exec(x) || [''])[0], 'val') || 11, c = color((/<color\b[^>]*>/.exec(x) || [])[0], tc); return { ...(on('b') ? { b: 1 } : {}), ...(on('i') ? { i: 1 } : {}), ...(on('u') ? { u: 1 } : {}), ...(sz !== 11 ? { z: sz } : {}), ...(c && c !== '#000000' ? { c } : {}) }; });
  const fills = all(block(st, 'fills'), /<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g).map(m => /patternType="solid"/.test(m[1] || '') ? color((/<fgColor\b[^>]*>/.exec(m[1]) || [])[0], tc) : ''), borders = all(block(st, 'borders'), /<border\b[^>]*?(?:\/>|>([\s\S]*?)<\/border>)/g).map(m => [['t', 'top'], ['r', 'right'], ['b', 'bottom'], ['l', 'left']].map(([k, n]) => { const y = attr((new RegExp(`<${n}\\b[^>]*>`).exec(m[1] || '') || [''])[0], 'style'); return !y || y === 'none' ? '' : /medium|thick|double/.test(y) ? k.toUpperCase() : k; }).join(''));
  const xf = all(block(st, 'cellXfs'), /<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g).map(m => { const al = (/<alignment\b[^>]*>/.exec(m[2] || '') || [''])[0], h = attr(al, 'horizontal'), v = attr(al, 'vertical'), bg = fills[+attr(m[1], 'fillId')] || '', bd = borders[+attr(m[1], 'borderId')] || '', ind = +attr(al, 'indent') || 0;
    return { id: +attr(m[1], 'numFmtId') || 0, look: { ...(fonts[+attr(m[1], 'fontId')] || {}), ...(bg ? { bg } : {}), ...(bd ? { bd } : {}), ...(/^(left|right|center)$/.test(h) ? { h } : h === 'centerContinuous' ? { h: 'center' } : {}), ...(/^(top|center)$/.test(v) ? { v } : {}), ...(/wrapText="(1|true)"/.test(al) ? { w: 1 } : {}), ...(ind ? { n: Math.min(ind, 15) } : {}) } }; });
  const sheets = [], px = w => Math.min(700, Math.round(w * 7 + 5));
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) { if (/state="(very)?hidden"/i.test(m[0])) continue; const t = rels.get(attr(m[0], 'r:id')) || '', file = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); if (!f.has(file)) continue; if (sheets.length >= 40) break;
    const xml = str(file), rows = [], widths = [], hide = [], skip = []; let total = 0;
    for (const c of block(xml, 'cols').matchAll(/<col\b[^>]*>/g)) for (let i = +attr(c[0], 'min') - 1; i < Math.min(maxCols, +attr(c[0], 'max')); i++) { if (/hidden="(1|true)"/.test(c[0])) hide.push(i); else if (attr(c[0], 'width')) widths[i] = px(+attr(c[0], 'width')); }
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) { const rn = +attr(rm[1], 'r') || total + 1, row = []; if (/hidden="(1|true)"/.test(rm[1]) && rn <= maxRows) skip.push(rn - 1); if (!rm[2]) continue;
      if (rn > maxRows) { if (/<v>|<t[ >]/.test(rm[2])) total = rn; continue; }
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) { const a = cm[1], body = cm[2] || '', ref = attr(a, 'r'), ty = attr(a, 't') || 'n', v = (/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body) || [])[1], i = /^[A-Z]+\d+$/.test(ref) ? colIdx(ref) : row.length; if (i >= maxCols) continue; const si = +attr(a, 's') || 0, x = xf[si] || { id: 0, look: {} };
        const val = ty === 's' ? ss[+v] ?? '' : ty === 'inlineStr' ? texts(body) : ty === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : v === undefined ? '' : ty === 'n' ? show(unxml(v), x.id, codes.get(x.id), d1904) : unxml(v), seen = x.look.bg || x.look.bd; if (val === '' && !seen) continue; row[i] = ty === 'n' && val !== '' ? [val, si, 1] : [val, si]; }
      if (row.some(Boolean)) { rows[rn - 1] = Array.from(row, x => x || ''); if (row.some(x => x && x[0] !== '')) total = rn; } }
    const merges = all(xml, /<mergeCell\b[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g).slice(0, 5000).map(q => [+q[2] - 1, colIdx(q[1]), +q[4] - +q[2] + 1, colIdx(q[3]) - colIdx(q[1]) + 1]).filter(q => q[0] < maxRows && q[1] < maxCols);
    const pane = (/<pane\b[^>]*>/.exec(xml) || [''])[0]; sheets.push({ name: attr(m[0], 'name') || `Sheet ${sheets.length + 1}`, rows: Array.from(rows, r => r || []), total, widths: Array.from(widths, w => w || 0), hide, skip, merges, freeze: /state="frozen/.test(pane) && +attr(pane, 'ySplit') === 1, lines: !/showGridLines="(0|false)"/.test(xml) }); }
  if (!sheets.length) throw new Error('No worksheet found in the file'); return { sheets, looks: xf.map(x => x.look) };
}
module.exports = { readFirstSheet, readSheets, readBook, readCsv };
