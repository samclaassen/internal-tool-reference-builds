'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createClock } = require('../src/clock');
const { insertSeed } = require('../src/seed');
const A = require('../src/admin');

function setup() {
  const db = openDb(':memory:');
  insertSeed(db, '2026-10-12');
  const clock = createClock(db, { dev: true });
  const dana = A.getPerson(db, 'person_dana');
  return { db, clock, dana };
}

function rejects(fn, re) {
  assert.throws(fn, (e) => e instanceof A.UserError && re.test(e.message), `expected ${re}`);
}

test('people: names trimmed, emails lowercased and unique (R8)', () => {
  const { db, clock, dana } = setup();
  const p = A.createPerson(db, clock, dana, { name: '  Ana Silva  ', email: ' Ana@Fernway.Example ', manager_id: 'person_maya', capacity_hours: '32' });
  assert.equal(p.name, 'Ana Silva');
  assert.equal(p.email, 'ana@fernway.example');
  assert.equal(p.weekly_capacity_minutes, 32 * 60);
  assert.equal(p.active, 1);
  assert.equal(p.is_admin, 0);
  rejects(() => A.createPerson(db, clock, dana, { name: 'Other', email: 'ANA@fernway.example' }), /already uses/);
  rejects(() => A.createPerson(db, clock, dana, { name: '   ', email: 'x@fernway.example' }), /Name is required/);
  rejects(() => A.createPerson(db, clock, dana, { name: 'x'.repeat(81), email: 'x@fernway.example' }), /80 characters/);
  rejects(() => A.createPerson(db, clock, dana, { name: 'X', email: 'not-an-email' }), /valid email/);
  rejects(() => A.createPerson(db, clock, dana, { name: 'X', email: 'x@fernway.example', capacity_hours: '-1' }), /negative/);
  rejects(() => A.createPerson(db, clock, dana, { name: 'X', email: 'x@fernway.example', capacity_hours: '200' }), /168/);
  assert.equal(A.createPerson(db, clock, dana, { name: 'Default', email: 'd@fernway.example' }).weekly_capacity_minutes, 2400);
});

test('people: manager is never themselves and never makes a loop', () => {
  const { db, clock, dana } = setup();
  rejects(() => A.updatePerson(db, clock, dana, 'person_maya', { manager_id: 'person_maya' }), /own manager/);
  rejects(() => A.updatePerson(db, clock, dana, 'person_maya', { manager_id: 'person_jo' }), /loop/);
  rejects(() => A.updatePerson(db, clock, dana, 'person_dana', { manager_id: 'person_jo' }), /loop/);
  rejects(() => A.updatePerson(db, clock, dana, 'person_jo', { manager_id: 'nobody' }), /Choose a manager/);
  // A person moving teams: Jo now reports to Sam.
  assert.equal(A.updatePerson(db, clock, dana, 'person_jo', { manager_id: 'person_sam' }).manager_id, 'person_sam');
  assert.equal(A.updatePerson(db, clock, dana, 'person_jo', { manager_id: '' }).manager_id, null);
});

test('R12: deactivating the approver of a submitted week or the owner of an active project is refused', () => {
  const { db, clock, dana } = setup();
  rejects(() => A.updatePerson(db, clock, dana, 'person_maya', { active: '0' }),
    /Can't deactivate Maya Chen.*approver of Jo Park's submitted timesheet for the week of Oct 5.*owner of the active project Acme Corp · Website redesign/);
  assert.equal(A.getPerson(db, 'person_maya').active, 1);
  // Sam owns Brand refresh only.
  rejects(() => A.updatePerson(db, clock, dana, 'person_sam', { active: '0' }), /owner of the active project Bluebird · Brand refresh/);

  // Reassign both, then deactivation succeeds.
  rejects(() => A.reassignApprovals(db, clock, dana, 'person_maya', { new_approver_id: 'person_jo' }), /own timesheet/);
  assert.equal(A.reassignApprovals(db, clock, dana, 'person_maya', { new_approver_id: 'person_dana' }), 1);
  const jo = db.prepare("SELECT approver_id, version FROM week WHERE id = 'week_jo_p'").get();
  assert.equal(jo.approver_id, 'person_dana');
  assert.equal(jo.version, 3);
  rejects(() => A.updatePerson(db, clock, dana, 'person_maya', { active: '0' }), /Website redesign/);
  A.updateProject(db, clock, dana, 'project_website', { owner_id: 'person_dana' });
  assert.equal(A.updatePerson(db, clock, dana, 'person_maya', { active: '0' }).active, 0);
  // Inactive people cannot be owners, managers or assignees.
  rejects(() => A.updateProject(db, clock, dana, 'project_brand', { owner_id: 'person_maya' }), /inactive/);
  rejects(() => A.updatePerson(db, clock, dana, 'person_ben', { manager_id: 'person_maya' }), /inactive/);
  rejects(() => A.addAssignment(db, clock, dana, 'project_brand', { person_id: 'person_maya' }), /inactive/);
});

