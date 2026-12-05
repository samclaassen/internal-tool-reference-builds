'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { execFileSync } = require('node:child_process');
const U = require('../lib/uploads');
const { parseMultipart } = require('../lib/multipart');
const { makeZip, safeName } = require('../lib/zip');
const { retentionDates, toCsv } = require('../lib/retention');

test('uploads: the seven allowed types up to 25 MB pass', () => {
  for (const n of ['a.pdf', 'b.JPG', 'c.jpeg', 'd.png', 'e.heic', 'f.csv', 'g.xlsx', 'h.docx']) assert.equal(U.checkUpload(n, 1000), null, n);
  assert.equal(U.checkUpload('a.pdf', 25 * 1024 * 1024), null);
});
test('uploads: 30 MB or .exe is refused with the spec message', () => {
  const msg = 'Files can be up to 25 MB, and PDF, JPG, PNG, HEIC, CSV, XLSX or DOCX.';
  assert.equal(U.checkUpload('a.pdf', 30 * 1024 * 1024), msg);
  assert.equal(U.checkUpload('setup.exe', 10), msg);
  assert.equal(U.checkUpload('noextension', 10), msg);
});
test('multipart: parses a file part and a field', () => {
  const b = 'XyZ';
  const body = Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="C:\\docs\\a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF\r\n--${b}--\r\n`);
  const parts = parseMultipart(body, 'multipart/form-data; boundary=' + b);
  assert.equal(parts.length, 2);
  assert.deepEqual([parts[1].filename, parts[1].contentType, parts[1].data.toString()], ['a.pdf', 'application/pdf', '%PDF']);
});
test('zip: one folder per item, readable by unzip', () => {
  const file = path.join(os.tmpdir(), 'dr-unit.zip');
  fs.writeFileSync(file, makeZip([{ name: '02 Credit card statements/' }, { name: '02 Credit card statements/a.pdf', data: Buffer.from('x') }]));
  execFileSync('unzip', ['-tq', file]);
  assert.deepEqual(execFileSync('unzip', ['-Z1', file]).toString().trim().split('\n'), ['02 Credit card statements/', '02 Credit card statements/a.pdf']);
  assert.equal(safeName('a/b:c'), 'a-b-c');
});
test('R7: R-0009 completed Jul 24 is warned on Oct 15 and deleted on Oct 22', () => {
  assert.deepEqual(retentionDates({ status: 'completed', completed_at: '2026-07-24T15:00:00Z' }, { retention_days: 90 }), { deleteOn: '2026-10-22', warnOn: '2026-10-15' });
  assert.equal(retentionDates({ status: 'in_progress' }, { retention_days: 90 }), null);
  assert.deepEqual(retentionDates({ status: 'cancelled', cancelled_at: '2026-10-01T09:00:00Z' }, { retention_days: 90 }).deleteOn, '2026-12-30');
});
test('CSV quotes commas and quotes', () => {
  assert.equal(toCsv([['a', 'b,c', 'say "hi"']]), 'a,"b,c","say ""hi"""\r\n');
});
