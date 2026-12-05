'use strict';
// Phase 2 unit tests: parsing, week helpers, approver choice (R6), submit window, outbox.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { insertSeed } = require('../src/seed');
const { zonedToUtcMs } = require('../src/time');
const T = require('../src/timesheet');
const { createMailer, queueEmail } = require('../src/outbox');

const TZ = 'America/New_York';
function fixedClock(date, time = '09:00') {
  const ms = zonedToUtcMs(date, time, TZ);
  return { dev: false, nowMs: () => ms, now: () => new Date(ms), nowIso: () => new Date(ms).toISOString() };
}
function seeded() {
  const db = openDb(':memory:');
  insertSeed(db, '2026-10-12');
  return db;
}
const person = (db, id) => db.prepare('SELECT * FROM person WHERE id = ?').get(id);

test('parseMinutes: h:mm, decimal hours and minutes; 15 to 1,440 in 15-minute steps (R1)', () => {
  assert.equal(T.parseMinutes({ hours: '1:45' }), 105);
  assert.equal(T.parseMinutes({ hours: '1.75' }), 105);
  assert.equal(T.parseMinutes({ hours: '.25' }), 15);
  assert.equal(T.parseMinutes({ hours: '8 h' }), 480);
  assert.equal(T.parseMinutes({ hours: '24:00' }), 1440);
  assert.equal(T.parseMinutes({ minutes: '45' }), 45);
  assert.throws(() => T.parseMinutes({ hours: '1:40' }), /1:40 isn't a 15-minute step/);
  assert.throws(() => T.parseMinutes({ minutes: '0' }), /at least 0:15/);
  assert.throws(() => T.parseMinutes({ minutes: '1455' }), /at most 24:00/);
  assert.throws(() => T.parseMinutes({ minutes: '-15' }), /at least 0:15/);
  assert.throws(() => T.parseMinutes({ minutes: '1.5' }), /whole number/);
  assert.throws(() => T.parseMinutes({}), /Enter the time/);
});

test('week helpers: ranges, day labels, Mondays', () => {
  assert.equal(T.fmtWeekRange('2026-10-12'), 'Oct 12 to 18, 2026');
  assert.equal(T.fmtWeekRange('2026-09-28'), 'Sep 28 to Oct 4, 2026');
  assert.equal(T.fmtWeekRange('2026-12-28'), 'Dec 28, 2026 to Jan 3, 2027');
  assert.equal(T.fmtDay('2026-10-12'), 'Mon Oct 12');
  assert.deepEqual(T.weekDates('2026-10-12'), ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18']);
  assert.equal(T.cleanMonday('2026-10-12'), '2026-10-12');
  assert.throws(() => T.cleanMonday('2026-10-13'), /starts on a Monday/);
  assert.throws(() => T.cleanMonday('nope'), /Not found/);
});

test('submit window: from the week\'s Friday (team time) onward; never a future week', () => {
  const db = seeded();
  assert.match(T.submitBlocker(db, fixedClock('2026-10-15', '23:59'), '2026-10-12'), /from Friday, Oct 16/);
  assert.equal(T.submitBlocker(db, fixedClock('2026-10-16', '00:00'), '2026-10-12'), null);
  assert.equal(T.submitBlocker(db, fixedClock('2026-10-25'), '2026-10-12'), null);
  assert.match(T.submitBlocker(db, fixedClock('2026-10-16'), '2026-10-19'), /hasn't started yet/);
  // 03:00 UTC on Friday is still Thursday in New York.
  const thursdayNight = { nowMs: () => Date.parse('2026-10-16T03:00:00Z') };
  assert.match(T.submitBlocker(db, thursdayNight, '2026-10-12'), /from Friday/);
});

test('R6: manager, else first active admin by name who is not the person, else refused', () => {
  const db = seeded();
  assert.equal(T.resolveApprover(db, person(db, 'person_jo')).id, 'person_maya');
  assert.equal(T.resolveApprover(db, person(db, 'person_maya')).id, 'person_dana');
  assert.throws(() => T.resolveApprover(db, person(db, 'person_dana')), { message: T.NO_APPROVER });
  db.prepare("UPDATE person SET is_admin = 1 WHERE id IN ('person_sam', 'person_ben')").run();
  assert.equal(T.resolveApprover(db, person(db, 'person_dana')).id, 'person_ben');
  db.prepare("UPDATE person SET active = 0 WHERE id = 'person_maya'").run();
  assert.equal(T.resolveApprover(db, person(db, 'person_jo')).id, 'person_ben'); // Ben Cho < Dana Ruiz < Sam Okafor
  db.prepare("UPDATE person SET active = 0 WHERE id = 'person_ben'").run();
  assert.equal(T.resolveApprover(db, person(db, 'person_jo')).id, 'person_dana');
});

test('a submitted week keeps its approver when the manager changes (section 13)', () => {
  const db = seeded();
  const clock = fixedClock('2026-10-16');
  T.submitWeek(db, clock, person(db, 'person_lee'), '2026-10-12');
  db.prepare("UPDATE person SET manager_id = 'person_sam' WHERE id = 'person_lee'").run();
  assert.equal(db.prepare("SELECT approver_id FROM week WHERE id = 'week_lee_c'").get().approver_id, 'person_maya');
});

test('R7: view modes', () => {
  const db = seeded();
  const p = (id) => person(db, id);
  assert.equal(T.viewMode(db, p('person_lee'), p('person_lee')), 'self');
  assert.equal(T.viewMode(db, p('person_maya'), p('person_lee')), 'manager');
  assert.equal(T.viewMode(db, p('person_dana'), p('person_lee')), 'admin');
  assert.equal(T.viewMode(db, p('person_sam'), p('person_jo')), 'owner');
  assert.equal(T.viewMode(db, p('person_jo'), p('person_lee')), null);
  assert.equal(T.viewMode(db, p('person_ben'), p('person_lee')), null);
  assert.deepEqual(T.visiblePeople(db, p('person_maya')).map((x) => x.name), ['Jo Park', 'Lee Park']);
  assert.equal(T.visiblePeople(db, p('person_dana')).length, 5);
  assert.deepEqual(T.visiblePeople(db, p('person_jo')), []);
});

test('outbox: emails are written pending, then logged with no provider; a failed write never blocks', async () => {
  const db = seeded();
  const clock = fixedClock('2026-10-16');
  const id = queueEmail(db, clock, { kind: 'test', person: person(db, 'person_jo'), subject: 'Hello', body: 'Body' });
  assert.equal(db.prepare('SELECT status FROM notification WHERE id = ?').get(id).status, 'pending');
  await createMailer(db, clock, { log: false }).flush();
  assert.equal(db.prepare('SELECT status FROM notification WHERE id = ?').get(id).status, 'logged');
  const orig = console.error;
  console.error = () => {};
  try {
    assert.equal(queueEmail(db, clock, { kind: 'test', person: { id: 'missing', email: 'x@y.z' }, subject: 'S', body: 'B' }), null);
  } finally { console.error = orig; }
});
