// Unit tests for the pure functions in src/projects.js:
// section 6 (every row of the worked-examples table) and section 7 (the seed table).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkHandoff, checkTick, daysInStage, dueTodayTasks, overdueTasks, planProject, progress, projectStats,
} from '../src/projects.js';
import { SEED_PEOPLE, SEED_STANDARD_TASKS } from '../src/seed.js';
import { nyClock, seededDb } from './helpers.js';

const TZ = 'America/New_York';

// A pure fixture built from the section 15 constants (no database).
function fixture({ inactive = [] } = {}) {
  const people = SEED_PEOPLE.map((p) => ({ id: p.key, name: p.name, is_admin: p.admin ? 1 : 0, active: inactive.includes(p.key) ? 0 : 1 }));
  const template = { id: 'tpl-std', name: 'Implementation · standard', active: 1, updated_at: '2026-09-22T13:00:00.000Z' };
  const templateTasks = SEED_STANDARD_TASKS.map((t, i) => ({
    id: `tt${i + 1}`, template_id: template.id, stage: t.stage, position: t.position, title: t.title, description: null,
    default_owner_id: t.owner, offset_days: t.offset, visible_to_client: t.visible ? 1 : 0,
  }));
  return { people, template, templateTasks };
}

function plan(startDate, opts = {}) {
  const f = fixture(opts);
  return planProject({
    clientName: 'Ridgeway', projectName: 'Partner portal', startDate, ownerId: 'dana', today: opts.today ?? startDate,
    template: f.template, templateTasks: opts.templateTasks ?? f.templateTasks, people: f.people, existingProjects: opts.existing ?? [],
  });
}

const firstName = (id) => SEED_PEOPLE.find((p) => p.key === id).name.split(' ')[0];

test('section 6, Ridgeway · Partner portal from 2026-10-13: six tasks, owners and due dates, Internal kept', () => {
  const r = plan('2026-10-13');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.tasks.map((t) => [t.stage, t.title, firstName(t.owner_id), t.due_date, t.visible_to_client]), [
    ['kickoff', 'Confirm success criteria', 'Dana', '2026-10-14', 1],
    ['kickoff', 'Run kickoff workshop', 'Maya', '2026-10-15', 1],
    ['setup', 'Import client data', 'Sam', '2026-10-18', 1],
    ['setup', 'Verify access and permissions', 'Ben', '2026-10-19', 0],
    ['training', 'Train client champions', 'Maya', '2026-10-22', 1],
    ['training', 'Approve go-live checklist', 'Dana', '2026-10-23', 1],
  ]);
  assert.ok(r.tasks.every((t) => t.status === 'open'));
  assert.deepEqual(r.tasks.map((t) => t.position), [1, 2, 1, 2, 1, 2]);
  assert.deepEqual(r.replacedOwners, []);
  assert.deepEqual(r.warnings, []);
});

test('section 6 is deterministic and copies in stage order then position, whatever order the template rows come in', () => {
  const f = fixture();
  const shuffled = [f.templateTasks[5], f.templateTasks[2], f.templateTasks[1], f.templateTasks[4], f.templateTasks[0], f.templateTasks[3]];
  const a = plan('2026-10-13');
  const b = plan('2026-10-13', { templateTasks: shuffled });
  assert.deepEqual(b, a);
  assert.deepEqual(plan('2026-10-13'), a);
});

test('section 6, same with Ben inactive: Verify access and permissions goes to Dana, and the preview says so', () => {
  const r = plan('2026-10-13', { inactive: ['ben'] });
  assert.deepEqual(r.errors, []);
  const verify = r.tasks.find((t) => t.title === 'Verify access and permissions');
  assert.equal(verify.owner_id, 'dana');
  assert.deepEqual(r.tasks.map((t) => firstName(t.owner_id)), ['Dana', 'Maya', 'Sam', 'Dana', 'Maya', 'Dana']);
  assert.deepEqual(r.warnings, ['Ben Cho is inactive; assigned to Dana Ruiz.']);
  assert.deepEqual(r.replacedOwners, [{
    template_task_id: 'tt4', title: 'Verify access and permissions', from_id: 'ben', from_name: 'Ben Cho', to_id: 'dana', to_name: 'Dana Ruiz',
  }]);
});

