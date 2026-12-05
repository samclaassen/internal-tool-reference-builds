import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

const tasksOf = (id) => t.db.prepare('SELECT * FROM task WHERE onboarding_id = ? ORDER BY rowid').all(id);

test('settings from section 14', () => {
  const s = t.db.prepare('SELECT * FROM settings').get();
  assert.equal(s.company_name, 'Fernway');
  assert.equal(s.time_zone, 'America/New_York');
  assert.equal(s.it_owner_id, 'per_ben');
  assert.equal(s.people_owner_id, 'per_dana');
  assert.equal(s.digest_hour, 8);
});

test('people, managers and start dates', () => {
  const people = t.db.prepare('SELECT * FROM person ORDER BY name').all();
  assert.equal(people.length, 9);
  const by = Object.fromEntries(people.map((p) => [p.name, p]));
  assert.equal(by['Dana Ruiz'].is_people_team, 1);
  assert.equal(people.filter((p) => p.is_people_team).length, 1);
  assert.equal(by['Priya Nair'].start_date, '2026-10-26');
  assert.equal(by['Priya Nair'].manager_id, 'per_sam');
  assert.equal(by['Leo Grant'].start_date, '2026-10-05');
  assert.equal(by['Leo Grant'].manager_id, 'per_maya');
  assert.equal(by['Kai Brooks'].start_date, '2026-11-02');
  assert.equal(by['Kai Brooks'].manager_id, 'per_dana');
  for (const p of people) assert.equal(p.email, p.email.toLowerCase());
});

test('templates: Standard has 14 tasks, Sales 2, Design 1', () => {
  const rows = t.db.prepare(`SELECT t.name, t.kind, COUNT(tt.id) AS n, SUM(tt.is_check_in) AS checkins FROM template t
    LEFT JOIN template_task tt ON tt.template_id = t.id GROUP BY t.id ORDER BY t.name`).all();
  assert.deepEqual(rows.map((r) => [r.name, r.kind, r.n, r.checkins]), [['Design', 'add_on', 1, 0], ['Sales', 'add_on', 2, 0], ['Standard', 'base', 14, 3]]);
});

test('Priya: Standard + Sales, buddy Ana, upcoming, only the welcome email done', () => {
  const o = t.db.prepare("SELECT * FROM onboarding WHERE id = 'onb_priya'").get();
  assert.equal(o.status, 'upcoming');
  assert.equal(o.buddy_id, 'per_ana');
  assert.equal(o.manager_id, 'per_sam');
  assert.deepEqual(JSON.parse(o.template_names), ['Standard', 'Sales']);
  const tasks = tasksOf('onb_priya');
  assert.equal(tasks.length, 16);
  const done = tasks.filter((x) => x.status === 'done');
  assert.deepEqual(done.map((x) => x.title), ['Send welcome email and first-week schedule']);
  assert.equal(done[0].done_by, 'per_sam');
  const owner = (title) => tasks.find((x) => x.title === title).owner_id;
  assert.equal(owner('Order laptop'), 'per_ben');
  assert.equal(owner('Add to payroll and benefits'), 'per_dana');
  assert.equal(owner('Shadow three sales calls'), 'per_ana');
  assert.equal(owner('CRM training'), 'per_priya');
  assert.equal(tasks.find((x) => x.title === 'Prepare desk or ship equipment').due_date, '2026-10-23');
  assert.equal(tasks.find((x) => x.title === '90-day review').due_date, '2027-01-22');
});

