import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF } from './helpers.js';
import { ValidationError, ForbiddenError, AppError } from '../src/errors.js';

let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(() => ctx.cleanup());

const base = { sku: 'NB-1', name: 'Notebook', unit: 'each', barcode: '', unit_cost: '3.10', reorder_point: '2', reorder_qty: '5', supplier_id: 'sup_metro' };

function rejects(fn, Type, re) {
  try { fn(); } catch (err) {
    assert.ok(err instanceof Type, `expected ${Type.name}, got ${err.constructor.name}: ${err.message}`);
    if (re) assert.match(err.fields ? Object.values(err.fields).join(' ') : err.message, re);
    return err;
  }
  assert.fail('expected an error');
}

test('items list: search by name, SKU and barcode; filters by location, supplier and low stock', () => {
  const d = ctx.app.domain;
  assert.deepEqual(d.listItems(STAFF, { q: 'glass' }).map((i) => i.sku), ['GC-32']);
  assert.deepEqual(d.listItems(STAFF, { q: 'mh-01' }).map((i) => i.sku), ['MH-01']);
  assert.deepEqual(d.listItems(STAFF, { q: '012345678905' }).map((i) => i.sku), ['GC-32']);
  assert.deepEqual(d.listItems(STAFF, { q: '%' }).map((i) => i.sku), [], 'LIKE wildcards are literal');
  assert.deepEqual(d.listItems(STAFF, { supplier_id: 'sup_metro' }).map((i) => i.sku).sort(), ['PT-12', 'TB-33']);
  assert.deepEqual(d.listItems(STAFF, { low: true }).map((i) => i.sku), ['GL-M']);
  const van2 = d.listItems(STAFF, { location_id: 'loc_van2' });
  assert.ok(!van2.some((i) => i.sku === 'VB-10' || i.sku === 'TB-33'), 'items with nothing at Van 2 are not listed');
  assert.equal(van2.find((i) => i.sku === 'GC-32').at_location, 2);
});

test('admins create items; SKUs are unique (case-insensitive) and so are barcodes', () => {
  const d = ctx.app.domain;
  const item = d.createItem(ADMIN, base);
  assert.equal(item.sku, 'NB-1');
  assert.equal(item.unit_cost_cents, 310);
  assert.equal(item.on_hand, 0);
  rejects(() => d.createItem(ADMIN, { ...base, sku: 'GC-32' }), ValidationError, /GC-32 is already used by Glass cleaner/);
  rejects(() => d.createItem(ADMIN, { ...base, sku: 'gc-32' }), ValidationError, /already used/);
  rejects(() => d.createItem(ADMIN, { ...base, sku: 'NB-2', barcode: '012345678905' }), ValidationError, /Barcode 012345678905 is already used/);
  assert.equal(d.listItems(ADMIN, {}).filter((i) => i.sku === 'GC-32').length, 1);
});

test('item validation: required fields, money and whole numbers', () => {
  const d = ctx.app.domain;
  const err = rejects(() => d.createItem(ADMIN, { sku: '', name: '', unit: '', unit_cost: 'abc', reorder_point: '-1', reorder_qty: '1.5', supplier_id: '' }), ValidationError);
  assert.deepEqual(Object.keys(err.fields).sort(), ['name', 'reorder_point', 'reorder_qty', 'sku', 'supplier_id', 'unit', 'unit_cost']);
  rejects(() => d.createItem(ADMIN, { ...base, unit_cost: '4.255' }), ValidationError, /Unit cost/);
  assert.equal(d.createItem(ADMIN, { ...base, unit_cost: '$1,204.50' }).unit_cost_cents, 120450);
});

test('staff cannot create, edit or archive items (server-side)', () => {
  const d = ctx.app.domain;
  rejects(() => d.createItem(STAFF, base), ForbiddenError);
  rejects(() => d.updateItem(STAFF, 'itm_gc32', { ...base, sku: 'GC-32' }), ForbiddenError);
  rejects(() => d.archiveItem(STAFF, 'itm_vb10'), ForbiddenError);
  assert.equal(d.getItem(ADMIN, 'GC-32').unit_cost_cents, 425);
});

test('R8: archiving the mop heads is refused because 18 are on hand', () => {
  const err = rejects(() => ctx.app.domain.archiveItem(ADMIN, 'itm_mh01'), AppError, /18 each on hand/);
  assert.equal(err.status, 409);
  assert.equal(ctx.app.domain.getItem(ADMIN, 'MH-01').archived, false);
});

