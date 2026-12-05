'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules');

const people = [
  { id: 'nora', role: 'admin', active: 1 },
  { id: 'ben', role: 'member', active: 1 },
  { id: 'mia', role: 'member', active: 1 },
  { id: 'priya', role: 'member', active: 1 },
  { id: 'leo', role: 'member', active: 1 },
  { id: 'gone', role: 'member', active: 0 },
  { id: 'oldadmin', role: 'admin', active: 0 },
];
const P = Object.fromEntries(people.map((p) => [p.id, p]));
const teams = [{ id: 'sales', lead_id: 'ben' }, { id: 'product', lead_id: 'priya' }];
const company = { id: 'grow', level: 'company', team_id: null, owner_id: 'nora', cycle_id: 'q4', title: 'Grow revenue' };
const salesObj = { id: 'partners', level: 'team', team_id: 'sales', owner_id: 'ben', cycle_id: 'q4', title: 'Partners' };
const productObj = { id: 'trial', level: 'team', team_id: 'product', owner_id: 'leo', cycle_id: 'q4', title: 'Trial' };

test('admins can do everything', () => {
  for (const o of [company, salesObj, productObj]) {
    assert.equal(R.canEditObjective(P.nora, o, teams), true);
    assert.equal(R.canManageObjective(P.nora, o, teams), true);
  }
  assert.equal(R.canCreateObjective(P.nora, 'company', null, teams), true);
  assert.equal(R.canCreateObjective(P.nora, 'team', 'sales', teams), true);
  assert.equal(R.canManagePeople(P.nora), true);
  assert.equal(R.canEditSettings(P.nora), true);
});

test('team leads create and edit only their own team objectives', () => {
  assert.equal(R.canCreateObjective(P.ben, 'team', 'sales', teams), true);
  assert.equal(R.canCreateObjective(P.ben, 'team', 'product', teams), false);
  assert.equal(R.canCreateObjective(P.ben, 'company', null, teams), false);
  assert.equal(R.canEditObjective(P.ben, salesObj, teams), true);
  assert.equal(R.canManageObjective(P.ben, salesObj, teams), true);
  assert.equal(R.canEditObjective(P.ben, productObj, teams), false);
  assert.equal(R.canEditObjective(P.ben, company, teams), false);
  assert.equal(R.canManagePeople(P.ben), false);
  assert.equal(R.canEditSettings(P.ben), false);
});

test('members see everything but edit only objectives they own', () => {
  assert.equal(R.canEditObjective(P.mia, company, teams), false);
  assert.equal(R.canEditObjective(P.mia, salesObj, teams), false);
  assert.equal(R.canEditObjective(P.mia, productObj, teams), false);
  assert.equal(R.canCreateObjective(P.mia, 'team', 'sales', teams), false);
  assert.equal(R.canCreateObjective(P.mia, 'company', null, teams), false);
  // Leo owns the Product objective but is not its lead.
  assert.equal(R.canEditObjective(P.leo, productObj, teams), true);
  assert.equal(R.canManageObjective(P.leo, productObj, teams), false);
  assert.equal(R.canManagePeople(P.mia), false);
});

test('inactive people can do nothing, even inactive admins', () => {
  assert.equal(R.canEditObjective(P.oldadmin, company, teams), false);
  assert.equal(R.canCreateObjective(P.oldadmin, 'company', null, teams), false);
  assert.equal(R.canManagePeople(P.oldadmin), false);
  const goneOwns = { ...salesObj, owner_id: 'gone' };
  assert.equal(R.canEditObjective(P.gone, goneOwns, teams), false);
  assert.equal(R.canEditObjective(null, company, teams), false);
});

test('check-in permission: key result owner, objective owner, team lead or admin', () => {
  const kr = { owner_id: 'mia' };
  assert.equal(R.canCheckIn(P.mia, kr, salesObj, teams), true);
  assert.equal(R.canCheckIn(P.ben, kr, salesObj, teams), true);
  assert.equal(R.canCheckIn(P.nora, kr, salesObj, teams), true);
  assert.equal(R.canCheckIn(P.priya, kr, salesObj, teams), false);
  assert.equal(R.canCheckIn(P.mia, { owner_id: 'ben' }, company, teams), false);
});

