'use strict';
// Every cell of the section 14 "Resulting Schedule", one test per cell, from
// the seed data through the same functions the Schedule page uses.
const test = require('node:test');
const assert = require('node:assert/strict');
const { freshApp, personByName } = require('./helpers');
const planner = require('../src/planner');

const WEEKS = ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04'];
const HEADERS = ['16 Nov', '23 Nov', '30 Nov', '7 Dec', '14 Dec', '21 Dec', '28 Dec', '4 Jan 2027'];

// Section 14, verbatim.
const EXPECTED = {
  'Ana Lima': ['0/40', '0/24', '4/40', '4/40', '4/40', '0/32', '0/32', '0/40', '0%, 4% with tentative'],
  'Ben Cho': ['32/32', '32/24 Over', '32/32', '32/32', '24/32', '0/32', '0/32', '0/32', '61%'],
  'Jo Park': ['16/24', '16/24', '24/24', '24/24', '0/24', '0/0 Off', '0/24', '0/24', '48%'],
  'Lee Park': ['40/36 Over', '24/24', '40/40', '40/40', '40/40', '0/32', '0/32', '0/40', '65%'],
  'Maya Chen': ['40/40', '0/0 Off', '44/40 Tentative over', '44/40 Tentative over', '44/40 Tentative over', '24/32', '0/32', '0/40', '52%, 74% with tentative'],
  'Priya Nair': ['10/30', '4/12', '10/30', '10/30', '10/30', '0/24', '0/24', '0/30', '7%, 21% with tentative'],
  'Sam Okafor': ['0/40', '16/24', '16/40', '16/16', '16/40', '0/32', '0/32', '0/40', '24%'],
  'Tom Bennett': ['0/40', '0/24', '0/40', '0/40', '0/40', '0/32', '0/32', '0/40', '0%'],
  Team: ['138/282, 49%', '92/156, 59%', '170/286, 48%', '170/262, 52%', '138/286, 36%', '24/216, 11%', '0/240, 0%', '0/286, 0%', '31%, 36% with tentative'],
};

const app = freshApp();
const grid = planner.schedule(app.ctx, {});

test('Schedule: 8 weeks from the current week (16 Nov to 4 Jan 2027), 8 rows sorted by name, no Dana Ruiz', () => {
  assert.deepEqual(grid.weeks.map((w) => w.week), WEEKS);
  assert.deepEqual(grid.weeks.map((w) => w.label), HEADERS);
  assert.deepEqual(grid.weeks.map((w) => w.current), [true, false, false, false, false, false, false, false]);
  assert.deepEqual(grid.rows.map((r) => r.person.name), Object.keys(EXPECTED).filter((n) => n !== 'Team'));
});

function cellString(c) {
  return c.status_label ? `${c.text} ${c.status_label}` : c.text;
}

for (const [name, cells] of Object.entries(EXPECTED)) {
  if (name === 'Team') continue;
  WEEKS.forEach((week, i) => {
    test(`Schedule cell: ${name}, ${HEADERS[i]} = ${cells[i]}`, () => {
      const row = grid.rows.find((r) => r.person.name === name);
      assert.equal(cellString(row.cells[i]), cells[i]);
    });
  });
  test(`Schedule cell: ${name}, 8 weeks = ${cells[8]}`, () => {
    const row = grid.rows.find((r) => r.person.name === name);
    const e = row.eight_weeks;
    assert.equal([e.text, e.tentative_text].filter(Boolean).join(', '), cells[8]);
  });
}

WEEKS.forEach((week, i) => {
  test(`Schedule cell: Team, ${HEADERS[i]} = ${EXPECTED.Team[i]}`, () => {
    const c = grid.team.cells[i];
    assert.equal(`${c.text}, ${c.utilization_text}`, EXPECTED.Team[i]);
  });
});
test(`Schedule cell: Team, 8 weeks = ${EXPECTED.Team[8]}`, () => {
  const e = grid.team.eight_weeks;
  assert.equal(`${e.text}, ${e.tentative_text}`, EXPECTED.Team[8]);
});

test('Schedule subtitle: title and weekly hours ("Designer · 24 h a week")', () => {
  assert.equal(grid.rows.find((r) => r.person.name === 'Jo Park').subtitle, 'Designer · 24 h a week');
});

