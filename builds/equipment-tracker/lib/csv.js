'use strict';
// RFC 4180 CSV, written from scratch (no dependencies): a parser for imports and a writer for exports.
//
// Parser: fields are separated by commas and records by CRLF, LF or CR. A field may be wrapped in double quotes,
// and then may contain commas, line breaks and doubled quotes (""). A UTF-8 byte order mark at the start is
// dropped. Lenient where spreadsheets are sloppy (a quote in the middle of an unquoted field is kept as text,
// spaces after a closing quote are ignored); strict where the data would be wrong (an unclosed quote, or text
// after a closing quote, is an error naming the record).

class CsvError extends Error {
  constructor(message, record) {
    super(message);
    this.record = record;
  }
}

/** Parses CSV text into an array of records (arrays of strings). Throws CsvError. */
function parseCsv(input) {
  let text = String(input == null ? '' : input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = [];
  let record = [];
  let field = '';
  let inQuotes = false; // inside a quoted field
  let quoted = false; // the current field started with a quote
  let closed = false; // the current field's closing quote has been read
  let quoteStartRecord = 0;
  const n = text.length;
  let i = 0;
  const endField = () => { record.push(field); field = ''; quoted = false; closed = false; };
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; closed = true; i += 1; continue;
      }
      field += c; i += 1; continue;
    }
    if (c === ',') { endField(); i += 1; continue; }
    if (c === '\r' || c === '\n') {
      endField();
      records.push(record);
      record = [];
      i += (c === '\r' && text[i + 1] === '\n') ? 2 : 1;
      continue;
    }
    if (closed) {
      if (c === ' ' || c === '\t') { i += 1; continue; }
      throw new CsvError(`Row ${records.length + 1}: unexpected text after a closing quote. Put the whole field in quotes and double any quotes inside it ("").`, records.length + 1);
    }
    if (c === '"' && field === '' && !quoted) {
      inQuotes = true; quoted = true; quoteStartRecord = records.length + 1; i += 1; continue;
    }
    field += c; i += 1;
  }
  if (inQuotes) {
    throw new CsvError(`Row ${quoteStartRecord}: a quoted field is never closed (a " is missing).`, quoteStartRecord);
  }
  if (field !== '' || quoted || record.length) { endField(); records.push(record); }
  return records;
}

/** One field, quoted when it contains a comma, a quote or a line break (RFC 4180). */
function csvField(value) {
  if (value == null) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Records to CSV text: CRLF line endings, a CRLF after the last record too. */
function toCsv(records) {
  return records.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/**
 * Free text that a spreadsheet would run as a formula (starting with =, +, -, @, tab or CR) gets a leading
 * apostrophe in exports, so opening an export in Excel or Sheets never executes anything (CSV injection).
 */
function spreadsheetSafe(value) {
  if (value == null) return '';
  const s = String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

module.exports = { parseCsv, toCsv, csvField, spreadsheetSafe, CsvError };
