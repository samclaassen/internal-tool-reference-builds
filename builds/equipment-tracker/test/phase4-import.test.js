'use strict';
// Database-level tests of Phase 4: CSV import (R12) with its errors, and the CSV exports (section 12).
const test = require('node:test');
const assert = require('node:assert/strict');

const { openDatabase, createSchema } = require('../lib/db');
const { loadSeed } = require('../lib/seed');
const repo = require('../lib/repo');
const { performAction, setPersonActive } = require('../lib/actions');
const importer = require('../lib/importer');
const exporter = require('../lib/exporter');
const { parseCsv } = require('../lib/csv');

const SEED_DAY = '2026-10-13';
const AT = '2026-10-13T14:00:00.000Z';
const HEADER = 'type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email';

function freshDb() {
  const db = openDatabase(':memory:');
  createSchema(db);
  loadSeed(db, SEED_DAY);
  return db;
}
const ben = (db) => repo.getPerson(db, 'person-ben');
const csv = (...rows) => [HEADER, ...rows].join('\n');
const preview = (db, ...rows) => importer.buildPreview(db, csv(...rows));
const rowErrors = (p, row) => p.rows.find((r) => r.row === row).errors;
const doImport = (db, text, opts = {}) => importer.importCsv(db, text, { actor: ben(db), at: AT, ...opts });
const itemCount = (db) => db.prepare('SELECT count(*) AS n FROM item').get().n;
const nextTagNumber = (db) => repo.getSettings(db).next_tag_number;

test('import error: unknown type (and a type that is no longer in use)', () => {
  const db = freshDb();
  const p = preview(db,
    'Tablet,Apple,iPad Air,DMPX1,2026-10-01,599,,2027-10-01,,',
    'laptop,Apple,MacBook Air 13,C02NEW1,2026-10-01,1299,,2027-10-01,,', // type names match ignoring case
    ',Apple,No type,,,,,,,');
  assert.equal(p.rows[0].status, 'error');
  assert.deepEqual(rowErrors(p, 2), ['Unknown type "Tablet". Use one of: Accessory, Laptop, Monitor, Other, Phone.']);
  assert.equal(p.rows[1].status, 'ready');
  assert.equal(p.rows[1].values.type_id, 'type-laptop');
  assert.deepEqual(rowErrors(p, 4), ['Type is required.']);

  repo.setTypeActive(db, 'type-accessory', false);
  const p2 = preview(db, 'Accessory,Apple,Magic Mouse,,,79,,,,');
  assert.match(rowErrors(p2, 2)[0], /^The type Accessory is no longer in use\./);
});

test('import error: bad dates (not a real date, wrong format, warranty before purchase)', () => {
  const db = freshDb();
  const p = preview(db,
    'Laptop,Apple,MacBook Air 13,C02D1,2024-02-30,1299,,2027-03-15,,',
    'Laptop,Apple,MacBook Air 13,C02D2,2024-03-15,1299,,03/15/2027,,',
    'Laptop,Apple,MacBook Air 13,C02D3,2024-03-15,1299,,2023-03-15,,',
    'Laptop,Apple,MacBook Air 13,C02D4,soon,1299,,,,');
  assert.deepEqual(rowErrors(p, 2), ['Bad date in purchase_date: "2024-02-30" is not a real date. Use YYYY-MM-DD, like 2024-03-15.']);
  assert.deepEqual(rowErrors(p, 3), ['Bad date in warranty_end: "03/15/2027" is not a real date. Use YYYY-MM-DD, like 2024-03-15.']);
  assert.deepEqual(rowErrors(p, 4), ['Warranty end 2023-03-15 is before the purchase date 2024-03-15.']);
  assert.deepEqual(rowErrors(p, 5), ['Bad date in purchase_date: "soon" is not a real date. Use YYYY-MM-DD, like 2024-03-15.']);
  assert.equal(p.readyCount, 0);
  assert.equal(p.errorCount, 4);
});

