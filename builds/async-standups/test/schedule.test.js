'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeCheckInTimes, scheduleZoneFor, nextCheckIn } = require('../src/schedule');

const productDaily = { timing: 'local', time_zone: 'America/New_York', days: [1, 2, 3, 4, 5], prompt_time: '09:30', due_time: '12:00', status: 'active' };
const leadershipWeekly = { timing: 'fixed', time_zone: 'America/New_York', days: [1], prompt_time: '08:00', due_time: '10:00', status: 'active' };

// Section 6 worked examples, one test per row.
const rows = [
  ['Priya Nair (Asia/Kolkata), Wed 14 Oct', productDaily, 'Asia/Kolkata', '2026-10-14', '2026-10-14T04:00:00Z', '2026-10-14T06:30:00Z', '2026-10-14T18:30:00Z'],
  ['Maya Chen (Europe/London), Wed 14 Oct', productDaily, 'Europe/London', '2026-10-14', '2026-10-14T08:30:00Z', '2026-10-14T11:00:00Z', '2026-10-14T23:00:00Z'],
  ['Sam Okafor (America/New_York), Wed 14 Oct', productDaily, 'America/New_York', '2026-10-14', '2026-10-14T13:30:00Z', '2026-10-14T16:00:00Z', '2026-10-15T04:00:00Z'],
  ['Lee Park (America/Los_Angeles), Wed 14 Oct', productDaily, 'America/Los_Angeles', '2026-10-14', '2026-10-14T16:30:00Z', '2026-10-14T19:00:00Z', '2026-10-15T07:00:00Z'],
  ['Maya Chen (Europe/London), Mon 26 Oct (UK clocks went back)', productDaily, 'Europe/London', '2026-10-26', '2026-10-26T09:30:00Z', '2026-10-26T12:00:00Z', '2026-10-27T00:00:00Z'],
  ['Sam Okafor (America/New_York), Mon 26 Oct (US changes a week later)', productDaily, 'America/New_York', '2026-10-26', '2026-10-26T13:30:00Z', '2026-10-26T16:00:00Z', '2026-10-27T04:00:00Z'],
  ['Sam Okafor (America/New_York), Mon 2 Nov (UTC-5)', productDaily, 'America/New_York', '2026-11-02', '2026-11-02T14:30:00Z', '2026-11-02T17:00:00Z', '2026-11-03T05:00:00Z'],
  ['Maya Chen in Leadership weekly (fixed), Mon 19 Oct', leadershipWeekly, 'America/New_York', '2026-10-19', '2026-10-19T12:00:00Z', '2026-10-19T14:00:00Z', '2026-10-20T04:00:00Z'],
  ['Maya Chen in Leadership weekly (fixed), Mon 26 Oct', leadershipWeekly, 'America/New_York', '2026-10-26', '2026-10-26T12:00:00Z', '2026-10-26T14:00:00Z', '2026-10-27T04:00:00Z'],
];

for (const [name, standup, zone, date, prompt, due, closes] of rows) {
  test(`worked example: ${name}`, () => {
    assert.deepEqual(computeCheckInTimes(standup, zone, date), { prompt_at: prompt, due_at: due, closes_at: closes });
  });
}

test('schedule zone: local uses the person, fixed uses the standup', () => {
  assert.equal(scheduleZoneFor(productDaily, { time_zone: 'Europe/London' }), 'Europe/London');
  assert.equal(scheduleZoneFor(leadershipWeekly, { time_zone: 'Europe/London' }), 'America/New_York');
});

test('a local time inside a spring-forward gap moves forward by the gap (02:30 -> 03:30)', () => {
  const s = { prompt_time: '02:30', due_time: '03:00' };
  // US clocks jump 02:00 -> 03:00 on Sun 8 Mar 2026; 02:30 EST does not exist.
  const t = computeCheckInTimes(s, 'America/New_York', '2026-03-08');
  assert.equal(t.prompt_at, '2026-03-08T07:30:00Z'); // 03:30 EDT
  assert.equal(t.due_at, '2026-03-08T07:00:00Z'); // 03:00 EDT exists
});

test('a local time that happens twice (clocks go back) uses the first', () => {
  const s = { prompt_time: '01:30', due_time: '02:00' };
  // US clocks go back 02:00 -> 01:00 on Sun 1 Nov 2026; 01:30 happens twice.
  const t = computeCheckInTimes(s, 'America/New_York', '2026-11-01');
  assert.equal(t.prompt_at, '2026-11-01T05:30:00Z'); // first 01:30, EDT
  assert.equal(t.due_at, '2026-11-01T07:00:00Z'); // 02:00 EST
});

test('closes_at uses midnight of the next date even when midnight is skipped', () => {
  // Chile (America/Santiago) jumps from 00:00 to 01:00 on Sun 6 Sep 2026.
  const t = computeCheckInTimes({ prompt_time: '09:30', due_time: '12:00' }, 'America/Santiago', '2026-09-05');
  assert.equal(t.closes_at, '2026-09-06T04:00:00Z'); // 01:00 -03 = 04:00 UTC
});

test('the function is pure: same inputs, same outputs, inputs untouched', () => {
  const s = { ...productDaily };
  const a = computeCheckInTimes(s, 'Europe/London', '2026-10-14');
  const b = computeCheckInTimes(s, 'Europe/London', '2026-10-14');
  assert.deepEqual(a, b);
  assert.deepEqual(s, productDaily);
});

// "Next check-in" (schedule preview).
const NOW = Date.parse('2026-10-14T14:00:00Z');
test('next check-in: today when its prompt is still ahead', () => {
  const r = nextCheckIn({ standup: productDaily, scheduleZone: 'America/Los_Angeles', joinedAt: '2026-10-01T12:00:00Z', existingDates: new Set(), outOfOffice: [], now: NOW });
  assert.equal(r.kind, 'next');
  assert.equal(r.report_date, '2026-10-14');
  assert.equal(r.prompt_at, '2026-10-14T16:30:00Z');
  assert.equal(r.away_until, null);
});
test('next check-in: skips dates with a check-in and dates out of office, and says until when', () => {
  const r = nextCheckIn({
    standup: productDaily, scheduleZone: 'Europe/London', joinedAt: '2026-10-01T12:00:00Z',
    existingDates: new Set(['2026-10-14']), outOfOffice: [{ start_date: '2026-10-12', end_date: '2026-10-16' }], now: NOW,
  });
  assert.equal(r.report_date, '2026-10-19');
  assert.equal(r.prompt_at, '2026-10-19T08:30:00Z');
  assert.equal(r.away_until, '2026-10-16');
});
test('next check-in: a date whose prompt is not after joined_at is skipped (added after today\'s prompt starts tomorrow)', () => {
  const r = nextCheckIn({ standup: productDaily, scheduleZone: 'America/New_York', joinedAt: '2026-10-14T14:00:00Z', existingDates: new Set(), outOfOffice: [], now: NOW });
  assert.equal(r.report_date, '2026-10-15');
});
test('next check-in: none in the next 60 days, and paused', () => {
  const r = nextCheckIn({ standup: productDaily, scheduleZone: 'America/New_York', joinedAt: '2026-10-01T12:00:00Z', existingDates: new Set(), outOfOffice: [{ start_date: '2026-10-14', end_date: '2027-01-31' }], now: NOW });
  assert.equal(r.kind, 'none');
  assert.equal(nextCheckIn({ standup: { ...productDaily, status: 'paused' }, scheduleZone: 'UTC', joinedAt: '2026-10-01T12:00:00Z', now: NOW }).kind, 'paused');
});
