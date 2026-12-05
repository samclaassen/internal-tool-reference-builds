'use strict';
// Section 6 as pure functions: every row of the section 6 worked examples and
// the utilization examples, computed from the section 14 seed rows without a
// database. Plus the day rules, calendar stepping and the section 7 budget table.
const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../src/calc');
const seed = require('../src/seed');

const H = (h) => h * 60;
const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// ---- Pure inputs built from the seed constants (no database) ----
const people = new Map(
  seed.PEOPLE.map((p) => {
    const row = { name: p.name, on_schedule: p.on_schedule, active: 1 };
    KEYS.forEach((k, i) => (row[`${k}_minutes`] = H(p.hours[i])));
    return [p.name, row];
  })
);
const holidays = new Map(seed.HOLIDAYS.map((h) => [h.date, h.name]));
const timeOff = (name) =>
  seed.TIME_OFF.filter((t) => t.person === name).map((t) => ({ start_date: t.start, end_date: t.end, part_day_minutes: t.part }));
const projectStatus = new Map(seed.PROJECTS.map((p) => [p.name, p.status]));
const bookings = seed.BOOKINGS.map(([person, project, phase, first, last, unit, hours, tentative]) => ({
  person, project, phase, first_week: first, last_week: last, unit, minutes: H(hours), tentative: tentative ? 1 : 0,
  project_status: projectStatus.get(project),
}));

/** A person's week from the pure functions only. */
function week(name, monday) {
  const info = calc.weekCapacity(people.get(name), monday, holidays, timeOff(name));
  const items = bookings
    .filter((b) => b.person === name && calc.countsOnSchedule(b.project_status) && calc.bookingCoversWeek(b, monday))
    .map((b) => ({ ...b, minutes: calc.bookingMinutesInWeek(b, monday, info.available_days) }));
  return { info, items, totals: calc.weekTotals(info.capacity, items) };
}

function expectWeek(name, monday, { capacity, booked, status, confirmed }) {
  const { totals } = week(name, monday);
  assert.equal(totals.capacity, H(capacity), 'capacity');
  assert.equal(totals.booked, H(booked), 'booked');
  if (confirmed !== undefined) assert.equal(totals.confirmed, H(confirmed), 'confirmed');
  assert.equal(totals.status, status, 'status');
  assert.equal(`${totals.booked / 60}/${totals.capacity / 60}`, `${booked}/${capacity}`);
  return week(name, monday);
}

// ---- Section 6 worked examples, one test per row ----

test('§6 row 1: Lee, week of 16 Nov: 36 capacity (part day off Fri), 8 h a day x 5 days = 40, Over', () => {
  const w = expectWeek('Lee Park', '2026-11-16', { capacity: 36, booked: 40, status: 'over' });
  assert.equal(w.info.available_days, 5, 'a part day off does not take a day out');
  assert.equal(w.items.length, 1);
  assert.equal(w.items[0].project, 'Brightline website');
  assert.equal(w.items[0].minutes, H(40));
  assert.equal(w.info.days[4].label, '4 h (time off 4 h)');
  assert.equal(w.info.days[4].minutes, H(4));
});

test('§6 row 2: Lee, week of 23 Nov: 40 - 16 (Thanksgiving Thu and Fri) = 24, 8 h a day x 3 = 24, exactly full', () => {
  const w = expectWeek('Lee Park', '2026-11-23', { capacity: 24, booked: 24, status: null });
  assert.equal(w.info.available_days, 3);
});

test('§6 row 3: Ben, week of 23 Nov: 32 - 8 = 24, per-week 24 + 8 = 32, Over', () => {
  const w = expectWeek('Ben Cho', '2026-11-23', { capacity: 24, booked: 32, status: 'over' });
  assert.deepEqual(w.items.map((i) => [i.project, i.minutes / 60]).sort(), [['Brightline website', 24], ['Studio website', 8]]);
});

test('§6 row 4: Jo, week of 23 Nov: 24 (holidays fall on days she does not work), 16 h a week, no status', () => {
  const w = expectWeek('Jo Park', '2026-11-23', { capacity: 24, booked: 16, status: null });
  assert.equal(w.info.days[3].label, 'Thanksgiving', 'holiday rule comes first');
});

test('§6 row 5: Maya, week of 23 Nov: 0 (time off Mon to Wed, holidays Thu and Fri), 4 h a day x 0 days = 0, Off', () => {
  const w = expectWeek('Maya Chen', '2026-11-23', { capacity: 0, booked: 0, status: 'off' });
  assert.equal(w.info.available_days, 0);
  const design = w.items.find((i) => i.project === 'Brightline website');
  assert.equal(design.minutes, 0, 'per-day booking with no available days adds nothing');
});