test('Skill filter Frontend: Lee Park, Sam Okafor, Tom Bennett; Team 23 Nov reads 40/72, 56%', () => {
  const frontend = app.ctx.db.prepare("SELECT id FROM skill WHERE name = 'Frontend'").get().id;
  const g = planner.schedule(app.ctx, { skillId: frontend });
  assert.deepEqual(g.rows.map((r) => r.person.name), ['Lee Park', 'Sam Okafor', 'Tom Bennett']);
  assert.equal(`${g.team.cells[1].text}, ${g.team.cells[1].utilization_text}`, '40/72, 56%');
});

test('Week detail: Priya Nair, week of 23 Nov (screen 2)', () => {
  const d = planner.weekDetail(app.ctx, personByName(app.ctx, 'Priya Nair').id, '2026-11-23');
  assert.equal(d.heading, 'Priya Nair, week of 23 Nov');
  assert.deepEqual(d.days.map((x) => x.text), [
    'Mon 23 Nov: 6 h',
    'Tue 24 Nov: 6 h',
    'Wed 25 Nov: Time off',
    'Thu 26 Nov: Thanksgiving',
    'Fri 27 Nov: Day after Thanksgiving',
    'Sat 28 Nov: Not a working day',
    'Sun 29 Nov: Not a working day',
  ]);
  assert.equal(d.capacity_text, 'Capacity: 12 h');
  assert.deepEqual(d.bookings.map((b) => b.text), ['Studio website (Refresh): 4 h · 2 h a day · Confirmed']);
  assert.equal(d.booked_text, 'Booked: 4 h of 12 h');
  assert.equal(d.status, null);
});

test('Week detail: Lee Park, week of 16 Nov shows the part day; Maya 23 Nov lists her per-day booking with 0 h', () => {
  const lee = planner.weekDetail(app.ctx, personByName(app.ctx, 'Lee Park').id, '2026-11-16');
  assert.equal(lee.days[4].text, 'Fri 20 Nov: 4 h (time off 4 h)');
  assert.equal(lee.status_text, 'Over by 4 h');
  const maya = planner.weekDetail(app.ctx, personByName(app.ctx, 'Maya Chen').id, '2026-11-23');
  assert.deepEqual(maya.bookings.map((b) => b.text), ['Brightline website (Design): 0 h · 4 h a day · Confirmed']);
  assert.equal(maya.status_text, 'Off');
});

test('Week detail leaves out lost projects (Priya, week of 30 Nov: no Pinecrest)', () => {
  const d = planner.weekDetail(app.ctx, personByName(app.ctx, 'Priya Nair').id, '2026-11-30');
  assert.deepEqual(d.bookings.map((b) => b.text), ['Lumen rebrand (Identity): 10 h · 10 h a week · Tentative']);
  assert.equal(d.booked_text, 'Booked: 10 h of 30 h');
});

test('§7 phase totals from the seed (budget arithmetic over all weeks, lost and inactive included)', () => {
  const world = planner.loadWorld(app.ctx);
  const phases = app.ctx.db
    .prepare('SELECT ph.*, pr.name AS project_name FROM phase ph JOIN project pr ON pr.id = ph.project_id')
    .all();
  const got = Object.fromEntries(
    phases.map((ph) => {
      const t = planner.phaseTotals(world, ph);
      return [`${ph.project_name} · ${ph.name}`, [t.confirmed / 60, t.tentative / 60, t.left_label, t.used, t.flag]];
    })
  );
  assert.deepEqual(got, {
    'Brightline website · Design': [124, 0, 'Over by 24 h', 124, 'over_budget'],
    'Brightline website · Build': [428, 12, 'Over by 10 h', 102, 'tentative_over_budget'],
    'Orchard app redesign · Discovery': [40, 0, '0 h left', 100, null],
    'Orchard app redesign · Design': [144, 0, '16 h left', 90, null],
    'Lumen rebrand · Identity': [0, 90, '0 h left', 100, null],
    'Studio website · Refresh': [46, 0, 'No budget', null, null],
    'Pinecrest campaign · Concepts': [0, 20, '20 h left', 50, null],
  });
});
