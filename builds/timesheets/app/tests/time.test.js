'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/time');
const F = require('../src/format');

test('zonedToUtcMs converts team time to UTC across DST', () => {
  const tz = 'America/New_York';
  assert.equal(new Date(T.zonedToUtcMs('2026-10-13', '09:00', tz)).toISOString(), '2026-10-13T13:00:00.000Z');
  assert.equal(new Date(T.zonedToUtcMs('2026-11-02', '09:00', tz)).toISOString(), '2026-11-02T14:00:00.000Z');
  assert.equal(new Date(T.zonedToUtcMs('2026-03-09', '00:30', tz)).toISOString(), '2026-03-09T04:30:00.000Z');
});

test('dateInZone uses the team zone, not UTC', () => {
  const ms = Date.parse('2026-10-13T02:30:00Z'); // 22:30 on Oct 12 in New York
  assert.equal(T.dateInZone(ms, 'America/New_York'), '2026-10-12');
  assert.equal(T.timeInZone(ms, 'America/New_York'), '22:30');
  assert.equal(T.dateInZone(ms, 'UTC'), '2026-10-13');
});

test('weeks run Monday to Sunday', () => {
  assert.equal(T.mondayOf('2026-10-12'), '2026-10-12');
  assert.equal(T.mondayOf('2026-10-13'), '2026-10-12');
  assert.equal(T.mondayOf('2026-10-18'), '2026-10-12');
  assert.equal(T.mondayOf('2026-10-19'), '2026-10-19');
  assert.equal(T.addDays('2026-10-12', -7), '2026-10-05');
  assert.equal(T.weekdayIndex('2026-10-16'), 4);
});

test('date formatting', () => {
  assert.equal(T.fmtDateShort('2026-10-05'), 'Oct 5');
  assert.equal(T.fmtDateLong('2026-10-13'), 'Oct 13, 2026');
  assert.equal(T.fmtInstant(Date.parse('2026-10-13T13:00:00Z'), 'America/New_York'), 'Tue Oct 13, 2026 09:00');
  assert.ok(T.isValidTimeZone('Europe/Berlin'));
  assert.ok(!T.isValidTimeZone('Mars/Olympus'));
  assert.ok(T.isDateString('2026-02-28'));
  assert.ok(!T.isDateString('2026-02-30'));
});

test('money and hours formatting (R1, R9)', () => {
  assert.equal(F.fmtMoney(1440000), '$14,400.00');
  assert.equal(F.fmtMoney(26250), '$262.50');
  assert.equal(F.fmtHours(450), '7.50 h');
  assert.equal(F.fmtHM(450), '7:30');
  assert.equal(F.fmtHoursShort(7200), '120 h');
  assert.equal(F.fmtHoursShort(1350), '22.50 h');
});

test('parsing dollars and hours', () => {
  assert.equal(F.parseDollarsToCents('150'), 15000);
  assert.equal(F.parseDollarsToCents('$1,000.5'), 100050);
  assert.equal(F.parseDollarsToCents('150.005'), null);
  assert.equal(F.parseDollarsToCents('abc'), null);
  assert.equal(F.parseHoursToMinutes('120'), 7200);
  assert.equal(F.parseHoursToMinutes('7.5'), 450);
  assert.equal(F.parseHoursToMinutes('37:30'), 2250);
  assert.ok(Number.isNaN(F.parseHoursToMinutes('0.01')));
  assert.equal(F.parseHoursToMinutes('-1'), null);
});