test('§6 row 6: Priya, week of 23 Nov: 30 - 6 - 12 = 12 (holidays counted once), 2 h a day x 2 = 4', () => {
  const w = expectWeek('Priya Nair', '2026-11-23', { capacity: 12, booked: 4, status: null });
  assert.deepEqual(
    w.info.days.map((d) => d.label),
    ['6 h', '6 h', 'Time off', 'Thanksgiving', 'Day after Thanksgiving', 'Not a working day', 'Not a working day']
  );
});

test('§6 row 7: Maya, week of 30 Nov: 40, 24 confirmed + 20 tentative = 44, Tentative over', () => {
  const w = expectWeek('Maya Chen', '2026-11-30', { capacity: 40, booked: 44, confirmed: 24, status: 'tentative_over' });
  assert.equal(w.totals.tentative, H(20));
  assert.equal(w.totals.free, H(-4));
});

test('§6 row 8: Sam, week of 7 Dec: 40 - 24 (time off Mon to Wed) = 16, 16 h a week, no status', () => {
  expectWeek('Sam Okafor', '2026-12-07', { capacity: 16, booked: 16, status: null });
});

test('§6 row 9: Jo, week of 21 Dec: 0 (time off Mon to Wed, Christmas on a Friday she does not work), Off', () => {
  const w = expectWeek('Jo Park', '2026-12-21', { capacity: 0, booked: 0, status: 'off' });
  assert.equal(w.items.length, 0);
  assert.equal(w.info.days[4].label, 'Christmas Day');
});

// ---- Utilization examples ----

test('§6 utilization: week of 16 Nov, 8 people: 282 h capacity, 138 h confirmed, 49% (48.94%)', () => {
  let capacity = 0;
  let confirmed = 0;
  for (const [name, p] of people) {
    if (!p.on_schedule) continue;
    const { totals } = week(name, '2026-11-16');
    capacity += totals.capacity;
    confirmed += totals.confirmed;
  }
  assert.equal(capacity, H(282));
  assert.equal(confirmed, H(138));
  assert.equal(calc.utilizationPct(confirmed, capacity), 49);
});

test('§6 utilization: Maya over the 8 weeks from 16 Nov: 264 h, 136 confirmed, 60 tentative: 52%, 74% with tentative', () => {
  const sum = { capacity: 0, confirmed: 0, tentative: 0, booked: 0 };
  for (let i = 0; i < 8; i++) {
    const monday = new Date(Date.UTC(2026, 10, 16 + 7 * i)).toISOString().slice(0, 10);
    const { totals } = week('Maya Chen', monday);
    for (const k of Object.keys(sum)) sum[k] += totals[k];
  }
  assert.equal(sum.capacity, H(264));
  assert.equal(sum.confirmed, H(136));
  assert.equal(sum.tentative, H(60));
  assert.equal(calc.utilizationPct(sum.confirmed, sum.capacity), 52);
  assert.equal(calc.utilizationPct(sum.booked, sum.capacity), 74);
});

test("§6 utilization: Lee's week of 16 Nov is 40 / 36 = 111%; capacity 0 shows a dash", () => {
  const { totals } = week('Lee Park', '2026-11-16');
  assert.equal(calc.utilizationPct(totals.confirmed, totals.capacity), 111);
  assert.equal(calc.utilizationPct(0, 0), null);
  assert.equal(calc.formatPct(null), '–');
  assert.equal(calc.formatPct(111), '111%');
});

test('utilization rounds half up', () => {
  assert.equal(calc.utilizationPct(1, 8), 13); // 12.5
  assert.equal(calc.utilizationPct(3, 8), 38); // 37.5
  assert.equal(calc.utilizationPct(1, 3), 33);
  assert.equal(calc.utilizationPct(2, 3), 67);
  assert.equal(calc.utilizationPct(0, 40), 0);
});

// ---- Day rules and week stepping ----

