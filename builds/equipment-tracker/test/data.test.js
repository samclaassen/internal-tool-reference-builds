'use strict';
// Database-level tests: schema, seed (section 14) and the add/edit actions (R1, R4, R11, R13).
const test = require('node:test');
const assert = require('node:assert/strict');

const { openDatabase, createSchema, dropSchema } = require('../lib/db');
const { loadSeed, buildSeed } = require('../lib/seed');
const repo = require('../lib/repo');
const { computeTotals } = require('../lib/totals');
const { warrantyState } = require('../lib/warranty');

const SEED_DAY = '2026-10-13';
const AT = '2026-10-13T15:00:00.000Z';

function freshDb(today = SEED_DAY) {
  const db = openDatabase(':memory:');
  createSchema(db);
  loadSeed(db, today);
  return db;
}

const laptop = (over = {}) => ({
  type_id: 'type-laptop', make: 'Apple', model: 'MacBook Air 15', serial_number: null, purchase_date: null,
  cost_cents: null, supplier: null, warranty_end: null, location: null, notes: null, ...over,
});

test('seed: 8 items, $9,053 company value, 1 Ending soon (NW-0001) on the example day', () => {
  const db = freshDb();
  const items = repo.listItems(db);
  assert.equal(items.length, 8);
  const t = computeTotals(items, SEED_DAY, 30);
  assert.equal(t.companyValueCents, 905300);
  assert.equal(t.endingSoonCount, 1);
  const ending = items.filter((i) => warrantyState(i.warranty_end, SEED_DAY, 30).state === 'ending_soon').map((i) => i.tag);
  assert.deepEqual(ending, ['NW-0001']);
  const byTag = Object.fromEntries(items.map((i) => [i.tag, i]));
  assert.equal(byTag['NW-0001'].holder_name, 'Lee Park');
  assert.equal(byTag['NW-0006'].status, 'in_repair');
  assert.equal(byTag['NW-0007'].retire_reason, 'Battery failure');
  assert.equal(warrantyState(byTag['NW-0005'].warranty_end, SEED_DAY, 30).state, 'expired');
  assert.equal(repo.getSettings(db).next_tag_number, 9);
  assert.equal(repo.listPeople(db).length, 7);
  assert.equal(repo.listTypes(db).length, 5);
  // Jo Park holds $1,678.
  const jo = items.filter((i) => i.holder_id === 'person-jo').reduce((s, i) => s + i.cost_cents, 0);
  assert.equal(jo, 167800);
});

test('seed: dates are relative to the day it is loaded', () => {
  const s = buildSeed('2026-11-10');
  const w = Object.fromEntries(s.items.map((i) => [i.tag, i.warranty_end]));
  assert.equal(w['NW-0001'], '2026-11-30'); // T+20
  assert.equal(w['NW-0002'], '2027-04-12'); // T+153
  assert.equal(w['NW-0005'], '2026-10-28'); // T-13
  assert.equal(w['NW-0006'], '2027-02-07'); // T+89
  const repair = s.assignments.find((a) => a.id === 'asg-nw-0006-1');
  assert.equal(repair.in_date, '2026-11-05'); // 5 days before the seed day
  assert.equal(repair.condition_in, 'Keyboard not responding');
  const db = freshDb('2026-11-10');
  const t = computeTotals(repo.listItems(db), '2026-11-10', 30);
  assert.equal(t.companyValueCents, 905300);
  assert.equal(t.endingSoonCount, 1);
});

test('seed: assignment history and holders are consistent (R2)', () => {
  const db = freshDb();
  const nw6 = repo.getItemByTag(db, 'NW-0006');
  const hist = repo.listAssignments(db, nw6.id);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].person_name, 'Maya Chen');
  assert.ok(hist[0].checked_in_at);
  assert.equal(repo.listAssignments(db, repo.getItemByTag(db, 'NW-0004').id).length, 0);
  const open = db.prepare('SELECT count(*) AS n FROM assignment WHERE checked_in_at IS NULL').get().n;
  assert.equal(open, 4);
});

test('R1: adding items assigns NW-0009 then NW-0010; tags are never reused', () => {
  const db = freshDb();
  const a = repo.createItem(db, laptop(), { actorId: 'person-ben', at: AT });
  const b = repo.createItem(db, laptop(), { actorId: 'person-ben', at: AT });
  assert.equal(a.tag, 'NW-0009');
  assert.equal(b.tag, 'NW-0010');
  assert.equal(a.status, 'in_stock');
  assert.equal(a.holder_id, null);
  assert.equal(a.version, 1);
  assert.equal(repo.getSettings(db).next_tag_number, 11);
  const ev = repo.listItemEvents(db, a.id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'created');
  assert.equal(ev[0].actor_id, 'person-ben');
});

test('R1: changing the prefix affects only new items', () => {
  const db = freshDb();
  const s = repo.getSettings(db);
  repo.updateSettings(db, { ...s, tag_prefix: 'FW-' });
  const a = repo.createItem(db, laptop(), { actorId: 'person-ben', at: AT });
  assert.equal(a.tag, 'FW-0009');
  assert.ok(repo.getItemByTag(db, 'NW-0001'));
});

test('R4: duplicate serial is refused and does not use up a tag number', () => {
  const db = freshDb();
  assert.throws(() => repo.createItem(db, laptop({ serial_number: 'C02XK1' }), { actorId: 'person-ben', at: AT }),
    (err) => err instanceof repo.UserError && err.message === 'Serial C02XK1 is already on NW-0001.');
  assert.throws(() => repo.createItem(db, laptop({ serial_number: 'c02xk1' }), { actorId: 'person-ben', at: AT }),
    /Serial c02xk1 is already on NW-0001\./);
  assert.equal(repo.getSettings(db).next_tag_number, 9);
  // A retired item's serial (NW-0007, PF3K9) may be reused.
  const ok = repo.createItem(db, laptop({ serial_number: 'PF3K9' }), { actorId: 'person-ben', at: AT });
  assert.equal(ok.tag, 'NW-0009');
});