test('R8: an item with stock on order cannot be archived: "PO-0007 has 20 on order."', () => {
  const { db, domain } = ctx.app;
  const item = domain.createItem(ADMIN, base);
  // Put the new (empty) item on the sent purchase order PO-0007.
  db.prepare(`INSERT INTO po_line (id, po_id, item_id, qty_ordered, qty_received, unit_cost_cents) VALUES ('pol_t', 'po_0007', ?, 20, 0, 310)`).run(item.id);
  rejects(() => domain.archiveItem(ADMIN, item.id), AppError, /^PO-0007 has 20 on order\.$/);
  // Once fully received (or the PO is no longer open) it is no longer on order.
  db.prepare(`UPDATE po_line SET qty_received = 20 WHERE id = 'pol_t'`).run();
  const archived = domain.archiveItem(ADMIN, item.id);
  assert.equal(archived.archived, true);
});

test('R8: an empty item with nothing on order is archived (never deleted) and hidden from the default list', () => {
  const d = ctx.app.domain;
  const item = d.createItem(ADMIN, base);
  d.archiveItem(ADMIN, item.id);
  assert.ok(!d.listItems(ADMIN, {}).some((i) => i.sku === 'NB-1'));
  const withArchived = d.listItems(ADMIN, { archived: true }).find((i) => i.sku === 'NB-1');
  assert.equal(withArchived.archived, true);
  assert.equal(withArchived.low, false, 'archived items are never flagged low');
  assert.ok(ctx.app.db.prepare('SELECT 1 FROM item WHERE id = ?').get(item.id));
  d.unarchiveItem(ADMIN, item.id);
  assert.ok(d.listItems(ADMIN, {}).some((i) => i.sku === 'NB-1'));
});

test('R10: the unit cannot change once the item has movements; it can before', () => {
  const d = ctx.app.domain;
  const gc = d.getItem(ADMIN, 'GC-32');
  const input = { sku: 'GC-32', name: gc.name, unit: 'can', barcode: gc.barcode, unit_cost: '4.25', reorder_point: '12', reorder_qty: '24', supplier_id: gc.supplier_id };
  rejects(() => d.updateItem(ADMIN, gc.id, input), ValidationError, /unit cannot change once an item has movements/);
  assert.equal(d.getItem(ADMIN, 'GC-32').unit, 'bottle');
  // Other edits still work.
  const edited = d.updateItem(ADMIN, gc.id, { ...input, unit: 'bottle', name: 'Glass cleaner, 32 oz (blue)' });
  assert.equal(edited.name, 'Glass cleaner, 32 oz (blue)');
  // A new item without movements can change unit.
  const nb = d.createItem(ADMIN, base);
  assert.equal(d.updateItem(ADMIN, nb.id, { ...base, unit: 'pack' }).unit, 'pack');
});

test('editing a unit cost records the previous cost in the item history (admins only)', () => {
  const d = ctx.app.domain;
  const gc = d.getItem(ADMIN, 'GC-32');
  d.updateItem(ADMIN, gc.id, { sku: 'GC-32', name: gc.name, unit: 'bottle', barcode: gc.barcode, unit_cost: '4.50', reorder_point: '12', reorder_qty: '24', supplier_id: gc.supplier_id });
  const page = d.itemPage(ADMIN, 'GC-32');
  assert.equal(page.item.value_cents, 13 * 450);
  assert.deepEqual(page.costHistory.map((c) => [c.from_cents, c.to_cents]), [[425, 450]]);
  assert.deepEqual(d.itemPage(STAFF, 'GC-32').costHistory, []);
});

test('R4 bookkeeping: raising stock above the reorder point via a lower reorder point clears low_alerted', () => {
  const d = ctx.app.domain;
  const gl = d.getItem(ADMIN, 'GL-M');
  d.updateItem(ADMIN, gl.id, { sku: 'GL-M', name: gl.name, unit: 'box', barcode: '', unit_cost: '9.80', reorder_point: '5', reorder_qty: '20', supplier_id: gl.supplier_id });
  const after = d.getItem(ADMIN, 'GL-M');
  assert.equal(after.low, false);
  assert.equal(after.low_alerted, false);
});

test('R2: movements and events cannot be edited or deleted', () => {
  const { db } = ctx.app;
  assert.throws(() => db.prepare('UPDATE movement SET quantity = 99').run(), /permanent/);
  assert.throws(() => db.prepare('DELETE FROM movement').run(), /permanent/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /permanent/);
  assert.throws(() => db.prepare(`INSERT INTO movement (id, at, item_id, location_id, quantity, type) VALUES ('x', '2026-01-01', 'itm_gc32', 'loc_store', -1, 'adjust')`).run(), /CHECK/);
});
