'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { freshApp, personByName, skillByName } = require('./helpers');
const admin = require('../src/admin');
const { advanceClock } = require('../src/context');

const HOURS_MSG = 'Enter 0 to 24 hours a day, in steps of 0.25.';

function throwsMessage(fn, message) {
  assert.throws(fn, (err) => {
    assert.equal(err.message, message);
    assert.ok(err.status >= 400 && err.status < 500, `4xx status, got ${err.status}`);
    return true;
  });
}

function setup() {
  const { ctx } = freshApp();
  const dana = personByName(ctx, 'Dana Ruiz');
  return { ctx, dana, id: (name) => personByName(ctx, name).id };
}

test('People list: 9 active, roles and weekly hours (acceptance 1)', () => {
  const { ctx } = setup();
  const people = admin.listPeople(ctx);
  assert.equal(people.length, 9);
  assert.ok(people.every((p) => p.active));
  const by = Object.fromEntries(people.map((p) => [p.name, p]));
  assert.equal(by['Dana Ruiz'].role, 'admin');
  assert.equal(by['Dana Ruiz'].on_schedule, false);
  assert.equal(by['Ana Lima'].role, 'planner');
  assert.equal(people.filter((p) => p.role === 'member').length, 7);
  for (const n of ['Dana Ruiz', 'Ana Lima', 'Maya Chen', 'Sam Okafor', 'Lee Park', 'Tom Bennett']) {
    assert.equal(by[n].weekly_hours_label, '40 h a week', n);
  }
  assert.equal(by['Jo Park'].weekly_hours_label, '24 h a week');
  assert.equal(by['Ben Cho'].weekly_hours_label, '32 h a week');
  assert.equal(by['Priya Nair'].weekly_hours_label, '30 h a week');
});

test('Editing Priya: R3 working hours and the working-day rule (acceptance 3)', () => {
  const { ctx, dana, id } = setup();
  const priya = id('Priya Nair');
  throwsMessage(() => admin.updatePerson(ctx, dana, priya, { hours: { fri: 25 } }), HOURS_MSG);
  throwsMessage(() => admin.updatePerson(ctx, dana, priya, { hours: { fri: '6.1' } }), HOURS_MSG);
  throwsMessage(() => admin.updatePerson(ctx, dana, priya, { hours: { fri: -1 } }), HOURS_MSG);
  throwsMessage(() => admin.updatePerson(ctx, dana, priya, { hours: { fri: '' } }), HOURS_MSG);
  throwsMessage(
    () => admin.updatePerson(ctx, dana, priya, { hours: { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 } }),
    'Someone on the schedule needs at least one working day.'
  );
  assert.equal(admin.getPerson(ctx, priya).weekly_hours_label, '30 h a week', 'refused edits change nothing');
  const saved = admin.updatePerson(ctx, dana, priya, { hours: { fri: 4 } });
  assert.equal(saved.fri_minutes, 240);
  assert.equal(saved.weekly_hours_label, '28 h a week');
  // Quarter hours are fine and stored as minutes.
  assert.equal(admin.updatePerson(ctx, dana, priya, { hours: { sat: '1.25' } }).sat_minutes, 75);
});

test('Someone off the schedule may have no working days', () => {
  const { ctx, dana, id } = setup();
  const saved = admin.updatePerson(ctx, dana, id('Dana Ruiz'), { hours: { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0 } });
  assert.equal(saved.weekly_minutes, 0);
});

test('R8: unique emails, stored lower-case', () => {
  const { ctx, dana, id } = setup();
  throwsMessage(
    () => admin.createPerson(ctx, dana, { name: 'Lee Two', email: 'LEE@larkspur.example' }),
    'Someone already uses lee@larkspur.example.'
  );
  throwsMessage(
    () => admin.updatePerson(ctx, dana, id('Tom Bennett'), { email: 'Lee@Larkspur.example' }),
    'Someone already uses lee@larkspur.example.'
  );
  const p = admin.createPerson(ctx, dana, { name: '  Kim Lo ', email: ' Kim@Larkspur.Example ', title: 'Intern' });
  assert.equal(p.email, 'kim@larkspur.example');
  assert.equal(p.name, 'Kim Lo');
  assert.equal(p.role, 'member');
  assert.equal(p.on_schedule, true);
  assert.equal(p.active, true);
  assert.equal(p.weekly_hours_label, '40 h a week', 'section 5 defaults: 8 h Mon to Fri');
  assert.equal(p.created_at, ctx.now().toISOString(), 'created_at comes from the clock');
});

