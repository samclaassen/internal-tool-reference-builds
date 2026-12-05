'use strict';
// The Phase 4 acceptance checks, in order, over HTTP against a real server, starting from a fresh reset.
// Everything goes through the same forms a person uses: the Import and export page (file upload or pasted text),
// the preview's confirm button, and the export download links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { parseCsv } = require('../lib/csv');
const { formatDate } = require('../lib/dates');

let app;
let base;
let dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-p4-'));
  app = createApp({ dbPath: path.join(dir, 'app.db'), dev: true, emailLog: null });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
});

test.after(() => {
  app.server.close();
  app.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (p, fields, cookie) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie: cookie || '', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const get = (p, cookie) => fetch(base + p, { redirect: 'manual', headers: { cookie: cookie || '' } });
const page = async (p, cookie) => (await get(p, cookie)).text();
async function signInAs(personId) {
  const r = await post('/dev/sign-in-as', { person_id: personId, back: '/' });
  return r.headers.get('set-cookie').split(';')[0];
}
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const testid = (htmlText, id) => {
  const m = new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(htmlText);
  return m ? unescape(m[1].trim()) : null;
};
const testids = (htmlText, id) => [...htmlText.matchAll(new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`, 'g'))].map((m) => unescape(m[1].trim()));
const attr = (htmlText, id, name) => {
  const m = new RegExp(`data-testid="${id}"[^>]*?\\s${name}="([^"]*)"`).exec(htmlText);
  return m ? unescape(m[1]) : null;
};
const block = (htmlText, id, tagName = 'tr') => {
  const m = new RegExp(`<${tagName}[^>]*data-testid="${id}"[\\s\\S]*?</${tagName}>`).exec(htmlText);
  return m ? m[0] : null;
};
const hidden = (htmlText, name) => unescape(new RegExp(`name="${name}" value="([^"]*)"`).exec(htmlText)[1]);

// Submit the import form the way a browser does: multipart/form-data with the file part and the text box.
function previewForm(cookie, { file = null, fileName = 'items.csv', text = '' }) {
  const fd = new FormData();
  if (file != null) fd.append('csv_file', new Blob([file], { type: 'text/csv' }), fileName);
  else fd.append('csv_file', new Blob([], { type: 'application/octet-stream' }), '');
  fd.append('csv_text', text);
  return fetch(base + '/import/preview', { method: 'POST', redirect: 'manual', headers: { cookie }, body: fd });
}
// Click the preview's confirm button: post its hidden fields.
const confirmFrom = (previewHtml, cookie) => post('/import/confirm', {
  csv_b64: hidden(previewHtml, 'csv_b64'), expect_ready: hidden(previewHtml, 'expect_ready'), source: hidden(previewHtml, 'source'),
}, cookie);
async function follow(r, cookie) {
  assert.equal(r.status, 303);
  const flash = (r.headers.get('set-cookie') || '').split(/,\s*(?=et_)/).find((c) => c.startsWith('et_flash='));
  const text = flash ? decodeURIComponent(flash.split(';')[0].slice('et_flash='.length)) : null;
  const html = await page(r.headers.get('location'), [cookie, flash && flash.split(';')[0]].filter(Boolean).join('; '));
  return { text, html, location: r.headers.get('location') };
}

const HEADER = 'type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email';
let ben;
let today;

test('reset to seed data; the Import and export page has the file input, the text box and the export links', async () => {
  assert.equal((await post('/dev/reset', {})).status, 303);
  ben = await signInAs('person-ben');
  const items = await page('/items', ben);
  today = attr(items, 'dev-clock-today', 'data-date');
  assert.equal(testid(items, 'total-items'), '8');
  assert.match(items, /data-testid="nav-import-export"/);
  const imp = await page('/import', ben);
  assert.match(imp, /<form[^>]*action="\/import\/preview"[^>]*enctype="multipart\/form-data"[^>]*data-testid="import-form"/);
  assert.match(imp, /<input type="file" name="csv_file"[^>]*data-testid="import-file"/);
  assert.match(imp, /<textarea name="csv_text"[^>]*data-testid="import-text"/);
  assert.match(imp, /data-testid="import-preview-button"/);
  assert.match(imp, /href="\/export\/items.csv" download data-testid="export-items"/);
  assert.match(imp, /href="\/export\/assignments.csv" download data-testid="export-assignments"/);
  const tpl = await get('/import/template.csv', ben);
  assert.equal(tpl.headers.get('content-disposition'), 'attachment; filename="equipment-import-template.csv"');
  assert.equal((await tpl.text()).replace(/^﻿/, ''), `${HEADER}\r\n`);
});

test('check 1: three rows preview one ready row and two errors (duplicate serial, unknown holder); only the monitor is imported, as the next tag', async () => {
  const file = [
    HEADER,
    'Monitor,Dell,27 monitor,CN0D27C,2026-10-01,379,Dell,2029-10-01,Storage room,',
    'Laptop,Apple,MacBook Air 13,C02YP7,2024-03-15,1299,,2027-03-15,,',
    'Phone,Apple,iPhone 15,F17ZZ9,2026-10-01,899,,2027-10-01,,nobody@fernway.example',
  ].join('\r\n') + '\r\n';
  const r = await previewForm(ben, { file, fileName: 'old spreadsheet.csv' });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(attr(html, 'import-ready-count', 'data-value'), '1');
  assert.equal(attr(html, 'import-error-count', 'data-value'), '2');
  assert.equal(testid(html, 'import-source'), 'From the file old spreadsheet.csv: 3 item rows. Nothing has been imported yet.');
  const row = (n) => block(html, `import-row-${n}`);
  assert.equal(attr(row(2), `import-row-${2}`, 'data-status'), 'ready');
  assert.equal(attr(row(2), 'import-row-status', 'data-status'), 'ready');
  assert.equal(testid(row(2), 'import-row-tag'), 'NW-0009');
  assert.equal(attr(row(3), 'import-row-status', 'data-status'), 'error');
  assert.deepEqual(testids(row(3), 'import-row-error'), ['Serial C02YP7 is already on NW-0002.']);
  assert.equal(attr(row(4), 'import-row-status', 'data-status'), 'error');
  assert.deepEqual(testids(row(4), 'import-row-error'), ['Unknown holder nobody@fernway.example: nobody on People has this email.']);
  assert.equal(testid(html, 'import-confirm'), 'Import 1 ready row');
  // Nothing is written by the preview.
  assert.equal(testid(await page('/items', ben), 'total-items'), '8');

  const done = await follow(await confirmFrom(html, ben), ben);
  assert.match(done.location, /^\/import\/batches\//);
  assert.equal(done.text, 'Imported 1 item: NW-0009. 2 rows with errors were not imported.');
  assert.equal(testid(done.html, 'import-result'), 'Imported 1 item: NW-0009. 2 rows with errors were not imported.');
  assert.equal(attr(done.html, 'import-result', 'data-tags'), 'NW-0009');
  assert.equal(attr(done.html, 'import-result', 'data-imported'), '1');
  assert.equal(attr(done.html, 'import-result', 'data-errors'), '2');

  const items = await page('/items', ben);
  assert.equal(testid(items, 'total-items'), '9');
  const nw9 = block(items, 'item-row-NW-0009');
  assert.equal(testid(nw9, 'cell-type'), 'Monitor');
  assert.equal(testid(nw9, 'cell-make-model'), 'Dell 27 monitor');
  assert.equal(attr(nw9, 'item-status', 'data-status'), 'in_stock');
  assert.equal(testid(nw9, 'cell-location'), 'Storage room');
  assert.equal(testid(nw9, 'cell-cost'), '$379');
  assert.doesNotMatch(items, /item-row-NW-0010/);
  assert.doesNotMatch(items, /F17ZZ9/);
  assert.equal(testid(items, 'total-company-value'), '$9,432');
  const item = await page('/items/NW-0009', ben);
  assert.match(item, /data-event-type="imported"/);
  assert.match(item, /Imported from CSV as NW-0009 \(row 2 of the file old spreadsheet.csv\)/);
  // Confirming the same preview again changes nothing (the monitor's serial is now taken).
  const again = await confirmFrom(html, ben);
  assert.equal(again.status, 409);
  assert.match(await again.text(), /Something changed since the preview/);
  assert.equal(testid(await page('/items', ben), 'total-items'), '9');
});

test('check 2: a valid row with holder_email lee@fernway.example is created checked out to Lee Park, with an assignment from today', async () => {
  const text = `${HEADER}\nLaptop,Apple,MacBook Pro 14,C02LEE9,${today},"$2,399.00",Apple Store,,Home,lee@fernway.example\n`;
  const r = await previewForm(ben, { text });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.equal(attr(html, 'import-ready-count', 'data-value'), '1');
  assert.equal(attr(html, 'import-error-count', 'data-value'), '0');
  assert.match(testid(block(html, 'import-row-2'), 'import-row-holder'), /^Lee Park/);
  assert.equal(testid(block(html, 'import-row-2'), 'import-row-tag'), 'NW-0010');
  assert.equal(testid(html, 'import-source'), 'From the pasted text: 1 item row. Nothing has been imported yet.');
  const done = await follow(await confirmFrom(html, ben), ben);
  assert.equal(testid(done.html, 'import-result'), 'Imported 1 item: NW-0010.');
  assert.equal(testid(block(done.html, 'import-result-row-NW-0010'), 'import-result-holder'), 'Lee Park');

  const item = await page('/items/NW-0010', ben);
  assert.equal(attr(item, 'item-status', 'data-status'), 'assigned');
  assert.equal(testid(item, 'item-holder'), 'Lee Park');
  assert.equal(attr(item, 'assignment-history', 'data-rows'), '1');
  const asg = /<tr data-testid="assignment-row-[^"]+" data-person-id="person-lee" data-open="true">[\s\S]*?<\/tr>/.exec(item)[0];
  assert.ok(testid(asg, 'assignment-from').startsWith(formatDate(today)), testid(asg, 'assignment-from'));
  assert.equal(testid(asg, 'assignment-to'), 'Now');
  assert.match(item, /Checked out to Lee Park by the CSV import/);
  // Lee sees it on My equipment, since today.
  const lee = await signInAs('person-lee');
  const my = await page('/my', lee);
  assert.equal(attr(block(my, 'my-item-row-NW-0010'), 'my-item-since', 'data-date'), today);
  // People: Lee now holds 2 items.
  assert.equal(attr(block(await page('/people', ben), 'person-row-person-lee'), 'person-item-count', 'data-value'), '2');
});

test('check 3: the items export has every item with holder and warranty state; the assignments export has NW-0006 to Maya Chen', async () => {
  const r = await get('/export/items.csv', ben);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(r.headers.get('content-disposition'), `attachment; filename="items-${today}.csv"`);
  const rows = parseCsv(await r.text());
  const header = rows[0];
  assert.equal(header.join(','), 'tag,type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,warranty_state,status,holder_name,holder_email,location,notes,retire_reason,created_at,version');
  const col = (name) => header.indexOf(name);
  const data = rows.slice(1);
  assert.deepEqual(data.map((x) => x[0]), ['NW-0001', 'NW-0002', 'NW-0003', 'NW-0004', 'NW-0005', 'NW-0006', 'NW-0007', 'NW-0008', 'NW-0009', 'NW-0010']);
  const by = Object.fromEntries(data.map((x) => [x[0], x]));
  assert.deepEqual([by['NW-0001'][col('holder_name')], by['NW-0001'][col('holder_email')], by['NW-0001'][col('warranty_state')]], ['Lee Park', 'lee@fernway.example', 'Ending soon']);
  assert.deepEqual([by['NW-0002'][col('holder_name')], by['NW-0002'][col('warranty_state')]], ['Jo Park', 'Covered']);
  assert.deepEqual([by['NW-0005'][col('holder_name')], by['NW-0005'][col('warranty_state')]], ['Sam Okafor', 'Expired']);
  assert.deepEqual([by['NW-0010'][col('holder_name')], by['NW-0010'][col('status')], by['NW-0010'][col('warranty_state')]], ['Lee Park', 'assigned', 'No warranty date']);
  assert.deepEqual([by['NW-0009'][col('holder_name')], by['NW-0009'][col('status')], by['NW-0009'][col('cost')]], ['', 'in_stock', '379.00']);

  const a = await get('/export/assignments.csv', ben);
  assert.equal(a.headers.get('content-disposition'), `attachment; filename="assignments-${today}.csv"`);
  const asg = parseCsv(await a.text());
  assert.equal(asg[0].join(','), 'tag,make,model,person_name,person_email,checked_out_at,checked_out_by,condition_out,checked_in_at,checked_in_by,condition_in');
  const maya = asg.find((x) => x[0] === 'NW-0006' && x[3] === 'Maya Chen');
  assert.ok(maya, 'NW-0006 to Maya Chen');
  assert.equal(maya[4], 'maya@fernway.example');
  assert.ok(maya[8], 'it was checked in');
  assert.equal(maya[10], 'Keyboard not responding');
  assert.ok(asg.find((x) => x[0] === 'NW-0010' && x[3] === 'Lee Park' && x[8] === ''), 'the imported open assignment');
});

test('the import form: a file and text together, or neither, are refused; a bad file shows the reason', async () => {
  const both = await previewForm(ben, { file: `${HEADER}\nLaptop,A,B,,,,,,,\n`, text: `${HEADER}\nLaptop,A,B,,,,,,,\n` });
  assert.equal(both.status, 400);
  assert.equal(testid(await both.text(), 'form-error'), 'Choose a file or paste the CSV text, not both. Clear the text box to use the file.');
  const none = await previewForm(ben, {});
  assert.equal(none.status, 400);
  assert.equal(testid(await none.text(), 'form-error'), 'Choose a CSV file or paste the CSV text, then choose Preview.');
  const bad = await previewForm(ben, { text: 'name,email\nBen,ben@fernway.example\n' });
  assert.equal(bad.status, 400);
  const badHtml = await bad.text();
  assert.match(testid(badHtml, 'form-error'), /must be the header row/);
  assert.doesNotMatch(badHtml, /data-testid="import-confirm"/);
  // The pasted text stays in the box so it can be fixed (form submission sends text-box line breaks as CRLF).
  assert.match(badHtml, /<textarea[^>]*data-testid="import-text">name,email\r?\nBen,ben@fernway.example\r?\n<\/textarea>/);
  // Nothing ready: the confirm button is disabled and the server refuses it anyway.
  const zero = await previewForm(ben, { text: `${HEADER}\nTablet,Apple,iPad,,,,,,,\n` });
  const zeroHtml = await zero.text();
  assert.match(zeroHtml, /data-testid="import-confirm" disabled>Nothing to import</);
  const refused = await confirmFrom(zeroHtml, ben);
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /Nothing to import: no row is ready/);
});

test('employees cannot import or export (server-side)', async () => {
  const lee = await signInAs('person-lee');
  for (const p of ['/import', '/import/template.csv', '/export/items.csv', '/export/assignments.csv']) {
    const r = await get(p, lee);
    assert.equal(r.status, 403, p);
    assert.match(await r.text(), /Only IT can open this page\./);
  }
  const before = app.db.prepare('SELECT count(*) AS n FROM item').get().n;
  const pv = await previewForm(lee, { text: `${HEADER}\nMonitor,Dell,27 monitor,LEE1,,,,,,\n` });
  assert.equal(pv.status, 403);
  const cf = await post('/import/confirm', { csv_b64: Buffer.from(`${HEADER}\nMonitor,Dell,27 monitor,LEE1,,,,,,\n`).toString('base64'), expect_ready: '2' }, lee);
  assert.equal(cf.status, 403);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM item').get().n, before);
  // Not signed in: sent to sign in.
  const anon = await get('/export/items.csv');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/signin');
});
