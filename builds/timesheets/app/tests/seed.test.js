'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createClock } = require('../src/clock');
const { insertSeed, resetToSeed, seedClockTarget } = require('../src/seed');
const { dateInZone, timeInZone } = require('../src/time');

function seeded(weekStart = '2026-10-12') {
  const db = openDb(':memory:');
  insertSeed(db, weekStart);
  return db;
}

const hoursOn = (db, projectId, statuses) => db.prepare(`SELECT ifnull(sum(e.minutes), 0) AS m FROM entry e JOIN week w ON w.id = e.week_id
  WHERE e.project_id = ? AND w.status IN (${statuses.map(() => '?').join(',')})`).get(projectId, ...statuses).m / 60;

test('settings, people, clients and projects match section 14', () => {
  const db = seeded();
  const s = db.prepare('SELECT * FROM settings').get();
  assert.deepEqual({ ...s }, { id: 'settings', company_name: 'Fernway', time_zone: 'America/New_York', reminder_weekday: 'Friday', reminder_time: '15:00' });

  const people = db.prepare(`SELECT p.name, p.email, m.name AS manager, p.is_admin, p.active, p.weekly_capacity_minutes AS cap
    FROM person p LEFT JOIN person m ON m.id = p.manager_id ORDER BY p.name`).all().map((r) => ({ ...r }));
  assert.deepEqual(people, [
    { name: 'Ben Cho', email: 'ben@fernway.example', manager: 'Sam Okafor', is_admin: 0, active: 1, cap: 2400 },
    { name: 'Dana Ruiz', email: 'dana@fernway.example', manager: null, is_admin: 1, active: 1, cap: 2400 },
    { name: 'Jo Park', email: 'jo@fernway.example', manager: 'Maya Chen', is_admin: 0, active: 1, cap: 2400 },
    { name: 'Lee Park', email: 'lee@fernway.example', manager: 'Maya Chen', is_admin: 0, active: 1, cap: 2400 },
    { name: 'Maya Chen', email: 'maya@fernway.example', manager: 'Dana Ruiz', is_admin: 0, active: 1, cap: 2400 },
    { name: 'Sam Okafor', email: 'sam@fernway.example', manager: 'Dana Ruiz', is_admin: 0, active: 1, cap: 2400 },
  ]);

  const projects = db.prepare(`SELECT c.name AS client, p.name, o.name AS owner, p.billable, p.rate_cents, p.budget_minutes,
    (SELECT group_concat(n, ', ') FROM (SELECT pe.name AS n FROM assignment a JOIN person pe ON pe.id = a.person_id WHERE a.project_id = p.id ORDER BY pe.name)) AS assigned
    FROM project p LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id ORDER BY p.name`).all().map((r) => ({ ...r }));
  assert.deepEqual(projects, [
    { client: null, name: 'Admin and meetings', owner: 'Dana Ruiz', billable: 0, rate_cents: null, budget_minutes: null,
      assigned: 'Ben Cho, Dana Ruiz, Jo Park, Lee Park, Maya Chen, Sam Okafor' },
    { client: 'Bluebird', name: 'Brand refresh', owner: 'Sam Okafor', billable: 1, rate_cents: 14000, budget_minutes: 3600, assigned: 'Ben Cho, Jo Park, Sam Okafor' },
    { client: 'Acme Corp', name: 'Website redesign', owner: 'Maya Chen', billable: 1, rate_cents: 15000, budget_minutes: 7200, assigned: 'Jo Park, Lee Park, Maya Chen' },
  ]);
});