test('import error: duplicate serial (on an existing item, or earlier in the same file); retired serials are free', () => {
  const db = freshDb();
  const p = preview(db,
    'Laptop,Apple,MacBook Air 13,C02YP7,2024-03-15,1299,,2027-03-15,,',
    'Laptop,Apple,MacBook Pro 14,c02xk1,,,,,,', // case-insensitive (R4)
    'Monitor,Dell,27 monitor,CN0NEW1,,379,,,,',
    'Monitor,Dell,27 monitor,CN0NEW1,,379,,,,',
    'Laptop,Lenovo,ThinkPad X1,PF3K9,,,,,,'); // NW-0007 is retired, so its serial may be reused
  assert.deepEqual(rowErrors(p, 2), ['Serial C02YP7 is already on NW-0002.']);
  assert.deepEqual(rowErrors(p, 3), ['Serial c02xk1 is already on NW-0001.']);
  assert.equal(p.rows[2].status, 'ready');
  assert.deepEqual(rowErrors(p, 5), ['Serial CN0NEW1 is also on row 4 of this file.']);
  assert.equal(p.rows[4].status, 'ready');
  assert.deepEqual(p.rows.filter((r) => r.status === 'ready').map((r) => r.tag), ['NW-0009', 'NW-0010']);

  // Importing the same spreadsheet twice (section 13): the second preview reports every serial as a duplicate.
  const text = csv('Monitor,Dell,27 monitor,CN0TWICE,,379,,,,');
  doImport(db, text, { expectReady: '2' });
  const again = importer.buildPreview(db, text);
  assert.equal(again.readyCount, 0);
  assert.deepEqual(rowErrors(again, 2), ['Serial CN0TWICE is already on NW-0009.']);
});

test('import error: unknown holder, inactive holder, not an email', () => {
  const db = freshDb();
  const ok = repo.getItemByTag(db, 'NW-0004');
  // Priya holds nothing, so she can be deactivated.
  setPersonActive(db, 'person-priya', false, { actor: ben(db) });
  const p = preview(db,
    'Phone,Apple,iPhone 15,F17NEW1,,899,,,,nobody@fernway.example',
    'Phone,Apple,iPhone 15,F17NEW2,,899,,,,priya@fernway.example',
    'Phone,Apple,iPhone 15,F17NEW3,,899,,,,not an email',
    'Phone,Apple,iPhone 15,F17NEW4,,899,,,,LEE@Fernway.example ');
  assert.deepEqual(rowErrors(p, 2), ['Unknown holder nobody@fernway.example: nobody on People has this email.']);
  assert.deepEqual(rowErrors(p, 3), ['Holder priya@fernway.example (Priya Nair) is inactive. Only active people can receive items.']);
  assert.deepEqual(rowErrors(p, 4), ['Unknown holder not an email: nobody on People has this email.']);
  assert.equal(p.rows[3].status, 'ready');
  assert.equal(p.rows[3].holder.id, 'person-lee');
  assert.equal(repo.getItemByTag(db, 'NW-0004').version, ok.version);
});

test('import errors: other field rules (R6) and several errors on one row', () => {
  const db = freshDb();
  const p = preview(db,
    `Laptop,,${'M'.repeat(81)},,,-5,,,,`,
    'Laptop,Apple,MacBook,,,"100,000.01",,,,',
    'Laptop,Apple,MacBook,,,abc,,,,',
    'Laptop,Apple,MacBook,,,,,,,,extra');
  assert.deepEqual(rowErrors(p, 2), ['Make is required.', 'Model can be at most 80 characters.', 'Cost must be between $0 and $100,000. (cost "-5")']);
  assert.deepEqual(rowErrors(p, 3), ['Cost must be between $0 and $100,000. (cost "100,000.01")']);
  assert.deepEqual(rowErrors(p, 4), ['Cost must be an amount in dollars, like 1299 or 1,299.00. (cost "abc")']);
  assert.match(rowErrors(p, 5)[0], /This row has 11 values but the header row has 10 columns/);
});

test('import: the header row (columns in any order, missing optional columns, ignored and missing columns)', () => {
  const db = freshDb();
  const p = importer.buildPreview(db, '﻿Model,Type,Make,Serial Number,Asset Tag\nThinkPad X1,Laptop,Lenovo,PF9ZZ1,OLD-17\n\n');
  assert.deepEqual(p.fileErrors, []);
  assert.deepEqual(p.columns, ['type', 'make', 'model', 'serial_number']);
  assert.deepEqual(p.ignoredColumns, ['asset_tag']);
  assert.equal(p.rows[0].status, 'ready');
  assert.deepEqual([p.rows[0].values.make, p.rows[0].values.model, p.rows[0].values.serial_number], ['Lenovo', 'ThinkPad X1', 'PF9ZZ1']);
  assert.equal(p.blankRows, 1);

  assert.match(importer.buildPreview(db, 'type,make\nLaptop,Apple\n').fileErrors[0], /missing: model/);
  assert.match(importer.buildPreview(db, 'type,make,model,type\nLaptop,Apple,X,Laptop\n').fileErrors[0], /The column type appears twice/);
  assert.match(importer.buildPreview(db, '   \n').fileErrors[0], /The CSV is empty/);
  assert.match(importer.buildPreview(db, `${HEADER}\n`).fileErrors[0], /header row but no item rows/);
  assert.match(importer.buildPreview(db, `${HEADER}\nLaptop,"Apple\n`).fileErrors[0], /a quoted field is never closed/);
});

