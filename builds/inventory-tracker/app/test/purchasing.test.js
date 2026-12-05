// Phase 3 business rules: purchase orders (section 7), R3 (on order), R5 (reorder suggestions),
// R6 (unit cost on receipt), the purchase order emails and the daily job (section 10), on the server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF, MARCO, PRIYA } from './helpers.js';
import { AppError, ValidationError, ForbiddenError, NotFoundError } from '../src/errors.js';
import { dateInZone, addDaysYmd } from '../src/format.js';

let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(() => ctx.cleanup());

const P = () => ctx.app.purchasing;
const db = () => ctx.app.db;
const DAY = 24 * 3600 * 1000;
const today = () => dateInZone(ctx.app.clock.now());
const item = (sku) => ctx.app.domain.getItem(ADMIN, sku);
const at = (sku, code) => db().prepare(`SELECT COALESCE(SUM(m.quantity), 0) AS n FROM movement m JOIN item i ON i.id = m.item_id
  JOIN location l ON l.id = m.location_id WHERE i.sku = ? AND l.code = ?`).get(sku, code).n;
const mail = () => db().prepare('SELECT * FROM notification ORDER BY rowid').all();
const movementCount = () => db().prepare('SELECT COUNT(*) AS n FROM movement').get().n;
const lineId = (number, sku) => P().getPO(ADMIN, number).lines.find((l) => l.sku === sku).id;

function rejects(fn, Type, re) {
  try { fn(); } catch (err) {
    assert.ok(err instanceof Type, `expected ${Type.name}, got ${err.constructor.name}: ${err.message}`);
    if (re) assert.match(err.message + ' ' + (err.fields ? Object.values(err.fields).join(' ') : ''), re);
    return err;
  }
  assert.fail('expected an error');
}

/** The Phase 2 checks' state: glass cleaner at 10 (Van 2 used 2, Van 1 used 1), then the move. */
function phase2State() {
  const s = ctx.app.stock;
  s.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  s.use(STAFF, { item: 'GC-32', location_id: 'loc_van1', quantity: '1' });
  s.move(MARCO, { item: 'GC-32', from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' });
  s.adjust(MARCO, { item: 'MH-01', location_id: 'loc_store', quantity: '-2', reason: 'Damaged' });
}

// ---------------------------------------------------------------- R5 and R3
test('R5: nothing is suggested on the fresh seed; nitrile gloves are low but covered by PO-0007', () => {
  assert.deepEqual(P().suggestions(ADMIN), []);
  const gloves = item('GL-M');
  assert.equal(gloves.low, true);
  assert.equal(gloves.on_order, 20);
});

test('R5 worked example: glass cleaner, 24 bottles from ProClean Wholesale at $102.00; gloves are not suggested', () => {
  ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  const groups = P().suggestions(ADMIN);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].supplier_name, 'ProClean Wholesale');
  assert.equal(groups[0].items.length, 1);
  const s = groups[0].items[0];
  assert.equal(s.sku, 'GC-32');
  assert.equal(s.qty, 24);
  assert.equal(s.unit_cost_cents, 425);
  assert.equal(s.line_total_cents, 10200);
  assert.equal(groups[0].total_cents, 10200);
  assert.ok(!groups.flatMap((g) => g.items).some((i) => i.sku === 'GL-M'));
});

test('R5 boundary: on hand plus on order exactly at the reorder point is suggested; one above is not', () => {
  // Vacuum bags: 6 on hand + 8 on order = 14, reorder point 4. Raise the reorder point to 14 and 13.
  const vb = item('VB-10');
  const edit = (rp) => ctx.app.domain.updateItem(ADMIN, vb.id, { sku: 'VB-10', name: vb.name, unit: vb.unit, barcode: '', unit_cost: '14.20', reorder_point: String(rp), reorder_qty: '8', supplier_id: vb.supplier_id });
  edit(14);
  assert.ok(P().suggestions(ADMIN).flatMap((g) => g.items).some((i) => i.sku === 'VB-10'));
  edit(13);
  assert.ok(!P().suggestions(ADMIN).flatMap((g) => g.items).some((i) => i.sku === 'VB-10'));
});

