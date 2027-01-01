// Minimal .xlsx writer (no dependencies): one sheet, bold frozen header row with filters,
// text / number / currency / date columns. Built as a standard ZIP of SpreadsheetML parts.
'use strict';
const zlib = require('zlib');

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0; let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files) { // files: [{name, data:Buffer}]
  const locals = [], centrals = []; let offset = 0;
  const dosTime = (() => { const d = new Date(); return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; })();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), raw = f.data, comp = zlib.deflateRawSync(raw), crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime.time, 10); lh.writeUInt16LE(dosTime.date, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime.time, 12); ch.writeUInt16LE(dosTime.date, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, comp); centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const xmlEsc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
// Excel date serial for the local calendar day of a JS Date / ISO string
const dateSerial = v => { const d = v instanceof Date ? v : new Date(v); if (isNaN(d)) return null; return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5 + 25569; };

// column headings: every word starts with a capital, except units and notes in brackets
const tcase = s => String(s == null ? '' : s).replace(/(^|[\s\/-])([a-z])(?![^(]*\))/g, (m, a, b) => a + b.toUpperCase());
// cols: [{header, width, type:'text'|'number'|'money'|'date'}], rows: [[value,...]]
function build({ sheet = 'Sheet1', cols, rows }) {
  const STYLE = { header: 1, date: 2, money: 3, text: 4, number: 0 };
  const cell = (v, c, r) => {
    const ref = colName(c) + (r + 1), t = cols[c].type || 'text';
    if (v === null || v === undefined || v === '') return '';
    if (t === 'date') { const n = dateSerial(v); return n == null ? '' : `<c r="${ref}" s="${STYLE.date}"><v>${n}</v></c>`; }
    if ((t === 'money' || t === 'number') && isFinite(+v)) return `<c r="${ref}" s="${STYLE[t]}"><v>${+v}</v></c>`;
    return `<c r="${ref}" t="inlineStr" s="${STYLE.text}"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  };
  const last = colName(cols.length - 1) + (rows.length + 1);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:${last}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}" customWidth="1"/>`).join('')}</cols>