test('Person field validation', () => {
  const { ctx, dana } = setup();
  throwsMessage(() => admin.createPerson(ctx, dana, { name: '', email: 'a@b.co' }), admin.MSG.name);
  throwsMessage(() => admin.createPerson(ctx, dana, { name: 'x'.repeat(81), email: 'a@b.co' }), admin.MSG.name);
  throwsMessage(() => admin.createPerson(ctx, dana, { name: 'A', email: 'not-an-email' }), admin.MSG.email);
  throwsMessage(() => admin.createPerson(ctx, dana, { name: 'A', email: 'a@b.co', title: 't'.repeat(61) }), admin.MSG.title);
  throwsMessage(() => admin.createPerson(ctx, dana, { name: 'A', email: 'a@b.co', role: 'owner' }), admin.MSG.role);
  throwsMessage(() => admin.createPerson(ctx, dana, { name: 'A', email: 'a@b.co', skill_ids: ['nope'] }), admin.MSG.unknownSkill);
  const p = admin.createPerson(ctx, dana, { name: 'A', email: 'a@b.co', title: '', skill_ids: [skillByName(ctx, 'Frontend').id] });
  assert.equal(p.title, null);
  assert.deepEqual(p.skills.map((s) => s.name), ['Frontend']);
});

test('R8: deactivation and off-schedule are refused while bookings run this week or later (acceptance 5)', () => {
  const { ctx, dana, id } = setup();
  throwsMessage(
    () => admin.deactivatePerson(ctx, dana, id('Lee Park')),
    'Lee Park has 1 booking that runs this week or later. End or delete it first.'
  );
  throwsMessage(
    () => admin.updatePerson(ctx, dana, id('Ben Cho'), { on_schedule: false }),
    'Ben Cho has 2 bookings that run this week or later. End or delete them first.'
  );
  throwsMessage(() => admin.updatePerson(ctx, dana, id('Dana Ruiz'), { role: 'planner' }), 'There must be at least one active admin.');
  throwsMessage(() => admin.deactivatePerson(ctx, dana, id('Dana Ruiz')), 'There must be at least one active admin.');

  const tom = admin.deactivatePerson(ctx, dana, id('Tom Bennett'));
  assert.equal(tom.active, false);
  assert.equal(admin.listPeople(ctx).find((p) => p.name === 'Tom Bennett').active, false);
  // His booking stays.
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM booking WHERE person_id = ?').get(tom.id).n, 1);
  assert.equal(admin.reactivatePerson(ctx, dana, tom.id).active, true);
});

test('R8: bookings on lost projects do not block; the clock decides "this week"', () => {
  const { ctx, dana, id } = setup();
  // Priya has Studio website to 23 Nov, Lumen to 14 Dec and lost Pinecrest to 7 Dec.
  throwsMessage(
    () => admin.deactivatePerson(ctx, dana, id('Priya Nair')),
    'Priya Nair has 2 bookings that run this week or later. End or delete them first.'
  );
  // Move the clock past every booking: Lee's last week is 14 Dec.
  advanceClock(ctx, 35); // Wed 23 Dec, week of 21 Dec
  assert.equal(ctx.currentWeek(), '2026-12-21');
  assert.equal(admin.deactivatePerson(ctx, dana, id('Lee Park')).active, false);
});

test('There must be at least one active admin: a second admin can step down', () => {
  const { ctx, dana, id } = setup();
  admin.updatePerson(ctx, dana, id('Ana Lima'), { role: 'admin' });
  assert.equal(admin.updatePerson(ctx, dana, id('Dana Ruiz'), { role: 'member' }).role, 'member');
  throwsMessage(() => admin.updatePerson(ctx, dana, id('Ana Lima'), { role: 'planner' }), 'There must be at least one active admin.');
});

