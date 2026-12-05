'use strict';
// Section 8 (Who has time): its worked examples as unit tests. First from the
// pure functions alone (seed constants, no database), then through the same
// server function the page and the API use.
const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../src/calc');
const seed = require('../src/seed');
const planner = require('../src/planner');
const whohastime = require('../src/whohastime');
const { freshApp } = require('./helpers');

const H = (h) => h * 60;
const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// ---- Pure inputs from the seed constants ----
const people = seed.PEOPLE.map((p) => {
  const row = { name: p.name, title: p.title, skills: p.skills, on_schedule: p.on_schedule, active: 1 };
  KEYS.forEach((k, i) => (row[`${k}_minutes`] = H(p.hours[i])));
  return row;
});
const holidays = new Map(seed.HOLIDAYS.map((h) => [h.date, h.name]));
const timeOff = (name) =>
  seed.TIME_OFF.filter((t) => t.person === name).map((t) => ({ start_date: t.start, end_date: t.end, part_day_minutes: t.part }));
const projectStatus = new Map(seed.PROJECTS.map((p) => [p.name, p.status]));
const bookings = seed.BOOKINGS.map(([person, project, , first, last, unit, hours, tentative]) => ({
  person, first_week: first, last_week: last, unit, minutes: H(hours), tentative: tentative ? 1 : 0, project_status: projectStatus.get(project),
}));

function weekTotalsFor(person, monday) {
  const info = calc.weekCapacity(person, monday, holidays, timeOff(person.name));
  const items = bookings
    .filter((b) => b.person === person.name && calc.countsOnSchedule(b.project_status) && calc.bookingCoversWeek(b, monday))
    .map((b) => ({ minutes: calc.bookingMinutesInWeek(b, monday, info.available_days), tentative: b.tentative }));
  return { week: monday, ...calc.weekTotals(info.capacity, items) };
}

function pureSearch(skill, weeks, countTentative) {
  const rows = people
    .filter((p) => p.active && p.on_schedule && (!skill || p.skills.includes(skill)))
    .map((p) => ({ name: p.name, ...calc.availability(weeks.map((w) => weekTotalsFor(p, w)), countTentative) }));
  return calc.sortByFree(rows);
}

const UI_WEEKS = ['2026-11-30', '2026-12-07', '2026-12-14'];
const hours = (m) => m / 60;

test('§8 pure: UI design, weeks of 30 Nov to 14 Dec, box ticked: Jo Park 24 h free (0, 0, 24), then Maya Chen Over by 12 h (-4, -4, -4)', () => {
  const rows = pureSearch('UI design', UI_WEEKS, true);
  assert.deepEqual(rows.map((r) => r.name), ['Jo Park', 'Maya Chen']);
  const [jo, maya] = rows;
  assert.deepEqual([jo.capacity, jo.confirmed, jo.tentative, jo.free].map(hours), [72, 48, 0, 24]);
  assert.deepEqual(jo.weeks.map((w) => hours(w.free)), [0, 0, 24]);
  assert.equal(calc.freeLabel(jo.free), '24 h free');
  assert.deepEqual([maya.capacity, maya.confirmed, maya.tentative, maya.free].map(hours), [120, 72, 60, -12]);
  assert.deepEqual(maya.weeks.map((w) => hours(w.free)), [-4, -4, -4]);
  assert.equal(calc.freeLabel(maya.free), 'Over by 12 h');
});

test('§8 pure: the same, box unticked: Maya Chen 48 h free, then Jo Park 24 h free', () => {
  const rows = pureSearch('UI design', UI_WEEKS, false);
  assert.deepEqual(rows.map((r) => [r.name, hours(r.free)]), [['Maya Chen', 48], ['Jo Park', 24]]);
  assert.equal(calc.freeLabel(rows[0].free), '48 h free');
  assert.deepEqual(rows[0].weeks.map((w) => hours(w.free)), [16, 16, 16]);
});

test('§8 pure: Frontend, week of 23 Nov: Tom Bennett 24 h free, Sam Okafor 8 h, Lee Park 0 h', () => {
  const rows = pureSearch('Frontend', ['2026-11-23'], true);
  assert.deepEqual(rows.map((r) => [r.name, hours(r.free)]), [['Tom Bennett', 24], ['Sam Okafor', 8], ['Lee Park', 0]]);
  assert.equal(calc.freeLabel(rows[2].free), '0 h free');
});

test('§8 pure: ties sort by name; hours are added up before the free total', () => {
  const rows = calc.sortByFree([{ name: 'Zed', free: 60 }, { name: 'amy', free: 60 }, { name: 'Bob', free: 120 }]);
  assert.deepEqual(rows.map((r) => r.name), ['Bob', 'amy', 'Zed']);
  const a = calc.availability([{ week: 'a', capacity: 100, confirmed: 30, tentative: 90 }, { week: 'b', capacity: 50, confirmed: 0, tentative: 0 }]);
  assert.equal(a.free, 30);
  assert.deepEqual(a.weeks.map((w) => w.free), [-20, 50]);
});

