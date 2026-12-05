import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueDate, addDays, formatDate, firstMondayAfter, mondayOfWeek, zonedToUtc, zonedParts, parseDate, isValidTimeZone } from '../src/dates.js';
import { seedStartDates } from '../src/seed.js';

test('R2 worked examples (start Mon Oct 26, 2026)', () => {
  const start = '2026-10-26';
  const cases = [
    [-10, '2026-10-16'], [-7, '2026-10-19'], [-5, '2026-10-21'], [-1, '2026-10-23'],
    [0, '2026-10-26'], [4, '2026-10-30'], [30, '2026-11-25'], [60, '2026-12-25'], [90, '2027-01-22'],
  ];
  for (const [offset, expected] of cases) assert.equal(dueDate(start, offset), expected, `offset ${offset}`);
});

test('R2 after moving the start date to Mon Nov 2', () => {
  assert.equal(dueDate('2026-11-02', -7), '2026-10-26');
  assert.equal(dueDate('2026-11-02', -1), '2026-10-30');
});

test('Saturday also moves to the Friday before', () => {
  assert.equal(dueDate('2026-10-26', -2), '2026-10-23'); // Sat Oct 24
});

test('date formatting', () => {
  assert.equal(formatDate('2026-10-26', 2026), 'Mon Oct 26');
  assert.equal(formatDate('2027-01-22', 2026), 'Fri Jan 22, 2027');
  assert.equal(formatDate('2026-10-26'), 'Mon Oct 26, 2026');
});

test('parseDate rejects impossible dates', () => {
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('26-10-01'), null);
  assert.equal(parseDate('2026-10-01'), '2026-10-01');
});

test('seed start dates relative to Tue Oct 13, 2026 match section 14', () => {
  assert.deepEqual(seedStartDates('2026-10-13'), { priya: '2026-10-26', leo: '2026-10-05', kai: '2026-11-02' });
});

test('seed start dates when the seed day is itself a Monday or a Sunday', () => {
  assert.deepEqual(seedStartDates('2026-11-02'), { priya: '2026-11-16', leo: '2026-10-26', kai: '2026-11-23' });
  assert.deepEqual(seedStartDates('2026-10-18'), { priya: '2026-10-26', leo: '2026-10-05', kai: '2026-11-02' });
  assert.equal(firstMondayAfter('2026-10-19'), '2026-10-26');
  assert.equal(mondayOfWeek('2026-10-18'), '2026-10-12');
});

test('time zone conversion handles daylight saving time', () => {
  // 08:00 in New York is 12:00 UTC in October (EDT) and 13:00 UTC in November (EST).
  assert.equal(new Date(zonedToUtc('2026-10-13', '08:00', 'America/New_York')).toISOString(), '2026-10-13T12:00:00.000Z');
  assert.equal(new Date(zonedToUtc('2026-11-02', '08:00', 'America/New_York')).toISOString(), '2026-11-02T13:00:00.000Z');
  const p = zonedParts(Date.parse('2026-11-01T03:30:00Z'), 'America/New_York');
  assert.equal(p.date, '2026-10-31');
  assert.equal(p.time, '23:30');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.ok(isValidTimeZone('Europe/Lisbon'));
  assert.ok(!isValidTimeZone('Mars/Olympus'));
});