test('R3: drafts do not count as on order; sent and partially received count their outstanding quantity; closed short and cancelled count nothing', () => {
  phase2State();
  const [num] = P().createFromSuggestions(ADMIN);
  assert.equal(num, 'PO-0008');
  assert.equal(item('GC-32').on_order, 0, 'draft');
  assert.ok(P().suggestions(ADMIN).flatMap((g) => g.items).some((i) => i.sku === 'GC-32'), 'a draft does not stop the suggestion (R5 uses R3)');
  P().send(ADMIN, num);
  assert.equal(item('GC-32').on_order, 24, 'sent');
  assert.deepEqual(P().suggestions(ADMIN), [], 'covered once sent');
  P().receive(STAFF, num, { location_id: 'STORE', lines: { 'GC-32': '10' } });
  assert.equal(item('GC-32').on_order, 14, 'partially received: outstanding only');
  P().closeShort(ADMIN, num);
  assert.equal(item('GC-32').on_order, 0, 'closed short');
  const po = P().getPO(ADMIN, num);
  assert.equal(po.status, 'received');
  assert.equal(po.closed_short, true);
});

test('a suggestion already on a draft names that draft', () => {
  phase2State();
  P().createFromSuggestions(ADMIN);
  const s = P().suggestions(ADMIN)[0].items[0];
  assert.deepEqual(s.in_drafts, ['PO-0008']);
});

// ---------------------------------------------------------------- creating and editing
test('suggestions make one draft per supplier with each item\'s reorder quantity and current unit cost', () => {
  phase2State();
  ctx.app.stock.use(STAFF, { item: 'PT-12', location_id: 'loc_van1', quantity: '1' }); // paper towels 3, reorder at 3
  const created = P().createFromSuggestions(ADMIN);
  assert.equal(created.length, 2);
  const pos = created.map((n) => P().getPO(ADMIN, n));
  const metro = pos.find((p) => p.supplier_name === 'Metro Paper Co.');
  const pro = pos.find((p) => p.supplier_name === 'ProClean Wholesale');
  assert.deepEqual(metro.lines.map((l) => [l.sku, l.qty_ordered, l.unit_cost_cents]), [['PT-12', 6, 3100]]);
  assert.deepEqual(pro.lines.map((l) => [l.sku, l.qty_ordered, l.unit_cost_cents]), [['GC-32', 24, 425]]);
  for (const p of pos) { assert.equal(p.status, 'draft'); assert.equal(p.created_by, ADMIN.id); }
  assert.deepEqual(created.sort(), ['PO-0008', 'PO-0009']);
  // Only the chosen items.
  const only = P().createFromSuggestions(ADMIN, ['itm_pt12']);
  assert.equal(only.length, 1);
  assert.deepEqual(P().getPO(ADMIN, only[0]).lines.map((l) => l.sku), ['PT-12']);
  rejects(() => P().createFromSuggestions(ADMIN, []), AppError, /Choose at least one/);
  rejects(() => P().createFromSuggestions(ADMIN, ['itm_mh01']), AppError, /no longer suggested|None of the chosen/);
});

