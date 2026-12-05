'use strict';
// Section 14 seed data, loaded exactly. Reset to seed data wipes every
// section 5 table, reloads this and sets the clock to Wed 18 Nov 2026, 09:00
// in the team time zone. Sessions are kept (they hold an email, not an id).

const { randomUUID } = require('node:crypto');
const { transaction, DATA_TABLES } = require('./db');
const { setClockLocal } = require('./context');

const SEED_CREATED_AT = '2026-10-26T14:00:00.000Z';
const SEED_CLOCK = { date: '2026-11-18', time: '09:00' };

const H = (h) => h * 60;

const PEOPLE = [
  { name: 'Dana Ruiz', title: 'Studio director', role: 'admin', on_schedule: 0, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['Strategy'] },
  { name: 'Ana Lima', title: 'Producer', role: 'planner', on_schedule: 1, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['Project management'] },
  { name: 'Maya Chen', title: 'Design lead', role: 'member', on_schedule: 1, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['UI design', 'Branding'] },
  { name: 'Jo Park', title: 'Designer', role: 'member', on_schedule: 1, hours: [8, 8, 8, 0, 0, 0, 0], skills: ['UI design', 'Illustration'] },
  { name: 'Sam Okafor', title: 'Engineering lead', role: 'member', on_schedule: 1, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['Frontend', 'Backend'] },
  { name: 'Lee Park', title: 'Developer', role: 'member', on_schedule: 1, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['Frontend'] },
  { name: 'Ben Cho', title: 'Developer', role: 'member', on_schedule: 1, hours: [8, 8, 8, 8, 0, 0, 0], skills: ['Backend'] },
  { name: 'Priya Nair', title: 'Copywriter', role: 'member', on_schedule: 1, hours: [6, 6, 6, 6, 6, 0, 0], skills: ['Copywriting', 'Branding'] },
  { name: 'Tom Bennett', title: 'Contract developer', role: 'member', on_schedule: 1, hours: [8, 8, 8, 8, 8, 0, 0], skills: ['Frontend'] },
];

const SKILLS = ['Backend', 'Branding', 'Copywriting', 'Frontend', 'Illustration', 'Project management', 'Strategy', 'UI design'];

const HOLIDAYS = [
  { date: '2026-11-26', name: 'Thanksgiving' },
  { date: '2026-11-27', name: 'Day after Thanksgiving' },
  { date: '2026-12-25', name: 'Christmas Day' },
  { date: '2027-01-01', name: "New Year's Day" },
];

const TIME_OFF = [
  { person: 'Lee Park', start: '2026-11-20', end: '2026-11-20', part: H(4) },
  { person: 'Maya Chen', start: '2026-11-23', end: '2026-11-25', part: null },
  { person: 'Priya Nair', start: '2026-11-25', end: '2026-11-27', part: null },
  { person: 'Sam Okafor', start: '2026-12-07', end: '2026-12-09', part: null },
  { person: 'Jo Park', start: '2026-12-21', end: '2026-12-23', part: null },
];

const PROJECTS = [
  { name: 'Brightline website', client: 'Brightline Bikes', status: 'confirmed', phases: [['Design', 100], ['Build', 430]] },
  { name: 'Orchard app redesign', client: 'Orchard Health', status: 'confirmed', phases: [['Discovery', 40], ['Design', 160]] },
  { name: 'Lumen rebrand', client: 'Lumen Coffee', status: 'tentative', phases: [['Identity', 90]] },
  { name: 'Studio website', client: null, status: 'confirmed', phases: [['Refresh', null]] },
  {
    name: 'Pinecrest campaign', client: 'Pinecrest Bank', status: 'lost', phases: [['Concepts', 40]],
    statusChangedBy: 'Ana Lima', statusChangedAt: '2026-11-12T15:00:00.000Z',
  },
];

