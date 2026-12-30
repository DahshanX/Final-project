// Makes a small Excel file (.xlsx): one sheet, bold first row with filters, real dates
import { crc32, deflateRawSync } from 'node:zlib';

// Cell styles, in the same order as in cellXfs below
const STYLES = { text: 0, head: 1, date: 2, duration: 3, red: 4, yellow: 5 };

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

const safe = (text) => String(text)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')      // not allowed in XML
  .replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// 0 -> A, 26 -> AA
const letter = (n) => (n < 26 ? '' : letter(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + n % 26);

const styles = `${XML}<styleSheet ${MAIN}>
<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="[h]:mm:ss"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${
  ['FFD9E2F3', 'FFF8CBAD', 'FFFFE699'].map((color) => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/></patternFill></fill>`).join('')}</fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="6">${[[0, 0, 0], [0, 1, 2], [164, 0, 0], [165, 0, 0], [0, 0, 3], [0, 0, 4]].map(([format, font, fill]) =>
  `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`).join('')}</cellXfs>
</styleSheet>`;

// A cell is a text, a number, null, or { value, style }
function cellXml(cell, place) {
  const { value, style = 'text' } = cell !== null && typeof cell === 'object' ? cell : { value: cell };
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') return `<c r="${place}" s="${STYLES[style]}"><v>${value}</v></c>`;
  return `<c r="${place}" s="${STYLES[style]}" t="inlineStr"><is><t xml:space="preserve">${safe(value)}</t></is></c>`;
}

// Zip file with these texts in it: { name: text }
function zip(files) {
  const parts = [], list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), packed = deflateRawSync(data), path = Buffer.from(name);
    const info = Buffer.alloc(26);               // the same in both headers
    info.writeUInt16LE(20, 0);                   // zip version 2.0
    info.writeUInt16LE(8, 4);                    // packed with deflate
    info.writeUInt16LE(0x21, 8);                 // date: 1 Jan 1980
    info.writeUInt32LE(crc32(data), 10);
    info.writeUInt32LE(packed.length, 14);
    info.writeUInt32LE(data.length, 18);
    info.writeUInt16LE(path.length, 22);
    parts.push(Buffer.from('PK\x03\x04'), info, path, packed);
    const end = Buffer.alloc(14);
    end.writeUInt32LE(at, 10);                   // where this file starts
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), info, end, path);
    at += 4 + info.length + path.length + packed.length;
  }
  const index = Buffer.concat(list), count = Object.keys(files).length;
  const tail = Buffer.alloc(22);
  tail.write('PK\x05\x06', 'latin1');
  tail.writeUInt16LE(count, 8);
  tail.writeUInt16LE(count, 10);
  tail.writeUInt32LE(index.length, 12);
  tail.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, index, tail]);
}

// columns: [[title, width], ...]   rows: [[cell, ...], ...]
export function makeXlsx(sheet, columns, rows) {
  const row = (cells, r) => `<row r="${r}">${cells.map((cell, i) => cellXml(cell, letter(i) + r)).join('')}</row>`;
  const area = `A1:${letter(columns.length - 1)}${rows.length + 1}`;
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${
      [['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['styles', 'styles']].map(([file, type]) =>
        `<Override PartName="/xl/${file}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML}<workbook ${MAIN} xmlns:r="${OFFICE}"><sheets><sheet name="${safe(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': `${XML}<worksheet ${MAIN}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${
      columns.map(([, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${
      row(columns.map(([title]) => ({ value: title, style: 'head' })), 1)}${rows.map((cells, i) => row(cells, i + 2)).join('')}</sheetData><autoFilter ref="${area}"/></worksheet>`
  });
}