test('section 6, year end: 2026-12-28 gives Dec 29, Dec 30, Jan 2, Jan 3, Jan 6, Jan 7 (2027)', () => {
  assert.deepEqual(plan('2026-12-28').tasks.map((t) => t.due_date),
    ['2026-12-29', '2026-12-30', '2027-01-02', '2027-01-03', '2027-01-06', '2027-01-07']);
});

test('section 6, leap year: 2028-02-25 gives Feb 26, Feb 27, Mar 1, Mar 2, Mar 5, Mar 6', () => {
  assert.deepEqual(plan('2028-02-25').tasks.map((t) => t.due_date),
    ['2028-02-26', '2028-02-27', '2028-03-01', '2028-03-02', '2028-03-05', '2028-03-06']);
});

test('section 6, daylight saving ends (America/New_York): 2026-10-31 gives Nov 1, 2, 5, 6, 9, 10 (never Nov 1 twice)', () => {
  // "Today" read from a New York clock on the day before the change, as the app would.
  const today = nyClock('2026-10-31', 23, 30).today(TZ);
  assert.equal(today, '2026-10-31');
  const dues = plan('2026-10-31', { today }).tasks.map((t) => t.due_date);
  assert.deepEqual(dues, ['2026-11-01', '2026-11-02', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10']);
  assert.equal(new Set(dues).size, 6);
});

test('section 6, a task added to the template after Ridgeway exists: Ridgeway keeps six, later projects get seven (R9)', () => {
  const f = fixture();
  const ridgeway = plan('2026-10-13');
  const before = JSON.stringify(ridgeway.tasks);
  const extra = { id: 'tt7', template_id: f.template.id, stage: 'setup', position: 3, title: 'Configure SSO', description: null, default_owner_id: null, offset_days: 7, visible_to_client: 1 };
  const later = plan('2026-10-13', { templateTasks: [...f.templateTasks, extra] });
  assert.equal(ridgeway.tasks.length, 6);
  assert.equal(JSON.stringify(ridgeway.tasks), before);
  assert.equal(later.tasks.length, 7);
  assert.deepEqual(later.tasks.map((t) => t.title).slice(2, 5), ['Import client data', 'Verify access and permissions', 'Configure SSO']);
  assert.equal(later.tasks[4].owner_id, 'dana', 'no default owner means the project owner');
  assert.equal(later.tasks[4].due_date, '2026-10-20');
});

test('section 6 validation: names, duplicates, real dates, active owner, usable template', () => {
  const f = fixture();
  const base = {
    clientName: 'Ridgeway', projectName: 'Partner portal', startDate: '2026-10-13', ownerId: 'dana', today: '2026-10-13',
    template: f.template, templateTasks: f.templateTasks, people: f.people, existingProjects: [],
  };
  const fields = (over) => planProject({ ...base, ...over }).errors.map((e) => e.field);
  assert.deepEqual(fields({}), []);
  assert.deepEqual(fields({ clientName: '   ' }), ['client_name']);
  assert.deepEqual(fields({ clientName: 'x'.repeat(81) }), ['client_name']);
  assert.deepEqual(fields({ clientName: 'x'.repeat(80), projectName: 'y'.repeat(100) }), []);
  assert.deepEqual(fields({ projectName: 'y'.repeat(101) }), ['name']);
  assert.deepEqual(fields({ startDate: '2026-02-30' }), ['start_date']);
  assert.deepEqual(fields({ startDate: '2020-01-01' }), [], 'past start dates are allowed');
  assert.deepEqual(fields({ ownerId: 'nobody' }), ['owner_id']);
  assert.deepEqual(fields({ people: f.people.map((p) => (p.id === 'dana' ? { ...p, active: 0 } : p)) }), ['owner_id']);
  assert.deepEqual(fields({ template: { ...f.template, active: 0 } }), ['template_id']);
  const draft = planProject({ ...base, template: { id: 'd', name: 'Enterprise · draft', active: 1 }, templateTasks: [{ id: 'x', stage: 'kickoff', position: 1, title: 'Complete security questionnaire', default_owner_id: 'ben', offset_days: 3, visible_to_client: 1 }] });
  assert.match(draft.errors[0].message, /Incomplete: needs Setup and Training tasks/);
  assert.equal(draft.tasks.length, 0);
  // Duplicate (client, project), case-insensitive, among projects that are not cancelled.
  const dup = planProject({ ...base, clientName: 'ridgeway', projectName: 'Partner Portal', existingProjects: [{ client_name: 'Ridgeway', name: 'Partner portal', status: 'active' }] });
  assert.equal(dup.errors[0].status, 409);
  assert.match(dup.errors[0].message, /Ridgeway · Partner portal already exists/);
  assert.deepEqual(fields({ existingProjects: [{ client_name: 'Ridgeway', name: 'Partner portal', status: 'cancelled' }] }), []);
  assert.deepEqual(fields({ projectName: 'Billing migration', existingProjects: [{ client_name: 'Ridgeway', name: 'Partner portal', status: 'active' }] }), []);
  // Tasks are still planned while the names are blank, for the live preview.
  assert.equal(planProject({ ...base, clientName: '', projectName: '' }).tasks.length, 6);
});

test('section 6 preview warns how many tasks will already be overdue for a past start date', () => {
  assert.deepEqual(plan('2026-10-10', { today: '2026-10-13' }).warnings, ['2 tasks will already be overdue.']);
  assert.deepEqual(plan('2026-10-11', { today: '2026-10-13' }).warnings, ['1 task will already be overdue.']);
  assert.deepEqual(plan('2026-10-12', { today: '2026-10-13' }).warnings, [], 'due today is not overdue');
});

// ---------------------------------------------------------------- section 7

function seedRows() {
  const { db, clock } = seededDb(nyClock('2026-10-13', 10, 0));
  const today = clock.today(TZ);
  const projects = db.prepare('SELECT * FROM project').all().map((r) => ({ ...r }));
  const people = new Map(db.prepare('SELECT * FROM person').all().map((p) => [p.id, p.name.split(' ')[0]]));
  const tasksOf = (id) => db.prepare('SELECT * FROM task WHERE project_id = ?').all(id).map((r) => ({ ...r }));
  const by = (client) => projects.find((p) => p.client_name === client);
  return { today, people, tasksOf, by, projects };
}

test('section 7 seed table (loaded 2026-10-13): stage, closed / all, progress, overdue (owner, days) and due today', () => {
  const { today, people, tasksOf, by } = seedRows();
  assert.equal(today, '2026-10-13');
  const expected = [
    ['Northwind', 'kickoff', 0, 6, 0, [['Confirm success criteria', 'Dana', 2], ['Run kickoff workshop', 'Maya', 1]], []],
    ['Bluebird', 'setup', 2, 6, 33, [['Import client data', 'Sam', 3], ['Verify access and permissions', 'Ben', 2]], []],
    ['Harbor Studio', 'training', 4, 6, 67, [], [['Train client champions', 'Maya']]],
    ['Kestrel', 'live', 6, 6, 100, [], []],
  ];
  for (const [client, stage, closed, total, percent, overdue, dueToday] of expected) {
    const p = by(client);
    const tasks = tasksOf(p.id);
    assert.equal(p.stage, stage, client);
    const pr = progress(tasks);
    assert.deepEqual([pr.closed, pr.total, pr.percent], [closed, total, percent], client);
    assert.deepEqual(overdueTasks(p, tasks, today).map((t) => [t.title, people.get(t.owner_id), t.days_overdue]), overdue, client);
    assert.deepEqual(dueTodayTasks(p, tasks, today).map((t) => [t.title, people.get(t.owner_id)]), dueToday, client);
  }
});

test('section 7 board header: "3 in progress · 4 overdue tasks"; days in stage from stage_started_at in team time', () => {
  const { today, tasksOf, by, projects } = seedRows();
  const stats = projects.map((p) => projectStats(p, tasksOf(p.id), today, TZ));
  const inProgress = projects.filter((p) => p.stage !== 'live' && p.status !== 'cancelled').length;
  const overdue = stats.reduce((n, s) => n + s.overdue.length, 0);
  assert.equal(`${inProgress} in progress · ${overdue} overdue tasks`, '3 in progress · 4 overdue tasks');
  assert.equal(daysInStage(by('Northwind'), today, TZ), 3);
  assert.equal(daysInStage(by('Bluebird'), today, TZ), 6);
  assert.equal(daysInStage(by('Harbor Studio'), today, TZ), 3);
  assert.equal(daysInStage(by('Kestrel'), today, TZ), 4);
  assert.equal(projectStats(by('Kestrel'), tasksOf(by('Kestrel').id), today, TZ).liveDate, '2026-10-09');
  // Days in stage is counted on team-time dates: 23:30 on Oct 13 in New York is already Oct 14 in UTC.
  assert.equal(daysInStage({ stage_started_at: '2026-10-14T03:30:00.000Z' }, '2026-10-14', TZ), 1);
  assert.equal(daysInStage({ stage_started_at: '2026-10-14T03:30:00.000Z' }, '2026-10-14', 'UTC'), 0);
});

test('section 7 walk-through on the pure functions: 2/6 = 33%, skipped counts as closed, 3/6 = 50%, gate waits', () => {
  const { today, tasksOf, by } = seedRows();
  const nw = by('Northwind');
  const tasks = tasksOf(nw.id);
  const done = tasks.map((t) => (t.stage === 'kickoff' ? { ...t, status: 'done' } : t));
  assert.equal(progress(done).percent, 33);
  assert.deepEqual(overdueTasks(nw, done, today), []);
  const dana = { id: nw.owner_id, is_admin: 1 };
  assert.equal(checkHandoff(dana, nw, done, 'kickoff'), null);
  const inSetup = { ...nw, stage: 'setup' };
  const skipped = done.map((t) => (t.title === 'Import client data' ? { ...t, status: 'skipped', skip_reason: 'Client has no legacy data' } : t));
  assert.equal(progress(skipped).percent, 50);
  assert.equal(checkHandoff(dana, inSetup, skipped).message, "Setup isn't finished: 1 open task (Verify access and permissions).");
});

test('R8 rounding and R7 on hold: half rounds up, no tasks shows 0%, on-hold tasks are never overdue', () => {
  const t = (status) => ({ status, stage: 'kickoff', position: 1, due_date: '2026-10-01' });
  assert.equal(progress([]).percent, 0);
  assert.equal(progress([t('done'), t('open')]).percent, 50);
  assert.equal(progress([t('done'), t('open'), t('open')]).percent, 33);
  assert.equal(progress([t('done'), t('skipped'), t('open')]).percent, 67);
  assert.equal(progress([t('done'), ...Array(7).fill(t('open'))]).percent, 13, '12.5 rounds up');
  assert.equal(progress([...Array(5).fill(t('done')), ...Array(195).fill(t('open'))]).percent, 3, '2.5 rounds up');
  assert.equal(overdueTasks({ status: 'on_hold' }, [t('open')], '2026-10-13').length, 0);
  assert.equal(overdueTasks({ status: 'active' }, [t('open')], '2026-10-13').length, 1);
  assert.equal(overdueTasks({ status: 'active' }, [{ ...t('open'), due_date: '2026-10-13' }], '2026-10-13').length, 0, 'due today is not overdue');
});

test('R2 / R5 rule checks: who may tick, current stage only, earlier stages locked, later ones not started', () => {
  const project = { id: 'p', owner_id: 'dana', stage: 'kickoff', status: 'active' };
  const task = { owner_id: 'maya', stage: 'kickoff', status: 'open' };
  assert.equal(checkTick({ id: 'jo' }, project, task, 'complete').status, 403);
  assert.equal(checkTick({ id: 'maya' }, project, task, 'complete'), null);
  assert.equal(checkTick({ id: 'dana' }, project, task, 'complete'), null);
  assert.equal(checkTick({ id: 'ana', is_admin: 1 }, project, task, 'complete'), null);
  assert.equal(checkTick({ id: 'maya' }, project, { ...task, stage: 'training' }, 'complete').message,
    "Training hasn't started yet. This task starts after Setup.");
  assert.equal(checkTick({ id: 'maya' }, { ...project, stage: 'setup' }, task, 'complete').message,
    'Kickoff is finished; its tasks are locked.');
  assert.match(checkTick({ id: 'maya' }, { ...project, status: 'on_hold' }, task, 'complete').message, /on hold/);
  assert.match(checkTick({ id: 'dana' }, { ...project, stage: 'live' }, { ...task, stage: 'training', status: 'done' }, 'reopen').message, /live/);
});