test('closed cycles are read-only', () => {
  assert.equal(R.cycleWritableError({ name: 'Q3 2026', status: 'closed' }), 'Q3 2026 is closed.');
  assert.equal(R.cycleWritableError({ name: 'Q4 2026', status: 'active' }), null);
  assert.equal(R.cycleWritableError({ name: 'Q1 2027', status: 'planning' }), null);
});

test('R1: 1 to 5 key results, at most 5 objectives per team or company', () => {
  assert.equal(R.addKeyResultLimitError(4), null);
  assert.match(R.addKeyResultLimitError(5), /at most 5 key results/);
  assert.match(R.deleteKeyResultLimitError(1), /at least 1 key result/);
  assert.equal(R.deleteKeyResultLimitError(2), null);
  assert.equal(R.objectiveLimitError(4, 'team', 'Sales'), null);
  assert.match(R.objectiveLimitError(5, 'team', 'Sales'), /Sales already has 5 objectives/);
  assert.match(R.objectiveLimitError(5, 'company'), /company already has 5 objectives/);
});

const base = { title: 'Sign 10 new partners', owner_id: 'mia', metric: 'number', unit: 'partners', direction: 'increase', start: '0', target: '10' };
const vk = (over, ctx = {}) => R.validateKeyResult({ ...base, ...over }, { people, existing: null, hasCheckIns: false, cycleStatus: 'active', ...ctx });

test('R2: a valid key result is stored as integer hundredths', () => {
  const r = vk({});
  assert.deepEqual(r.errors, []);
  assert.equal(r.values.start_x100, 0);
  assert.equal(r.values.target_x100, 1000);
  const money = vk({ metric: 'currency', unit: 'ignored', start: '$40,000', target: '55000' });
  assert.deepEqual(money.errors, []);
  assert.equal(money.values.unit, '');
  assert.equal(money.values.target_x100, 5500000);
});

test('R2: title, active owner and a target different from the start are required', () => {
  assert.ok(vk({ title: '  ' }).errors.includes('Key result title is required.'));
  assert.ok(vk({ owner_id: 'gone' }).errors.includes('Choose a key result owner who is active.'));
  assert.ok(vk({ owner_id: 'nobody' }).errors.includes('Choose a key result owner who is active.'));
  assert.ok(vk({ start: '5', target: '5' }).errors.includes('The target must be different from the start.'));
  assert.ok(vk({ start: '5', target: '5.00' }).errors.includes('The target must be different from the start.'));
});

test('R2: percent values are between 0 and 100', () => {
  assert.equal(vk({ metric: 'percent', start: '8', target: '12' }).errors.length, 0);
  assert.ok(vk({ metric: 'percent', start: '8', target: '120' }).errors.some((e) => /between 0 and 100/.test(e)));
  assert.ok(vk({ metric: 'percent', start: '-1', target: '12' }).errors.some((e) => /between 0 and 100/.test(e)));
});

test('direction must agree with start and target (section 13)', () => {
  assert.ok(vk({ direction: 'decrease', start: '2', target: '6' }).errors.includes('For lower is better, the target must be below the start.'));
  assert.ok(vk({ direction: 'increase', start: '6', target: '2' }).errors.includes('For higher is better, the target must be above the start.'));
  assert.deepEqual(vk({ direction: 'decrease', start: '6', target: '2' }).errors, []);
  assert.ok(vk({ direction: 'sideways' }).errors.some((e) => /Choose a direction/.test(e)));
});

test('milestones are always 0 -> 100 and increase', () => {
  const r = vk({ metric: 'milestone', direction: 'decrease', start: 'x', target: 'y', unit: 'pages' });
  assert.deepEqual(r.errors, []);
  assert.equal(r.values.direction, 'increase');
  assert.equal(r.values.start_x100, 0);
  assert.equal(r.values.target_x100, 100);
  assert.equal(r.values.unit, '');
});

