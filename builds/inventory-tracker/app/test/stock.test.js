// Phase 2 business rules: Use, Move and Adjust (section 6) with R1, R2 and R4, on the server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApp, ADMIN, STAFF, MARCO, PRIYA } from './helpers.js';
import { AppError, ValidationError, ForbiddenError } from '../src/errors.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(() => ctx.cleanup());

const at = (sku, code) => {
  const { db } = ctx.app;
  return db.prepare(`SELECT COALESCE(SUM(m.quantity), 0) AS n FROM movement m JOIN item i ON i.id = m.item_id
                     JOIN location l ON l.id = m.location_id WHERE i.sku = ? AND l.code = ?`).get(sku, code).n;
};
const total = (sku) => ctx.app.domain.getItem(ADMIN, sku).on_hand;
const movementCount = () => ctx.app.db.prepare('SELECT COUNT(*) AS n FROM movement').get().n;
const outbox = () => ctx.app.db.prepare('SELECT * FROM notification ORDER BY rowid').all();

function rejects(fn, Type, re) {
  try { fn(); } catch (err) {
    assert.ok(err instanceof Type, `expected ${Type.name}, got ${err.constructor.name}: ${err.message}`);
    if (re) assert.match(err.fields ? Object.values(err.fields).join(' ') : err.message, re);
    return err;
  }
  assert.fail('expected an error');
}

