'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine');
const T = require('../src/time');

const kr = (metric, direction, start, target, current) => ({ metric, direction, start_x100: start, target_x100: target, current_x100: current, unit: '' });
const pct = (k) => E.toPercent(E.krProgress(k).value);

// Section 6 worked examples: today is day 15 of a 92-day cycle.
const cycle = { starts_on: '2026-10-01', ends_on: '2026-12-31' };
const elapsed = E.cycleElapsed(cycle, '2026-10-15').fraction;

test('cycle elapsed: day 15 of 92', () => {
  const e = E.cycleElapsed(cycle, '2026-10-15');
  assert.equal(e.day, 15);
  assert.equal(e.total, 92);
});

test('elapsed is 0% before the cycle starts and 100% after it ends', () => {
  const before = E.cycleElapsed(cycle, '2026-09-20');
  assert.equal(before.day, 0);
  assert.equal(E.cmp(before.fraction, E.ZERO), 0);
  const after = E.cycleElapsed(cycle, '2027-01-10');
  assert.equal(after.day, 92);
  assert.equal(E.cmp(after.fraction, E.ONE), 0);
  assert.equal(E.cycleElapsed(cycle, '2026-10-01').day, 1);
  assert.equal(E.cycleElapsed(cycle, '2026-12-31').day, 92);
});

test('trial-to-paid conversion 8% -> 12% at 9% is 25%, On pace', () => {
  const k = kr('percent', 'increase', 800, 1200, 900);
  assert.equal(pct(k), 25);
  assert.equal(E.krPace(k, elapsed), 'on_pace');
});

test('self-serve MRR $40,000 -> $55,000 at $40,500 is 3%, Behind', () => {
  const k = kr('currency', 'increase', 4000000, 5500000, 4050000);
  assert.equal(pct(k), 3);
  assert.equal(E.krPace(k, elapsed), 'behind');
});

test('monthly logo churn (lower is better) 3.0% -> 2.0% at 2.8% is 20%, On pace', () => {
  const k = kr('percent', 'decrease', 300, 200, 280);
  assert.equal(pct(k), 20);
  assert.equal(E.krPace(k, elapsed), 'on_pace');
});

test('median first response 6h -> 2h at 4.5h is 37.5%, shown 38%, Ahead', () => {
  const k = kr('number', 'decrease', 600, 200, 450);
  assert.deepEqual(E.krProgress(k).value, E.frac(3, 8));
  assert.equal(pct(k), 38);
  assert.equal(E.krPace(k, elapsed), 'ahead');
});

test('NPS 32 -> 40 at 36 is 50%, Ahead', () => {
  const k = kr('number', 'increase', 3200, 4000, 3600);
  assert.equal(pct(k), 50);
  assert.equal(E.krPace(k, elapsed), 'ahead');
});

test('milestone: 0% and no pace until done, then 100% and Done', () => {
  const notDone = kr('milestone', 'increase', 0, 100, 0);
  assert.equal(pct(notDone), 0);
  assert.equal(E.krPace(notDone, elapsed), null);
  assert.equal(E.paceLabel(null), 'No pace');
  const done = kr('milestone', 'increase', 0, 100, 100);
  assert.equal(pct(done), 100);
  assert.equal(E.krPace(done, elapsed), 'done');
});

test('100% progress shows Done instead of a pace', () => {
  assert.equal(E.krPace(kr('number', 'increase', 0, 2000, 2000), elapsed), 'done');
});

test('beyond the target counts as 100% and Exceeded; worse than start counts as 0%', () => {
  const over = E.krProgress(kr('number', 'increase', 0, 1000, 1500));
  assert.equal(over.exceeded, true);
  assert.equal(E.toPercent(over.value), 100);
  const overDecrease = E.krProgress(kr('number', 'decrease', 600, 200, 100));
  assert.equal(overDecrease.exceeded, true);
  assert.equal(E.toPercent(overDecrease.value), 100);
  const worse = E.krProgress(kr('percent', 'decrease', 300, 200, 350));
  assert.equal(worse.exceeded, false);
  assert.equal(E.toPercent(worse.value), 0);
  assert.equal(E.krPace(kr('percent', 'decrease', 300, 200, 350), elapsed), 'behind');
});

test('objective progress is the plain average of exact key result progress', () => {
  const grow = [kr('percent', 'increase', 800, 1200, 900), kr('currency', 'increase', 4000000, 5500000, 4050000)];
  assert.deepEqual(E.objectiveProgress(grow), E.frac(17, 120)); // 14.1666...%
  assert.equal(E.toPercent(E.objectiveProgress(grow)), 14);
  const keep = [kr('percent', 'decrease', 300, 200, 280), kr('number', 'increase', 3200, 4000, 3600)];
  assert.equal(E.toPercent(E.objectiveProgress(keep)), 35);
  const partners = [kr('number', 'increase', 0, 1000, 300), kr('milestone', 'increase', 0, 100, 0)];
  assert.equal(E.toPercent(E.objectiveProgress(partners)), 15);
  const trial = [kr('number', 'decrease', 2000, 500, 1400), kr('milestone', 'increase', 0, 100, 100)];
  assert.equal(E.toPercent(E.objectiveProgress(trial)), 70);
  const faster = [kr('number', 'decrease', 600, 200, 450), kr('number', 'increase', 0, 2000, 2000)];
  assert.equal(E.toPercent(E.objectiveProgress(faster)), 69); // 68.75% rounds half up
});

