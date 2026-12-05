import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, dateInZone, diffDays, formatShortDate, isValidDate, isValidTimeZone, zonedTimeToUtc,
} from '../src/dates.js';

test('isValidDate accepts real calendar dates only', () => {
  assert.equal(isValidDate('2026-10-13'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2027-02-29'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('2026-10-32'), false);
  assert.equal(isValidDate('2026-1-5'), false);
  assert.equal(isValidDate(''), false);
});

test('addDays works on calendar dates: year end, leap year, DST end (section 6)', () => {
  const offsets = [1, 2, 5, 6, 9, 10];
  assert.deepEqual(offsets.map((o) => addDays('2026-12-28', o)),
    ['2026-12-29', '2026-12-30', '2027-01-02', '2027-01-03', '2027-01-06', '2027-01-07']);
  assert.deepEqual(offsets.map((o) => addDays('2028-02-25', o)),
    ['2028-02-26', '2028-02-27', '2028-03-01', '2028-03-02', '2028-03-05', '2028-03-06']);
  assert.deepEqual(offsets.map((o) => addDays('2026-10-31', o)),
    ['2026-11-01', '2026-11-02', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10']);
  assert.equal(addDays('2026-10-13', -3), '2026-10-10');
});

test('diffDays counts whole calendar days', () => {
  assert.equal(diffDays('2026-10-13', '2026-10-10'), 3);
  assert.equal(diffDays('2026-11-02', '2026-10-31'), 2); // across DST end
  assert.equal(diffDays('2027-01-01', '2026-12-31'), 1);
});

test('dateInZone gives "today" in the team time zone', () => {
  const instant = new Date('2026-10-14T02:30:00Z'); // 22:30 on Oct 13 in New York
  assert.equal(dateInZone(instant, 'America/New_York'), '2026-10-13');
  assert.equal(dateInZone(instant, 'UTC'), '2026-10-14');
  assert.equal(dateInZone(instant, 'Asia/Tokyo'), '2026-10-14');
});

test('zonedTimeToUtc converts wall-clock time in a zone, across DST', () => {
  assert.equal(zonedTimeToUtc('2026-10-13', 9, 0, 'America/New_York').toISOString(), '2026-10-13T13:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-11-02', 9, 0, 'America/New_York').toISOString(), '2026-11-02T14:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-10-13', 8, 0, 'UTC').toISOString(), '2026-10-13T08:00:00.000Z');
});

test('isValidTimeZone', () => {
  assert.equal(isValidTimeZone('America/New_York'), true);
  assert.equal(isValidTimeZone('UTC'), true);
  assert.equal(isValidTimeZone('Mars/Olympus'), false);
  assert.equal(isValidTimeZone(''), false);
});

test('formatShortDate shows the year only when it differs', () => {
  assert.equal(formatShortDate('2026-10-14', '2026-10-13'), 'Oct 14');
  assert.equal(formatShortDate('2027-01-02', '2026-12-28'), 'Jan 2, 2027');
});