test('day rules: the first matching rule decides; part day >= working hours counts as a full day off', () => {
  const p = { mon_minutes: 480, tue_minutes: 480, wed_minutes: 480, thu_minutes: 480, fri_minutes: 480, sat_minutes: 0, sun_minutes: 0 };
  const hol = new Map([['2026-11-26', 'Thanksgiving']]);
  // Holiday wins over time off and over a working day.
  assert.deepEqual(calc.dayCapacity(p, '2026-11-26', hol, [{ start_date: '2026-11-26', end_date: '2026-11-26', part_day_minutes: null }]).label, 'Thanksgiving');
  // Not a working day wins over time off.
  assert.equal(calc.dayCapacity(p, '2026-11-28', hol, [{ start_date: '2026-11-28', end_date: '2026-11-28', part_day_minutes: null }]).label, 'Not a working day');
  // Part day equal to or more than the day's hours: full day off.
  for (const part of [480, 600]) {
    const d = calc.dayCapacity(p, '2026-11-20', hol, [{ start_date: '2026-11-20', end_date: '2026-11-20', part_day_minutes: part }]);
    assert.deepEqual([d.minutes, d.available, d.label], [0, false, 'Time off']);
  }
  const part = calc.dayCapacity(p, '2026-11-20', hol, [{ start_date: '2026-11-20', end_date: '2026-11-20', part_day_minutes: 150 }]);
  assert.deepEqual([part.minutes, part.available, part.label], [330, true, '5.5 h (time off 2.5 h)']);
  const plain = calc.dayCapacity({ ...p, fri_minutes: 450 }, '2026-11-20', hol, []);
  assert.deepEqual([plain.minutes, plain.label], [450, '7.5 h']);
});

test('weeks step one calendar day at a time across daylight-saving changes', () => {
  assert.deepEqual(calc.weekDates('2026-10-26'), ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
  assert.deepEqual(calc.weekDates('2027-03-08'), ['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14']);
  // Week of 28 Dec 2026 includes Fri 1 Jan 2027.
  const lee = people.get('Lee Park');
  const w = calc.weekCapacity(lee, '2026-12-28', holidays, []);
  assert.equal(w.days[4].date, '2027-01-01');
  assert.equal(w.days[4].label, "New Year's Day");
  assert.equal(w.capacity, H(32));
});

test('a booking counts only from first_week to last_week; per_week ignores holidays, per_day follows available days', () => {
  const perWeek = { first_week: '2026-11-16', last_week: '2026-11-23', unit: 'per_week', minutes: H(24) };
  const perDay = { first_week: '2026-11-16', last_week: '2026-11-23', unit: 'per_day', minutes: H(8) };
  assert.equal(calc.bookingMinutesInWeek(perWeek, '2026-11-09', 5), 0);
  assert.equal(calc.bookingMinutesInWeek(perWeek, '2026-11-23', 0), H(24));
  assert.equal(calc.bookingMinutesInWeek(perDay, '2026-11-23', 3), H(24));
  assert.equal(calc.bookingMinutesInWeek(perDay, '2026-11-30', 5), 0);
  assert.equal(calc.countsOnSchedule('lost'), false);
  assert.equal(calc.countsOnSchedule('closed'), true);
});

test('week status: Off, Over, Tentative over, none; equal to capacity is not over', () => {
  assert.equal(calc.weekStatus(0, 0, 0), 'off');
  assert.equal(calc.weekStatus(0, 0, 60), 'tentative_over');
  assert.equal(calc.weekStatus(0, 60, 60), 'over');
  assert.equal(calc.weekStatus(2400, 2400, 2400), null);
  assert.equal(calc.weekStatus(2400, 2400, 2460), 'tentative_over');
  assert.equal(calc.weekStatus(2400, 2460, 2460), 'over');
  assert.equal(calc.statusWithAmount(calc.weekTotals(H(16), [{ minutes: H(36), tentative: false }])), 'Over by 20 h');
  assert.equal(calc.statusWithAmount(calc.weekTotals(H(40), [{ minutes: H(24) }, { minutes: H(20), tentative: true }])), 'Tentative over by 4 h');
  assert.equal(calc.statusWithAmount(calc.weekTotals(0, [])), 'Off');
});

// ---- Section 7 budget arithmetic (used by the booking preview's phase line) ----

const BUDGET_ROWS = [
  ['Brightline website · Design', 100, 124, 0, 'Over by 24 h', 124, 'over_budget'],
  ['Brightline website · Build', 430, 428, 12, 'Over by 10 h', 102, 'tentative_over_budget'],
  ['Orchard app redesign · Discovery', 40, 40, 0, '0 h left', 100, null],
  ['Orchard app redesign · Design', 160, 144, 0, '16 h left', 90, null],
  ['Lumen rebrand · Identity', 90, 0, 90, '0 h left', 100, null],
  ['Studio website · Refresh', null, 46, 0, 'No budget', null, null],
  ['Pinecrest campaign · Concepts', 40, 0, 20, '20 h left', 50, null],
];

for (const [label, budget, confirmed, tentative, left, used, flag] of BUDGET_ROWS) {
  test(`§7 budget: ${label}`, () => {
    const r = calc.phaseBudget(budget == null ? null : H(budget), H(confirmed), H(tentative));
    assert.equal(r.left_label, left);
    assert.equal(r.used, used);
    assert.equal(r.flag, flag);
    assert.equal(r.booked, H(confirmed + tentative));
  });
}