test('blank drafts: add, edit and remove lines; numbers are sequential; only admins; only drafts', () => {
  const po = P().createBlank(ADMIN, { supplier_id: 'sup_metro', notes: 'Back door' });
  assert.equal(po.number, 'PO-0008');
  assert.equal(po.status, 'draft');
  assert.equal(P().createBlank(ADMIN, { supplier_id: 'sup_metro' }).number, 'PO-0009');
  rejects(() => P().createBlank(ADMIN, {}), ValidationError, /Choose a supplier/);
  rejects(() => P().createBlank(STAFF, { supplier_id: 'sup_metro' }), ForbiddenError);

  let p = P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_tb33', qty_ordered: '' , unit_cost: '' });
  assert.deepEqual(p.lines.map((l) => [l.sku, l.qty_ordered, l.unit_cost_cents]), [['TB-33', 6, 3850]], 'blank = reorder qty and current cost');
  p = P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_pt12', qty_ordered: '4', unit_cost: '32.50' });
  assert.equal(p.total_cents, 6 * 3850 + 4 * 3250);
  rejects(() => P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_pt12', qty_ordered: '1' }), ValidationError, /already on PO-0008/);
  rejects(() => P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_gc32', qty_ordered: '0' }), ValidationError, /at least 1/);
  rejects(() => P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_gc32', qty_ordered: '2', unit_cost: 'abc' }), ValidationError, /Unit cost/);
  rejects(() => P().addLine(STAFF, 'PO-0008', { item_id: 'itm_gc32', qty_ordered: '2' }), ForbiddenError);

  const tb = lineId('PO-0008', 'TB-33');
  p = P().updateLines(ADMIN, 'PO-0008', { lines: { [tb]: { qty_ordered: '10', unit_cost: '40.00' } }, notes: 'Front door' });
  assert.deepEqual(p.lines.find((l) => l.sku === 'TB-33').qty_ordered, 10);
  assert.equal(p.lines.find((l) => l.sku === 'TB-33').unit_cost_cents, 4000);
  assert.equal(p.notes, 'Front door');
  rejects(() => P().updateLines(ADMIN, 'PO-0008', { lines: { [tb]: { qty_ordered: '-1', unit_cost: '40' } } }), ValidationError, /at least 1/);
  p = P().removeLine(ADMIN, 'PO-0008', tb);
  assert.deepEqual(p.lines.map((l) => l.sku), ['PT-12']);

  P().send(ADMIN, 'PO-0008');
  rejects(() => P().addLine(ADMIN, 'PO-0008', { item_id: 'itm_gc32', qty_ordered: '1' }), AppError, /only draft orders can be edited/);
  rejects(() => P().removeLine(ADMIN, 'PO-0008', lineId('PO-0008', 'PT-12')), AppError, /only draft orders can be edited/);
});

// ---------------------------------------------------------------- send
test('send: draft to sent, expected date defaults to today plus lead time, supplier emailed with lines and total', async () => {
  phase2State();
  const [num] = P().createFromSuggestions(MARCO);
  rejects(() => P().send(STAFF, num), ForbiddenError);
  const po = P().send(ADMIN, num);
  assert.equal(po.status, 'sent');
  assert.equal(po.expected_date, addDaysYmd(today(), 5));
  assert.ok(po.sent_at);
  await ctx.app.outbox.deliverQueued();
  const m = mail().filter((n) => n.kind === 'po_sent');
  assert.equal(m.length, 1);
  assert.equal(m[0].to_email, 'orders@proclean.example');
  assert.equal(m[0].subject, 'Purchase order PO-0008 from Brightside Cleaning Co.');
  assert.equal(m[0].status, 'logged');
  assert.match(m[0].body, /GC-32 {2}Glass cleaner, 32 oz: 24 bottles at \$4\.25 = \$102\.00/);
  assert.match(m[0].body, /Total: \$102\.00/);
  assert.match(m[0].body, /Expected delivery: /);
  rejects(() => P().send(ADMIN, num), AppError, /already been sent/);
});

test('send: a chosen expected date is kept; past dates, empty drafts and archived items are refused', () => {
  const blank = P().createBlank(ADMIN, { supplier_id: 'sup_metro' });
  rejects(() => P().send(ADMIN, blank.number), AppError, /has no lines/);
  P().addLine(ADMIN, blank.number, { item_id: 'itm_pt12', qty_ordered: '2' });
  rejects(() => P().send(ADMIN, blank.number, { expected_date: addDaysYmd(today(), -1) }), ValidationError, /cannot be in the past/);
  rejects(() => P().send(ADMIN, blank.number, { expected_date: 'soon' }), ValidationError, /must be a date/);
  const po = P().send(ADMIN, blank.number, { expected_date: addDaysYmd(today(), 12) });
  assert.equal(po.expected_date, addDaysYmd(today(), 12));

  // An item archived while it sits on a draft blocks sending that draft.
  const d = P().createBlank(ADMIN, { supplier_id: 'sup_proclean' });
  const temp = ctx.app.domain.createItem(ADMIN, { sku: 'TMP-1', name: 'Temp item', unit: 'each', unit_cost: '1.00', reorder_point: '0', reorder_qty: '1', supplier_id: 'sup_proclean' });
  P().addLine(ADMIN, d.number, { item_id: temp.id, qty_ordered: '1' });
  ctx.app.domain.archiveItem(ADMIN, temp.id);
  rejects(() => P().send(ADMIN, d.number), AppError, /Temp item is archived/);
});

// ---------------------------------------------------------------- receive
test('receive: worked checks on PO-0007 (gloves 20 into the Store room, then vacuum bags over and exact)', () => {
  const before = movementCount();
  let r = P().receive(STAFF, 'PO-0007', { location_id: 'loc_store', lines: { [lineId('PO-0007', 'GL-M')]: '20' } });
  assert.equal(r.status, 'partially_received');
  assert.equal(at('GL-M', 'STORE'), 24);
  assert.equal(item('GL-M').on_hand, 27);
  assert.equal(item('GL-M').low, false);
  assert.equal(ctx.app.domain.getItemRowById('itm_glm').low_alerted, 0, 'R4: low_alerted cleared above the reorder point');
  assert.equal(movementCount(), before + 1);
  const m = db().prepare('SELECT * FROM movement WHERE id = ?').get(r.movement_ids[0]);
  assert.equal(m.type, 'receive');
  assert.equal(m.quantity, 20);
  assert.equal(m.po_line_id, lineId('PO-0007', 'GL-M'));
  assert.equal(m.person_id, STAFF.id);

  const err = rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'VB-10': '10' } }), ValidationError);
  assert.equal(err.message, 'Ordered 8, 0 received; you can receive up to 8.');
  assert.equal(movementCount(), before + 1, 'nothing written');

  r = P().receive(STAFF, 'PO-0007', { lines: { 'VB-10': '8' } });
  assert.equal(r.status, 'received');
  assert.equal(at('VB-10', 'STORE'), 13, 'default location is the Store room');
  assert.equal(P().getPO(ADMIN, 'PO-0007').status, 'received');
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'VB-10': '1' } }), AppError, /received; deliveries can be received only against sent or partially received/);
});

