'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { freshApp, personByName } = require('./helpers');
const { clockState, advanceClock } = require('../src/context');
const { loadSeed } = require('../src/seed');

const seededRows = (ctx, table) => ctx.db.prepare(`SELECT * FROM ${table}`).all();

test('seed people match section 14 exactly', () => {
  const { ctx } = freshApp();
  const people = seededRows(ctx, 'person');
  assert.equal(people.length, 9);
  const expected = {
    'Dana Ruiz': ['Studio director', 'admin', 0, [8, 8, 8, 8, 8, 0, 0], ['Strategy']],
    'Ana Lima': ['Producer', 'planner', 1, [8, 8, 8, 8, 8, 0, 0], ['Project management']],
    'Maya Chen': ['Design lead', 'member', 1, [8, 8, 8, 8, 8, 0, 0], ['Branding', 'UI design']],
    'Jo Park': ['Designer', 'member', 1, [8, 8, 8, 0, 0, 0, 0], ['Illustration', 'UI design']],
    'Sam Okafor': ['Engineering lead', 'member', 1, [8, 8, 8, 8, 8, 0, 0], ['Backend', 'Frontend']],
    'Lee Park': ['Developer', 'member', 1, [8, 8, 8, 8, 8, 0, 0], ['Frontend']],
    'Ben Cho': ['Developer', 'member', 1, [8, 8, 8, 8, 0, 0, 0], ['Backend']],
    'Priya Nair': ['Copywriter', 'member', 1, [6, 6, 6, 6, 6, 0, 0], ['Branding', 'Copywriting']],
    'Tom Bennett': ['Contract developer', 'member', 1, [8, 8, 8, 8, 8, 0, 0], ['Frontend']],
  };
  for (const p of people) {
    const [title, role, onSchedule, hours, skills] = expected[p.name];
    assert.equal(p.email, `${p.name.split(' ')[0].toLowerCase()}@larkspur.example`);
    assert.equal(p.title, title);
    assert.equal(p.role, role);
    assert.equal(p.on_schedule, onSchedule);
    assert.equal(p.active, 1);
    assert.deepEqual(
      ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => p[`${d}_minutes`]),
      hours.map((h) => h * 60),
      `${p.name} minutes`
    );
    const mine = ctx.db
      .prepare('SELECT s.name FROM person_skill ps JOIN skill s ON s.id = ps.skill_id WHERE ps.person_id = ? ORDER BY s.name')
      .all(p.id)
      .map((r) => r.name);
    assert.deepEqual(mine, skills, `${p.name} skills`);
    assert.equal(p.created_at, '2026-10-26T14:00:00.000Z');
  }
});

test('seed skills, holidays and time off', () => {
  const { ctx } = freshApp();
  assert.deepEqual(
    seededRows(ctx, 'skill').map((s) => s.name).sort(),
    ['Backend', 'Branding', 'Copywriting', 'Frontend', 'Illustration', 'Project management', 'Strategy', 'UI design']
  );
  assert.deepEqual(
    ctx.db.prepare('SELECT date, name FROM holiday ORDER BY date').all().map((h) => ({ ...h })),
    [
      { date: '2026-11-26', name: 'Thanksgiving' },
      { date: '2026-11-27', name: 'Day after Thanksgiving' },
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2027-01-01', name: "New Year's Day" },
    ]
  );
  const ana = personByName(ctx, 'Ana Lima');
  const timeOff = ctx.db
    .prepare('SELECT p.name, t.start_date, t.end_date, t.part_day_minutes, t.created_by, t.created_at FROM time_off t JOIN person p ON p.id = t.person_id ORDER BY t.start_date')
    .all();
  assert.deepEqual(
    timeOff.map((t) => [t.name, t.start_date, t.end_date, t.part_day_minutes]),
    [
      ['Lee Park', '2026-11-20', '2026-11-20', 240],
      ['Maya Chen', '2026-11-23', '2026-11-25', null],
      ['Priya Nair', '2026-11-25', '2026-11-27', null],
      ['Sam Okafor', '2026-12-07', '2026-12-09', null],
      ['Jo Park', '2026-12-21', '2026-12-23', null],
    ]
  );
  for (const t of timeOff) {
    assert.equal(t.created_by, ana.id);
    assert.equal(t.created_at, '2026-10-26T14:00:00.000Z');
  }
});

