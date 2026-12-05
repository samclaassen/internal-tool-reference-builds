import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  localToUtc, toLocal, addDays, mondayOf, weekdayOf, fmtDate, fmtDayDate, fmtDateRange, fmtWeekdays, isDateStr,
} from '../src/time.js';

const NY = 'America/New_York';

test('local time to UTC in New York, both sides of daylight saving', () => {
  assert.equal(localToUtc('2026-10-19', '06:00', NY).toISOString(), '2026-10-19T10:00:00.000Z'); // EDT
  assert.equal(localToUtc('2026-11-09', '06:00', NY).toISOString(), '2026-11-09T11:00:00.000Z'); // EST
  // 24:00 is midnight at the end of the day
  assert.equal(localToUtc('2026-10-19', '24:00', NY).toISOString(), '2026-10-20T04:00:00.000Z');
  // DST ends on Sunday Nov 1, 2026: that day has 25 hours
  const len = localToUtc('2026-11-02', '00:00', NY) - localToUtc('2026-11-01', '00:00', NY);
  assert.equal(len, 25 * 3600 * 1000);
});

test('UTC to local date, time and weekday', () => {
  const l = toLocal(new Date('2026-10-23T02:00:00Z'), NY); // Thursday 22:00 local
  assert.deepEqual(l, { date: '2026-10-22', time: '22:00', weekday: 4 });
});

test('date arithmetic and Monday-to-Sunday weeks', () => {
  assert.equal(addDays('2026-10-31', 2), '2026-11-02');
  assert.equal(weekdayOf('2026-10-19'), 1);
  assert.equal(weekdayOf('2026-10-25'), 7);
  assert.equal(mondayOf('2026-10-25'), '2026-10-19');
  assert.equal(mondayOf('2026-11-07'), '2026-11-02');
  assert.ok(isDateStr('2026-02-28'));
  assert.ok(!isDateStr('2026-02-30'));
});

test('date formats used in messages', () => {
  assert.equal(fmtDate('2026-10-19'), 'Oct 19');
  assert.equal(fmtDayDate('2026-10-19'), 'Mon Oct 19');
  assert.equal(fmtDateRange('2026-11-02', '2026-11-02'), 'Nov 2');
  assert.equal(fmtDateRange('2026-10-24', '2026-10-25'), 'Oct 24 to 25');
  assert.equal(fmtDateRange('2026-10-30', '2026-11-02'), 'Oct 30 to Nov 2');
  assert.equal(fmtWeekdays([1, 2, 3, 4, 5]), 'Mon to Fri');
  assert.equal(fmtWeekdays([6, 7]), 'Sat and Sun');
  assert.equal(fmtWeekdays([1, 2, 3, 4, 5, 6, 7]), 'Every day');
  assert.equal(fmtWeekdays([1, 3, 5]), 'Mon, Wed and Fri');
});