test('Leo: in progress, everything due before the seed day done except two overdue tasks', () => {
  const o = t.db.prepare("SELECT * FROM onboarding WHERE id = 'onb_leo'").get();
  assert.equal(o.status, 'in_progress');
  assert.equal(o.buddy_id, 'per_jo');
  assert.deepEqual(JSON.parse(o.template_names), ['Standard', 'Design']);
  const tasks = tasksOf('onb_leo');
  assert.equal(tasks.length, 15);
  const overdue = tasks.filter((x) => x.status === 'open' && x.due_date < '2026-10-13');
  assert.deepEqual(overdue.map((x) => [x.title, x.due_date]).sort(), [['Complete security training', '2026-10-09'], ['Set 30-60-90 day goals', '2026-10-09']]);
  for (const x of tasks.filter((y) => y.due_date >= '2026-10-13')) assert.equal(x.status, 'open');
  assert.equal(tasks.find((x) => x.title === 'Design system walkthrough').status, 'done');
  for (const x of tasks.filter((y) => y.status === 'done')) {
    assert.equal(x.done_by, x.owner_id);
    assert.ok(x.done_at < '2026-10-13');
  }
});

test('Kai: Standard, buddy Jo, upcoming, all open', () => {
  const o = t.db.prepare("SELECT * FROM onboarding WHERE id = 'onb_kai'").get();
  assert.equal(o.status, 'upcoming');
  assert.equal(o.buddy_id, 'per_jo');
  assert.equal(o.manager_id, 'per_dana');
  const tasks = tasksOf('onb_kai');
  assert.equal(tasks.length, 14);
  assert.ok(tasks.every((x) => x.status === 'open'));
  assert.equal(tasks.find((x) => x.title === 'Coffee with your buddy').owner_id, 'per_jo');
});

test('events: one created event per onboarding plus task_done events; append-only', () => {
  const created = t.db.prepare("SELECT onboarding_id FROM event WHERE type = 'created' ORDER BY onboarding_id").all();
  assert.deepEqual(created.map((e) => e.onboarding_id), ['onb_kai', 'onb_leo', 'onb_priya']);
  const doneTasks = t.db.prepare("SELECT COUNT(*) AS n FROM task WHERE status = 'done'").get().n;
  const doneEvents = t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE type = 'task_done'").get().n;
  assert.equal(doneEvents, doneTasks);
  assert.throws(() => t.db.prepare("UPDATE event SET type = 'completed'").run(), /append-only/);
  assert.throws(() => t.db.prepare('DELETE FROM event').run(), /append-only/);
});

test('the database enforces section 5 constraints', () => {
  assert.throws(() => t.db.prepare("INSERT INTO template_task (id, template_id, title, owner_role, offset_days, is_check_in, position) VALUES ('x', 'tpl_sales', 'T', 'it', 121, 0, 9)").run(), /CHECK/);
  assert.throws(() => t.db.prepare("INSERT INTO template_task (id, template_id, title, owner_role, offset_days, is_check_in, position) VALUES ('x', 'tpl_sales', 'T', 'boss', 1, 0, 9)").run(), /CHECK/);
  assert.throws(() => t.db.prepare("INSERT INTO person (id, name, email) VALUES ('x', 'X', 'Upper@fernway.com')").run(), /CHECK/);
  assert.throws(() => t.db.prepare("INSERT INTO person (id, name, email) VALUES ('x', 'X', 'ben.cho@fernway.com')").run(), /UNIQUE/);
  assert.throws(() => t.db.prepare("UPDATE task SET skip_reason = 'no' WHERE id = 'tsk_kai_01'").run(), /CHECK/);
  assert.throws(() => t.db.prepare("UPDATE task SET check_in_note = 'A good note' WHERE id = 'tsk_kai_01'").run(), /CHECK/); // not a check-in
  assert.throws(() => t.db.prepare("INSERT INTO digest_run (person_id, date) VALUES ('per_ben', '2026-10-13'), ('per_ben', '2026-10-13')").run(), /UNIQUE|PRIMARY/);
  assert.throws(() => t.db.prepare("UPDATE settings SET digest_hour = 24").run(), /CHECK/);
});

test('the development clock starts at 08:00 on the seed day, team time', () => {
  const local = t.app.clock.local();
  assert.equal(local.date, '2026-10-13');
  assert.equal(local.time, '08:00');
  assert.equal(t.app.clock.today(), '2026-10-13');
});
