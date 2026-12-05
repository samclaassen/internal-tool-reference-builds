'use strict';
// Database-level tests of the section 6 actions (R2, R3, R11, R13), people, and the outbox (section 10).
const test = require('node:test');
const assert = require('node:assert/strict');

const { openDatabase, createSchema } = require('../lib/db');
const { loadSeed } = require('../lib/seed');
const repo = require('../lib/repo');
const { performAction, setPersonActive, addPerson, validatePersonInput } = require('../lib/actions');
const { deliver, queueEmail } = require('../lib/outbox');
const { computeTotals } = require('../lib/totals');

const SEED_DAY = '2026-10-13';
const AT = '2026-10-13T15:00:00.000Z';
const ORIGIN = 'https://equipment.fernway.example';

function freshDb() {
  const db = openDatabase(':memory:');
  createSchema(db);
  loadSeed(db, SEED_DAY);
  return db;
}

const ben = (db) => repo.getPerson(db, 'person-ben');
function act(db, action, tag, raw = {}, { actor = ben(db), version } = {}) {
  const item = repo.getItemByTag(db, tag);
  return performAction(db, action, tag, raw, {
    actor, at: AT, settings: repo.getSettings(db), origin: ORIGIN, expectedVersion: version ?? item.version,
  });
}
const refusedWith = (fn, re, status) => assert.throws(fn, (err) => {
  assert.ok(err instanceof repo.UserError, String(err));
  assert.match(err.message, re);
  if (status) assert.equal(err.status, status);
  return true;
});
const events = (db, tag, type) => db.prepare(`SELECT e.* FROM event e JOIN item i ON i.id = e.item_id WHERE i.tag = ? AND e.type = ?`).all(tag, type);

test('check out: new assignment, status assigned, event, email listing everything held', () => {
  const db = freshDb();
  const res = act(db, 'check_out', 'NW-0008', { person_id: 'person-jo', condition_out: 'Boxed' });
  assert.equal(res.item.status, 'assigned');
  assert.equal(res.item.holder_id, 'person-jo');
  assert.equal(res.item.version, 2);
  const open = repo.getOpenAssignment(db, res.item.id);
  assert.equal(open.person_id, 'person-jo');
  assert.equal(open.condition_out, 'Boxed');
  assert.equal(open.checked_out_by, 'person-ben');
  assert.equal(events(db, 'NW-0008', 'checked_out').length, 1);
  assert.equal(res.notificationIds.length, 1);
  const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(res.notificationIds[0]);
  assert.equal(n.subject, 'You now have NW-0008 Dell 27 monitor');
  assert.equal(n.to_email, 'jo@fernway.example');
  assert.equal(n.status, 'pending');
  for (const t of ['NW-0002', 'NW-0003', 'NW-0008']) assert.match(n.body, new RegExp(t));
  assert.match(n.body, /Everything you now hold \(3 items\)/);
});

