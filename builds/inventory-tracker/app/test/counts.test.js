// Phase 4 business rules: counts (R7) and the count submitted email (section 10), on the server.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF, MARCO, PRIYA } from './helpers.js';
import { AppError, ValidationError, ForbiddenError, NotFoundError } from '../src/errors.js';

let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(async () => { await ctx.app.outbox.deliverQueued(); ctx.cleanup(); });

const C = () => ctx.app.counts;
const db = () => ctx.app.db;
const at = (sku, code) => db().prepare(`SELECT COALESCE(SUM(m.quantity), 0) AS n FROM movement m JOIN item i ON i.id = m.item_id
  JOIN location l ON l.id = m.location_id WHERE i.sku = ? AND l.code = ?`).get(sku, code).n;
const mail = (kind) => db().prepare('SELECT * FROM notification WHERE kind = ? ORDER BY rowid').all(kind);
const countMovements = () => db().prepare(`SELECT m.*, i.sku FROM movement m JOIN item i ON i.id = m.item_id WHERE m.type = 'count' ORDER BY m.rowid`).all();
const vanValue = (code) => ctx.app.reports.stockValueByLocation(ADMIN).rows.find((r) => r.code === code).value_cents;

// Van 1 in the seed: every item, with these quantities.
const VAN1_SEED = { 'GC-32': 3, 'GL-M': 2, 'DS-1G': 1, 'MF-24': 2, 'MH-01': 3, 'VB-10': 1, 'TB-33': 1, 'PT-12': 1 };
const priyaCounts = () => ({ ...VAN1_SEED, 'MF-24': 1, 'GL-M': 3 });

function rejects(fn, Type, re) {
  try { fn(); } catch (err) {
    assert.ok(err instanceof Type, `expected ${Type.name}, got ${err.constructor.name}: ${err.message}`);
    if (re) assert.match(err.message + ' ' + (err.fields ? Object.values(err.fields).join(' ') : ''), re);
    return err;
  }
  assert.fail('expected an error');
}

const EXPECTED_KEYS = ['expected', 'on_hand_now', 'difference', 'value_cents', 'unit_cost_cents'];
function assertBlind(count) {
  for (const l of count.lines) for (const k of EXPECTED_KEYS) assert.ok(!(k in l), `line ${l.sku} must not include ${k}`);
  assert.ok(!('differences' in count) && !('difference_value_cents' in count));
}

// ---------------------------------------------------------------- start
test('R7: staff start a count; numbering is C-0001, C-0002; each line stores on hand at the start as expected', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  assert.equal(c.number, 'C-0001');
  assert.equal(c.status, 'open');
  assert.equal(c.lines.length, 8);
  const stored = db().prepare(`SELECT i.sku, cl.expected, cl.counted, cl.changed_during_count FROM count_line cl JOIN item i ON i.id = cl.item_id
    WHERE cl.count_id = ?`).all(c.id);
  for (const r of stored) {
    assert.equal(r.expected, VAN1_SEED[r.sku], r.sku);
    assert.equal(r.counted, null);
    assert.equal(r.changed_during_count, 0);
  }
  assert.equal(C().start(ADMIN, { location_id: 'loc_store' }).number, 'C-0002');
});

test('R7: counts are blind: neither staff nor admins get expected quantities while open; staff never get them', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  assertBlind(c);
  assertBlind(C().getCount(PRIYA, c.number));
  assertBlind(C().getCount(ADMIN, c.number));
  assertBlind(C().countPage(ADMIN, c.number).count);
  C().submit(PRIYA, c.number, { lines: priyaCounts() });
  assertBlind(C().getCount(PRIYA, c.number));
  assertBlind(C().getCount(STAFF, c.number));
  assert.equal(C().getCount(ADMIN, c.number).lines.find((l) => l.sku === 'MF-24').expected, 2, 'admins see expected once submitted');
  C().approve(ADMIN, c.number);
  assertBlind(C().getCount(PRIYA, c.number));
  for (const x of C().listCounts(PRIYA)) assertBlind(x);
});

