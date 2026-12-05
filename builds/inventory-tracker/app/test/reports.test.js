// Phase 4: reports (stock value by location and supplier, low stock, usage) and the movement export.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF, PRIYA } from './helpers.js';
import { ForbiddenError } from '../src/errors.js';
import { csvText } from '../src/reports.js';

let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(async () => { await ctx.app.outbox.deliverQueued(); ctx.cleanup(); });

const R = () => ctx.app.reports;
const DAY = 24 * 3600 * 1000;

/** Minimal RFC 4180 parser for the tests. */
function parseCsv(text) {
  assert.equal(text.charCodeAt(0), 0xfeff, 'starts with a UTF-8 byte order mark');
  const s = text.slice(1);
  const rows = [];
  let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && s[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

test('stock value by location matches section 14: Store room $805.20, Van 1 $197.30, Van 2 $130.55, total $1,133.05', () => {
  const r = R().stockValueByLocation(ADMIN);
  assert.deepEqual(r.rows.map((x) => [x.name, x.units, x.value_cents]), [
    ['Store room', 52, 80520], ['Van 1', 14, 19730], ['Van 2', 10, 13055],
  ]);
  assert.equal(r.value_cents, 113305);
  assert.equal(r.units, 76);
});

test('stock value by supplier adds up to the same total', () => {
  const r = R().stockValueBySupplier(ADMIN);
  assert.deepEqual(r.rows.map((x) => [x.name, x.items, x.units, x.value_cents]), [
    ['Metro Paper Co.', 2, 10, 35500], ['ProClean Wholesale', 6, 66, 77805],
  ]);
  assert.equal(r.value_cents, 113305);
});

test('R6: values follow the latest unit cost', () => {
  const P = ctx.app.purchasing;
  P.receive(ADMIN, 'PO-0007', { location_id: 'STORE', lines: { 'VB-10': '8' } });
  // Vacuum bags: 6 + 8 = 14 at $14.20 (the PO cost equals the item cost), Store room +8 x $14.20.
  assert.equal(R().stockValueByLocation(ADMIN).rows[0].value_cents, 80520 + 8 * 1420);
  ctx.app.domain.updateItem(ADMIN, 'itm_vb10', { sku: 'VB-10', name: 'Vacuum bags, pack of 10', unit: 'pack', unit_cost: '15.00', reorder_point: '4', reorder_qty: '8', supplier_id: 'sup_proclean' });
  assert.equal(R().stockValueByLocation(ADMIN).value_cents, 113305 + 8 * 1420 + 14 * 80);
});

test('low stock lists nitrile gloves with 20 on order, covered by the open order; a new low item needs reordering', () => {
  let low = R().lowStock(ADMIN);
  assert.deepEqual(low.map((i) => [i.sku, i.on_hand, i.reorder_point, i.on_order, i.covered]), [['GL-M', 7, 10, 20, true]]);
  ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  low = R().lowStock(ADMIN);
  assert.deepEqual(low.map((i) => [i.sku, i.on_hand, i.on_order, i.covered]), [['GC-32', 11, 0, false], ['GL-M', 7, 20, true]]);
});

test('usage over the last 30 and 90 days counts only "use" movements: glass cleaner 18 bottles', () => {
  const u30 = R().usage(ADMIN, 30);
  assert.equal(u30.days, 30);
  assert.deepEqual(Object.fromEntries(u30.rows.map((r) => [r.sku, r.used])), {
    'GC-32': 18, 'GL-M': 9, 'MH-01': 6, 'DS-1G': 5, 'MF-24': 4, 'VB-10': 3, 'PT-12': 3, 'TB-33': 2,
  });
  assert.equal(u30.rows[0].sku, 'GC-32', 'most used first');
  assert.equal(u30.rows[0].uses, 12);
  assert.equal(u30.rows[0].value_cents, 18 * 425);
  assert.deepEqual(R().usage(ADMIN, 90).rows.map((r) => [r.sku, r.used]), u30.rows.map((r) => [r.sku, r.used]));
  // Moves, adjustments and receipts are not usage.
  ctx.app.stock.move(ADMIN, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' });
  ctx.app.stock.adjust(ADMIN, { item: 'GC-32', location_id: 'loc_store', quantity: '-1', reason: 'Damaged' });
  ctx.app.stock.use(PRIYA, { item: 'GC-32', location_id: 'loc_van1', quantity: '1' });
  assert.equal(R().usage(ADMIN, 30).rows.find((r) => r.sku === 'GC-32').used, 19);
  // Anything other than 30 or 90 falls back to 30.
  assert.equal(R().usage(ADMIN, 7).days, 30);
});

test('section 11: moving the clock forward moves the usage window', () => {
  ctx.app.clock.advance(60 * DAY);
  assert.deepEqual(R().usage(ADMIN, 30).rows, []);
  assert.equal(R().usage(ADMIN, 90).rows.find((r) => r.sku === 'GC-32').used, 18);
  ctx.app.clock.advance(35 * DAY);
  assert.deepEqual(R().usage(ADMIN, 90).rows, []);
});

test('R9: reports and the export are for admins only', () => {
  for (const fn of ['stockValueByLocation', 'stockValueBySupplier', 'lowStock', 'usage', 'movementsCsv']) {
    assert.throws(() => R()[fn](STAFF), ForbiddenError, fn);
    assert.throws(() => R()[fn](PRIYA), ForbiddenError, fn);
  }
});

test('movement export: every movement, with the section 12 columns, person, reason, PO and count numbers', () => {
  ctx.app.stock.move(ADMIN, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' });
  ctx.app.stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Damaged' });
  const c = ctx.app.counts.start(PRIYA, { location_id: 'VAN1' });
  ctx.app.counts.submit(PRIYA, c.number, { lines: { 'GC-32': 3, 'GL-M': 3, 'DS-1G': 1, 'MF-24': 1, 'MH-01': 3, 'VB-10': 1, 'TB-33': 1, 'PT-12': 1 } });
  ctx.app.counts.approve(ADMIN, c.number);
  const { csv, rows } = R().movementsCsv(ADMIN);
  const table = parseCsv(csv);
  assert.deepEqual(table[0], ['Date and time (UTC)', 'SKU', 'Item', 'Location', 'Type', 'Quantity', 'Person', 'Reason', 'Purchase order', 'Count']);
  const body = table.slice(1);
  const total = ctx.app.db.prepare('SELECT COUNT(*) AS n FROM movement').get().n;
  assert.equal(body.length, total);
  assert.equal(rows, total);
  for (const r of body) assert.equal(r.length, 10);
  // Every movement, in time order, and the quantities sum to the stock on hand.
  assert.equal(body.reduce((a, r) => a + Number(r[5]), 0), ctx.app.db.prepare('SELECT SUM(quantity) AS n FROM movement').get().n);
  const times = body.map((r) => r[0]);
  assert.deepEqual([...times].sort(), times);
  assert.match(body[0][0], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  const types = new Set(body.map((r) => r[4]));
  assert.deepEqual([...types].sort(), ['adjust', 'count', 'move', 'opening', 'receive', 'use']);
  const receipts = body.filter((r) => r[4] === 'receive');
  assert.deepEqual(receipts.map((r) => [r[1], r[3], r[5], r[8]]), [['TB-33', 'Store room', '6', 'PO-0006'], ['PT-12', 'Store room', '6', 'PO-0006']]);
  const counts = body.filter((r) => r[4] === 'count');
  assert.deepEqual(counts.map((r) => [r[1], r[2], r[3], r[5], r[6], r[9]]).sort(), [
    ['GL-M', 'Nitrile gloves, medium, box of 100', 'Van 1', '1', 'Dana Reyes', 'C-0001'],
    ['MF-24', 'Microfiber cloths, pack of 24', 'Van 1', '-1', 'Dana Reyes', 'C-0001'],
  ]);
  const adj = body.find((r) => r[4] === 'adjust');
  assert.deepEqual([adj[1], adj[5], adj[6], adj[7]], ['MH-01', '-2', 'Dana Reyes', 'Damaged']);
  const moves = body.filter((r) => r[4] === 'move' && r[1] === 'GC-32');
  assert.deepEqual(moves.map((r) => [r[3], r[5]]), [['Store room', '-4'], ['Van 2', '4']]);
  const uses = body.filter((r) => r[4] === 'use');
  assert.equal(uses.filter((r) => r[1] === 'GC-32').reduce((a, r) => a - Number(r[5]), 0), 18);
  assert.ok(uses.every((r) => r[6] === 'Priya Shah' || r[6] === 'Tom Bell'));
  // Item names with commas are quoted.
  assert.match(csv, /,"Glass cleaner, 32 oz",/);
});

test('CSV cells: quoting and no spreadsheet formulas', () => {
  assert.equal(csvText('plain'), 'plain');
  assert.equal(csvText('a, b'), '"a, b"');
  assert.equal(csvText('say "hi"'), '"say ""hi"""');
  assert.equal(csvText('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvText('+1'), "'+1");
  assert.equal(csvText('@cmd'), "'@cmd");
  assert.equal(csvText(null), '');
  ctx.app.domain.createItem(ADMIN, { sku: 'EV-1', name: '=1+2', unit: 'each', unit_cost: '1', reorder_point: '0', reorder_qty: '0', supplier_id: 'sup_metro' });
  ctx.app.stock.adjust(ADMIN, { item: 'EV-1', location_id: 'loc_store', quantity: '1', reason: 'Found' });
  assert.match(R().movementsCsv(ADMIN).csv, /,EV-1,'=1\+2,Store room,adjust,1,Dana Reyes,Found,,\r\n/);
});