test('seed projects, phases and bookings', () => {
  const { ctx } = freshApp();
  const ana = personByName(ctx, 'Ana Lima');
  const projects = ctx.db.prepare('SELECT * FROM project ORDER BY name').all();
  assert.deepEqual(
    projects.map((p) => [p.name, p.client, p.status]),
    [
      ['Brightline website', 'Brightline Bikes', 'confirmed'],
      ['Lumen rebrand', 'Lumen Coffee', 'tentative'],
      ['Orchard app redesign', 'Orchard Health', 'confirmed'],
      ['Pinecrest campaign', 'Pinecrest Bank', 'lost'],
      ['Studio website', null, 'confirmed'],
    ]
  );
  const pinecrest = projects.find((p) => p.name === 'Pinecrest campaign');
  assert.equal(pinecrest.status_changed_by, ana.id);
  assert.equal(pinecrest.status_changed_at, '2026-11-12T15:00:00.000Z');
  for (const p of projects.filter((x) => x.name !== 'Pinecrest campaign')) {
    assert.equal(p.status_changed_by, null);
    assert.equal(p.status_changed_at, null);
  }

  const phases = ctx.db
    .prepare('SELECT pr.name AS project, ph.name, ph.budget_minutes, ph.position FROM phase ph JOIN project pr ON pr.id = ph.project_id ORDER BY pr.name, ph.position')
    .all();
  assert.deepEqual(
    phases.map((p) => [p.project, p.name, p.budget_minutes, p.position]),
    [
      ['Brightline website', 'Design', 6000, 1],
      ['Brightline website', 'Build', 25800, 2],
      ['Lumen rebrand', 'Identity', 5400, 1],
      ['Orchard app redesign', 'Discovery', 2400, 1],
      ['Orchard app redesign', 'Design', 9600, 2],
      ['Pinecrest campaign', 'Concepts', 2400, 1],
      ['Studio website', 'Refresh', null, 1],
    ]
  );

  const bookings = ctx.db
    .prepare(
      `SELECT pe.name AS person, pr.name AS project, ph.name AS phase, b.* FROM booking b
       JOIN person pe ON pe.id = b.person_id JOIN phase ph ON ph.id = b.phase_id JOIN project pr ON pr.id = ph.project_id`
    )
    .all();
  assert.equal(bookings.length, 15);
  const find = (person, project, phase) => bookings.find((b) => b.person === person && b.project === project && b.phase === phase);
  const ana7 = find('Ana Lima', 'Brightline website', 'Build');
  assert.deepEqual([ana7.first_week, ana7.last_week, ana7.unit, ana7.minutes, ana7.tentative], ['2026-11-30', '2026-12-14', 'per_week', 240, 1]);
  assert.equal(ana7.note, 'Extra producer time if the change request is approved.');
  const lee = find('Lee Park', 'Brightline website', 'Build');
  assert.deepEqual([lee.first_week, lee.last_week, lee.unit, lee.minutes, lee.tentative], ['2026-11-16', '2026-12-14', 'per_day', 480, 0]);
  const tom = find('Tom Bennett', 'Brightline website', 'Build');
  assert.deepEqual([tom.first_week, tom.last_week, tom.unit, tom.minutes], ['2026-10-26', '2026-11-09', 'per_week', 1200]);
  const priyaPine = find('Priya Nair', 'Pinecrest campaign', 'Concepts');
  assert.equal(priyaPine.tentative, 1);
  assert.equal(bookings.filter((b) => b.tentative).length, 4);
  for (const b of bookings) {
    assert.equal(b.created_by, ana.id);
    assert.equal(b.updated_by, ana.id);
    assert.equal(b.created_at, '2026-10-26T14:00:00.000Z');
    assert.equal(b.updated_at, b.created_at);
  }
  assert.equal(seededRows(ctx, 'notification').length, 0, 'the outbox starts empty');
});

test('seed sets the clock to Wed 18 Nov 2026, 09:00 team time', () => {
  const { ctx } = freshApp();
  const c = clockState(ctx);
  assert.equal(c.label, 'Today: Wed 18 Nov 2026');
  assert.equal(c.now, '2026-11-18T14:00:00.000Z');
  assert.equal(ctx.currentWeek(), '2026-11-16');
  advanceClock(ctx, 1);
  assert.equal(clockState(ctx).label, 'Today: Thu 19 Nov 2026');
  advanceClock(ctx, 7);
  assert.equal(clockState(ctx).label, 'Today: Thu 26 Nov 2026');
  assert.equal(ctx.currentWeek(), '2026-11-23');
  loadSeed(ctx);
  assert.equal(clockState(ctx).label, 'Today: Wed 18 Nov 2026');
});

test('+1 day keeps the wall time across the end of daylight saving', () => {
  const { ctx } = freshApp();
  require('../src/context').setClockLocal(ctx, '2026-10-31', '09:00');
  advanceClock(ctx, 1);
  const c = clockState(ctx);
  assert.equal(c.today, '2026-11-01');
  assert.equal(c.time, '09:00');
});

test('the database refuses out-of-range minutes and impossible values', () => {
  const { ctx } = freshApp();
  const p = personByName(ctx, 'Lee Park');
  assert.throws(() => ctx.db.prepare('UPDATE person SET fri_minutes = 1500 WHERE id = ?').run(p.id));
  assert.throws(() => ctx.db.prepare('UPDATE person SET fri_minutes = 245 WHERE id = ?').run(p.id));
  assert.throws(() => ctx.db.prepare("UPDATE person SET email = 'LEE@larkspur.example' WHERE id = ?").run(p.id));
  assert.throws(() => ctx.db.prepare("INSERT INTO holiday (id, date, name) VALUES ('x', '2026-02-30', 'Bad')").run());
  assert.throws(() => ctx.db.prepare("INSERT INTO skill (id, name) VALUES ('x', 'ui DESIGN')").run());
  assert.throws(() => ctx.db.prepare("UPDATE booking SET first_week = '2026-11-18'").run());
  assert.throws(() => ctx.db.prepare("UPDATE booking SET minutes = 10").run());
  assert.throws(() => ctx.db.prepare("UPDATE phase SET budget_minutes = 90").run());
  assert.throws(() =>
    ctx.db
      .prepare("INSERT INTO notification (id, recipient_id, kind, subject, body, status, created_at) VALUES ('n', ?, 'booking_added', 's', 'b', 'bogus', 'now')")
      .run(p.id)
  );
  assert.throws(() =>
    ctx.db
      .prepare("INSERT INTO time_off (id, person_id, start_date, end_date, created_by, created_at) VALUES ('t', ?, '2026-01-01', '2027-01-02', ?, 'now')")
      .run(p.id, p.id)
  );
});
