'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/time');
const { makeApp } = require('./helpers');

const NY = 'America/New_York';

test('zonedToUtc handles daylight saving time', () => {
  assert.equal(T.zonedToUtc(2026, 10, 15, 9, 0, NY).toISOString(), '2026-10-15T13:00:00.000Z'); // EDT
  assert.equal(T.zonedToUtc(2026, 11, 4, 9, 0, NY).toISOString(), '2026-11-04T14:00:00.000Z'); // EST
});

test('parseLocalDateTime and toLocalInput round-trip; bad dates are refused', () => {
  const d = T.parseLocalDateTime('2026-10-18T09:00', NY);
  assert.equal(d.toISOString(), '2026-10-18T13:00:00.000Z');
  assert.equal(T.toLocalInput(d, NY), '2026-10-18T09:00');
  assert.equal(T.parseLocalDateTime('2026-02-31T09:00', NY), null);
  assert.equal(T.parseLocalDateTime('tomorrow', NY), null);
});

test('nineAmOnDayOf uses the team-time calendar day', () => {
  // 02:00 UTC on Oct 16 is still Oct 15 in New York.
  assert.equal(T.nineAmOnDayOf(new Date('2026-10-16T02:00:00Z'), NY).toISOString(), '2026-10-15T13:00:00.000Z');
});

test('isValidTimeZone', () => {
  assert.equal(T.isValidTimeZone('America/New_York'), true);
  assert.equal(T.isValidTimeZone('Mars/Base'), false);
});

test('clock: reset puts it at 09:00 team time; forward and set move it; production ignores it', () => {
  const app = makeApp();
  const p = T.tzParts(app.clock.now(), NY);
  assert.equal(p.hour, 9);
  assert.ok(p.minute <= 1);
  const before = app.clock.now().getTime();
  app.clock.forward(3 * T.DAY_MS);
  assert.ok(Math.abs(app.clock.now().getTime() - before - 3 * T.DAY_MS) < 2000);
  app.clock.setTo(new Date('2027-01-04T13:00:00Z'));
  assert.ok(Math.abs(app.clock.now().getTime() - Date.parse('2027-01-04T13:00:00Z')) < 2000);
  assert.throws(() => app.clock.forward(-1));

  const prod = makeApp({ env: 'production' });
  assert.ok(Math.abs(prod.clock.now().getTime() - Date.now()) < 2000);
  assert.throws(() => prod.clock.setTo(new Date()));
});