test('receive: refusals for nothing entered, bad quantities, unknown lines, inactive locations, drafts and cancelled orders', () => {
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: {} }), ValidationError, /at least one line/);
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'GL-M': '0', 'VB-10': '' } }), ValidationError, /at least one line/);
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'GL-M': '-3' } }), ValidationError, /whole number/);
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'GC-32': '1' } }), ValidationError, /Not on PO-0007: GC-32/);
  // Partly over on one line refuses the whole receipt.
  const n = movementCount();
  rejects(() => P().receive(STAFF, 'PO-0007', { lines: { 'GL-M': '5', 'VB-10': '9' } }), ValidationError, /Ordered 8, 0 received; you can receive up to 8\./);
  assert.equal(movementCount(), n);
  // Inactive location.
  const loc = ctx.app.domain.createLocation(ADMIN, { name: 'Shelf X', code: 'SHX' });
  ctx.app.domain.setLocationActive(ADMIN, loc.id, false);
  rejects(() => P().receive(STAFF, 'PO-0007', { location_id: loc.id, lines: { 'GL-M': '1' } }), ValidationError, /Shelf X is inactive/);
  // Drafts are invisible to staff and cannot be received.
  const d = P().createBlank(ADMIN, { supplier_id: 'sup_metro' });
  P().addLine(ADMIN, d.number, { item_id: 'itm_pt12', qty_ordered: '2' });
  rejects(() => P().receive(STAFF, d.number, { lines: { 'PT-12': '1' } }), NotFoundError);
  rejects(() => P().receive(ADMIN, d.number, { lines: { 'PT-12': '1' } }), AppError, /draft; deliveries can be received only/);
  rejects(() => P().getPO(STAFF, d.number), NotFoundError);
  // Over in a second receipt counts what was already received.
  P().receive(PRIYA, 'PO-0007', { lines: { 'VB-10': '5' } });
  const err = rejects(() => P().receive(PRIYA, 'PO-0007', { lines: { 'VB-10': '4' } }), ValidationError);
  assert.equal(err.message, 'Ordered 8, 5 received; you can receive up to 3.');
});

test('R6: receiving a line sets the item\'s unit cost to the line\'s cost, so the value of every unit on hand changes; the history keeps the previous cost', () => {
  const d = P().createBlank(ADMIN, { supplier_id: 'sup_proclean' });
  P().addLine(ADMIN, d.number, { item_id: 'itm_mf24', qty_ordered: '10', unit_cost: '19.50' });
  P().send(ADMIN, d.number);
  assert.equal(item('MF-24').unit_cost_cents, 1800, 'sending does not change the cost');
  P().receive(STAFF, d.number, { location_id: 'VAN1', lines: { 'MF-24': '4' } });
  const mf = item('MF-24');
  assert.equal(mf.unit_cost_cents, 1950);
  assert.equal(mf.on_hand, 18);
  assert.equal(mf.value_cents, 18 * 1950);
  assert.equal(at('MF-24', 'VAN1'), 6);
  const page = ctx.app.domain.itemPage(ADMIN, 'MF-24');
  const change = page.costHistory.at(-1);
  assert.equal(change.from_cents, 1800);
  assert.equal(change.to_cents, 1950);
  assert.equal(change.source, 'receive');
  assert.equal(change.po_number, d.number);
  const receiveRow = page.history.find((h) => h.type === 'receive' && h.po_number === d.number);
  assert.equal(receiveRow.unit_cost_cents, 1950);
  // Same cost again: no further cost change event.
  P().receive(STAFF, d.number, { lines: { 'MF-24': '6' } });
  assert.equal(ctx.app.domain.itemPage(ADMIN, 'MF-24').costHistory.length, 1);
});