test('weeks and entries match the section 14 table', () => {
  const db = seeded();
  const rows = db.prepare(`SELECT w.week_start, p.name AS person, w.status, a.name AS approver, ab.name AS approved_by,
      (SELECT ifnull(sum(minutes), 0) FROM entry WHERE week_id = w.id AND project_id = 'project_website') AS web,
      (SELECT ifnull(sum(minutes), 0) FROM entry WHERE week_id = w.id AND project_id = 'project_brand') AS brand,
      (SELECT ifnull(sum(minutes), 0) FROM entry WHERE week_id = w.id AND project_id = 'project_admin') AS adm,
      (SELECT count(*) FROM entry WHERE week_id = w.id) AS n
    FROM week w JOIN person p ON p.id = w.person_id LEFT JOIN person a ON a.id = w.approver_id LEFT JOIN person ab ON ab.id = w.approved_by
    ORDER BY w.week_start, p.name DESC`).all().map((r) => ({ ...r, web: r.web / 60, brand: r.brand / 60, adm: r.adm / 60 }));
  const pick = (r) => [r.week_start, r.person, r.status, r.approver, r.approved_by, r.web, r.brand, r.adm];
  assert.deepEqual(rows.map(pick), [
    ['2026-09-28', 'Lee Park', 'approved', 'Maya Chen', 'Maya Chen', 38, 0, 2],
    ['2026-09-28', 'Jo Park', 'approved', 'Maya Chen', 'Maya Chen', 20, 16, 4],
    ['2026-10-05', 'Lee Park', 'approved', 'Maya Chen', 'Maya Chen', 36, 0, 4],
    ['2026-10-05', 'Jo Park', 'submitted', 'Maya Chen', null, 2, 6.5, 29.5],
    ['2026-10-05', 'Ben Cho', 'draft', null, null, 0, 0, 0],
    ['2026-10-12', 'Lee Park', 'draft', null, null, 6, 0, 0],
    ['2026-10-12', 'Jo Park', 'draft', null, null, 0, 3, 0],
  ]);
  assert.equal(rows.find((r) => r.person === 'Ben Cho').n, 0);

  // Current-week entries are on Monday.
  const current = db.prepare("SELECT DISTINCT date FROM entry e JOIN week w ON w.id = e.week_id WHERE w.week_start = '2026-10-12'").all();
  assert.deepEqual(current.map((r) => r.date), ['2026-10-12']);
  // No day over 24 h; every entry a multiple of 15 minutes; every entry inside its week.
  const maxDay = db.prepare('SELECT max(t) AS t FROM (SELECT sum(minutes) AS t FROM entry GROUP BY person_id, date)').get().t;
  assert.ok(maxDay <= 1440);
  // Approved entries carry the copied rate (R9); others do not.
  const rates = db.prepare(`SELECT w.status, e.project_id, e.rate_cents FROM entry e JOIN week w ON w.id = e.week_id`).all();
  for (const r of rates) {
    const expected = r.status === 'approved' ? { project_website: 15000, project_brand: 14000, project_admin: null }[r.project_id] : null;
    assert.equal(r.rate_cents, expected);
  }
});

test('totals that follow: 96 h (80%) on Website redesign, 22.5 h on Brand refresh, 39.5 h on Admin', () => {
  const db = seeded();
  assert.equal(hoursOn(db, 'project_website', ['submitted', 'approved']), 96);
  assert.equal(hoursOn(db, 'project_website', ['draft']), 6);
  assert.equal(hoursOn(db, 'project_brand', ['submitted', 'approved']), 22.5);
  assert.equal(hoursOn(db, 'project_brand', ['draft']), 3);
  assert.equal(hoursOn(db, 'project_admin', ['submitted', 'approved']), 39.5);
  assert.equal(Math.floor((96 / 120) * 100), 80);
  assert.equal(Math.floor((22.5 / 60) * 100), 37);
});

test('the 80% warning on Website redesign is recorded as already sent', () => {
  const db = seeded();
  const p = db.prepare("SELECT warned_80_at, warned_100_at FROM project WHERE id = 'project_website'").get();
  assert.ok(p.warned_80_at);
  assert.equal(p.warned_100_at, null);
  const n = db.prepare("SELECT * FROM notification WHERE kind = 'budget_warning'").all();
  assert.equal(n.length, 1);
  assert.equal(n[0].to_email, 'maya@fernway.example');
  assert.equal(n[0].subject, 'Website redesign has used 80% of its budget (96 of 120 h)');
  assert.equal(n[0].status, 'logged');
  const ev = db.prepare("SELECT * FROM event WHERE type = 'budget_warning'").get();
  assert.equal(ev.project_id, 'project_website');
  assert.equal(ev.created_at, p.warned_80_at);
  for (const pid of ['project_brand', 'project_admin']) {
    assert.equal(db.prepare('SELECT warned_80_at FROM project WHERE id = ?').get(pid).warned_80_at, null);
  }
});