test('R2: one holder; only in-stock items can be checked out', () => {
  const db = freshDb();
  refusedWith(() => act(db, 'check_out', 'NW-0002', { person_id: 'person-priya' }), /^NW-0002 is assigned to Jo Park\. Check it in first\.$/, 409);
  refusedWith(() => act(db, 'check_out', 'NW-0006', { person_id: 'person-priya' }), /Can't check out NW-0006: it is in repair\. Only items that are in stock can be checked out\./);
  refusedWith(() => act(db, 'check_out', 'NW-0007', { person_id: 'person-priya' }), /it is retired/);
  refusedWith(() => act(db, 'check_out', 'NW-0004', {}), /Choose who gets the item/);
  // The database itself refuses a second open assignment.
  assert.throws(() => db.prepare("INSERT INTO assignment (id, item_id, person_id, checked_out_at) VALUES ('x', 'item-nw-0002', 'person-priya', ?)").run(AT));
});

test('R3: only active people receive items; deactivation is refused while they hold items', () => {
  const db = freshDb();
  setPersonActive(db, 'person-priya', false, { actor: ben(db) });
  refusedWith(() => act(db, 'check_out', 'NW-0004', { person_id: 'person-priya' }), /^Priya Nair is inactive\. Only active people can receive items\.$/);
  refusedWith(() => setPersonActive(db, 'person-jo', false, { actor: ben(db) }),
    /^Collect 2 items from Jo Park first: NW-0002 MacBook Air 13, NW-0003 Dell 27 monitor\.$/, 409);
  refusedWith(() => setPersonActive(db, 'person-ben', false, { actor: ben(db) }), /yourself/);
  // After collecting both, Jo can be deactivated; marking lost also counts as collected.
  act(db, 'check_in', 'NW-0002', {});
  act(db, 'mark_lost', 'NW-0003', { note: 'Left at the old office' });
  assert.equal(setPersonActive(db, 'person-jo', false, { actor: ben(db) }).person.active, 0);
  assert.equal(setPersonActive(db, 'person-jo', true, { actor: ben(db) }).person.active, 1);
  // The last active IT admin stays.
  setPersonActive(db, 'person-dana', false, { actor: ben(db) });
  refusedWith(() => setPersonActive(db, 'person-ben', false, { actor: repo.getPerson(db, 'person-dana') }), /last active IT admin/);
});

test('check in closes the assignment with condition notes; a transfer leaves both rows', () => {
  const db = freshDb();
  act(db, 'check_in', 'NW-0003', { condition_in: 'Scratched stand' });
  act(db, 'check_out', 'NW-0003', { person_id: 'person-maya' });
  const rows = repo.listAssignments(db, 'item-nw-0003');
  assert.equal(rows.length, 2);
  const jo = rows.find((r) => r.person_id === 'person-jo');
  assert.equal(jo.condition_in, 'Scratched stand');
  assert.equal(jo.checked_in_by, 'person-ben');
  assert.ok(jo.checked_in_at);
  const held = repo.listPeopleWithHoldings(db).find((p) => p.id === 'person-jo');
  assert.equal(held.held_count, 1);
  assert.equal(held.held_value_cents, 129900);
});

test('send to repair from assigned checks the item in first; back from repair needs a note', () => {
  const db = freshDb();
  act(db, 'send_to_repair', 'NW-0001', { note: 'Screen flicker' });
  const item = repo.getItemByTag(db, 'NW-0001');
  assert.equal(item.status, 'in_repair');
  assert.equal(item.holder_id, null);
  assert.equal(repo.getOpenAssignment(db, item.id), undefined);
  assert.equal(repo.listAssignments(db, item.id)[0].condition_in, 'Screen flicker');
  assert.equal(events(db, 'NW-0001', 'checked_in').length, 1); // the check-in before the repair (the seed has none for NW-0001)
  assert.equal(events(db, 'NW-0001', 'sent_to_repair').length, 1);
  refusedWith(() => act(db, 'back_from_repair', 'NW-0001', { note: '' }), /Note is required/);
  refusedWith(() => act(db, 'back_from_repair', 'NW-0001', { note: 'ok' }), /at least 5/);
  act(db, 'back_from_repair', 'NW-0001', { note: 'Display replaced' });
  assert.equal(repo.getItemByTag(db, 'NW-0001').status, 'in_stock');
  // From in stock, no assignment is touched.
  act(db, 'send_to_repair', 'NW-0004', {});
  assert.equal(repo.getItemByTag(db, 'NW-0004').status, 'in_repair');
  assert.equal(repo.listAssignments(db, 'item-nw-0004').length, 0);
});

test('retire: only from in stock or in repair, reason 5 to 200 characters; frees the serial', () => {
  const db = freshDb();
  refusedWith(() => act(db, 'retire', 'NW-0001', { reason: 'Battery failure' }), /Can't retire NW-0001: it is assigned to Lee Park\./, 409);
  refusedWith(() => act(db, 'retire', 'NW-0006', { reason: 'Bad' }), /at least 5/);
  refusedWith(() => act(db, 'retire', 'NW-0006', { reason: 'x'.repeat(201) }), /at most 200/);
  act(db, 'retire', 'NW-0006', { reason: 'Logic board failed' });
  const item = repo.getItemByTag(db, 'NW-0006');
  assert.equal(item.status, 'retired');
  assert.equal(item.retire_reason, 'Logic board failed');
  // Retired is final: no status action is allowed any more.
  for (const a of ['check_out', 'check_in', 'send_to_repair', 'back_from_repair', 'retire', 'mark_lost', 'found']) {
    refusedWith(() => act(db, a, 'NW-0006', { person_id: 'person-jo', note: 'Trying it', reason: 'Trying it' }), /retired/);
  }
  assert.equal(repo.serialClash(db, 'C02WM8'), undefined);
});

test('mark lost from assigned closes the assignment with "Lost"; found returns it to stock', () => {
  const db = freshDb();
  const before = computeTotals(repo.listItems(db), SEED_DAY, 30).companyValueCents;
  refusedWith(() => act(db, 'mark_lost', 'NW-0005', {}), /Note is required/);
  act(db, 'mark_lost', 'NW-0005', { note: 'Left on a train' });
  const item = repo.getItemByTag(db, 'NW-0005');
  assert.equal(item.status, 'lost');
  assert.equal(item.holder_id, null);
  const a = repo.listAssignments(db, item.id)[0];
  assert.equal(a.person_id, 'person-sam');
  assert.equal(a.condition_in, 'Lost');
  assert.ok(a.checked_in_at);
  assert.equal(before - computeTotals(repo.listItems(db), SEED_DAY, 30).companyValueCents, 89900);
  refusedWith(() => act(db, 'mark_lost', 'NW-0005', { note: 'Again lost' }), /it is lost/);
  act(db, 'found', 'NW-0005', { note: 'Returned by the train company' });
  assert.equal(repo.getItemByTag(db, 'NW-0005').status, 'in_stock');
  assert.equal(events(db, 'NW-0005', 'marked_lost').length, 1);
  assert.equal(events(db, 'NW-0005', 'found').length, 1);
  refusedWith(() => act(db, 'found', 'NW-0004', { note: 'Was never lost' }), /Only items that are lost can be marked found/);
});

test('R11: status changes check the version', () => {
  const db = freshDb();
  const v = repo.getItemByTag(db, 'NW-0004').version;
  act(db, 'send_to_repair', 'NW-0004', {}, { version: v });
  refusedWith(() => act(db, 'back_from_repair', 'NW-0004', { note: 'Fixed it now' }, { version: v }), /^NW-0004 changed\. Reload to see the latest version\.$/, 409);
  refusedWith(() => act(db, 'check_in', 'NW-0001', {}, { version: NaN }), /changed\. Reload/);
});

test('report a problem: holder only, note required, emails every active IT admin, item unchanged', () => {
  const db = freshDb();
  const lee = repo.getPerson(db, 'person-lee');
  const jo = repo.getPerson(db, 'person-jo');
  refusedWith(() => act(db, 'report_problem', 'NW-0001', { note: 'Not my laptop' }, { actor: jo }), /Only the person who holds NW-0001/, 403);
  refusedWith(() => act(db, 'report_problem', 'NW-0001', { note: 'Admin tries' }), /Only the person who holds NW-0001/, 403);
  refusedWith(() => act(db, 'report_problem', 'NW-0004', { note: 'In stock item' }, { actor: lee }), /Only the person who holds/, 403);
  refusedWith(() => act(db, 'report_problem', 'NW-0001', { note: '' }, { actor: lee }), /Note is required/);
  setPersonActive(db, 'person-dana', false, { actor: ben(db) });
  const v = repo.getItemByTag(db, 'NW-0001').version;
  const res = act(db, 'report_problem', 'NW-0001', { note: 'Battery drains in two hours' }, { actor: lee, version: NaN });
  assert.equal(res.item.version, v);
  const rows = db.prepare('SELECT * FROM notification ORDER BY to_email').all();
  assert.deepEqual(rows.map((r) => r.to_email), ['ben@fernway.example']); // Dana is inactive now
  assert.equal(rows[0].subject, 'Problem reported with NW-0001 by Lee Park');
  assert.equal(events(db, 'NW-0001', 'problem_reported').length, 1);
  assert.equal(JSON.parse(events(db, 'NW-0001', 'problem_reported')[0].data).note, 'Battery drains in two hours');
});

test('employees cannot run IT actions even when calling the action directly', () => {
  const db = freshDb();
  refusedWith(() => act(db, 'check_in', 'NW-0001', {}, { actor: repo.getPerson(db, 'person-lee') }), /Only IT/, 403);
  assert.equal(repo.getItemByTag(db, 'NW-0001').status, 'assigned');
});

test('a refused action writes nothing (no event, no email, no version change)', () => {
  const db = freshDb();
  const count = () => [db.prepare('SELECT count(*) AS n FROM event').get().n, db.prepare('SELECT count(*) AS n FROM notification').get().n];
  const before = count();
  refusedWith(() => act(db, 'check_out', 'NW-0002', { person_id: 'person-priya' }), /Check it in first/);
  refusedWith(() => act(db, 'retire', 'NW-0001', { reason: 'Battery failure' }), /Can't retire/);
  assert.deepEqual(count(), before);
});

test('outbox: logged without a provider, sent with one, failed without blocking', async () => {
  const db = freshDb();
  const ids = [
    queueEmail(db, { kind: 'test', to: 'A@Fernway.example', subject: 'One', body: 'x', at: AT }),
    queueEmail(db, { kind: 'test', to: 'b@fernway.example', subject: 'Two', body: 'x', at: AT }),
  ];
  const logged = [];
  await deliver(db, [ids[0]], { sender: null, log: (l) => logged.push(l) });
  const one = db.prepare('SELECT * FROM notification WHERE id = ?').get(ids[0]);
  assert.equal(one.status, 'logged');
  assert.equal(one.to_email, 'a@fernway.example');
  assert.equal(logged.length, 1);
  await deliver(db, [ids[1]], { sender: async () => { throw new Error('SMTP down'); } });
  const two = db.prepare('SELECT * FROM notification WHERE id = ?').get(ids[1]);
  assert.equal(two.status, 'failed');
  assert.equal(two.error, 'SMTP down');
  const sent = [];
  const res = act(db, 'check_out', 'NW-0004', { person_id: 'person-priya' });
  await deliver(db, res.notificationIds, { sender: async (m) => { sent.push(m); }, now: () => AT });
  assert.equal(sent[0].subject, 'You now have NW-0004 MacBook Pro 14');
  assert.equal(db.prepare('SELECT status, sent_at FROM notification WHERE id = ?').get(res.notificationIds[0]).status, 'sent');
});

test('people: add with validation, unique email, company domain', () => {
  const db = freshDb();
  const ok = validatePersonInput({ name: ' Alex Kim ', email: 'Alex@Fernway.example', is_it_admin: '1' }, { allowedDomain: 'fernway.example' });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.values, { name: 'Alex Kim', email: 'alex@fernway.example', is_it_admin: 1 });
  const p = addPerson(db, ok.values);
  assert.equal(p.active, 1);
  refusedWith(() => addPerson(db, { name: 'Other', email: 'alex@fernway.example', is_it_admin: 0 }), /already belongs to Alex Kim/);
  assert.match(validatePersonInput({ name: '', email: 'x@other.example' }, { allowedDomain: 'fernway.example' }).errors.join(' '), /Name is required.*fernway\.example address/);
});