test('a count at a location with an open or submitted count is refused, naming the open count; inactive and unknown locations are refused', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  const err = rejects(() => C().start(STAFF, { location_id: 'loc_van1' }), AppError, /Count C-0001 is already open at Van 1\./);
  assert.equal(err.status, 409);
  assert.equal(err.openCount, 'C-0001');
  C().submit(PRIYA, c.number, { lines: VAN1_SEED });
  rejects(() => C().start(STAFF, { location_id: 'VAN1' }), AppError, /C-0001 at Van 1 has been submitted and is waiting for review/);
  C().approve(ADMIN, c.number);
  assert.equal(C().start(STAFF, { location_id: 'VAN1' }).number, 'C-0002', 'allowed again once approved');
  // Another location is independent.
  assert.equal(C().start(STAFF, { location_id: 'VAN2' }).number, 'C-0003');
  rejects(() => C().start(STAFF, { location_id: '' }), ValidationError, /Choose a location/);
  rejects(() => C().start(STAFF, { location_id: 'NOPE' }), ValidationError, /from the list/);
  ctx.app.domain.createLocation(ADMIN, { name: 'Shelf A', code: 'SHA' });
  const shelf = db().prepare(`SELECT id FROM location WHERE code = 'SHA'`).get().id;
  ctx.app.domain.setLocationActive(ADMIN, shelf, false);
  rejects(() => C().start(STAFF, { location_id: 'SHA' }), ValidationError, /Shelf A is inactive/);
});

test('a cancelled count frees the location; staff may cancel only their own open count', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  rejects(() => C().cancel(STAFF, c.number), ForbiddenError, /Only an admin or the person who started/);
  assert.equal(C().cancel(PRIYA, c.number).status, 'cancelled');
  rejects(() => C().cancel(ADMIN, c.number), AppError, /cancelled and cannot be cancelled/);
  const c2 = C().start(PRIYA, { location_id: 'VAN1' });
  C().submit(PRIYA, c2.number, { lines: VAN1_SEED });
  rejects(() => C().cancel(PRIYA, c2.number), ForbiddenError, /Only admins can cancel a submitted count/);
  assert.equal(C().cancel(MARCO, c2.number).status, 'cancelled');
  assert.equal(countMovements().length, 0, 'nothing posted');
});

// ---------------------------------------------------------------- entering and submitting
test('saving counts: whole numbers of 0 or more; blank clears; only changed lines are written when orig is given', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  rejects(() => C().saveCounts(PRIYA, c.number, { lines: { 'GC-32': '-1' } }), ValidationError, /Glass cleaner, 32 oz: enter a whole number/);
  rejects(() => C().saveCounts(PRIYA, c.number, { lines: { 'GC-32': '2.5' } }), ValidationError, /whole number/);
  rejects(() => C().saveCounts(PRIYA, c.number, { lines: { 'XX-1': '2' } }), ValidationError, /Not on C-0001: XX-1/);
  assert.equal(C().saveCounts(PRIYA, c.number, { lines: { 'GC-32': '3', 'GL-M': '0' } }).saved, 2);
  // Tom saves the same form later, still showing the values from before Priya's entries: his blanks don't wipe hers.
  C().saveCounts(STAFF, c.number, { lines: { 'GC-32': '', 'GL-M': '', 'MH-01': '3' }, orig: { itm_gc32: '', itm_glm: '', itm_mh01: '' } });
  let lines = C().getCount(PRIYA, c.number).lines;
  assert.equal(lines.find((l) => l.sku === 'GC-32').counted, 3);
  assert.equal(lines.find((l) => l.sku === 'GL-M').counted, 0);
  assert.equal(lines.find((l) => l.sku === 'MH-01').counted, 3);
  C().saveCounts(PRIYA, c.number, { lines: { 'GC-32': '' } });
  lines = C().getCount(PRIYA, c.number).lines;
  assert.equal(lines.find((l) => l.sku === 'GC-32').counted, null);
});

test('submitting needs a counted quantity on every line; entries are kept when refused', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  const err = rejects(() => C().submit(PRIYA, c.number, { lines: { 'GC-32': '3' } }), ValidationError, /Enter a counted quantity for every line before submitting \(7 missing\)/);
  assert.ok(err.fields.counted_itm_glm);
  assert.equal(C().getCount(PRIYA, c.number).lines.find((l) => l.sku === 'GC-32').counted, 3, 'saved before the refusal');
  assert.equal(C().getCount(PRIYA, c.number).status, 'open');
  assert.equal(mail('count_submitted').length, 0);
});

