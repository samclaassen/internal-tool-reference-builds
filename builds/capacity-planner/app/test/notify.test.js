'use strict';
// Section 11: unit tests for the "becomes Over" comparison and the message
// builders. Pure functions first (no database), then the comparison through the
// real snapshots with the seed data.
const test = require('node:test');
const assert = require('node:assert/strict');
const notify = require('../src/notify');
const calc = require('../src/calc');
const { freshApp, personByName } = require('./helpers');

const H = 60;
/** A week's totals in hours, with the section 6 status. */
const wk = (week, capacity, confirmed, tentative = 0) => ({
  week,
  capacity: capacity * H,
  confirmed: confirmed * H,
  tentative: tentative * H,
  booked: (confirmed + tentative) * H,
  status: calc.weekStatus(capacity * H, confirmed * H, (confirmed + tentative) * H),
});
const CURRENT = '2026-11-16';

// ---------------------------------------------------------- newlyOver (pure)

test('newlyOver: a week that goes from fitting to Over is returned', () => {
  const before = [wk('2026-12-07', 16, 16)];
  const after = [wk('2026-12-07', 16, 36)];
  assert.deepEqual(notify.newlyOver(before, after, CURRENT).map((w) => w.week), ['2026-12-07']);
});

test('newlyOver: a week that was already Over sends nothing', () => {
  const before = [wk('2026-11-23', 24, 32)]; // Ben, 32/24 Over
  const after = [wk('2026-11-23', 16, 32)]; // more over still
  assert.equal(before[0].status, 'over');
  assert.deepEqual(notify.newlyOver(before, after, CURRENT), []);
});

test('newlyOver: a week that is only Tentative over sends nothing', () => {
  const before = [wk('2026-11-30', 40, 24, 0)];
  const after = [wk('2026-11-30', 40, 24, 20)]; // 44/40, confirmed fits
  assert.equal(after[0].status, 'tentative_over');
  assert.deepEqual(notify.newlyOver(before, after, CURRENT), []);
});

test('newlyOver: Tentative over becoming Over (confirming the tentative work) is returned', () => {
  const before = [wk('2026-11-30', 40, 24, 20)];
  const after = [wk('2026-11-30', 40, 44, 0)];
  assert.equal(before[0].status, 'tentative_over');
  assert.deepEqual(notify.newlyOver(before, after, CURRENT).map((w) => w.week), ['2026-11-30']);
});

test('newlyOver: weeks before the current week send nothing; the current week does', () => {
  const before = [wk('2026-11-09', 40, 40), wk('2026-11-16', 40, 40), wk('2026-11-23', 40, 40)];
  const after = [wk('2026-11-09', 40, 50), wk('2026-11-16', 40, 50), wk('2026-11-23', 40, 50)];
  assert.deepEqual(notify.newlyOver(before, after, CURRENT).map((w) => w.week), ['2026-11-16', '2026-11-23']);
});

test('newlyOver: exactly full is not Over; Off is not Over; a week missing before counts as not Over', () => {
  assert.deepEqual(notify.newlyOver([], [wk('2026-11-23', 24, 24)], CURRENT), []);
  assert.deepEqual(notify.newlyOver([], [wk('2026-11-23', 0, 0)], CURRENT), []);
  assert.deepEqual(notify.newlyOver([], [wk('2026-11-23', 24, 25)], CURRENT).map((w) => w.week), ['2026-11-23']);
});

test('newlyOver: weeks come back in order, only the ones that changed', () => {
  const before = [wk('2026-11-30', 40, 44), wk('2026-12-07', 40, 24), wk('2026-12-14', 40, 24)];
  const after = [wk('2026-12-14', 40, 44), wk('2026-11-30', 40, 44), wk('2026-12-07', 40, 44)];
  assert.deepEqual(notify.newlyOver(before, after, CURRENT).map((w) => w.week), ['2026-12-07', '2026-12-14']);
});

// ---------------------------------------------------- recipients (pure)

const people = [
  { id: 'dana', name: 'Dana Ruiz', role: 'admin', active: 1, on_schedule: 0 },
  { id: 'ana', name: 'Ana Lima', role: 'planner', active: 1, on_schedule: 1 },
  { id: 'sam', name: 'Sam Okafor', role: 'member', active: 1, on_schedule: 1 },
  { id: 'lee', name: 'Lee Park', role: 'member', active: 1, on_schedule: 1 },
  { id: 'old', name: 'Old Admin', role: 'admin', active: 0, on_schedule: 0 },
];