test('receiving all of PO-0008 takes glass cleaner to 34 and clears Low; using it down to 12 sends a new low stock email', async () => {
  phase2State();
  await ctx.app.outbox.deliverQueued();
  const lowBefore = mail().filter((n) => n.kind === 'low_stock').length;
  assert.equal(lowBefore, 2);
  const [num] = P().createFromSuggestions(ADMIN);
  P().send(ADMIN, num);
  P().receive(STAFF, num, { lines: { 'GC-32': '24' } });
  assert.equal(item('GC-32').on_hand, 34);
  assert.equal(item('GC-32').low, false);
  assert.equal(ctx.app.domain.getItemRowById('itm_gc32').low_alerted, 0);
  ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_store', quantity: '22' });
  assert.equal(item('GC-32').on_hand, 12);
  await ctx.app.outbox.deliverQueued();
  const low = mail().filter((n) => n.kind === 'low_stock');
  assert.equal(low.length, 4);
  assert.deepEqual(low.slice(2).map((n) => n.subject), ['Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)', 'Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)']);
});

// ---------------------------------------------------------------- close short and cancel
test('close short: only partially received orders, by admins; outstanding is cancelled', () => {
  rejects(() => P().closeShort(ADMIN, 'PO-0007'), AppError, /Only partially received orders can be closed short; PO-0007 is sent\. Cancel it instead/);
  P().receive(STAFF, 'PO-0007', { lines: { 'GL-M': '20', 'VB-10': '3' } });
  rejects(() => P().closeShort(STAFF, 'PO-0007'), ForbiddenError);
  const po = P().closeShort(MARCO, 'PO-0007');
  assert.equal(po.status, 'received');
  assert.equal(po.closed_short, true);
  assert.equal(item('VB-10').on_order, 0);
  // Archive is now possible as far as orders go (R8 uses R3).
  const ev = db().prepare(`SELECT data FROM event WHERE type = 'po.closed_short'`).get();
  assert.deepEqual(JSON.parse(ev.data).cancelled.map((c) => c.outstanding), [5]);
});

test('cancel: drafts quietly; sent orders with nothing received email the supplier; partially received orders are refused', async () => {
  const d = P().createBlank(ADMIN, { supplier_id: 'sup_metro' });
  assert.equal(P().cancel(ADMIN, d.number).status, 'cancelled');
  await ctx.app.outbox.deliverQueued();
  assert.equal(mail().length, 0, 'a draft was never sent, so no email');
  rejects(() => P().cancel(ADMIN, d.number), AppError, /cancelled and cannot be cancelled/);

  rejects(() => P().cancel(STAFF, 'PO-0007'), ForbiddenError);
  const po = P().cancel(MARCO, 'PO-0007', { reason: 'Found a cheaper supplier' });
  assert.equal(po.status, 'cancelled');
  assert.equal(item('GL-M').on_order, 0);
  await ctx.app.outbox.deliverQueued();
  const m = mail();
  assert.equal(m.length, 1);
  assert.equal(m[0].kind, 'po_cancelled');
  assert.equal(m[0].to_email, 'orders@proclean.example');
  assert.equal(m[0].subject, 'Cancelled: purchase order PO-0007');
  assert.match(m[0].body, /Reason: Found a cheaper supplier/);
  assert.doesNotMatch(m[0].body, /\$/, 'the cancellation lists lines without prices');

  // Partially received cannot be cancelled.
  const d2 = P().createBlank(ADMIN, { supplier_id: 'sup_metro' });
  P().addLine(ADMIN, d2.number, { item_id: 'itm_pt12', qty_ordered: '4' });
  P().send(ADMIN, d2.number);
  P().receive(STAFF, d2.number, { lines: { 'PT-12': '1' } });
  rejects(() => P().cancel(ADMIN, d2.number), AppError, /close it short instead/);
});