test('R12: owning an archived project does not block deactivation', () => {
  const { db, clock, dana } = setup();
  A.updateProject(db, clock, dana, 'project_brand', { archived: '1' });
  assert.equal(A.updatePerson(db, clock, dana, 'person_sam', { active: '0' }).active, 0);
});

test('at least one active admin remains', () => {
  const { db, clock, dana } = setup();
  rejects(() => A.updatePerson(db, clock, dana, 'person_dana', { is_admin: '0' }), /At least one active admin/);
  A.updatePerson(db, clock, dana, 'person_sam', { is_admin: '1' });
  assert.equal(A.updatePerson(db, clock, dana, 'person_dana', { is_admin: '0' }).is_admin, 0);
});

test('clients: unique names (case-insensitive), trimmed, archivable', () => {
  const { db, clock, dana } = setup();
  const c = A.createClient(db, clock, dana, { name: '  Cobalt  ' });
  assert.equal(c.name, 'Cobalt');
  rejects(() => A.createClient(db, clock, dana, { name: 'acme corp' }), /already exists/);
  rejects(() => A.createClient(db, clock, dana, { name: '' }), /required/);
  assert.equal(A.updateClient(db, clock, dana, c.id, { archived: '1' }).archived, 1);
  rejects(() => A.createProject(db, clock, dana, { client_id: c.id, name: 'P', owner_id: 'person_sam', billable: '0' }), /archived/);
});

test('projects: R8 validation of rates, budgets and names', () => {
  const { db, clock, dana } = setup();
  const base = { client_id: 'client_acme', name: 'Mobile app', owner_id: 'person_maya', billable: '1', rate: '120.50', budget_hours: '40' };
  rejects(() => A.createProject(db, clock, dana, { ...base, rate: '' }), /A billable project needs a rate/);
  rejects(() => A.createProject(db, clock, dana, { ...base, rate: undefined }), /A billable project needs a rate/);
  rejects(() => A.createProject(db, clock, dana, { ...base, rate: '-5' }), /negative/);
  rejects(() => A.createProject(db, clock, dana, { ...base, rate: '1000.01' }), /\$1,000\.00/);
  rejects(() => A.createProject(db, clock, dana, { ...base, rate: 'abc' }), /dollar amount/);
  rejects(() => A.createProject(db, clock, dana, { ...base, budget_hours: '-1' }), /negative/);
  rejects(() => A.createProject(db, clock, dana, { ...base, budget_hours: '0' }), /more than 0/);
  rejects(() => A.createProject(db, clock, dana, { ...base, name: ' website redesign ' }), /already has a project named/);
  rejects(() => A.createProject(db, clock, dana, { ...base, owner_id: '' }), /Choose an owner/);
  rejects(() => A.createProject(db, clock, dana, { ...base, client_id: 'nope' }), /Choose a client/);
  rejects(() => A.createProject(db, clock, dana, { ...base, client_id: '', name: 'Admin and meetings' }), /internal project/);

  const p = A.createProject(db, clock, dana, { ...base, name: '  Mobile app ', assign: ['person_jo', 'person_lee'] });
  assert.equal(p.name, 'Mobile app');
  assert.equal(p.rate_cents, 12050);
  assert.equal(p.budget_minutes, 2400);
  assert.deepEqual(A.assignedPeople(db, p.id).map((x) => x.name), ['Jo Park', 'Lee Park']);

  // Same name under a different client is fine.
  A.createProject(db, clock, dana, { ...base, client_id: 'client_bluebird', name: 'Website redesign' });
  // Non-billable projects store no rate; empty budget means no budget.
  const np = A.createProject(db, clock, dana, { client_id: '', name: 'Training', owner_id: 'person_dana', billable: '0', rate: '99', budget_hours: '' });
  assert.equal(np.rate_cents, null);
  assert.equal(np.budget_minutes, null);
  // Turning billable on without a rate is refused.
  rejects(() => A.updateProject(db, clock, dana, np.id, { billable: '1' }), /needs a rate/);
  // Direct API in cents.
  assert.equal(A.updateProject(db, clock, dana, np.id, { billable: '1', rate_cents: '5000' }).rate_cents, 5000);
});