test('Skills list counts active people (acceptance 4)', () => {
  const { ctx, dana, id } = setup();
  const counts = Object.fromEntries(admin.listSkills(ctx).map((s) => [s.name, s.active_people]));
  assert.deepEqual(counts, {
    Backend: 2, Branding: 2, Copywriting: 1, Frontend: 3, Illustration: 1, 'Project management': 1, Strategy: 1, 'UI design': 2,
  });
  assert.deepEqual(admin.listSkills(ctx).map((s) => s.name), Object.keys(counts));
  admin.deactivatePerson(ctx, dana, id('Tom Bennett'));
  assert.equal(admin.listSkills(ctx).find((s) => s.name === 'Frontend').active_people, 2);
});

test('R9: skill names are unique ignoring case; delete asks and removes from everyone (acceptance 4)', () => {
  const { ctx, dana, id } = setup();
  throwsMessage(() => admin.createSkill(ctx, dana, { name: 'ui design' }), "There's already a skill called UI design.");
  throwsMessage(() => admin.createSkill(ctx, dana, { name: '  UI DESIGN ' }), "There's already a skill called UI design.");
  throwsMessage(() => admin.createSkill(ctx, dana, { name: '' }), admin.MSG.skillName);
  throwsMessage(() => admin.createSkill(ctx, dana, { name: 'x'.repeat(41) }), admin.MSG.skillName);

  const illustration = skillByName(ctx, 'Illustration');
  assert.equal(admin.skillDeleteQuestion(ctx, illustration.id).question, 'Remove Illustration from 1 person?');
  assert.equal(admin.skillDeleteQuestion(ctx, skillByName(ctx, 'Frontend').id).question, 'Remove Frontend from 3 people?');
  admin.deleteSkill(ctx, dana, illustration.id);
  assert.deepEqual(admin.getPerson(ctx, id('Jo Park')).skills.map((s) => s.name), ['UI design']);
  throwsMessage(() => admin.deleteSkill(ctx, dana, illustration.id), 'This was already deleted.');

  const added = admin.createSkill(ctx, dana, { name: 'Motion' });
  assert.equal(added.name, 'Motion');
  // Rename: changing only the case of its own name is allowed; taking another's name is not.
  assert.equal(admin.renameSkill(ctx, dana, added.id, { name: 'MOTION' }).name, 'MOTION');
  throwsMessage(() => admin.renameSkill(ctx, dana, added.id, { name: 'backend' }), "There's already a skill called Backend.");
});

test('Holidays by year and R2 / R9 checks (acceptance 6)', () => {
  const { ctx, dana } = setup();
  assert.deepEqual(
    admin.listHolidays(ctx, 2026).map((h) => `${h.label} ${h.name}`),
    ['Thu 26 Nov Thanksgiving', 'Fri 27 Nov Day after Thanksgiving', 'Fri 25 Dec Christmas Day']
  );
  assert.deepEqual(admin.listHolidays(ctx, 2027).map((h) => `${h.label} ${h.name}`), ["Fri 1 Jan 2027 New Year's Day"]);
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '2026-12-25', name: 'Again' }), "There's already a holiday on Fri 25 Dec.");
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '2027-01-01', name: 'Again' }), "There's already a holiday on Fri 1 Jan 2027.");
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '2026-02-30', name: 'Nope' }), 'Enter a real date.');
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '30/12/2026', name: 'Nope' }), 'Enter a real date.');
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '2026-12-24', name: '' }), admin.MSG.holidayName);
  throwsMessage(() => admin.createHoliday(ctx, dana, { date: '2026-12-24', name: 'n'.repeat(61) }), admin.MSG.holidayName);
  const eve = admin.createHoliday(ctx, dana, { date: '2026-12-24', name: 'Christmas Eve' });
  assert.equal(eve.label, 'Thu 24 Dec');
  admin.deleteHoliday(ctx, dana, eve.id);
  throwsMessage(() => admin.deleteHoliday(ctx, dana, eve.id), 'This was already deleted.');
  assert.ok(admin.holidayYears(ctx).includes(2027));
});

test('Changing working hours stores minutes and keeps unrelated fields', () => {
  const { ctx, dana, id } = setup();
  const before = admin.getPerson(ctx, id('Jo Park'));
  const after = admin.updatePerson(ctx, dana, before.id, { hours: { thu: 7.5 } });
  assert.equal(after.thu_minutes, 450);
  assert.equal(after.weekly_hours_label, '31.5 h a week');
  assert.deepEqual(after.skills, before.skills);
  assert.equal(after.title, before.title);
});