test('worked example: Tom uses 2 glass cleaner at Van 2; one low stock email each for Dana and Marco', async () => {
  const s = ctx.app.stock;
  const r = s.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  assert.equal(r.total, 11);
  assert.equal(r.low_alert, true);
  assert.equal(at('GC-32', 'VAN2'), 0);
  assert.equal(total('GC-32'), 11);
  await ctx.app.outbox.deliverQueued();
  const mail = outbox();
  assert.deepEqual(mail.map((n) => n.to_email).sort(), ['dana@brightside.example', 'marco@brightside.example']);
  for (const n of mail) {
    assert.equal(n.kind, 'low_stock');
    assert.equal(n.subject, 'Low stock: Glass cleaner, 32 oz (11 left, reorder at 12)');
    assert.equal(n.status, 'logged', 'no provider configured: logged, not sent');
    assert.match(n.body, /11 bottles left/);
    assert.match(n.body, /Van 2: 0/);
    assert.match(n.body, /Tom Bell used 2 bottles at Van 2/);
  }
  assert.equal(ctx.app.domain.getItemRowById('itm_gc32').low_alerted, 1);
  const m = ctx.app.db.prepare('SELECT * FROM movement WHERE id = ?').get(r.movement_ids[0]);
  assert.equal(m.type, 'use');
  assert.equal(m.quantity, -2);
  assert.equal(m.person_id, 'per_tom');

  // Still low: using 1 more at Van 1 sends nothing further.
  s.use(STAFF, { item: 'GC-32', location_id: 'loc_van1', quantity: '1' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(total('GC-32'), 10);
  assert.equal(outbox().length, 2);
});

test('R1: Tom using 1 case of trash bags at Van 2 is refused with "Only 0 on hand at Van 2."', () => {
  const before = movementCount();
  const err = rejects(() => ctx.app.stock.use(STAFF, { item: 'TB-33', location_id: 'loc_van2', quantity: '1' }), AppError);
  assert.equal(err.message, 'Only 0 on hand at Van 2.');
  assert.equal(err.status, 409);
  assert.equal(movementCount(), before, 'nothing recorded');
  rejects(() => ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van1', quantity: '4' }), AppError, /^Only 3 on hand at Van 1\.$/);
});

test('worked example: Marco moves 4 glass cleaner from the Store room to Van 2; total unchanged, no email', async () => {
  const s = ctx.app.stock;
  s.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  await ctx.app.outbox.deliverQueued();
  const r = s.move(MARCO, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(at('GC-32', 'STORE'), 4);
  assert.equal(at('GC-32', 'VAN2'), 4);
  assert.equal(total('GC-32'), 11);
  assert.equal(outbox().length, 2, 'only the two emails from the use');
  const sides = ctx.app.db.prepare('SELECT * FROM movement WHERE transfer_id = ? ORDER BY quantity').all(r.transfer_id);
  assert.equal(sides.length, 2);
  assert.deepEqual(sides.map((m) => [m.type, m.location_id, m.quantity]), [['move', 'loc_store', -4], ['move', 'loc_van2', 4]]);
  // The item history shows the move as one entry with both locations.
  const history = ctx.app.domain.itemPage(ADMIN, 'GC-32').history;
  const last = history[history.length - 1];
  assert.equal(last.type, 'move');
  assert.equal(last.from, 'Store room');
  assert.equal(last.to, 'Van 2');
  assert.equal(last.moved, 4);
  assert.equal(last.person_name, 'Marco Silva');
});

test('Move: same source and destination, inactive destination and too many are refused', () => {
  const { stock, domain } = ctx.app;
  rejects(() => stock.move(MARCO, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_store', quantity: '1' }), ValidationError, /different from the source/);
  const shelf = domain.createLocation(ADMIN, { name: 'Shelf B', code: 'SHB' });
  domain.setLocationActive(ADMIN, shelf.id, false);
  rejects(() => stock.move(MARCO, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: shelf.id, quantity: '1' }), ValidationError, /Shelf B is inactive/);
  rejects(() => stock.move(PRIYA, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van1', quantity: '9' }), AppError, /^Only 8 on hand at Store room\.$/);
  rejects(() => stock.move(PRIYA, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: '', quantity: '1' }), ValidationError, /Choose a location to move to/);
  // Staff can move.
  stock.move(PRIYA, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van1', quantity: '2' });
  assert.equal(at('GC-32', 'VAN1'), 5);
});

test('quantities must be whole numbers of at least 1', () => {
  for (const quantity of ['0', '-1', '1.5', 'abc', '', '2000000']) {
    rejects(() => ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity }), ValidationError, /Quantity must be/);
  }
  rejects(() => ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: '', quantity: '1' }), ValidationError, /Choose a location/);
  rejects(() => ctx.app.stock.use(STAFF, { item: 'NOPE', location_id: 'loc_van2', quantity: '1' }), AppError, /No item has SKU NOPE/);
});

test('Adjust: Marco takes 2 damaged mop heads out of the Store room; reason recorded', () => {
  const r = ctx.app.stock.adjust(MARCO, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Damaged' });
  assert.equal(total('MH-01'), 16);
  assert.equal(at('MH-01', 'STORE'), 10);
  const m = ctx.app.db.prepare('SELECT * FROM movement WHERE id = ?').get(r.movement_ids[0]);
  assert.deepEqual([m.type, m.quantity, m.reason, m.person_id], ['adjust', -2, 'Damaged', 'per_marco']);
  // Found adds stock; a typographic minus sign is accepted.
  ctx.app.stock.adjust(MARCO, { item: 'MH-01', location_id: 'loc_van1', quantity: '+1', reason: 'Found' });
  ctx.app.stock.adjust(MARCO, { item: 'MH-01', location_id: 'loc_van1', quantity: '−1', reason: 'Correction' });
  assert.equal(total('MH-01'), 16);
});

test('Adjust is for admins only, and needs a valid reason and a sensible sign', () => {
  const { stock } = ctx.app;
  const before = movementCount();
  rejects(() => stock.adjust(STAFF, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Damaged' }), ForbiddenError, /Only admins can adjust stock/);
  rejects(() => stock.adjust(PRIYA, { item: 'MH-01', location_id: 'loc_van1', quantity: '5', reason: 'Found' }), ForbiddenError);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: '' }), ValidationError, /Choose a reason/);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Stolen' }), ValidationError, /from the list/);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '0', reason: 'Correction' }), ValidationError, /other than 0/);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '2', reason: 'Damaged' }), ValidationError, /must be negative/);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Found' }), ValidationError, /must be positive/);
  rejects(() => stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: '-13', reason: 'Lost' }), AppError, /^Only 12 on hand at Store room\.$/);
  assert.equal(movementCount(), before, 'nothing recorded');
  for (const reason of ['Damaged', 'Lost', 'Found', 'Correction', 'Opening balance']) {
    stock.adjust(ADMIN, { item: 'MH-01', location_id: 'loc_store', quantity: reason === 'Found' ? '1' : '-1', reason });
  }
});