test('count submitted email: every active admin gets "Count C-0001 at Van 1 is ready to review (2 differences)"', async () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  const r = C().submit(PRIYA, c.number, { lines: priyaCounts() });
  assert.equal(r.differences, 2);
  assert.equal(r.count.status, 'submitted');
  await ctx.app.outbox.deliverQueued();
  const m = mail('count_submitted');
  assert.deepEqual(m.map((n) => n.to_email).sort(), ['dana@brightside.example', 'marco@brightside.example']);
  for (const n of m) {
    assert.equal(n.subject, 'Count C-0001 at Van 1 is ready to review (2 differences)');
    assert.equal(n.status, 'logged');
    assert.match(n.body, /Priya Shah submitted count C-0001 at Van 1/);
    assert.match(n.body, /MF-24 {2}Microfiber cloths, pack of 24: counted 1, on hand 2, difference -1 \(-\$18\.00\)/);
    assert.match(n.body, /GL-M {2}Nitrile gloves, medium, box of 100: counted 3, on hand 2, difference \+1 \(\+\$9\.80\)/);
    assert.match(n.body, /\/counts\/C-0001/);
  }
  const row = db().prepare('SELECT * FROM "count" WHERE id = ?').get(c.id);
  assert.equal(row.submitted_by, 'per_priya');
  // Saving after submission is refused.
  rejects(() => C().saveCounts(PRIYA, c.number, { lines: { 'GC-32': '1' } }), AppError, /submitted; quantities can be entered only while a count is open/);
});

test('subject wording: one difference, and no differences', async () => {
  const a = C().start(PRIYA, { location_id: 'VAN1' });
  assert.match(C().submit(PRIYA, a.number, { lines: { ...VAN1_SEED, 'GC-32': 2 } }).subject, /\(1 difference\)$/);
  const b = C().start(STAFF, { location_id: 'VAN2' });
  const van2 = { 'GC-32': 2, 'GL-M': 1, 'DS-1G': 1, 'MF-24': 2, 'MH-01': 3, 'VB-10': 0, 'TB-33': 0, 'PT-12': 1 };
  assert.equal(C().submit(STAFF, b.number, { lines: van2 }).subject, 'Count C-0002 at Van 2 is ready to review (no differences)');
});

test('a failed email never blocks submitting', async () => {
  ctx.cleanup();
  ctx = makeApp({ mailTransport: { name: 'broken', send: async () => { throw new Error('provider down'); } } });
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  C().submit(PRIYA, c.number, { lines: priyaCounts() });
  await ctx.app.outbox.deliverQueued();
  assert.equal(C().getCount(ADMIN, c.number).status, 'submitted');
  assert.deepEqual(mail('count_submitted').map((n) => n.status), ['failed', 'failed']);
});

// ---------------------------------------------------------------- review and approval
test('review shows variances in units and value; approval posts one count movement per difference (counted minus on hand)', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  C().submit(PRIYA, c.number, { lines: priyaCounts() });
  const review = C().getCount(ADMIN, c.number);
  assert.equal(review.differences, 2);
  const mf = review.lines.find((l) => l.sku === 'MF-24');
  const gl = review.lines.find((l) => l.sku === 'GL-M');
  assert.deepEqual([mf.expected, mf.on_hand_now, mf.counted, mf.difference, mf.value_cents], [2, 2, 1, -1, -1800]);
  assert.deepEqual([gl.expected, gl.on_hand_now, gl.counted, gl.difference, gl.value_cents], [2, 2, 3, 1, 980]);
  assert.equal(review.difference_value_cents, -820);
  rejects(() => C().approve(PRIYA, c.number), ForbiddenError);
  rejects(() => C().approve(STAFF, c.number), ForbiddenError);
  const before = db().prepare('SELECT COUNT(*) AS n FROM movement').get().n;
  const r = C().approve(ADMIN, c.number);
  assert.equal(r.posted.length, 2);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM movement').get().n, before + 2);
  const moves = countMovements();
  assert.deepEqual(moves.map((m) => [m.sku, m.quantity, m.count_id, m.person_id, m.location_id]).sort(),
    [['GL-M', 1, c.id, 'per_dana', 'loc_van1'], ['MF-24', -1, c.id, 'per_dana', 'loc_van1']]);
  assert.equal(at('MF-24', 'VAN1'), 1);
  assert.equal(at('GL-M', 'VAN1'), 3);
  assert.equal(vanValue('VAN1'), 18910, 'Van 1 is worth $189.10');
  const done = C().getCount(ADMIN, c.number);
  assert.equal(done.status, 'approved');
  assert.equal(done.approved_by_name, 'Dana Reyes');
  assert.equal(done.lines.find((l) => l.sku === 'MF-24').difference, -1);
  rejects(() => C().approve(ADMIN, c.number), AppError, /approved; only submitted counts can be reviewed/);
  // The item page history shows the count number.
  const hist = ctx.app.domain.itemPage(ADMIN, 'MF-24').history;
  assert.equal(hist.at(-1).type, 'count');
  assert.equal(hist.at(-1).count_number, 'C-0001');
});

