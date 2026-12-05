// Minimal RFC 4180 CSV parser: quoted fields, doubled quotes, commas and newlines
// inside quotes, CRLF or LF line endings, optional UTF-8 BOM.

export class CsvError extends Error {}

/** Returns [{ line, fields: [...] }] where line is the 1-based line the record starts on. */
export function parseCsv(text) {
  if (typeof text !== 'string') throw new CsvError('The file is not text.');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;
  const pushRecord = () => {
    fields.push(field);
    records.push({ line: recordLine, fields });
    fields = [];
    field = '';
  };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      if (c === '\n') line++;
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { inQuotes = true; i++; continue; }
    if (c === ',') { fields.push(field); field = ''; i++; continue; }
    if (c === '\r' && text[i + 1] === '\n') { i++; continue; }
    if (c === '\n' || c === '\r') {
      pushRecord(); line++; recordLine = line; i++; continue;
    }
    field += c; i++;
  }
  if (inQuotes) throw new CsvError(`A quoted field starting on line ${recordLine} is never closed.`);
  if (field !== '' || fields.length > 0) pushRecord();
  // Drop completely blank lines.
  return records.filter((r) => !(r.fields.length === 1 && r.fields[0].trim() === ''));
}

export function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