test('R4: low_alerted clears when the total rises above the reorder point; becoming low again sends a new email', async () => {
  const { stock, domain, outbox: ob } = ctx.app;
  stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' }); // 11, emails
  stock.adjust(ADMIN, { item: 'GC-32', location_id: 'loc_store', quantity: '1', reason: 'Found' }); // 12, still low
  await ob.deliverQueued();
  assert.equal(outbox().length, 2);
  stock.adjust(ADMIN, { item: 'GC-32', location_id: 'loc_store', quantity: '1', reason: 'Found' }); // 13, above
  assert.equal(domain.getItemRowById('itm_gc32').low_alerted, 0);
  assert.equal(outbox().length, 2);
  stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van1', quantity: '1' }); // 12, low again
  await ob.deliverQueued();
  const mail = outbox();
  assert.equal(mail.length, 4);
  assert.equal(mail[3].subject, 'Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)');
  // Gloves were already alerted in the seed: using one sends nothing.
  stock.use(PRIYA, { item: 'GL-M', location_id: 'loc_van1', quantity: '1' });
  await ob.deliverQueued();
  assert.equal(outbox().length, 4);
});

test('R4: only active admins get the email; the body lists what is on order', async () => {
  const { stock, domain } = ctx.app;
  const ana = domain.createPerson(ADMIN, { name: 'Ana Ruiz', email: 'ana@brightside.example', role: 'admin', active: '1' });
  domain.updatePerson(ADMIN, ana.id, { name: 'Ana Ruiz', email: 'ana@brightside.example', role: 'admin', active: '0' });
  domain.createPerson(ADMIN, { name: 'Lee Park', email: 'lee@brightside.example', role: 'admin', active: '1' });
  // Vacuum bags: 6 on hand, reorder at 4, 8 on PO-0007.
  stock.use(PRIYA, { item: 'VB-10', location_id: 'loc_van1', quantity: '1' });
  stock.adjust(ADMIN, { item: 'VB-10', location_id: 'loc_store', quantity: '-1', reason: 'Lost' });
  await ctx.app.outbox.deliverQueued();
  const mail = outbox();
  assert.deepEqual(mail.map((n) => n.to_email).sort(), ['dana@brightside.example', 'lee@brightside.example', 'marco@brightside.example']);
  assert.equal(mail[0].subject, 'Low stock: Vacuum bags, pack of 10 (4 left, reorder at 4)');
  assert.match(mail[0].body, /PO-0007: 8 packs outstanding/);
});