test('approving an open count is refused; approval with no differences posts nothing', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  rejects(() => C().approve(ADMIN, c.number), AppError, /open; only submitted counts can be reviewed/);
  C().submit(PRIYA, c.number, { lines: VAN1_SEED });
  assert.equal(C().approve(ADMIN, c.number).posted.length, 0);
  assert.equal(countMovements().length, 0);
  assert.equal(C().getCount(ADMIN, c.number).status, 'approved');
});

test('R7: a movement at the location after the start flags the line "Changed during count"; approval waits for a recount', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  // Movements elsewhere, or of other items, do not flag the line.
  ctx.app.stock.use(STAFF, { item: 'DS-1G', location_id: 'loc_van2', quantity: '1' });
  assert.equal(C().getCount(PRIYA, c.number).lines.find((l) => l.sku === 'DS-1G').changed_during_count, false);
  C().saveCounts(PRIYA, c.number, { lines: VAN1_SEED });
  ctx.app.stock.use(PRIYA, { item: 'DS-1G', location_id: 'loc_van1', quantity: '1' });
  const open = C().getCount(PRIYA, c.number);
  assert.equal(open.lines.find((l) => l.sku === 'DS-1G').changed_during_count, true);
  assert.equal(open.lines.filter((l) => l.changed_during_count).length, 1);
  C().submit(PRIYA, c.number, {});
  const review = C().getCount(ADMIN, c.number);
  const ds = review.lines.find((l) => l.sku === 'DS-1G');
  assert.deepEqual([ds.expected, ds.on_hand_now, ds.counted, ds.difference, ds.resolved], [1, 0, 1, 1, false]);
  assert.deepEqual(review.unresolved, ['Disinfectant concentrate, 1 gal']);
  rejects(() => C().approve(ADMIN, c.number), AppError, /Recount or confirm the line changed during the count before approving: Disinfectant concentrate, 1 gal\./);
  assert.equal(countMovements().length, 0);
  rejects(() => C().recount(PRIYA, c.number, 'itm_ds1g', { counted: '0' }), ForbiddenError);
  rejects(() => C().recount(ADMIN, c.number, 'itm_ds1g', { counted: '' }), ValidationError, /enter the recounted quantity/);
  C().recount(ADMIN, c.number, 'itm_ds1g', { counted: '0' });
  const after = C().getCount(ADMIN, c.number).lines.find((l) => l.sku === 'DS-1G');
  assert.equal(after.counted, 0);
  assert.equal(after.resolved, true);
  assert.equal(after.resolution.kind, 'recounted');
  assert.equal(C().approve(ADMIN, c.number).posted.length, 0, 'recounted 0 matches the 0 on hand');
  assert.equal(at('DS-1G', 'VAN1'), 0);
});

test('R7: confirming keeps the counted quantity; a further movement after the confirmation needs another one', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  C().submit(PRIYA, c.number, { lines: VAN1_SEED });
  ctx.app.stock.use(PRIYA, { item: 'MH-01', location_id: 'loc_van1', quantity: '1' }); // after submission, before approval
  rejects(() => C().confirm(ADMIN, c.number, 'itm_gc32'), AppError, /did not change during the count/);
  rejects(() => C().confirm(STAFF, c.number, 'itm_mh01'), ForbiddenError);
  C().confirm(MARCO, c.number, 'itm_mh01');
  let mh = C().getCount(ADMIN, c.number).lines.find((l) => l.sku === 'MH-01');
  assert.equal(mh.resolved, true);
  assert.equal(mh.resolution.kind, 'confirmed');
  assert.equal(mh.resolution.by, 'Marco Silva');
  ctx.app.stock.move(ADMIN, { item: 'MH-01', from_location_id: 'loc_store', to_location_id: 'loc_van1', quantity: '2' });
  mh = C().getCount(ADMIN, c.number).lines.find((l) => l.sku === 'MH-01');
  assert.equal(mh.resolved, false, 'the move came after the confirmation');
  rejects(() => C().approve(ADMIN, c.number), AppError, /Mop head/);
  C().confirm(ADMIN, c.number, 'MH-01');
  const r = C().approve(ADMIN, c.number);
  // Counted 3; on hand now 3 - 1 + 2 = 4; posts -1, so Van 1 ends at the counted 3.
  assert.deepEqual(r.posted.map((p) => [p.sku, p.quantity]), [['MH-01', -1]]);
  assert.equal(at('MH-01', 'VAN1'), 3);
});