test('metric cannot change after check-ins exist', () => {
  const existing = { metric: 'number', start_x100: 0, target_x100: 1000, unit: 'partners' };
  const r = vk({ metric: 'percent' }, { existing, hasCheckIns: true, cycleStatus: 'planning' });
  assert.ok(r.errors.some((e) => /metric can't be changed after check-ins/.test(e)));
  const ok = vk({ metric: 'percent' }, { existing, hasCheckIns: false, cycleStatus: 'planning' });
  assert.ok(!ok.errors.some((e) => /metric/.test(e)));
});

test('in an active cycle start and target changes need a reason (R5); planning allows them', () => {
  const existing = { metric: 'number', start_x100: 0, target_x100: 1000, unit: 'partners' };
  assert.ok(vk({ target: '12' }, { existing, cycleStatus: 'active' }).errors.some((e) => /needs a reason/.test(e)));
  assert.deepEqual(vk({ target: '10', title: 'Renamed' }, { existing, cycleStatus: 'active' }).errors, []);
  assert.deepEqual(vk({ target: '12' }, { existing, cycleStatus: 'planning' }).errors, []);
});

test('R6: team objectives align only to a company objective in the same cycle', () => {
  const objectivesById = new Map([
    ['grow', company], ['partners', salesObj], ['old', { id: 'old', level: 'company', cycle_id: 'q3' }],
  ]);
  const ctx = { level: 'team', cycleId: 'q4', people, objectivesById };
  assert.equal(R.validateObjective({ title: 'X', owner_id: 'ben', aligned_to_id: 'grow' }, ctx).values.aligned_to_id, 'grow');
  assert.equal(R.validateObjective({ title: 'X', owner_id: 'ben', aligned_to_id: '' }, ctx).values.aligned_to_id, null);
  assert.ok(R.validateObjective({ title: 'X', owner_id: 'ben', aligned_to_id: 'old' }, ctx).errors.some((e) => /same cycle/.test(e)));
  assert.ok(R.validateObjective({ title: 'X', owner_id: 'ben', aligned_to_id: 'partners' }, ctx).errors.some((e) => /same cycle/.test(e)));
  assert.ok(R.validateObjective({ title: 'X', owner_id: 'nora', aligned_to_id: 'grow' }, { ...ctx, level: 'company' }).errors.some((e) => /Only team objectives/.test(e)));
  assert.ok(R.validateObjective({ title: '', owner_id: 'gone' }, ctx).errors.length === 2);
});

test('R6: deleting a company objective with aligned team objectives is refused', () => {
  const keep = { id: 'keep', level: 'company', title: 'Keep customers longer' };
  assert.equal(R.deleteObjectiveAlignmentError(keep, [{ title: 'Answer customers faster' }]),
    '"Keep customers longer" can\'t be deleted because Answer customers faster is aligned to it.');
  assert.equal(R.deleteObjectiveAlignmentError(keep, []), null);
});

test('people, teams and settings validation', () => {
  const pv = R.validatePerson({ name: 'Ana', email: ' ANA@Fernway.Example ', role: 'member', team_id: 'sales' }, { teamIds: ['sales'] });
  assert.deepEqual(pv.errors, []);
  assert.equal(pv.values.email, 'ana@fernway.example');
  assert.ok(R.validatePerson({ name: 'Ana', email: 'ana@x.io', role: 'boss' }, { teamIds: [] }).errors.some((e) => /role/.test(e)));
  assert.ok(R.validatePerson({ name: 'Ana', email: 'ana@x.io', role: 'member' }, { teamIds: [], emailTakenBy: 'p1' }).errors.some((e) => /already uses/.test(e)));
  assert.ok(R.validateTeam({ name: 'Sales' }, { nameTakenBy: 'sales', people }).errors.some((e) => /already a team/.test(e)));
  assert.ok(R.validateTeam({ name: 'Ops', lead_id: 'gone' }, { people }).errors.some((e) => /lead who is active/.test(e)));
  const T = require('../src/time');
  const sv = (o) => R.validateSettings({ company_name: 'Fernway', time_zone: 'America/New_York', reminder_day: 'Monday', reminder_time: '09:00', summary_day: 'Friday', summary_time: '16:00', ...o }, { isValidTimeZone: T.isValidTimeZone, weekdays: T.WEEKDAYS });
  assert.deepEqual(sv({}).errors, []);
  assert.equal(sv({ time_zone: 'Nowhere/Land' }).errors.length, 1);
  assert.equal(sv({ reminder_time: '25:00' }).errors.length, 1);
  assert.equal(sv({ summary_day: 'Someday' }).errors.length, 1);
});