test('rounding is half up from the exact value', () => {
  assert.equal(E.toPercent(E.frac(375, 1000)), 38);
  assert.equal(E.toPercent(E.frac(6875, 10000)), 69);
  assert.equal(E.toPercent(E.frac(1, 200)), 1); // 0.5%
  assert.equal(E.toPercent(E.frac(1, 201)), 0); // 0.497%
  assert.equal(E.toPercent(E.frac(1, 30)), 3);
  assert.equal(E.toPercent(E.frac(2, 3)), 67);
  assert.equal(E.toPercent(E.frac(999, 1000)), 100);
});

test('pace thresholds are exactly elapsed +/- 10 points', () => {
  const half = E.frac(1, 2);
  const at = (n, d) => ({ metric: 'number', start_x100: 0, target_x100: d, current_x100: n });
  assert.equal(E.krPace(at(60, 100), half), 'ahead'); // exactly +10 is Ahead
  assert.equal(E.krPace(at(599, 1000), half), 'on_pace');
  assert.equal(E.krPace(at(40, 100), half), 'on_pace'); // exactly -10 is On pace
  assert.equal(E.krPace(at(399, 1000), half), 'behind');
});

test('final score shows one decimal from basis points', () => {
  assert.equal(E.formatScore(6875), '0.7');
  assert.equal(E.formatScore(8000), '0.8');
  assert.equal(E.formatScore(0), '0.0');
  assert.equal(E.formatScore(10000), '1.0');
  assert.equal(E.formatScore(6499), '0.6');
  assert.equal(E.formatScore(6500), '0.7');
  assert.equal(E.toBp(E.frac(1, 30)), 333);
  assert.equal(E.toPercent(E.averageBp([10000, 6000])), 80);
});

test('values are parsed into integer hundredths without floats', () => {
  assert.deepEqual(E.parseValue('8.5', 'percent'), { ok: true, value: 850 });
  assert.deepEqual(E.parseValue('8.5%', 'percent'), { ok: true, value: 850 });
  assert.deepEqual(E.parseValue('$40,000', 'currency'), { ok: true, value: 4000000 });
  assert.deepEqual(E.parseValue('4.5', 'number'), { ok: true, value: 450 });
  assert.deepEqual(E.parseValue('0.07', 'number'), { ok: true, value: 7 });
  assert.deepEqual(E.parseValue('.5', 'number'), { ok: true, value: 50 });
  assert.deepEqual(E.parseValue('-3', 'number'), { ok: true, value: -300 });
  assert.deepEqual(E.parseValue('1.10', 'number'), { ok: true, value: 110 });
  assert.equal(E.parseValue('1.234', 'number').ok, false);
  assert.match(E.parseValue('1.234', 'number').error, /2 decimal/);
  assert.equal(E.parseValue('abc', 'number').ok, false);
  assert.equal(E.parseValue('', 'number').ok, false);
  for (const v of ['0.29', '0.57', '1.15', '2.01', '19.99']) {
    const r = E.parseValue(v, 'number');
    assert.equal(r.value, Number(v.replace('.', '')), v);
  }
});

test('values are formatted for display', () => {
  assert.equal(E.formatValue(850, 'percent'), '8.5%');
  assert.equal(E.formatValue(4000000, 'currency'), '$40,000');
  assert.equal(E.formatValue(4050050, 'currency'), '$40,500.50');
  assert.equal(E.formatValue(450, 'number', 'hours'), '4.5 hours');
  assert.equal(E.formatValue(3600, 'number', ''), '36');
  assert.equal(E.formatValue(0, 'milestone'), 'Not done');
  assert.equal(E.formatValue(100, 'milestone'), 'Done');
  assert.equal(E.inputValue(4000000, 'currency'), '40000');
  assert.equal(E.inputValue(280, 'percent'), '2.8');
});

test('time helpers: time zones, date arithmetic and wall-clock conversion', () => {
  assert.equal(T.addDays('2026-10-15', -14), '2026-10-01');
  assert.equal(T.addDays('2026-10-01', 91), '2026-12-31');
  assert.equal(T.daysBetween('2026-10-01', '2026-12-31'), 91);
  assert.equal(T.weekdayOf('2026-10-15'), 'Thursday');
  assert.equal(T.zonedToUtc('2026-10-15', '09:00', 'America/New_York').toISOString(), '2026-10-15T13:00:00.000Z');
  assert.equal(T.zonedToUtc('2026-12-15', '09:00', 'America/New_York').toISOString(), '2026-12-15T14:00:00.000Z');
  assert.equal(T.dateInTz(new Date('2026-10-16T03:30:00Z'), 'America/New_York'), '2026-10-15');
  assert.equal(T.isValidTimeZone('America/New_York'), true);
  assert.equal(T.isValidTimeZone('Mars/Base'), false);
  assert.equal(T.isValidDateStr('2026-02-30'), false);
});