test('a movement in the same millisecond as the start still flags the line (rowid, not time)', () => {
  const realNow = Date.now;
  const fixed = realNow();
  Date.now = () => fixed;
  try {
    const c = C().start(PRIYA, { location_id: 'VAN1' });
    ctx.app.stock.use(PRIYA, { item: 'GC-32', location_id: 'loc_van1', quantity: '1' });
    assert.equal(C().getCount(PRIYA, c.number).lines.find((l) => l.sku === 'GC-32').changed_during_count, true);
    // And a movement just before the start does not.
    C().cancel(PRIYA, c.number);
    ctx.app.stock.use(PRIYA, { item: 'GL-M', location_id: 'loc_van1', quantity: '1' });
    const c2 = C().start(PRIYA, { location_id: 'VAN1' });
    assert.equal(C().getCount(PRIYA, c2.number).lines.find((l) => l.sku === 'GL-M').changed_during_count, false);
  } finally { Date.now = realNow; }
});

test('recounting an unchanged line during review replaces the counted quantity', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  C().submit(PRIYA, c.number, { lines: priyaCounts() });
  C().recount(ADMIN, c.number, 'MF-24', { counted: '2' });
  const r = C().getCount(ADMIN, c.number);
  assert.equal(r.differences, 1);
  assert.deepEqual(C().approve(ADMIN, c.number).posted.map((p) => [p.sku, p.quantity]), [['GL-M', 1]]);
});

test('adding an item found at the location: expected is what was on hand at the start', () => {
  const c = C().start(STAFF, { location_id: 'VAN2' });
  assert.equal(c.lines.length, 8, 'Van 2 has had every item at some point');
  ctx.app.domain.createLocation(ADMIN, { name: 'Shelf A', code: 'SHA' });
  const s = C().start(STAFF, { location_id: 'SHA' });
  assert.equal(s.lines.length, 0);
  rejects(() => C().submit(STAFF, s.number, {}), AppError, /has no lines/);
  C().addItem(STAFF, s.number, { item_id: 'itm_mh01', counted: '2' });
  rejects(() => C().addItem(STAFF, s.number, { item_id: 'itm_mh01' }), ValidationError, /already on C-0002/);
  rejects(() => C().addItem(STAFF, s.number, { item_id: '' }), ValidationError, /Choose an item/);
  C().submit(STAFF, s.number, {});
  const review = C().getCount(ADMIN, s.number);
  assert.deepEqual(review.lines.map((l) => [l.sku, l.expected, l.counted, l.difference]), [['MH-01', 0, 2, 2]]);
  C().approve(ADMIN, s.number);
  assert.equal(at('MH-01', 'SHA'), 2, 'found stock is posted by the count');
});

test('R4 via a count: approving a loss that takes the total to the reorder point sends one low stock email', async () => {
  const c = C().start(MARCO, { location_id: 'STORE' });
  // Store room glass cleaner 8 -> 7 takes the total from 13 to 12 (reorder at 12).
  const store = { 'GC-32': 7, 'GL-M': 4, 'DS-1G': 6, 'MF-24': 10, 'MH-01': 12, 'VB-10': 5, 'TB-33': 5, 'PT-12': 2 };
  C().submit(MARCO, c.number, { lines: store });
  C().approve(ADMIN, c.number);
  await ctx.app.outbox.deliverQueued();
  assert.deepEqual(mail('low_stock').map((n) => n.subject), [
    'Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)', 'Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)',
  ]);
});

test('R2: count movements are permanent and R1 holds (counted quantities are never negative)', () => {
  const c = C().start(PRIYA, { location_id: 'VAN1' });
  rejects(() => C().submit(PRIYA, c.number, { lines: { ...VAN1_SEED, 'GC-32': '-3' } }), ValidationError, /whole number/);
  C().submit(PRIYA, c.number, { lines: { ...VAN1_SEED, 'GC-32': 0 } });
  C().approve(ADMIN, c.number);
  assert.equal(at('GC-32', 'VAN1'), 0);
  const id = countMovements()[0].id;
  assert.throws(() => db().prepare('UPDATE movement SET quantity = 5 WHERE id = ?').run(id), /permanent/);
  assert.throws(() => db().prepare('DELETE FROM movement WHERE id = ?').run(id), /permanent/);
});

test('unknown counts are 404 and signed-out callers are refused', () => {
  rejects(() => C().getCount(ADMIN, 'C-0099'), NotFoundError, /There is no count C-0099/);
  rejects(() => C().start(null, { location_id: 'VAN1' }), AppError, /Sign in first/);
});
