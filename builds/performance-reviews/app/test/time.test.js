'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const t = require('../lib/time');

test('zonedToUtc converts Chicago wall clock (CDT) to UTC', () => {
  assert.equal(t.zonedToUtc(2026, 10, 15, 10, 0).toISOString(), '2026-10-15T15:00:00.000Z');
});

test('zonedToUtc handles standard time (CST) after the November switch', () => {
  assert.equal(t.zonedToUtc(2026, 11, 12, 9, 0).toISOString(), '2026-11-12T15:00:00.000Z');
});

test('localDate uses the company time zone, not UTC', () => {
  // 03:00 UTC on Oct 16 is still Oct 15 in Chicago.
  assert.equal(t.localDate(new Date('2026-10-16T03:00:00Z')), '2026-10-15');
});

test('due dates end at 23:59 in the company time zone', () => {
  const end = t.endOfDueDate('2026-10-22');
  assert.equal(end.toISOString(), '2026-10-23T04:59:59.999Z');
  assert.equal(t.isPast('2026-10-22', new Date('2026-10-23T04:59:00Z')), false);
  assert.equal(t.isPast('2026-10-22', new Date('2026-10-23T05:00:00Z')), true);
});

test('parseLocalDateTime reads company-time-zone date-times and rejects junk', () => {
  assert.equal(t.parseLocalDateTime('2026-10-19T09:00').toISOString(), '2026-10-19T14:00:00.000Z');
  assert.equal(t.parseLocalDateTime('2026-10-23').toISOString(), '2026-10-23T05:00:00.000Z');
  assert.equal(t.parseLocalDateTime('2026-10-19T14:00:00Z').toISOString(), '2026-10-19T14:00:00.000Z');
  assert.equal(t.parseLocalDateTime('2026-02-30'), null);
  assert.equal(t.parseLocalDateTime('next tuesday'), null);
});

test('date arithmetic and formatting match the spec examples', () => {
  assert.equal(t.addDays('2026-10-15', 7), '2026-10-22');
  assert.equal(t.addDays('2026-10-15', -15), '2026-09-30');
  assert.equal(t.daysBetween('2026-10-15', '2026-11-12'), 28);
  assert.equal(t.fmtDate('2026-10-22'), 'Thu Oct 22');
  assert.equal(t.fmtShort('2026-10-22'), 'Oct 22');
  assert.equal(t.fmtDateLong('2026-11-12'), 'Thu Nov 12, 2026');
});