// ---------------------------------------------------------------- R9
test('R9: staff see purchase orders they can receive, without unit costs or totals; admins see them', () => {
  const staffPo = P().getPO(STAFF, 'PO-0007');
  assert.equal(staffPo.total_cents, undefined);
  assert.equal(staffPo.supplier_email, undefined);
  for (const l of staffPo.lines) {
    assert.equal(l.unit_cost_cents, undefined);
    assert.equal(l.line_total_cents, undefined);
  }
  assert.doesNotMatch(JSON.stringify(P().listPOs(STAFF)), /cost|total_cents/);
  assert.deepEqual(P().listPOs(STAFF).map((p) => p.number), ['PO-0007'], 'staff list: orders waiting for delivery');
  assert.equal(P().getPO(ADMIN, 'PO-0007').total_cents, 30960);
  assert.equal(P().getPO(ADMIN, 'PO-0006').total_cents, 41700);
  rejects(() => P().suggestions(STAFF), ForbiddenError);
  // Staff may look at a received order (its receipts), still without money.
  assert.equal(P().getPO(STAFF, 'PO-0006').total_cents, undefined);
});

// ---------------------------------------------------------------- daily job
test('daily job: one overdue reminder to the admin who created the order, once, on the first run after the expected date', async () => {
  // PO-0007 is expected in 5 days. On that day it is not yet overdue.
  ctx.app.clock.advance(5 * DAY);
  let r = await P().runDailyJob();
  assert.equal(r.overdue_reminders.length, 0);
  ctx.app.clock.advance(1 * DAY);
  r = await P().runDailyJob();
  assert.equal(r.overdue_reminders.length, 1);
  assert.deepEqual(r.overdue_reminders[0].to, ['marco@brightside.example']);
  assert.deepEqual(r.overdue_reminders[0].statuses, ['logged']);
  const m = mail().filter((n) => n.kind === 'po_overdue');
  assert.equal(m.length, 1);
  assert.equal(m[0].subject, 'PO-0007 from ProClean Wholesale is overdue');
  assert.equal(m[0].to_email, 'marco@brightside.example');
  assert.match(m[0].body, /1 day overdue/);
  assert.match(m[0].body, /GL-M {2}Nitrile gloves, medium, box of 100: 20 boxes/);
  assert.equal(P().getPO(ADMIN, 'PO-0007').overdue, true);
  // Again, and days later: nothing more.
  r = await P().runDailyJob();
  assert.equal(r.overdue_reminders.length, 0);
  ctx.app.clock.advance(3 * DAY);
  await P().runDailyJob();
  assert.equal(mail().filter((n) => n.kind === 'po_overdue').length, 1);
});

test('daily job: partially received orders are reminded too; received and cancelled orders are not; an inactive creator falls back to every admin', async () => {
  P().receive(STAFF, 'PO-0007', { lines: { 'GL-M': '20' } });
  const d = P().createBlank(MARCO, { supplier_id: 'sup_metro' });
  P().addLine(MARCO, d.number, { item_id: 'itm_pt12', qty_ordered: '2' });
  P().send(MARCO, d.number, { expected_date: addDaysYmd(today(), 1) });
  P().cancel(ADMIN, d.number);
  ctx.app.domain.updatePerson(ADMIN, 'per_marco', { name: 'Marco Silva', email: 'marco@brightside.example', role: 'admin', default_location_id: '', active: '0' });
  ctx.app.clock.advance(10 * DAY);
  const r = await P().runDailyJob();
  assert.deepEqual(r.overdue_reminders.map((x) => x.number), ['PO-0007']);
  assert.deepEqual(r.overdue_reminders[0].to, ['dana@brightside.example']);
});

test('daily job: retries failed emails; a failing email never blocks the action that caused it', async () => {
  let failing = true;
  const sent = [];
  ctx.cleanup();
  ctx = makeApp({ mailTransport: { name: 'stub', async send(m) { if (failing) throw new Error('provider down'); sent.push(m); } } });
  const [num] = (() => { ctx.app.stock.use(STAFF, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' }); return P().createFromSuggestions(ADMIN); })();
  const po = P().send(ADMIN, num);
  assert.equal(po.status, 'sent', 'the send succeeded although the email failed');
  await ctx.app.outbox.deliverQueued();
  assert.ok(mail().every((n) => n.status === 'failed'));
  assert.equal(mail().length, 3, 'two low stock emails and the purchase order');
  failing = false;
  const r = await P().runDailyJob();
  assert.equal(r.retried.length, 3);
  assert.ok(r.retried.every((x) => x.status === 'sent'));
  assert.ok(mail().every((n) => n.status === 'sent' && n.error === null));
  assert.ok(sent.some((m) => m.to === 'orders@proclean.example' && m.subject === `Purchase order ${num} from Brightside Cleaning Co.`));
  const again = await P().runDailyJob();
  assert.equal(again.retried.length, 0);
});