test('R4: lowering stock below a raised reorder point by editing the item sends the email once', async () => {
  const { domain } = ctx.app;
  const edit = { sku: 'MH-01', name: 'Mop head', unit: 'each', barcode: '', unit_cost: '7.50', reorder_qty: '20', supplier_id: 'sup_proclean' };
  domain.updateItem(ADMIN, 'itm_mh01', { ...edit, reorder_point: '18' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(outbox().length, 2);
  assert.equal(outbox()[0].subject, 'Low stock: Mop head (18 left, reorder at 18)');
  domain.updateItem(ADMIN, 'itm_mh01', { ...edit, name: 'Mop head, cotton', reorder_point: '18' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(outbox().length, 2, 'no second email while still low');
});

test('a failed email never blocks the action that caused it', async () => {
  ctx.cleanup();
  ctx = makeApp({ mailTransport: { name: 'test', send: async () => { throw new Error('SMTP is down'); } } });
  const r = ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(total('GC-32'), 11, 'the use is recorded');
  assert.ok(r.movement_ids.length === 1);
  const mail = outbox();
  assert.equal(mail.length, 2);
  for (const n of mail) { assert.equal(n.status, 'failed'); assert.equal(n.error, 'SMTP is down'); }
});

test('with an email provider configured, emails are sent after the action commits', async () => {
  ctx.cleanup();
  const sent = [];
  ctx = makeApp({ mailTransport: { name: 'test', send: async (m) => { sent.push(m); } } });
  ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  await ctx.app.outbox.deliverQueued();
  assert.equal(sent.length, 2);
  assert.deepEqual(outbox().map((n) => n.status), ['sent', 'sent']);
});

test('archived items cannot have stock recorded', () => {
  const { domain, stock } = ctx.app;
  const item = domain.createItem(ADMIN, { sku: 'NB-1', name: 'Notebook', unit: 'each', unit_cost: '1', reorder_point: '0', reorder_qty: '1', supplier_id: 'sup_metro' });
  domain.archiveItem(ADMIN, item.id);
  rejects(() => stock.adjust(ADMIN, { item: 'NB-1', location_id: 'loc_store', quantity: '5', reason: 'Found' }), AppError, /Notebook is archived/);
});

test('R2: recording stock only appends movements; existing movements never change', () => {
  const { db, stock } = ctx.app;
  const before = db.prepare('SELECT * FROM movement ORDER BY rowid').all();
  stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '1' });
  stock.move(MARCO, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' });
  stock.adjust(MARCO, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Damaged' });
  const after = db.prepare('SELECT * FROM movement ORDER BY rowid').all();
  assert.equal(after.length, before.length + 4);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.throws(() => db.prepare('UPDATE movement SET quantity = 0 WHERE id = ?').run(after.at(-1).id), /permanent/);
  assert.throws(() => db.prepare('DELETE FROM movement WHERE id = ?').run(after.at(-1).id), /permanent/);
  // Events for each action are recorded and permanent too.
  const types = db.prepare(`SELECT type FROM event WHERE type LIKE 'stock.%' ORDER BY rowid`).all().map((e) => e.type);
  assert.deepEqual(types, ['stock.used', 'stock.moved', 'stock.adjusted']);
});

test('R1: the database itself refuses a movement that would go below zero', () => {
  const { db } = ctx.app;
  assert.throws(() => db.prepare(`INSERT INTO movement (id, at, item_id, location_id, quantity, type, person_id)
    VALUES ('mov_bad', '2026-10-15T00:00:00Z', 'itm_tb33', 'loc_van2', -1, 'use', 'per_tom')`).run(), /No negative stock/);
});

test('R1: two people taking the last units at the same moment: one succeeds, the other is refused', async () => {
  const dbPath = path.join(ctx.dir, 'test.db');
  const barrier = new Int32Array(new SharedArrayBuffer(4));
  const worker = (person) => new Promise((resolve, reject) => {
    const w = new Worker(path.join(HERE, 'fixtures', 'use-worker.js'), { workerData: { dbPath, barrier, person } });
    w.once('message', resolve);
    w.once('error', reject);
  });
  const runs = [worker({ id: 'per_tom', name: 'Tom Bell', role: 'staff' }), worker({ id: 'per_priya', name: 'Priya Shah', role: 'staff' })];
  // Release both workers together once they are ready.
  while (Atomics.load(barrier, 0) < 2) await new Promise((r) => setTimeout(r, 5));
  Atomics.store(barrier, 0, 100);
  Atomics.notify(barrier, 0);
  const results = await Promise.all(runs);
  const ok = results.filter((r) => r.ok);
  const refused = results.filter((r) => !r.ok);
  assert.equal(ok.length, 1, JSON.stringify(results));
  assert.equal(refused.length, 1);
  assert.equal(refused[0].message, 'Only 0 on hand at Van 2.');
  assert.equal(at('GC-32', 'VAN2'), 0);
  assert.equal(outbox().length, 2, 'exactly one low stock email per admin');
});