test('overRecipients: active admins and planners plus the person, never whoever made the change', () => {
  assert.deepEqual(notify.overRecipients(people, 'sam', 'ana').map((p) => p.id), ['dana', 'sam']);
  // The person made the change themselves: they get nothing, the admins and planners do.
  assert.deepEqual(notify.overRecipients(people, 'sam', 'sam').map((p) => p.id), ['ana', 'dana']);
  // An admin made the change: everyone else.
  assert.deepEqual(notify.overRecipients(people, 'lee', 'dana').map((p) => p.id), ['ana', 'lee']);
  // Inactive admins hear nothing; other members hear nothing.
  assert.ok(!notify.overRecipients(people, 'sam', 'ana').some((p) => p.id === 'old' || p.id === 'lee'));
});

test('overCapacityNotices: the person who made the change gets nothing, one notice per recipient', () => {
  const before = new Map([['sam', [wk('2026-12-07', 16, 16)]]]);
  const after = new Map([['sam', [wk('2026-12-07', 16, 36)]]]);
  const notices = notify.overCapacityNotices({ before, after, people, actorId: 'ana', currentWeek: CURRENT, today: '2026-11-18' });
  assert.deepEqual(
    notices.map((n) => [n.recipient_id, n.kind, n.subject]),
    [
      ['dana', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)'],
      ['sam', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)'],
    ]
  );
  assert.equal(notices[0].body, 'Week of 7 Dec: 36 h booked, 16 h capacity, 20 h over.');
  // Sam changing his own week: Sam gets nothing.
  const self = notify.overCapacityNotices({ before, after, people, actorId: 'sam', currentWeek: CURRENT, today: '2026-11-18' });
  assert.deepEqual(self.map((n) => n.recipient_id), ['ana', 'dana']);
});

test('overCapacityNotices: nothing for already Over, Tentative over or past weeks', () => {
  const before = new Map([['sam', [wk('2026-11-09', 40, 40), wk('2026-11-23', 24, 32), wk('2026-11-30', 40, 20)]]]);
  const after = new Map([['sam', [wk('2026-11-09', 40, 60), wk('2026-11-23', 16, 32), wk('2026-11-30', 40, 20, 30)]]]);
  assert.deepEqual(notify.overCapacityNotices({ before, after, people, actorId: 'ana', currentWeek: CURRENT, today: '2026-11-18' }), []);
});

test('overCapacityMessage: several weeks', () => {
  const m = notify.overCapacityMessage('Maya Chen', [wk('2026-11-30', 40, 44), wk('2026-12-07', 40, 44), wk('2026-12-14', 40, 44)], '2026-11-18');
  assert.equal(m.subject, 'Over capacity: Maya Chen, 3 weeks from 30 Nov');
  assert.equal(
    m.body,
    'Week of 30 Nov: 44 h booked, 40 h capacity, 4 h over.\nWeek of 7 Dec: 44 h booked, 40 h capacity, 4 h over.\nWeek of 14 Dec: 44 h booked, 40 h capacity, 4 h over.'
  );
  // A year that isn't the current one is shown (R13).
  const y = notify.overCapacityMessage('Lee Park', [wk('2027-01-04', 40, 48)], '2026-11-18');
  assert.equal(y.subject, 'Over capacity: Lee Park, week of 4 Jan 2027 (48 h of 40 h)');
});

// ------------------------------------- the comparison with the seed data

test('compareOver with the seed: a week that becomes Over is found, and only from the current week on', () => {
  const app = freshApp();
  const ctx = app.ctx;
  const ana = personByName(ctx, 'Ana Lima');
  const tom = personByName(ctx, 'Tom Bennett');
  const lee = personByName(ctx, 'Lee Park');
  // Lee's week of 16 Nov is already Over (40/36); doubling his hours a day keeps it Over and
  // makes 23 Nov to 14 Dec Over: four newly Over weeks, not five.
  ctx.db.exec('BEGIN');
  const { notices } = notify.compareOver(ctx, ana, [lee.id], () => {
    ctx.db.prepare("UPDATE booking SET minutes = 960 WHERE person_id = ? AND unit = 'per_day'").run(lee.id);
  });
  ctx.db.exec('ROLLBACK');
  const toLee = notices.find((n) => n.recipient_id === lee.id);
  assert.equal(toLee.subject, 'Over capacity: Lee Park, 4 weeks from 23 Nov');
  assert.deepEqual(notices.map((n) => personName(ctx, n.recipient_id)), ['Dana Ruiz', 'Lee Park']);

  // Tom's only booking is in past weeks (26 Oct to 9 Nov): making it huge sends nothing.
  ctx.db.exec('BEGIN');
  const past = notify.compareOver(ctx, ana, [tom.id], () => {
    ctx.db.prepare('UPDATE booking SET minutes = 6000 WHERE person_id = ?').run(tom.id);
  });
  ctx.db.exec('ROLLBACK');
  assert.deepEqual(past.notices, []);
});