test('import: only valid rows, in one transaction, tags in row order (R1, R12)', () => {
  const db = freshDb();
  const text = csv(
    'Monitor,Dell,27 monitor,CN0D27C,2026-10-01,379,Dell Direct,2029-10-01,Storage room,',
    'Laptop,Apple,MacBook Air 13,C02YP7,2024-03-15,1299,,2027-03-15,,',
    'Phone,Apple,iPhone 15,F17ZZ9,2026-10-01,899,,2027-10-01,,nobody@fernway.example',
    'Laptop,Apple,MacBook Pro 14,C02LEE2,2026-10-05,"$2,399.00",,2029-10-05,Home,lee@fernway.example');
  const p = importer.buildPreview(db, text);
  assert.equal(importer.readyKey(p), '2,5');
  const before = itemCount(db);
  const result = doImport(db, text, { expectReady: '2,5', sourceName: 'the file items.csv' });
  assert.deepEqual(result.items.map((i) => i.tag), ['NW-0009', 'NW-0010']);
  assert.equal(result.message, 'Imported 2 items: NW-0009, NW-0010. 2 rows with errors were not imported.');
  assert.equal(itemCount(db), before + 2);
  assert.equal(nextTagNumber(db), 11);

  const monitor = repo.getItemByTag(db, 'NW-0009');
  assert.deepEqual([monitor.status, monitor.holder_id, monitor.type_id, monitor.make, monitor.model, monitor.serial_number,
    monitor.purchase_date, monitor.cost_cents, monitor.supplier, monitor.warranty_end, monitor.location, monitor.version],
  ['in_stock', null, 'type-monitor', 'Dell', '27 monitor', 'CN0D27C', '2026-10-01', 37900, 'Dell Direct', '2029-10-01', 'Storage room', 1]);
  const events = repo.listItemEvents(db, monitor.id);
  assert.deepEqual(events.map((e) => e.type), ['imported']);
  assert.equal(events[0].data.row, 2);
  assert.equal(events[0].data.source, 'the file items.csv');

  // A row with holder_email is created checked out to that person, with an open assignment from now.
  const laptop = repo.getItemByTag(db, 'NW-0010');
  assert.equal(laptop.status, 'assigned');
  assert.equal(laptop.holder_id, 'person-lee');
  assert.equal(laptop.cost_cents, 239900);
  const asg = repo.listAssignments(db, laptop.id);
  assert.equal(asg.length, 1);
  assert.deepEqual([asg[0].person_id, asg[0].checked_out_at, asg[0].checked_out_by, asg[0].checked_in_at], ['person-lee', AT, 'person-ben', null]);
  assert.deepEqual(repo.listItemEvents(db, laptop.id).map((e) => e.type).sort(), ['checked_out', 'imported']);
  assert.deepEqual(repo.listHeldItems(db, 'person-lee').map((i) => i.tag), ['NW-0001', 'NW-0010']);

  // The batch can be read back for the result page.
  const batch = importer.getImportBatch(db, result.batchId);
  assert.deepEqual(batch.items.map((i) => i.tag), ['NW-0009', 'NW-0010']);
  assert.equal(batch.errorCount, 2);
  assert.equal(batch.message, result.message);
  // Imported items behave like any other: a normal check-in works.
  performAction(db, 'check_in', 'NW-0010', { condition_in: 'Fine' }, { actor: ben(db), at: AT, settings: repo.getSettings(db), origin: 'http://x', expectedVersion: 1 });
  assert.equal(repo.getItemByTag(db, 'NW-0010').status, 'in_stock');
});

test('import: refused when the ready rows changed since the preview, or when nothing is ready; nothing is written', () => {
  const db = freshDb();
  const text = csv('Monitor,Dell,27 monitor,CN0RACE,,379,,,,', 'Monitor,Dell,27 monitor,CN0OTHER,,379,,,,');
  // Someone adds an item with the first serial after the preview was shown.
  repo.createItem(db, { type_id: 'type-monitor', make: 'Dell', model: '27 monitor', serial_number: 'CN0RACE', purchase_date: null, cost_cents: null, supplier: null, warranty_end: null, location: null, notes: null }, { actorId: 'person-dana', at: AT });
  const count = itemCount(db);
  const tagNo = nextTagNumber(db);
  assert.throws(() => doImport(db, text, { expectReady: '2,3' }), (err) => {
    assert.equal(err.status, 409);
    assert.match(err.message, /Something changed since the preview/);
    assert.equal(importer.readyKey(err.preview), '3');
    return true;
  });
  assert.throws(() => doImport(db, csv('Tablet,X,Y,,,,,,,'), { expectReady: '' }), /Nothing to import/);
  assert.throws(() => doImport(db, 'not,a,header\n1,2,3', { expectReady: '' }), /must be the header row/);
  assert.equal(itemCount(db), count);
  assert.equal(nextTagNumber(db), tagNo);
  assert.equal(db.prepare("SELECT count(*) AS n FROM event WHERE type = 'imported'").get().n, 0);
});

