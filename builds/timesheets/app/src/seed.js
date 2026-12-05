'use strict';
// Seed data from section 14, with dates relative to the current week.
const { tx, recreateDataTables } = require('./db');
const { addDays, dateInZone, mondayOf, zonedToUtcMs } = require('./time');

const TZ = 'America/New_York';
const DOMAIN = 'fernway.example';

const PEOPLE = [
  { id: 'person_dana', name: 'Dana Ruiz', manager: null, admin: 1 },
  { id: 'person_maya', name: 'Maya Chen', manager: 'person_dana', admin: 0 },
  { id: 'person_sam', name: 'Sam Okafor', manager: 'person_dana', admin: 0 },
  { id: 'person_jo', name: 'Jo Park', manager: 'person_maya', admin: 0 },
  { id: 'person_lee', name: 'Lee Park', manager: 'person_maya', admin: 0 },
  { id: 'person_ben', name: 'Ben Cho', manager: 'person_sam', admin: 0 },
];

const CLIENTS = [
  { id: 'client_acme', name: 'Acme Corp' },
  { id: 'client_bluebird', name: 'Bluebird' },
];

const PROJECTS = [
  { id: 'project_website', client: 'client_acme', name: 'Website redesign', owner: 'person_maya', billable: 1, rate: 15000, budget: 120 * 60,
    assigned: ['person_jo', 'person_lee', 'person_maya'] },
  { id: 'project_brand', client: 'client_bluebird', name: 'Brand refresh', owner: 'person_sam', billable: 1, rate: 14000, budget: 60 * 60,
    assigned: ['person_ben', 'person_jo', 'person_sam'] },
  { id: 'project_admin', client: null, name: 'Admin and meetings', owner: 'person_dana', billable: 0, rate: null, budget: null,
    assigned: PEOPLE.map((p) => p.id) },
];

const RATE = { project_website: 15000, project_brand: 14000, project_admin: null };

// Day-by-day hours per week (index 0 = Monday). Totals match the section 14 table.
const W = 'project_website', B = 'project_brand', A = 'project_admin';
const WEEKS = [
  { id: 'week_lee_pp', person: 'person_lee', offset: -14, status: 'approved', submitAt: [4, '16:30'], approveAt: [7, '10:00'],
    entries: [[W, 0, 7.5, 'Homepage wireframes'], [W, 1, 7.5], [W, 2, 7.5], [W, 3, 7.5], [W, 4, 8, 'Design review'],
      [A, 0, 0.5], [A, 1, 0.5], [A, 2, 0.5], [A, 3, 0.5]] },
  { id: 'week_jo_pp', person: 'person_jo', offset: -14, status: 'approved', submitAt: [4, '16:45'], approveAt: [7, '10:05'],
    entries: [[W, 0, 8, 'Content inventory'], [W, 1, 8], [W, 2, 4], [B, 2, 4, 'Logo concepts'], [B, 3, 8], [B, 4, 4],
      [A, 4, 4, 'Team meeting and planning']] },
  { id: 'week_lee_p', person: 'person_lee', offset: -7, status: 'approved', submitAt: [4, '16:30'], approveAt: [8, '08:30'],
    entries: [[W, 0, 7, 'Component library'], [W, 1, 7], [W, 2, 7], [W, 3, 7], [W, 4, 8],
      [A, 0, 1], [A, 1, 1], [A, 2, 1], [A, 3, 1]] },
  { id: 'week_jo_p', person: 'person_jo', offset: -7, status: 'submitted', submitAt: [4, '17:15'],
    entries: [[A, 0, 8, 'Onboarding'], [A, 1, 8], [A, 2, 8], [A, 3, 5.5], [W, 3, 2, 'Stakeholder call'], [B, 4, 6.5, 'Style guide']] },
  { id: 'week_ben_p', person: 'person_ben', offset: -7, status: 'draft', entries: [] },
  { id: 'week_lee_c', person: 'person_lee', offset: 0, status: 'draft', entries: [[W, 0, 6, 'QA pass on templates']] },
  { id: 'week_jo_c', person: 'person_jo', offset: 0, status: 'draft', entries: [[B, 0, 3, 'Brand workshop prep']] },
];

/** The instant "reset to seed data" moves the clock to: 09:00 on the Tuesday of
 * the current week (team time), where "current" is based on the real time. */
function seedClockTarget(realNowMs, tz = TZ) {
  const monday = mondayOf(dateInZone(realNowMs, tz));
  return { monday, ms: zonedToUtcMs(addDays(monday, 1), '09:00', tz) };
}