test('project changes and assignment changes write project_changed events', () => {
  const { db, clock, dana } = setup();
  const before = db.prepare("SELECT count(*) AS n FROM event WHERE type = 'project_changed'").get().n;
  A.updateProject(db, clock, dana, 'project_website', { rate: '160' });
  A.addAssignment(db, clock, dana, 'project_website', { person_id: 'person_ben' });
  A.removeAssignment(db, clock, dana, 'project_website', 'person_ben');
  const events = db.prepare("SELECT * FROM event WHERE type = 'project_changed' ORDER BY rowid").all().slice(before);
  assert.equal(events.length, 3);
  assert.deepEqual(JSON.parse(events[0].data), { action: 'updated', changes: { rate_cents: [15000, 16000] } });
  assert.equal(events[0].actor_id, 'person_dana');
  assert.equal(JSON.parse(events[1].data).action, 'assignment_added');
  assert.equal(JSON.parse(events[2].data).action, 'assignment_removed');
  // Saving with no changes writes nothing.
  A.updateProject(db, clock, dana, 'project_website', { rate: '160.00' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM event WHERE type = 'project_changed'").get().n, before + 3);
});

test('R2: removing an assignment keeps existing entries', () => {
  const { db, clock, dana } = setup();
  const n = db.prepare("SELECT count(*) AS n FROM entry WHERE person_id = 'person_lee' AND project_id = 'project_website'").get().n;
  A.removeAssignment(db, clock, dana, 'project_website', 'person_lee');
  assert.equal(db.prepare("SELECT count(*) AS n FROM entry WHERE person_id = 'person_lee' AND project_id = 'project_website'").get().n, n);
  rejects(() => A.removeAssignment(db, clock, dana, 'project_website', 'person_lee'), /isn't assigned/);
  A.addAssignment(db, clock, dana, 'project_website', { person_id: 'person_lee' });
  rejects(() => A.addAssignment(db, clock, dana, 'project_website', { person_id: 'person_lee' }), /already assigned/);
});

test('raising a budget re-arms budget warnings that are no longer reached', () => {
  const { db, clock, dana } = setup();
  A.updateProject(db, clock, dana, 'project_website', { budget_hours: '119' });
  assert.ok(A.getProject(db, 'project_website').warned_80_at, 'still at or above 80%');
  A.updateProject(db, clock, dana, 'project_website', { budget_hours: '200' });
  assert.equal(A.getProject(db, 'project_website').warned_80_at, null);
});

test('settings validation', () => {
  const { db, clock, dana } = setup();
  const s = A.updateSettings(db, clock, dana, { company_name: ' Fernway Ltd ', time_zone: 'Europe/London', reminder_weekday: 'thursday', reminder_time: '9:30' });
  assert.deepEqual([s.company_name, s.time_zone, s.reminder_weekday, s.reminder_time], ['Fernway Ltd', 'Europe/London', 'Thursday', '09:30']);
  rejects(() => A.updateSettings(db, clock, dana, { time_zone: 'Nowhere/Land' }), /time zone/);
  rejects(() => A.updateSettings(db, clock, dana, { reminder_weekday: 'Funday' }), /reminder day/);
  rejects(() => A.updateSettings(db, clock, dana, { reminder_time: '25:00' }), /Reminder time/);
  rejects(() => A.updateSettings(db, clock, dana, { company_name: '' }), /Company name is required/);
});
