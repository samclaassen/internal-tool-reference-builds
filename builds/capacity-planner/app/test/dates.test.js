'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../src/dates');

test('parseDate is strict and never rolls over (R2)', () => {
  assert.deepEqual(d.parseDate('2026-11-18'), { y: 2026, m: 11, d: 18 });
  assert.equal(d.parseDate('2026-02-30'), null);
  assert.equal(d.parseDate('2026-02-29'), null);
  assert.deepEqual(d.parseDate('2028-02-29'), { y: 2028, m: 2, d: 29 });
  assert.equal(d.parseDate('2026-13-01'), null);
  assert.equal(d.parseDate('2026-1-01'), null);
  assert.equal(d.parseDate('18/11/2026'), null);
  assert.equal(d.parseDate(''), null);
  assert.equal(d.parseDate(null), null);
  assert.equal(d.parseDate(20261118), null);
});

test('weekdays, Mondays and calendar-day steps', () => {
  assert.equal(d.weekdayIndex('2026-11-16'), 0);
  assert.equal(d.weekdayKey('2026-11-18'), 'wed');
  assert.equal(d.weekdayKey('2026-11-22'), 'sun');
  assert.equal(d.isMonday('2026-11-16'), true);
  assert.equal(d.isMonday('2026-11-18'), false);
  assert.equal(d.mondayOf('2026-11-22'), '2026-11-16');
  assert.equal(d.mondayOf('2027-01-01'), '2026-12-28');
  assert.equal(d.addDays('2026-12-31', 1), '2027-01-01');
  // DST in America/New_York ends on 1 Nov 2026: stepping by days never skips or repeats.
  assert.equal(d.addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(d.addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(d.addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(d.daysBetween('2026-11-16', '2026-12-14'), 28);
});

test('R13 date formats', () => {
  const today = '2026-11-18';
  assert.equal(d.formatDate('2026-11-23', today), 'Mon 23 Nov');
  assert.equal(d.formatDate('2026-12-25', today), 'Fri 25 Dec');
  assert.equal(d.formatDate('2027-01-01', today), 'Fri 1 Jan 2027');
  assert.equal(d.formatDateWithYear('2026-11-18'), 'Wed 18 Nov 2026');
  assert.equal(d.formatWeek('2026-11-16', today), '16 Nov');
  assert.equal(d.formatWeek('2027-01-04', today), '4 Jan 2027');
  assert.equal(d.formatDateRange('2026-11-23', '2026-11-25', today), 'Mon 23 – Wed 25 Nov');
  assert.equal(d.formatDateRange('2026-11-30', '2026-12-01', today), 'Mon 30 Nov – Tue 1 Dec');
  assert.equal(d.formatDateRange('2026-11-20', '2026-11-20', today), 'Fri 20 Nov');
});

test('R13 hours: up to two decimals, no trailing zeros, minus sign', () => {
  assert.equal(d.formatHours(2160), '36');
  assert.equal(d.formatHours(2250), '37.5');
  assert.equal(d.formatHours(15), '0.25');
  assert.equal(d.formatHours(-240), '-4');
  assert.equal(d.formatHours(0), '0');
});

test('R3 hours parsing into integer minutes', () => {
  assert.equal(d.parseHoursToMinutes(8, 0, 24), 480);
  assert.equal(d.parseHoursToMinutes('4', 0, 24), 240);
  assert.equal(d.parseHoursToMinutes('7.75', 0, 24), 465);
  assert.equal(d.parseHoursToMinutes('0', 0, 24), 0);
  assert.equal(d.parseHoursToMinutes('24', 0, 24), 1440);
  assert.equal(d.parseHoursToMinutes('25', 0, 24), null);
  assert.equal(d.parseHoursToMinutes('6.1', 0, 24), null);
  assert.equal(d.parseHoursToMinutes(6.1, 0, 24), null);
  assert.equal(d.parseHoursToMinutes('-1', 0, 24), null);
  assert.equal(d.parseHoursToMinutes('', 0, 24), null);
  assert.equal(d.parseHoursToMinutes('abc', 0, 24), null);
  assert.equal(d.parseHoursToMinutes(null, 0, 24), null);
  assert.equal(d.parseHoursToMinutes('0', 0.25, 24), null);
});

test('time zone conversion for the team clock', () => {
  // Wed 18 Nov 2026 09:00 in New York (EST, UTC-5) is 14:00 UTC.
  assert.equal(d.zonedToUtc('2026-11-18', '09:00', 'America/New_York').toISOString(), '2026-11-18T14:00:00.000Z');
  // Summer time (EDT, UTC-4).
  assert.equal(d.zonedToUtc('2026-07-01', '09:00', 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z');
  assert.deepEqual(d.zonedParts(new Date('2026-11-19T03:30:00Z'), 'America/New_York').date, '2026-11-18');
  assert.equal(d.zonedToUtc('2026-11-18', '09:00', 'Europe/London').toISOString(), '2026-11-18T09:00:00.000Z');
});