test('R4: editing to another item\'s serial is refused; keeping your own is fine', () => {
  const db = freshDb();
  const nw4 = repo.getItemByTag(db, 'NW-0004');
  const values = Object.fromEntries(repo.ITEM_FIELDS.map((f) => [f, nw4[f]]));
  assert.throws(() => repo.updateItem(db, 'NW-0004', { ...values, serial_number: 'C02XK1' }, { expectedVersion: 1, actorId: 'person-ben', at: AT }),
    /Serial C02XK1 is already on NW-0001\./);
  const r = repo.updateItem(db, 'NW-0004', { ...values, location: 'Storage room' }, { expectedVersion: 1, actorId: 'person-ben', at: AT });
  assert.equal(r.changed, true);
  assert.equal(r.item.version, 2);
  assert.equal(r.item.location, 'Storage room');
});

test('R11: a stale version is refused', () => {
  const db = freshDb();
  const nw4 = repo.getItemByTag(db, 'NW-0004');
  const values = Object.fromEntries(repo.ITEM_FIELDS.map((f) => [f, nw4[f]]));
  repo.updateItem(db, 'NW-0004', { ...values, notes: 'First admin' }, { expectedVersion: 1, actorId: 'person-ben', at: AT });
  assert.throws(() => repo.updateItem(db, 'NW-0004', { ...values, notes: 'Second admin' }, { expectedVersion: 1, actorId: 'person-dana', at: AT }),
    (err) => err.stale && err.message === 'NW-0004 changed. Reload to see the latest version.');
  assert.equal(repo.getItemByTag(db, 'NW-0004').notes, 'First admin');
});

test('edit: no changes means no new version and no event; changes write an edited event', () => {
  const db = freshDb();
  const nw8 = repo.getItemByTag(db, 'NW-0008');
  const values = Object.fromEntries(repo.ITEM_FIELDS.map((f) => [f, nw8[f]]));
  const same = repo.updateItem(db, 'NW-0008', values, { expectedVersion: 1, actorId: 'person-ben', at: AT });
  assert.equal(same.changed, false);
  assert.equal(repo.getItemByTag(db, 'NW-0008').version, 1);
  repo.updateItem(db, 'NW-0008', { ...values, cost_cents: 40000 }, { expectedVersion: 1, actorId: 'person-ben', at: AT });
  const ev = repo.listItemEvents(db, nw8.id)[0];
  assert.equal(ev.type, 'edited');
  assert.deepEqual(ev.data.changes, { cost_cents: { from: 37900, to: 40000 } });
});

test('edit: retired items need a correction note', () => {
  const db = freshDb();
  const nw7 = repo.getItemByTag(db, 'NW-0007');
  const values = Object.fromEntries(repo.ITEM_FIELDS.map((f) => [f, nw7[f]]));
  assert.throws(() => repo.updateItem(db, 'NW-0007', { ...values, notes: 'x' }, { expectedVersion: 1, actorId: 'person-ben', at: AT }), /retired/);
  const r = repo.updateItem(db, 'NW-0007', { ...values, notes: 'x' }, { expectedVersion: 1, actorId: 'person-ben', at: AT, correctionNote: 'Fix typo in notes' });
  assert.equal(r.changed, true);
  assert.equal(repo.listItemEvents(db, nw7.id)[0].data.correction_note, 'Fix typo in notes');
});

test('schema: database constraints back up the rules', () => {
  const db = freshDb();
  // holder set iff assigned
  assert.throws(() => db.prepare("UPDATE item SET holder_id = 'person-lee' WHERE tag = 'NW-0004'").run());
  assert.throws(() => db.prepare("UPDATE item SET status = 'in_stock' WHERE tag = 'NW-0001'").run());
  // warranty_end not before purchase_date
  assert.throws(() => db.prepare("UPDATE item SET warranty_end = '2000-01-01' WHERE tag = 'NW-0004'").run());
  // serial unique among non-retired
  assert.throws(() => db.prepare("UPDATE item SET serial_number = 'C02XK1' WHERE tag = 'NW-0004'").run());
  // one open assignment per item
  assert.throws(() => db.prepare(`INSERT INTO assignment (id, item_id, person_id, checked_out_at) VALUES ('x', 'item-nw-0001', 'person-jo', '${AT}')`).run());
  // email stored lowercase
  assert.throws(() => db.prepare("INSERT INTO person (id, name, email) VALUES ('p', 'P', 'Upper@fernway.example')").run());
  // events are append-only
  assert.throws(() => db.prepare("UPDATE event SET type = 'edited'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
  // only one open asset check
  db.prepare(`INSERT INTO asset_check (id, started_at, due_date) VALUES ('c1', '${AT}', '2026-10-20')`).run();
  assert.throws(() => db.prepare(`INSERT INTO asset_check (id, started_at, due_date) VALUES ('c2', '${AT}', '2026-10-20')`).run());
  // costs are non-negative cents
  assert.throws(() => db.prepare("UPDATE item SET cost_cents = -1 WHERE tag = 'NW-0004'").run());
});

test('schema: reset drops and recreates everything, including events', () => {
  const db = freshDb();
  repo.createItem(db, laptop(), { actorId: 'person-ben', at: AT });
  dropSchema(db);
  createSchema(db);
  loadSeed(db, SEED_DAY);
  assert.equal(repo.listItems(db).length, 8);
  assert.equal(repo.getSettings(db).next_tag_number, 9);
});