// [person, project, phase, first_week, last_week, unit, hours, tentative, note]
const BOOKINGS = [
  ['Maya Chen', 'Brightline website', 'Design', '2026-11-02', '2026-11-23', 'per_day', 4, false],
  ['Jo Park', 'Brightline website', 'Design', '2026-11-02', '2026-11-23', 'per_week', 16, false],
  ['Lee Park', 'Brightline website', 'Build', '2026-11-16', '2026-12-14', 'per_day', 8, false],
  ['Sam Okafor', 'Brightline website', 'Build', '2026-11-23', '2026-12-14', 'per_week', 16, false],
  ['Ben Cho', 'Brightline website', 'Build', '2026-11-16', '2026-12-14', 'per_week', 24, false],
  ['Tom Bennett', 'Brightline website', 'Build', '2026-10-26', '2026-11-09', 'per_week', 20, false],
  ['Ana Lima', 'Brightline website', 'Build', '2026-11-30', '2026-12-14', 'per_week', 4, true, 'Extra producer time if the change request is approved.'],
  ['Maya Chen', 'Orchard app redesign', 'Discovery', '2026-11-09', '2026-11-16', 'per_day', 4, false],
  ['Maya Chen', 'Orchard app redesign', 'Design', '2026-11-30', '2026-12-21', 'per_week', 24, false],
  ['Jo Park', 'Orchard app redesign', 'Design', '2026-11-30', '2026-12-07', 'per_day', 8, false],
  ['Maya Chen', 'Lumen rebrand', 'Identity', '2026-11-30', '2026-12-14', 'per_week', 20, true],
  ['Priya Nair', 'Lumen rebrand', 'Identity', '2026-11-30', '2026-12-14', 'per_week', 10, true],
  ['Ben Cho', 'Studio website', 'Refresh', '2026-11-16', '2026-12-07', 'per_week', 8, false],
  ['Priya Nair', 'Studio website', 'Refresh', '2026-11-16', '2026-11-23', 'per_day', 2, false],
  ['Priya Nair', 'Pinecrest campaign', 'Concepts', '2026-11-30', '2026-12-07', 'per_week', 10, true],
];

function emailFor(name) {
  return `${name.split(' ')[0].toLowerCase()}@larkspur.example`;
}

function loadSeed(ctx) {
  const db = ctx.db;
  transaction(db, () => {
    for (const table of DATA_TABLES) db.exec(`DELETE FROM ${table}`);

    const skillIds = {};
    const insSkill = db.prepare('INSERT INTO skill (id, name) VALUES (?, ?)');
    for (const name of SKILLS) {
      skillIds[name] = randomUUID();
      insSkill.run(skillIds[name], name);
    }

    const personIds = {};
    const insPerson = db.prepare(`INSERT INTO person (id, name, email, title, role, on_schedule,
      mon_minutes, tue_minutes, wed_minutes, thu_minutes, fri_minutes, sat_minutes, sun_minutes, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    const insPersonSkill = db.prepare('INSERT INTO person_skill (person_id, skill_id) VALUES (?, ?)');
    for (const p of PEOPLE) {
      personIds[p.name] = randomUUID();
      insPerson.run(personIds[p.name], p.name, emailFor(p.name), p.title, p.role, p.on_schedule, ...p.hours.map(H), SEED_CREATED_AT);
      for (const s of p.skills) insPersonSkill.run(personIds[p.name], skillIds[s]);
    }
    const ana = personIds['Ana Lima'];

    const insHoliday = db.prepare('INSERT INTO holiday (id, date, name) VALUES (?, ?, ?)');
    for (const h of HOLIDAYS) insHoliday.run(randomUUID(), h.date, h.name);

    const insTimeOff = db.prepare(`INSERT INTO time_off (id, person_id, start_date, end_date, part_day_minutes, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const t of TIME_OFF) insTimeOff.run(randomUUID(), personIds[t.person], t.start, t.end, t.part, ana, SEED_CREATED_AT);

    const phaseIds = {};
    const insProject = db.prepare(`INSERT INTO project (id, name, client, status, created_by, created_at, status_changed_by, status_changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const insPhase = db.prepare(`INSERT INTO phase (id, project_id, name, budget_minutes, position, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`);
    for (const pr of PROJECTS) {
      const projectId = randomUUID();
      insProject.run(
        projectId, pr.name, pr.client, pr.status, ana, SEED_CREATED_AT,
        pr.statusChangedBy ? personIds[pr.statusChangedBy] : null, pr.statusChangedAt || null
      );
      pr.phases.forEach(([name, budgetHours], i) => {
        const id = randomUUID();
        phaseIds[`${pr.name}/${name}`] = id;
        insPhase.run(id, projectId, name, budgetHours == null ? null : H(budgetHours), i + 1, SEED_CREATED_AT);
      });
    }

    const insBooking = db.prepare(`INSERT INTO booking (id, person_id, phase_id, first_week, last_week, unit, minutes,
      tentative, note, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const [person, project, phase, first, last, unit, hours, tentative, note] of BOOKINGS) {
      insBooking.run(
        randomUUID(), personIds[person], phaseIds[`${project}/${phase}`], first, last, unit, H(hours),
        tentative ? 1 : 0, note || null, ana, SEED_CREATED_AT, ana, SEED_CREATED_AT
      );
    }

    setClockLocal(ctx, SEED_CLOCK.date, SEED_CLOCK.time);
  });
}

function isEmpty(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM person').get().n === 0;
}

module.exports = { loadSeed, isEmpty, SEED_CREATED_AT, SEED_CLOCK, PEOPLE, SKILLS, HOLIDAYS, TIME_OFF, PROJECTS, BOOKINGS };