// ---- Through the server function (database, seed, clock at Wed 18 Nov 2026) ----

const app = freshApp();

function serverSearch(input) {
  return whohastime.search(app.ctx, input);
}

test('§8 server: UI design, 30 Nov to 14 Dec, ticked: rows, texts and weekly cells', () => {
  const r = serverSearch({ skill: 'UI design', first_week: '2026-11-30', last_week: '2026-12-14' });
  assert.equal(r.count_tentative, true, 'ticked by default');
  assert.equal(r.weeks_label, 'weeks of 30 Nov to 14 Dec');
  assert.deepEqual(
    r.rows.map((x) => [x.name, x.capacity_text, x.confirmed_text, x.tentative_text, x.free_text, x.weeks.map((w) => w.text).join(', ')]),
    [
      ['Jo Park', '72 h', '48 h', '0 h', '24 h free', '0, 0, 24'],
      ['Maya Chen', '120 h', '72 h', '60 h', 'Over by 12 h', '-4, -4, -4'],
    ]
  );
  assert.equal(r.rows[0].title, 'Designer');
  assert.equal(r.rows[0].skills_text, 'Illustration, UI design');
});

test('§8 server: unticked puts Maya Chen first with 48 h free, then Jo Park with 24 h free', () => {
  const r = serverSearch({ skill: 'UI design', first_week: '2026-11-30', last_week: '2026-12-14', count_tentative: '0' });
  assert.deepEqual(r.rows.map((x) => [x.name, x.free_text]), [['Maya Chen', '48 h free'], ['Jo Park', '24 h free']]);
});

test('§8 server: Frontend, week of 23 Nov: Tom Bennett, Sam Okafor, Lee Park', () => {
  const r = serverSearch({ skill: 'Frontend', first_week: '2026-11-23', last_week: '2026-11-23' });
  assert.deepEqual(r.rows.map((x) => [x.name, x.free_text]), [['Tom Bennett', '24 h free'], ['Sam Okafor', '8 h free'], ['Lee Park', '0 h free']]);
  assert.equal(r.weeks_label, 'week of 23 Nov');
});

test('§8 server: defaults are any skill, the current week to 3 weeks later, tentative counted', () => {
  const r = serverSearch({});
  assert.equal(r.first_week, '2026-11-16');
  assert.equal(r.last_week, '2026-12-07');
  assert.equal(r.weeks.length, 4);
  assert.equal(r.skill, null);
  assert.equal(r.rows.length, 8, 'active people on the schedule; not Dana Ruiz');
  assert.ok(!r.rows.some((x) => x.name === 'Dana Ruiz'));
});

test('§8 server: R2 and the 26-week limit', () => {
  const msg = (input) => {
    try {
      serverSearch(input);
      return 'no error';
    } catch (e) {
      return e.message;
    }
  };
  assert.equal(msg({ first_week: '2026-11-18', last_week: '2026-11-30' }), 'Weeks start on a Monday.');
  assert.equal(msg({ first_week: '2026-02-30' }), 'Enter a real date.');
  assert.equal(msg({ first_week: '2026-11-30', last_week: '2026-11-23' }), "The last week can't be before the first week.");
  // 16 Nov 2026 + 25 weeks = 10 May 2027: exactly 26 weeks, allowed; one more is refused.
  assert.equal(msg({ first_week: '2026-11-16', last_week: '2027-05-10' }), 'no error');
  assert.equal(msg({ first_week: '2026-11-16', last_week: '2027-05-17' }), 'Pick up to 26 weeks.');
});

test('§8 server: a skill nobody on the schedule has gives no rows and the empty message; the search writes nothing', () => {
  const before = app.db.prepare('SELECT (SELECT COUNT(*) FROM booking) + (SELECT COUNT(*) FROM notification) + (SELECT COUNT(*) FROM project) AS n').get().n;
  const r = serverSearch({ skill: 'Strategy' }); // Dana Ruiz only, not on the schedule
  assert.equal(r.rows.length, 0);
  assert.equal(r.empty_text, 'Nobody on the schedule has this skill.');
  const after = app.db.prepare('SELECT (SELECT COUNT(*) FROM booking) + (SELECT COUNT(*) FROM notification) + (SELECT COUNT(*) FROM project) AS n').get().n;
  assert.equal(after, before);
});

test('§8 server: inactive people leave the search', () => {
  const a = freshApp();
  a.db.prepare("UPDATE person SET active = 0 WHERE name = 'Tom Bennett'").run();
  const r = planner.whoHasTime(a.ctx, { skillId: a.db.prepare("SELECT id FROM skill WHERE name = 'Frontend'").get().id, firstWeek: '2026-11-23', lastWeek: '2026-11-23' });
  assert.deepEqual(r.rows.map((x) => x.name), ['Sam Okafor', 'Lee Park']);
});