/** Insert the seed rows. weekStart is the Monday of the current week. */
function insertSeed(db, weekStart, tz = TZ) {
  const at = (date, time) => new Date(zonedToUtcMs(date, time, tz)).toISOString();
  tx(db, () => {
    db.prepare('INSERT INTO settings (id, company_name, time_zone, reminder_weekday, reminder_time) VALUES (?, ?, ?, ?, ?)')
      .run('settings', 'Fernway', tz, 'Friday', '15:00');
    const insPerson = db.prepare('INSERT INTO person (id, name, email, manager_id, is_admin, active, weekly_capacity_minutes) VALUES (?, ?, ?, NULL, ?, 1, 2400)');
    for (const p of PEOPLE) insPerson.run(p.id, p.name, `${p.name.split(' ')[0].toLowerCase()}@${DOMAIN}`, p.admin);
    const setManager = db.prepare('UPDATE person SET manager_id = ? WHERE id = ?');
    for (const p of PEOPLE) if (p.manager) setManager.run(p.manager, p.id);

    const insClient = db.prepare('INSERT INTO client (id, name, archived) VALUES (?, ?, 0)');
    for (const c of CLIENTS) insClient.run(c.id, c.name);
    const insProject = db.prepare(`INSERT INTO project (id, client_id, name, owner_id, billable, rate_cents, budget_minutes, archived)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
    const insAssign = db.prepare('INSERT INTO assignment (project_id, person_id) VALUES (?, ?)');
    for (const p of PROJECTS) {
      insProject.run(p.id, p.client, p.name, p.owner, p.billable, p.rate, p.budget);
      for (const person of p.assigned) insAssign.run(p.id, person);
    }

    const insWeek = db.prepare(`INSERT INTO week (id, person_id, week_start, status, submitted_at, approved_at, approved_by, approver_id, empty_note, reminded_on, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`);
    const insEntry = db.prepare('INSERT INTO entry (id, week_id, person_id, project_id, date, minutes, note, rate_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const insEvent = db.prepare('INSERT INTO event (id, actor_id, week_id, project_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const events = [];

    for (const w of WEEKS) {
      const start = addDays(weekStart, w.offset);
      const submittedAt = w.submitAt ? at(addDays(start, w.submitAt[0]), w.submitAt[1]) : null;
      const approvedAt = w.approveAt ? at(addDays(start, w.approveAt[0]), w.approveAt[1]) : null;
      const approver = w.status === 'draft' ? null : 'person_maya';
      const version = { draft: 1, submitted: 2, approved: 3 }[w.status];
      insWeek.run(w.id, w.person, start, w.status, submittedAt, approvedAt, approvedAt ? 'person_maya' : null, approver, version);
      let total = 0;
      w.entries.forEach(([project, day, hours, note], i) => {
        const minutes = Math.round(hours * 60);
        total += minutes;
        const rate = w.status === 'approved' ? RATE[project] : null; // R9: rates copied on approval
        insEntry.run(`${w.id}_e${i + 1}`, w.id, w.person, project, addDays(start, day), minutes, note || null, rate);
      });
      if (submittedAt) events.push([w.person, w.id, null, 'submitted', { total_minutes: total, approver_id: approver }, submittedAt]);
      if (approvedAt) events.push(['person_maya', w.id, null, 'approved', { total_minutes: total }, approvedAt]);
    }

    // Website redesign reached 80% (96 of 120 h) when Jo submitted last week.
    const warnedAt = at(addDays(weekStart, -7 + 4), '17:15');
    db.prepare('UPDATE project SET warned_80_at = ? WHERE id = ?').run(warnedAt, 'project_website');
    events.push([null, null, 'project_website', 'budget_warning', { threshold: 80, used_minutes: 96 * 60, budget_minutes: 120 * 60 }, warnedAt]);
    db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, subject, body, status, error, created_at, sent_at)
      VALUES (?, 'budget_warning', ?, ?, ?, ?, 'logged', NULL, ?, NULL)`).run(
      'notification_seed_budget80', `maya@${DOMAIN}`, 'person_maya',
      'Website redesign has used 80% of its budget (96 of 120 h)',
      'Hi Maya,\n\nAcme Corp · Website redesign has used 80% of its budget: 96.00 h of 120 h on submitted and approved timesheets.\n\nFernway Timesheets',
      warnedAt);

    events.sort((a, b) => a[5].localeCompare(b[5]));
    events.forEach((e, i) => insEvent.run(`event_seed_${String(i + 1).padStart(2, '0')}`, e[0], e[1], e[2], e[3], JSON.stringify(e[4]), e[5]));
  });
}

/** Reset to seed data: recreate tables, set the dev clock to Tuesday 09:00 of the
 * current week (team time), and load the seed relative to that week. */
function resetToSeed(db, clock, realNowMs = Date.now()) {
  const target = seedClockTarget(realNowMs);
  recreateDataTables(db);
  if (clock && clock.dev) clock.setOffsetMs(target.ms - realNowMs);
  insertSeed(db, target.monday);
  return target;
}

module.exports = { resetToSeed, insertSeed, seedClockTarget, PEOPLE, DOMAIN };
