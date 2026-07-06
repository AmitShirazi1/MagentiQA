/**
 * lib/verification-tracker-xlsx.js - Generate a "test tracker" .xlsx.
 *
 * The inverse of lib/parsers/xlsx.js: given a setup-tracked verification's
 * columns + setups, emit a minimal .xlsx whose header row is the columns (in
 * their stored order) and whose data rows are the setups. The Status and Tester
 * columns are NOT stored in each setup's `data` - they are re-created here from
 * the setup's recorded outcome: the Status column from the setup's verdict (its
 * pass/fail, set when a tester runs & signs it) and the Tester column from the
 * name of whoever signed it. Re-imports via parseXlsxTracker to the same shape.
 *
 * Built on jszip (no SheetJS). Cells use inline strings so no sharedStrings part
 * is needed; the header lands on row 8 (matching the source-tracker layout),
 * which parseXlsxTracker locates by its "Test ID" cell (row 8 fallback).
 */

const JSZip = require('jszip');

function xmlEscape(s) {
  return String(s == null ? '' : s)
    // XML 1.0 forbids most control characters entirely (even escaped) - one
    // pasted control char would otherwise make Excel refuse the whole file.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Internal verdict → the human label written into the Status column. */
function statusLabel(status) {
  return { PASSED: 'Passed', FAILED: 'Failed', BLOCKED: 'Blocked', PENDING: 'Pending' }[status] || '';
}

/** 0 → "A", 25 → "Z", 26 → "AA" … */
function colLetter(i) {
  let s = '';
  i += 1;
  while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

function cell(col, row, value) {
  const ref = `${colLetter(col)}${row}`;
  if (value == null || value === '') return `<c r="${ref}"/>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '</Types>';

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '</Relationships>';

/**
 * @param {object} opts
 *   name          sheet/workbook name (e.g. "Verification Tracker")
 *   columns       ordered column labels
 *   setups        [{ data: { <label>: value }, status, testerName }]
 *   statusColumn  label of the Status column (re-created from each setup's verdict)
 *   testerColumn  label of the Tester column (re-created from each setup's signer)
 */
async function buildTrackerXlsx({ name = 'Verification Tracker', columns = [], setups = [], statusColumn = null, testerColumn = null }) {
  const cols = columns.length
    ? columns
    : [...new Set(setups.flatMap(s => Object.keys(s.data || {})))];

  // Match the source trackers' layout: the column headers live on row 8 and the
  // setup rows follow from row 9 (rows 1–7 are left for the summary block).
  const HEADER_ROW = 8;
  const rowsXml = [];
  rowsXml.push(`<row r="${HEADER_ROW}">${cols.map((c, i) => cell(i, HEADER_ROW, c)).join('')}</row>`);
  setups.forEach((s, r) => {
    const rowNum = HEADER_ROW + 1 + r;
    const data = s.data || {};
    const cells = cols.map((c, i) => {
      let value;
      if (statusColumn && c === statusColumn)      value = statusLabel(s.status);
      else if (testerColumn && c === testerColumn) value = s.testerName || '';
      else                                         value = data[c] != null ? data[c] : '';
      return cell(i, rowNum, value);
    });
    rowsXml.push(`<row r="${rowNum}">${cells.join('')}</row>`);
  });

  const sheet =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowsXml.join('')}</sheetData>` +
    '</worksheet>';

  const workbook =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets><sheet name="${xmlEscape(name).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets>` +
    '</workbook>';

  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('xl/workbook.xml', workbook);
  zip.file('xl/_rels/workbook.xml.rels', WORKBOOK_RELS);
  zip.file('xl/worksheets/sheet1.xml', sheet);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { buildTrackerXlsx };