<sheetData>
<row r="1">${cols.map((c, i) => `<c r="${colName(i)}1" t="inlineStr" s="${STYLE.header}"><is><t>${xmlEsc(tcase(c.header))}</t></is></c>`).join('')}</row>
${rows.map((row, r) => `<row r="${r + 2}">${row.map((v, c) => cell(v, c, r + 1)).join('')}</row>`).join('\n')}
</sheetData>
<autoFilter ref="A1:${last}"/>
<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEsc(sheet)}</dc:title><dc:creator>Burner Selection Matrix</dc:creator>
<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>
</cp:coreProperties>`],
    ['docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Burner Selection Matrix</Application></Properties>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${xmlEsc(sheet).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets>
<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${xmlEsc(sheet).slice(0, 31)}'!$A$1:$${last.replace(/\d+$/, '')}$${rows.length + 1}</definedName></definedNames>
</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2A2A2A"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ].map(([name, s]) => ({ name, data: Buffer.from(s, 'utf8') }));
  return zip(files);
}

// A grid like the admin bulk-edit table: a row of column-group headings (merged) over the column headings, first two
// columns frozen. cols: [{header, group, width, type:'text'|'number'|'bool'|'list', options:[...]}], rows: [[value,...]]
// ('' / null = empty; a bool cell left null has no checkbox: the field doesn't apply to that burner).
// bool cells are Excel's in-cell checkboxes (Microsoft 365; older Excel shows TRUE / FALSE); list columns get a dropdown.
function buildGrid({ sheet = 'Sheet1', title = '', cols, rows }) {
  // styles: 0 normal, 1 header (white on dark), 2 group header, 3 checkbox, 4 text, 5 name (bold), 6 not applicable (grey)
  const S = { header: 1, group: 2, bool: 3, text: 4, name: 5, na: 6, sec: 7, grp: 8, usd: 9 };
  // a row can also be a band across the whole table: { band: 'AC Oil', note: '17', kind: 'sec' | 'grp' } (section / firing range headings)
  const HR = 2, n = rows.length, lastCol = colName(cols.length - 1), last = lastCol + (n + HR);
  const cell = (v, c, r) => {
    const ref = colName(c) + r, t = cols[c].type || 'text';
    if (t === 'bool') return v === null || v === undefined ? `<c r="${ref}" s="${S.na}"/>` : `<c r="${ref}" s="${S.bool}" t="b"><v>${v ? 1 : 0}</v></c>`;
    if (v === null) return `<c r="${ref}" s="${S.na}"/>`; // not applicable to this burner: shaded, like the table
    if (v === undefined || v === '') return '';
    if (t === 'usd' && isFinite(+v)) return `<c r="${ref}" s="${S.usd}"><v>${+v}</v></c>`; // shown as $1,234.56
    if ((t === 'number' || t === 'money') && isFinite(+v)) return `<c r="${ref}"><v>${+v}</v></c>`; // money: any amount, deducts included
    return `<c r="${ref}" t="inlineStr" s="${c < 2 && c === 1 ? S.name : S.text}"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  };
  // group headings: one merged cell per run of columns with the same group
  const runs = []; cols.forEach((c, i) => { const g = c.group || ''; if (runs.length && runs[runs.length - 1].g === g) runs[runs.length - 1].to = i; else runs.push({ g, from: i, to: i }); });
  const merges = runs.filter(r => r.to > r.from).map(r => `<mergeCell ref="${colName(r.from)}1:${colName(r.to)}1"/>`);
  rows.forEach((row, i) => { if (row && !Array.isArray(row) && row.band != null) merges.push(`<mergeCell ref="A${i + HR + 1}:${lastCol}${i + HR + 1}"/>`); });
  const band = (row, r) => { const st = row.kind === 'sec' ? S.sec : S.grp, run = (t, b, gray) => `<r><rPr>${b ? '<b/>' : ''}<sz val="11"/>${gray ? `<color rgb="${row.kind === 'sec' ? 'FFC9CED4' : 'FF6B7280'}"/>` : row.kind === 'sec' ? '<color rgb="FFFFFFFF"/>' : ''}<rFont val="Calibri"/></rPr><t xml:space="preserve">${xmlEsc(t)}</t></r>`;
    return `<row r="${r}" ht="${row.kind === 'sec' ? 22 : 19}" customHeight="1"><c r="A${r}" t="inlineStr" s="${st}"><is>${run(String(row.band), true)}${row.note ? run('   ' + row.note, false, true) : ''}</is></c>${cols.slice(1).map((c, i) => `<c r="${colName(i + 1)}${r}" s="${st}"/>`).join('')}</row>`; };
  const dv = cols.map((c, i) => {
    const ref = `${colName(i)}${HR + 1}:${colName(i)}${Math.max(n + HR, HR + 1)}`;
    if (c.type === 'list' && c.options && c.options.length) {
      const f = '"' + c.options.map(o => String(o).replace(/[",]/g, ' ')).join(',') + '"';
      return f.length <= 255 ? `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="Pick from the list" error="Choose one of the listed values." sqref="${ref}"><formula1>${xmlEsc(f)}</formula1></dataValidation>` : '';
    }
    if (c.type === 'number') return `<dataValidation type="decimal" operator="greaterThan" allowBlank="1" showErrorMessage="1" errorTitle="Number" error="Enter a number above 0, or leave it blank." sqref="${ref}"><formula1>0</formula1></dataValidation>`;
    return '';
  }).filter(Boolean);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:${last}"/>
<sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="${HR}" topLeftCell="C${HR + 1}" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="C${HR + 1}" sqref="C${HR + 1}"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || (c.type === 'bool' ? 11 : 14)}" customWidth="1"/>`).join('')}</cols>
<sheetData>
<row r="1">${cols.map((c, i) => { const r = runs.find(x => x.from === i); return r ? `<c r="${colName(i)}1" t="inlineStr" s="${S.group}"><is><t>${xmlEsc(r.g)}</t></is></c>` : `<c r="${colName(i)}1" s="${S.group}"/>`; }).join('')}</row>
<row r="2" ht="45" customHeight="1">${cols.map((c, i) => `<c r="${colName(i)}2" t="inlineStr" s="${S.header}"><is><t>${xmlEsc(tcase(c.header))}</t></is></c>`).join('')}</row>
${rows.map((row, r) => !Array.isArray(row) ? band(row, r + HR + 1) : `<row r="${r + HR + 1}">${row.map((v, c) => cell(v, c, r + HR + 1)).join('')}</row>`).join('\n')}
</sheetData>
<autoFilter ref="A${HR}:${last}"/>
${merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : ''}
${dv.length ? `<dataValidations count="${dv.length}">${dv.join('')}</dataValidations>` : ''}
<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape"/>
</worksheet>`;
  const sh = xmlEsc(sheet).slice(0, 31);
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/featurePropertyBag/featurePropertyBag.xml" ContentType="application/vnd.ms-excel.featurepropertybag+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEsc(title || sheet)}</dc:title><dc:creator>Burner Selection Matrix</dc:creator>
<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>
</cp:coreProperties>`],
    ['docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Burner Selection Matrix</Application></Properties>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${sh}" sheetId="1" r:id="rId1"/></sheets>
<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sh}'!$A$${HR}:$${lastCol}$${n + HR}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">'${sh}'!$A:$B,'${sh}'!$1:$${HR}</definedName></definedNames>
</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2022/11/relationships/FeaturePropertyBag" Target="featurePropertyBag/featurePropertyBag.xml"/>
</Relationships>`],
    // Excel 365's in-cell checkbox: a cell format carrying the "Checkbox" feature property bag
    ['xl/featurePropertyBag/featurePropertyBag.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<FeaturePropertyBags xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag"><bag type="Checkbox"/><bag type="XFControls"><bagId k="CellControl">0</bagId></bag><bag type="XFComplement"><bagId k="XFControls">1</bagId></bag><bag type="XFComplements" extRef="XFComplementsMapperExtRef"><a k="MappedFeaturePropertyBags"><bagId>2</bagId></a></bag></FeaturePropertyBags>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac xfpb" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac" xmlns:xfpb="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag">
<numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2A2A2A"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6E6E1"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="lightUp"><fgColor rgb="FFD0D0CB"/><bgColor rgb="FFF6F6F3"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2B3036"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF0F2"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFBFBFBA"/></left><right style="thin"><color rgb="FFBFBFBA"/></right><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/><extLst><ext uri="{C7286773-470A-42A8-94C5-96B5CB345126}" xmlns:xfpb="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag"><xfpb:xfComplement i="0"/></ext></extLst></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="49" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1"/>
<xf numFmtId="0" fontId="1" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="6" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ].map(([name, s]) => ({ name, data: Buffer.from(s, 'utf8') }));
  return zip(files);
}

// A plain workbook of several sheets, each a frozen header row with filters over text and number cells. sheets: [{ name, cols: [[header, width]], rows }]
function buildBook(sheets) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/', c = (v, ref, s) => v === '' || v == null ? '' : typeof v === 'number' ? `<c r="${ref}" s="3"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  const ws = sheets.map(s => { const last = colName(s.cols.length - 1); return `${head}<worksheet xmlns="${M}spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${s.cols.map((x, i) => `<col min="${i + 1}" max="${i + 1}" width="${x[1]}" style="2" customWidth="1"/>`).join('')}</cols><sheetData><row r="1" ht="24" customHeight="1">${s.cols.map((x, i) => c(x[0], colName(i) + 1, 1)).join('')}</row>${s.rows.map((r, n) => `<row r="${n + 2}">${r.map((v, i) => c(v, colName(i) + (n + 2), 2)).join('')}</row>`).join('')}</sheetData>${s.cols.length > 1 ? `<autoFilter ref="A1:${last}${s.rows.length + 1}"/>` : ''}<pageSetup orientation="landscape"/></worksheet>`; });
  const files = [['[Content_Types].xml', `${head}<Types xmlns="${M}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${ws.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="${M}package/2006/relationships"><Relationship Id="rId1" Type="${M}officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${M}spreadsheetml/2006/main" xmlns:r="${M}officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${M}package/2006/relationships">${ws.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${M}officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${ws.length + 1}" Type="${M}officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${M}spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2A2A2A"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs></styleSheet>`],
    ...ws.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x])];
  return zip(files.map(([name, s]) => ({ name, data: Buffer.from(s, 'utf8') })));
}
module.exports = { build, buildGrid, buildBook };
