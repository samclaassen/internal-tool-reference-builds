'use strict';
// Unit tests for the pure section 7 day-status function (reused by the
// Phase 3 summary) and for the blocker count wording.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dayStatus, effectiveStatus } = require('../src/daystatus');
const { countLine } = require('../src/blockers');

const standup = {
  id: 's', status: 'active', days: [1, 2, 3, 4, 5], timing: 'local', time_zone: 'America/New_York',
  prompt_time: '09:30', due_time: '12:00',
};
const JOINED = '2026-10-01T12:00:00Z';
const member = (id, name, zone, extra = {}) => ({
  person_id: id, name, email: `${id}@x.example`, time_zone: zone, active: true, reports: true, removed_at: null, joined_at: JOINED, ...extra,
});
const checkIn = (personId, status, extra = {}) => ({
  id: `c-${personId}`, person_id: personId, status, report_date: '2026-10-14',
  prompt_at: '2026-10-14T08:30:00Z', due_at: '2026-10-14T11:00:00Z', closes_at: '2026-10-14T23:00:00Z', submitted_at: null, ...extra,
});
const NOW = Date.parse('2026-10-14T14:00:00Z');
const run = (over) => dayStatus({
  standup, reportDate: '2026-10-14', members: [], checkIns: [], outOfOffice: [], people: {}, now: NOW, ...over,
});
const names = (list) => list.map((e) => e.name);

test('day status: each bucket, ordering and "X of Y reported"', () => {
  const r = run({
    members: [
      member('a', 'Zed Ames', 'Europe/London'), member('b', 'Amy Bell', 'Europe/London'), member('c', 'Cal Diaz', 'Europe/London'),
      member('d', 'Dee Eve', 'Europe/London'), member('e', 'Eli Fox', 'America/Los_Angeles'), member('f', 'Fay Gil', 'America/Los_Angeles'),
    ],
    checkIns: [
      checkIn('a', 'on_time', { submitted_at: '2026-10-14T09:00:00Z' }),
      checkIn('b', 'late', { submitted_at: '2026-10-14T12:00:00Z' }),
      checkIn('c', 'missed'),
      checkIn('d', 'away'),
    ],
    outOfOffice: [{ person_id: 'f', start_date: '2026-10-14', end_date: '2026-10-14' }],
  });
  assert.deepEqual(names(r.reported), ['Zed Ames', 'Amy Bell']); // by submitted_at, not name
  assert.deepEqual(names(r.missed), ['Cal Diaz']);
  assert.deepEqual(names(r.away), ['Dee Eve', 'Fay Gil']); // no check-in + out of office = away
  assert.deepEqual(names(r.waiting), ['Eli Fox']); // no check-in yet, closes in the future
  assert.equal(r.line, '2 of 4 reported');
});

test('day status: open check-in past closes_at counts as missed on screens', () => {
  const late = Date.parse('2026-10-15T00:30:00Z');
  const c = checkIn('a', 'open');
  assert.equal(effectiveStatus(c, late), 'missed');
  assert.equal(effectiveStatus(c, NOW), 'open');
  const r = run({ members: [member('a', 'Jo Park', 'Europe/London')], checkIns: [c], now: late });
  assert.deepEqual(names(r.missed), ['Jo Park']);
  assert.equal(r.line, '0 of 1 reported');
});

test('day status: who is not listed without a check-in', () => {
  const late = Date.parse('2026-10-15T00:30:00Z');
  // London closed at 23:00 UTC: that day isn't counted for a member without a check-in.
  assert.equal(run({ members: [member('a', 'A', 'Europe/London')], now: late }).line, '0 of 0 reported');
  // Joined after the prompt.
  assert.equal(run({ members: [member('a', 'A', 'Europe/London', { joined_at: '2026-10-14T08:30:00Z' })] }).waiting.length, 0);
  assert.equal(run({ members: [member('a', 'A', 'Europe/London', { joined_at: '2026-10-14T08:29:00Z' })] }).waiting.length, 1);
  // Paused standup.
  assert.equal(run({ standup: { ...standup, status: 'paused' }, members: [member('a', 'A', 'Europe/London')] }).waiting.length, 0);
  // Not one of the standup's days (Sat 17 Oct).
  assert.equal(run({ reportDate: '2026-10-17', members: [member('a', 'A', 'Europe/London')] }).waiting.length, 0);
  // Doesn't report, removed, or deactivated.
  assert.equal(run({ members: [member('a', 'A', 'UTC', { reports: false }), member('b', 'B', 'UTC', { removed_at: NOW }), member('c', 'C', 'UTC', { active: false })] }).counted, 0);
  // Every member away: "0 of 0 reported".
  assert.equal(run({ members: [member('a', 'A', 'UTC')], checkIns: [checkIn('a', 'away')] }).line, '0 of 0 reported');
});

test('day status: a removed member with a submitted check-in stays under Reported', () => {
  const r = run({
    members: [member('a', 'Maya Chen', 'Europe/London', { removed_at: '2026-10-14T13:00:00Z' })],
    checkIns: [checkIn('a', 'on_time', { submitted_at: '2026-10-14T09:05:00Z' }), checkIn('z', 'missed')],
    people: { a: { id: 'a', name: 'Maya Chen', email: 'maya@x' }, z: { id: 'z', name: 'Gone', email: 'g@x' } },
  });
  assert.deepEqual(names(r.reported), ['Maya Chen']);
  assert.equal(r.missed.length, 0); // removed members are listed only when they reported
  assert.equal(r.line, '1 of 1 reported');
});

test('day status: fixed timing uses the standup zone for a member without a check-in', () => {
  const fixed = { ...standup, timing: 'fixed', days: [1], prompt_time: '08:00', due_time: '10:00' };
  // Mon 19 Oct, 03:30 UTC: closes_at is Tue 04:00 UTC in New York, so Maya (London) is still waiting.
  const r = dayStatus({
    standup: fixed, reportDate: '2026-10-19', members: [member('m', 'Maya Chen', 'Europe/London')],
    checkIns: [], outOfOffice: [], people: {}, now: Date.parse('2026-10-20T03:30:00Z'),
  });
  assert.deepEqual(names(r.waiting), ['Maya Chen']);
});

test('blocker count wording', () => {
  assert.equal(countLine(0), '0 open blockers');
  assert.equal(countLine(1), '1 open blocker');
  assert.equal(countLine(3), '3 open blockers');
});
