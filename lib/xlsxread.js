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
    if (/\.(xml|rels)$/.test(name)) files.set(name, method === 8 ? zlib.inflateRawSync(data) : data);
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
  const xml = f.get(sheet).toString('utf8'), rows = [];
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
// CSV (in case someone saves the sheet as CSV), or tab-separated text pasted from Excel. A quote only opens a quoted cell at its start (7" tube is just text)
function readCsv(text, sep = ',') {
  const rows = []; let row = [], cell = '', q = false; text = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true; else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
module.exports = { readFirstSheet, readCsv };