test('import: decoding an upload (UTF-8 with or without BOM; other encodings and large files refused)', () => {
  assert.equal(importer.decodeUpload(Buffer.from('﻿type,make,model\n', 'utf8')).text, 'type,make,model\n');
  assert.equal(importer.decodeUpload(Buffer.from('Café', 'utf8')).text, 'Café');
  assert.match(importer.decodeUpload(Buffer.from([0x43, 0x61, 0x66, 0xe9])).error, /not UTF-8/); // Windows-1252 "Café"
  assert.match(importer.decodeUpload(Buffer.alloc(importer.MAX_FILE_BYTES + 1, 0x41)).error, /larger than 1 MB/);
});

test('export: items CSV has every item with holder and warranty state; assignments CSV has every hand-over', () => {
  const db = freshDb();
  const itemsText = exporter.itemsCsv(db, { today: SEED_DAY, noticeDays: 30 });
  assert.ok(itemsText.startsWith('﻿'));
  const items = parseCsv(itemsText);
  assert.deepEqual(items[0], exporter.ITEM_COLUMNS);
  assert.equal(items[0].join(','), 'tag,type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,warranty_state,status,holder_name,holder_email,location,notes,retire_reason,created_at,version');
  assert.equal(items.length, 9);
  const byTag = Object.fromEntries(items.slice(1).map((r) => [r[0], Object.fromEntries(exporter.ITEM_COLUMNS.map((c, i) => [c, r[i]]))]));
  assert.deepEqual(Object.keys(byTag), ['NW-0001', 'NW-0002', 'NW-0003', 'NW-0004', 'NW-0005', 'NW-0006', 'NW-0007', 'NW-0008']);
  assert.deepEqual([byTag['NW-0001'].holder_name, byTag['NW-0001'].holder_email, byTag['NW-0001'].warranty_state, byTag['NW-0001'].cost, byTag['NW-0001'].warranty_end],
    ['Lee Park', 'lee@fernway.example', 'Ending soon', '2399.00', '2026-11-02']);
  assert.equal(byTag['NW-0002'].warranty_state, 'Covered');
  assert.equal(byTag['NW-0005'].warranty_state, 'Expired');
  assert.deepEqual([byTag['NW-0006'].status, byTag['NW-0006'].holder_name], ['in_repair', '']);
  assert.deepEqual([byTag['NW-0007'].status, byTag['NW-0007'].retire_reason], ['retired', 'Battery failure']);

  const asg = parseCsv(exporter.assignmentsCsv(db));
  assert.equal(asg[0].join(','), 'tag,make,model,person_name,person_email,checked_out_at,checked_out_by,condition_out,checked_in_at,checked_in_by,condition_in');
  const maya = asg.find((r) => r[0] === 'NW-0006' && r[3] === 'Maya Chen');
  assert.ok(maya);
  assert.equal(maya[10], 'Keyboard not responding');
  assert.ok(maya[8], 'closed assignment has a checked-in time');
  assert.equal(asg.length, 1 + 5);

  // Formula-looking text is neutralised; commas and quotes survive the round trip.
  repo.updateItem(db, 'NW-0004', { ...repo.getItemByTag(db, 'NW-0004'), notes: '=cmd|"/c calc"!A1', location: 'Desk 4, "blue" room' }, { expectedVersion: 1, actorId: 'person-ben', at: AT });
  const again = parseCsv(exporter.itemsCsv(db, { today: SEED_DAY, noticeDays: 30 }));
  const nw4 = again.find((r) => r[0] === 'NW-0004');
  assert.equal(nw4[exporter.ITEM_COLUMNS.indexOf('notes')], '\'=cmd|"/c calc"!A1');
  assert.equal(nw4[exporter.ITEM_COLUMNS.indexOf('location')], 'Desk 4, "blue" room');

  // The template is the import header.
  assert.equal(exporter.templateCsv(), `﻿${HEADER}\r\n`);
});