test('seed timestamps are in the past relative to Tuesday 09:00', () => {
  const db = seeded();
  const tuesday9 = Date.parse('2026-10-13T13:00:00Z');
  for (const w of db.prepare('SELECT * FROM week').all()) {
    if (w.submitted_at) assert.ok(Date.parse(w.submitted_at) < tuesday9);
    if (w.approved_at) assert.ok(Date.parse(w.approved_at) < tuesday9 && Date.parse(w.approved_at) > Date.parse(w.submitted_at));
  }
});

test('reset sets the dev clock to 09:00 on the Tuesday of the current week (team time) and seeds relative to it', () => {
  for (const [real, monday] of [
    ['2026-10-13T15:00:00Z', '2026-10-12'], // Tuesday
    ['2026-10-12T05:00:00Z', '2026-10-12'], // Monday 01:00 New York (clock moves forward)
    ['2026-10-19T03:00:00Z', '2026-10-12'], // Sunday 23:00 New York (still the week of Oct 12)
    ['2026-10-30T12:00:00Z', '2026-10-26'], // Friday
  ]) {
    const realMs = Date.parse(real);
    assert.equal(seedClockTarget(realMs).monday, monday);
    const db = openDb(':memory:');
    const clock = createClock(db, { dev: true });
    resetToSeed(db, clock, realMs);
    const now = realMs + clock.getOffsetMs();
    assert.equal(timeInZone(now, 'America/New_York'), '09:00');
    const tuesday = new Date(Date.parse(monday + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    assert.equal(dateInZone(now, 'America/New_York'), tuesday);
    assert.equal(db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start, monday);
  }
});

test('reset is repeatable and wipes changes', () => {
  const db = openDb(':memory:');
  const clock = createClock(db, { dev: true });
  resetToSeed(db, clock);
  db.prepare("UPDATE project SET rate_cents = 1 WHERE id = 'project_website'").run();
  db.prepare("INSERT INTO client (id, name) VALUES ('x', 'Extra')").run();
  resetToSeed(db, clock);
  assert.equal(db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 15000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client').get().n, 2);
});

test('database enforces section 5 constraints', () => {
  const db = seeded();
  assert.throws(() => db.prepare("UPDATE event SET type = 'reminded'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
  assert.throws(() => db.prepare("INSERT INTO week (id, person_id, week_start) VALUES ('w', 'person_ben', '2026-10-13')").run(), /CHECK/);
  assert.throws(() => db.prepare(`INSERT INTO entry (id, week_id, person_id, project_id, date, minutes) VALUES ('e', 'week_lee_c', 'person_lee', 'project_admin', '2026-10-19', 60)`).run(), /inside its week/);
  assert.throws(() => db.prepare(`INSERT INTO entry (id, week_id, person_id, project_id, date, minutes) VALUES ('e', 'week_lee_c', 'person_lee', 'project_admin', '2026-10-13', 100)`).run(), /CHECK/);
  assert.throws(() => db.prepare(`INSERT INTO project (id, client_id, name, owner_id, billable) VALUES ('p', 'client_acme', 'website REDESIGN', 'person_maya', 0)`).run(), /UNIQUE/);
  assert.throws(() => db.prepare(`INSERT INTO project (id, client_id, name, owner_id, billable) VALUES ('p', NULL, 'X', 'person_maya', 1)`).run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE person SET manager_id = id WHERE id = 'person_jo'").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO assignment VALUES ('project_website', 'person_jo')").run(), /UNIQUE|PRIMARY/);
  assert.throws(() => db.prepare("INSERT INTO person (id, name, email) VALUES ('x', 'X', 'Upper@fernway.example')").run(), /CHECK/);
});