function personName(ctx, id) {
  return ctx.db.prepare('SELECT name FROM person WHERE id = ?').get(id).name;
}

test('snapshot: from the current week to the last booked week, with section 6 statuses', () => {
  const app = freshApp();
  const ctx = app.ctx;
  const maya = personByName(ctx, 'Maya Chen');
  const snap = notify.snapshot(ctx, [maya.id]).get(maya.id);
  assert.equal(snap[0].week, '2026-11-16');
  assert.equal(snap[snap.length - 1].week, '2026-12-21');
  assert.deepEqual(snap.map((w) => w.status), [null, 'off', 'tentative_over', 'tentative_over', 'tentative_over', null]);
});

// ----------------------------------------------------- booking messages

test('bookingNotices: added, changed (note only sends nothing), removed, tentative side, person moved', () => {
  const app = freshApp();
  const ctx = app.ctx;
  const ana = { id: personByName(ctx, 'Ana Lima').id, name: 'Ana Lima' };
  const ben = personByName(ctx, 'Ben Cho');
  const sam = personByName(ctx, 'Sam Okafor');
  const base = {
    person_id: ben.id, phase_id: 'p1', project_name: 'Brightline website', phase_name: 'Build',
    first_week: '2026-11-16', last_week: '2026-12-14', unit: 'per_week', minutes: 24 * H, tentative: false, note: null,
  };
  const added = notify.bookingNotices(ctx, ana, null, base);
  assert.deepEqual(added.map((n) => [n.kind, n.subject, n.body]), [
    ['booking_added', 'New booking: Brightline website (Build)', 'Ana Lima booked you on Brightline website (Build): 24 h a week, weeks of 16 Nov to 14 Dec.'],
  ]);
  assert.deepEqual(notify.bookingNotices(ctx, ana, base, { ...base, note: 'New note' }), []);
  const changed = notify.bookingNotices(ctx, ana, base, { ...base, minutes: 16 * H });
  assert.equal(changed[0].body, 'Ana Lima changed your booking on Brightline website (Build). Before: 24 h a week, weeks of 16 Nov to 14 Dec. Now: 16 h a week, weeks of 16 Nov to 14 Dec.');
  const toTentative = notify.bookingNotices(ctx, ana, base, { ...base, tentative: true });
  assert.match(toTentative[0].body, /Now: 24 h a week \(tentative\), weeks of 16 Nov to 14 Dec\.$/);
  // Tentative before and after: nothing.
  assert.deepEqual(notify.bookingNotices(ctx, ana, { ...base, tentative: true }, { ...base, tentative: true, minutes: 60 }), []);
  // Only past weeks before and after: nothing.
  const past = { ...base, first_week: '2026-10-26', last_week: '2026-11-09' };
  assert.deepEqual(notify.bookingNotices(ctx, ana, past, { ...past, minutes: 60 }), []);
  // Ben makes the change himself: nothing.
  assert.deepEqual(notify.bookingNotices(ctx, { id: ben.id, name: 'Ben Cho' }, null, base), []);
  const removed = notify.bookingNotices(ctx, ana, { ...base, phase_name: 'Design', minutes: 16 * H, first_week: '2026-11-02', last_week: '2026-11-23' }, null);
  assert.deepEqual([removed[0].subject, removed[0].body], ['Booking removed: Brightline website (Design)', 'Ana Lima removed your booking on Brightline website (Design): 16 h a week, weeks of 2 Nov to 23 Nov.']);
  // The person changes: the old one gets "removed" and the new one "added".
  const moved = notify.bookingNotices(ctx, ana, base, { ...base, person_id: sam.id });
  assert.deepEqual(moved.map((n) => [n.recipient_id, n.kind]), [[ben.id, 'booking_removed'], [sam.id, 'booking_added']]);
});
