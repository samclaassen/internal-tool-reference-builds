import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtcMs, localDate, localTime, addDays, isoZ, formatDate, isDateString } from '../src/time.js';

const NY = 'America/New_York';

test('10:00 New York is 14:00 UTC in October (EDT) and 15:00 UTC in March before DST (EST)', () => {
  assert.equal(isoZ(zonedToUtcMs('2026-10-13', '10:00', NY)), '2026-10-13T14:00:00Z');
  assert.equal(isoZ(zonedToUtcMs('2026-03-02', '10:00', NY)), '2026-03-02T15:00:00Z');
  assert.equal(isoZ(zonedToUtcMs('2026-10-14', '09:00', NY)), '2026-10-14T13:00:00Z');
});

test('03:30 UTC on Wed 14 Oct is Tue 13 Oct in New York (section 6 time zone example)', () => {
  const ms = Date.parse('2026-10-14T03:30:00Z');
  assert.equal(localDate(ms, NY), '2026-10-13');
  assert.equal(localTime(ms, NY), '23:30');
  assert.equal(formatDate(addDays(localDate(ms, NY), 30), '2026-10-14'), 'Thu 12 Nov');
});

test('addDays crosses months and years', () => {
  assert.equal(addDays('2026-10-13', 90), '2027-01-11');
  assert.equal(addDays('2026-01-08', 365), '2027-01-08');
  assert.equal(addDays('2026-04-06', 180), '2026-10-03');
  assert.equal(addDays('2026-10-14', 1), '2026-10-15');
});

test('R16 dates: year only when it is not the current year', () => {
  assert.equal(formatDate('2026-10-13', '2026-10-14'), 'Tue 13 Oct');
  assert.equal(formatDate('2027-01-11', '2026-10-14'), 'Mon 11 Jan 2027');
  assert.equal(formatDate('2026-10-14', '2026-10-14', { alwaysYear: true }), 'Wed 14 Oct 2026');
});

test('DST change: +1 day across the November fall-back keeps the wall-clock time', () => {
  const before = zonedToUtcMs('2026-10-31', '09:00', NY);
  const after = zonedToUtcMs(addDays(localDate(before, NY), 1), localTime(before, NY), NY);
  assert.equal(localTime(after, NY), '09:00');
  assert.equal(localDate(after, NY), '2026-11-01');
  assert.equal(after - before, 25 * 3600 * 1000);
});

test('date validation', () => {
  assert.equal(isDateString('2026-02-30'), false);
  assert.equal(isDateString('2026-10-14'), true);
});
