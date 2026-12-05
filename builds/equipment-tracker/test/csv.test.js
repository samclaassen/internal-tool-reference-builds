'use strict';
// The RFC 4180 CSV parser and writer, and the multipart/form-data parser used by the upload (Phase 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, toCsv, csvField, spreadsheetSafe, CsvError } = require('../lib/csv');
const { parseMultipart } = require('../lib/multipart');

test('CSV: plain records with CRLF, LF and CR line endings', () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,2,3\r\n'), [['a', 'b', 'c'], ['1', '2', '3']]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\r1,2\r'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,,c\n,,\n'), [['a', '', 'c'], ['', '', '']]);
  assert.deepEqual(parseCsv(''), []);
});

test('CSV: quoted fields hold commas, doubled quotes and line breaks (RFC 4180)', () => {
  const text = 'name,note\r\n"Dell, Inc.","He said ""hi"""\r\n"x","line 1\r\nline 2"\r\n"",end\r\n';
  assert.deepEqual(parseCsv(text), [
    ['name', 'note'], ['Dell, Inc.', 'He said "hi"'], ['x', 'line 1\r\nline 2'], ['', 'end'],
  ]);
  // A trailing quoted empty field still makes a record.
  assert.deepEqual(parseCsv('a\n""'), [['a'], ['']]);
});

test('CSV: a byte order mark is dropped; sloppy-but-safe input is accepted', () => {
  assert.deepEqual(parseCsv('\ufefftype,make\nLaptop,Apple\n'), [['type', 'make'], ['Laptop', 'Apple']]);
  assert.deepEqual(parseCsv('a,b"c\n'), [['a', 'b"c']]); // a quote inside an unquoted field is text
  assert.deepEqual(parseCsv('"a" ,b\n'), [['a', 'b']]); // spaces after a closing quote are ignored
});

test('CSV: an unclosed quote or text after a closing quote is an error naming the row', () => {
  assert.throws(() => parseCsv('a,b\n1,"open\n2,3\n'), (err) => err instanceof CsvError && /Row 2: a quoted field is never closed/.test(err.message));
  assert.throws(() => parseCsv('a\n"x"y\n'), (err) => err instanceof CsvError && /Row 2: unexpected text after a closing quote/.test(err.message));
});

test('CSV writer: quotes only when needed, CRLF endings, round-trips through the parser', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('two\nlines'), '"two\nlines"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(42), '42');
  const records = [['tag', 'notes'], ['NW-0001', 'Dent, left side\n"fragile"'], ['NW-0002', '']];
  const text = toCsv(records);
  assert.equal(text, 'tag,notes\r\nNW-0001,"Dent, left side\n""fragile"""\r\nNW-0002,\r\n');
  assert.deepEqual(parseCsv(text), records);
});

test('CSV writer: text a spreadsheet would run as a formula gets a leading apostrophe', () => {
  assert.equal(spreadsheetSafe('=HYPERLINK("x")'), '\'=HYPERLINK("x")');
  assert.equal(spreadsheetSafe('+1'), "'+1");
  assert.equal(spreadsheetSafe('-2'), "'-2");
  assert.equal(spreadsheetSafe('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(spreadsheetSafe('MacBook Pro 14'), 'MacBook Pro 14');
  assert.equal(spreadsheetSafe(null), '');
});

test('multipart/form-data: a file part and a text field', () => {
  const boundary = '----WebKitFormBoundaryABC123';
  const body = Buffer.from([
    `--${boundary}`,
    'Content-Disposition: form-data; name="csv_file"; filename="C:\\Users\\ben\\items.csv"',
    'Content-Type: text/csv',
    '',
    'type,make,model\r\nLaptop,Apple,"MacBook\r\nAir"',
    `--${boundary}`,
    'Content-Disposition: form-data; name="csv_text"',
    '',
    'pasted, text',
    `--${boundary}--`,
    '',
  ].join('\r\n'));
  const { fields, files } = parseMultipart(body, `multipart/form-data; boundary=${boundary}`);
  assert.equal(fields.csv_text, 'pasted, text');
  assert.equal(files.csv_file.filename, 'items.csv');
  assert.equal(files.csv_file.contentType, 'text/csv');
  assert.equal(files.csv_file.data.toString('utf8'), 'type,make,model\r\nLaptop,Apple,"MacBook\r\nAir"');
});

test('multipart/form-data: an empty file part (no file chosen) and a missing boundary', () => {
  const b = 'xyz';
  const body = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="csv_file"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n\r\n--${b}--\r\n`);
  const { files } = parseMultipart(body, `multipart/form-data; boundary="${b}"`);
  assert.equal(files.csv_file.filename, '');
  assert.equal(files.csv_file.data.length, 0);
  assert.throws(() => parseMultipart(body, 'multipart/form-data'), /boundary/);
  assert.throws(() => parseMultipart(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="a"\r\n\r\ncut off`), `multipart/form-data; boundary=${b}`), /could not be read/);
});
