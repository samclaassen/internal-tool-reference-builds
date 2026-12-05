// Section 6 / R3 uptime maths and the per-day bars.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeUptime, componentHistory, timeInStatuses, formatBasisPoints, uptimeWindow } from '../src/status.js';
import { zonedToUtc } from '../src/time.js';

const MIN = 60000;
const TZ = 'America/Chicago';
const WINDOW = 129600 * MIN; // 90 days

function uptimeWith(changes, { now = WINDOW, windowEnd = WINDOW } = {}) {
  return computeUptime({ timeline: changes, windowStart: 0, windowEnd, now });
}

test('worked example: 42 minutes of major outage shows 99.96%', () => {
  const u = uptimeWith([
    { status: 'major_outage', at: 1000 * MIN },
    { status: 'operational', at: 1042 * MIN },
  ]);
  assert.equal(u.majorMs, 42 * MIN);
  assert.equal(u.text, '99.96%'); // 99.967...% rounded down
});

test('worked example: 180 minutes of partial outage counts as 90 and shows 99.93%', () => {
  const u = uptimeWith([
    { status: 'partial_outage', at: 5000 * MIN },
    { status: 'operational', at: 5180 * MIN },
  ]);
  assert.equal(u.partialMs, 180 * MIN);
  assert.equal(u.text, '99.93%'); // 1 - 90/129600 = 99.930...%
});

test('no recorded downtime shows 100.00%', () => {
  assert.equal(uptimeWith([]).text, '100.00%');
  assert.equal(uptimeWith([{ status: 'operational', at: 0 }]).text, '100.00%');
});

test('degraded performance and maintenance count as up', () => {
  const u = uptimeWith([
    { status: 'degraded_performance', at: 10 * MIN },
    { status: 'under_maintenance', at: 500 * MIN },
    { status: 'operational', at: 900 * MIN },
  ]);
  assert.equal(u.text, '100.00%');
});

test('any downtime shows below 100.00% (rounded down, never up)', () => {
  const u = uptimeWith([
    { status: 'major_outage', at: 10 * MIN },
    { status: 'operational', at: 11 * MIN },
  ]);
  assert.equal(u.text, '99.99%');
  const tiny = uptimeWith([
    { status: 'partial_outage', at: 10 * MIN },
    { status: 'operational', at: 10 * MIN + 1000 },
  ]);
  assert.equal(tiny.text, '99.99%');
});

test('a status that started before the window only counts inside the window', () => {
  const u = computeUptime({
    timeline: [
      { status: 'major_outage', at: -100 * MIN },
      { status: 'operational', at: 20 * MIN },
    ],
    windowStart: 0,
    windowEnd: WINDOW,
    now: WINDOW,
  });
  assert.equal(u.majorMs, 20 * MIN);
});

test('an outage still going counts only up to now; today counts as a full day in the window', () => {
  const now = WINDOW - 600 * MIN;
  const u = computeUptime({ timeline: [{ status: 'major_outage', at: now - 30 * MIN }], windowStart: 0, windowEnd: WINDOW, now });
  assert.equal(u.majorMs, 30 * MIN);
  assert.equal(u.totalMs, WINDOW);
});

test('timeInStatuses splits a window between statuses', () => {
  const t = timeInStatuses(
    [
      { status: 'partial_outage', at: 10 },
      { status: 'major_outage', at: 20 },
      { status: 'operational', at: 25 },
    ],
    0,
    100,
  );
  assert.deepEqual(t, { operational: 85, partial_outage: 10, major_outage: 5 });
});

test('formatBasisPoints keeps two decimals', () => {
  assert.equal(formatBasisPoints(10000), '100.00');
  assert.equal(formatBasisPoints(9996), '99.96');
  assert.equal(formatBasisPoints(9905), '99.05');
});

test('the 90-day window runs from local midnight 89 days ago to the end of today', () => {
  const now = zonedToUtc(2026, 10, 15, 12, 0, TZ);
  const w = uptimeWindow(now, TZ);
  assert.equal(w.start, zonedToUtc(2026, 7, 18, 0, 0, TZ));
  assert.equal(w.end, zonedToUtc(2026, 10, 16, 0, 0, TZ));
  assert.equal((w.end - w.start) / MIN, 129600);
});

test('a component created inside the window is measured from its creation day', () => {
  const now = zonedToUtc(2026, 10, 15, 12, 0, TZ);
  const createdAt = zonedToUtc(2026, 10, 6, 15, 0, TZ); // 10 days including today
  const h = componentHistory({
    componentId: 'c',
    createdAt,
    timeline: [
      { status: 'operational', at: createdAt },
      { status: 'major_outage', at: zonedToUtc(2026, 10, 8, 9, 0, TZ) },
      { status: 'operational', at: zonedToUtc(2026, 10, 8, 10, 0, TZ) },
    ],
    now,
    tz: TZ,
  });
  assert.equal(h.uptime.totalMs, 10 * 1440 * MIN);
  // 1 - 60 / 14400 = 99.583...% -> 99.58%
  assert.equal(h.uptime.text, '99.58%');
  const before = h.bars.filter((b) => b.status === null);
  assert.equal(before.length, 80);
});

test('each bar shows the worst status reached that day and lists that day\'s incidents', () => {
  const now = zonedToUtc(2026, 10, 15, 12, 0, TZ);
  const createdAt = zonedToUtc(2026, 6, 1, 0, 0, TZ);
  const s = zonedToUtc(2026, 9, 18, 9, 0, TZ);
  const e = zonedToUtc(2026, 9, 18, 9, 42, TZ);
  const h = componentHistory({
    componentId: 'api',
    createdAt,
    timeline: [
      { status: 'operational', at: createdAt },
      { status: 'degraded_performance', at: zonedToUtc(2026, 9, 18, 8, 0, TZ) },
      { status: 'major_outage', at: s },
      { status: 'operational', at: e },
    ],
    incidents: [{ number: 'INC-0013', title: 'API errors', startedAt: s, resolvedAt: e, componentIds: new Set(['api']) }],
    now,
    tz: TZ,
  });
  assert.equal(h.bars.length, 90);
  const day = h.bars.find((b) => b.date === '2026-09-18');
  assert.equal(day.status, 'major_outage');
  assert.deepEqual(day.incidents.map((i) => i.number), ['INC-0013']);
  const next = h.bars.find((b) => b.date === '2026-09-19');
  assert.equal(next.status, 'operational');
  assert.equal(next.incidents.length, 0);
  assert.equal(h.bars[89].date, '2026-10-15');
  assert.equal(h.uptime.text, '99.96%');
});

test('the window is DST-aware (a 90-day window across the November change has 129,660 minutes)', () => {
  const now = zonedToUtc(2026, 11, 3, 12, 0, TZ);
  const w = uptimeWindow(now, TZ);
  assert.equal((w.end - w.start) / MIN, 129660);
});
