import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as svc from '../src/services.js';
import { AppError } from '../src/validate.js';
import { byEmail, nyClock, seededDb } from './helpers.js';

function tplByName(db, name) {
  return svc.listTemplates(db).find((t) => t.name === name);
}

test('R10 labels: Usable, Incomplete with missing stages, Inactive', () => {
  const { db } = seededDb();
  const std = tplByName(db, 'Implementation · standard');
  const draft = tplByName(db, 'Enterprise · draft');
  assert.equal(svc.templateStatus(std, svc.templateTasks(db, std.id)).label, 'Usable');
  const st = svc.templateStatus(draft, svc.templateTasks(db, draft.id));
  assert.equal(st.status, 'incomplete');
  assert.equal(st.label, 'Incomplete: needs Setup and Training tasks');
  assert.equal(svc.templateStatus({ active: 1 }, []).label, 'Incomplete: needs Kickoff, Setup and Training tasks');
  assert.equal(svc.templateStatus({ active: 1 }, [{ stage: 'kickoff' }, { stage: 'training' }]).label, 'Incomplete: needs Setup tasks');
  const inactive = svc.templateStatus({ active: 0 }, svc.templateTasks(db, std.id));
  assert.equal(inactive.status, 'inactive');
  assert.equal(inactive.usable, false);
});

test('template name: 1 to 80 characters, unique case-insensitively, trimmed', () => {
  const { db, clock } = seededDb();
  assert.throws(() => svc.createTemplate(db, clock, { name: 'implementation · STANDARD' }),
    (e) => e instanceof AppError && e.status === 409 && /already exists/.test(e.message));
  assert.throws(() => svc.createTemplate(db, clock, { name: '   ' }), /required/);
  assert.throws(() => svc.createTemplate(db, clock, { name: 'x'.repeat(81) }), /1 to 80/);
  const t = svc.createTemplate(db, clock, { name: `  ${'y'.repeat(80)}  `, description: '  hi  ' });
  assert.equal(t.name, 'y'.repeat(80));
  assert.equal(t.description, 'hi');
  assert.throws(() => svc.createTemplate(db, clock, { name: 'Ok', description: 'd'.repeat(501) }), /at most 500/);
  // Renaming onto another template's name is refused; keeping your own name (any case) is fine.
  const std = tplByName(db, 'Implementation · standard');
  assert.throws(() => svc.updateTemplate(db, clock, t.id, { name: 'ENTERPRISE · DRAFT' }), /already exists/);
  assert.equal(svc.updateTemplate(db, clock, std.id, { name: 'IMPLEMENTATION · standard', active: '1' }).name, 'IMPLEMENTATION · standard');
  // Non-ASCII case folding is handled too.
  svc.createTemplate(db, clock, { name: 'Échec' });
  assert.throws(() => svc.createTemplate(db, clock, { name: 'éCHEC' }), /already exists/);
});

test('template task limits: offset 0..365 whole days, title 1..160, description <= 1000', () => {
  const { db, clock } = seededDb();
  const std = tplByName(db, 'Implementation · standard');
  const base = { stage: 'setup', title: 'Extra', offset_days: '365' };
  const added = svc.addTemplateTask(db, clock, std.id, base);
  assert.equal(added.offset_days, 365);
  assert.equal(added.position, 3);
  assert.equal(added.default_owner_id, null);
  assert.equal(added.visible_to_client, 1);
  for (const bad of ['366', '-1', '2.5', 'abc', '']) {
    assert.throws(() => svc.addTemplateTask(db, clock, std.id, { ...base, offset_days: bad }), /0 to 365/, bad);
  }
  assert.equal(svc.addTemplateTask(db, clock, std.id, { ...base, offset_days: '0' }).offset_days, 0);
  assert.throws(() => svc.addTemplateTask(db, clock, std.id, { ...base, title: 't'.repeat(161) }), /1 to 160/);
  assert.throws(() => svc.addTemplateTask(db, clock, std.id, { ...base, title: ' ' }), /required/);
  assert.throws(() => svc.addTemplateTask(db, clock, std.id, { ...base, description: 'd'.repeat(1001) }), /at most 1000/);
  assert.throws(() => svc.addTemplateTask(db, clock, std.id, { ...base, stage: 'live' }), /Stage/);
  const internal = svc.addTemplateTask(db, clock, std.id, { ...base, internal: '1' });
  assert.equal(internal.visible_to_client, 0);
});

test('template tasks: default owner must be active; edit, move, remove keep positions tidy', () => {
  const { db, clock } = seededDb();
  const std = tplByName(db, 'Implementation · standard');
  const lee = byEmail(db, 'lee');
  svc.setPersonActive(db, byEmail(db, 'dana'), lee.id, false);
  assert.throws(() => svc.addTemplateTask(db, clock, std.id, { stage: 'kickoff', title: 'X', offset_days: '1', default_owner_id: lee.id }), /inactive/);

  const tasks = svc.templateTasks(db, std.id);
  const verify = tasks.find((t) => t.title === 'Verify access and permissions');
  // An inactive default owner already set can be kept while editing other fields.
  const ben = byEmail(db, 'ben');
  svc.setPersonActive(db, byEmail(db, 'dana'), ben.id, false);
  const kept = svc.updateTemplateTask(db, clock, std.id, verify.id, {
    stage: 'setup', title: 'Verify access', offset_days: '6', default_owner_id: ben.id, internal: '1',
  });
  assert.equal(kept.default_owner_id, ben.id);
  assert.equal(kept.title, 'Verify access');

  const imp = tasks.find((t) => t.title === 'Import client data');
  svc.moveTemplateTask(db, clock, std.id, imp.id, 'down');
  let setup = svc.templateTasks(db, std.id).filter((t) => t.stage === 'setup');
  assert.deepEqual(setup.map((t) => [t.title, t.position]), [['Verify access', 1], ['Import client data', 2]]);
  svc.moveTemplateTask(db, clock, std.id, imp.id, 'down'); // already last: no-op
  setup = svc.templateTasks(db, std.id).filter((t) => t.stage === 'setup');
  assert.deepEqual(setup.map((t) => t.position), [1, 2]);

  // Moving a task to another stage puts it at the end there and renumbers the old stage.
  svc.updateTemplateTask(db, clock, std.id, verify.id, { stage: 'training', title: 'Verify access', offset_days: '6', internal: '1' });
  const training = svc.templateTasks(db, std.id).filter((t) => t.stage === 'training');
  assert.deepEqual(training.map((t) => [t.title, t.position]), [['Train client champions', 1], ['Approve go-live checklist', 2], ['Verify access', 3]]);
  assert.deepEqual(svc.templateTasks(db, std.id).filter((t) => t.stage === 'setup').map((t) => t.position), [1]);

  svc.removeTemplateTask(db, clock, std.id, imp.id);
  const st = svc.templateStatus(std, svc.templateTasks(db, std.id));
  assert.equal(st.label, 'Incomplete: needs Setup tasks');
});

test('editing a template touches updated_at and never changes existing projects (R9)', () => {
  const clock = nyClock('2026-10-13');
  const { db } = seededDb(clock);
  const std = tplByName(db, 'Implementation · standard');
  const before = db.prepare('SELECT COUNT(*) n FROM task').get().n;
  clock.moveHours(1);
  svc.addTemplateTask(db, clock, std.id, { stage: 'kickoff', title: 'New step', offset_days: '3' });
  svc.updateTemplate(db, clock, std.id, { name: 'Implementation · v2', active: '0' });
  const after = tplByName(db, 'Implementation · v2');
  assert.notEqual(after.updated_at, std.updated_at);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM task').get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM project WHERE template_name = 'Implementation · standard'").get().n, 4);
});

test('template live example: due = today + offset, owner = default owner if active', () => {
  const { db } = seededDb();
  const std = tplByName(db, 'Implementation · standard');
  const ex = svc.templateExample(db, std.id, '2026-10-13');
  assert.deepEqual(ex.map((e) => [e.title, e.ownerName, e.dueLabel]), [
    ['Confirm success criteria', 'Dana Ruiz', 'Oct 14'],
    ['Run kickoff workshop', 'Maya Chen', 'Oct 15'],
    ['Import client data', 'Sam Okafor', 'Oct 18'],
    ['Verify access and permissions', 'Ben Cho', 'Oct 19'],
    ['Train client champions', 'Maya Chen', 'Oct 22'],
    ['Approve go-live checklist', 'Dana Ruiz', 'Oct 23'],
  ]);
  assert.equal(ex[3].internal, true);
  svc.setPersonActive(db, byEmail(db, 'dana'), byEmail(db, 'ben').id, false);
  assert.equal(svc.templateExample(db, std.id, '2026-10-13')[3].ownerName, null); // goes to the project owner
});

test('people: required fields, unique email case-insensitively, admin safeguards', () => {
  const { db } = seededDb();
  const dana = byEmail(db, 'dana');
  assert.throws(() => svc.createPerson(db, { name: 'Dup', email: 'DANA@Copperline.example' }), /already uses/);
  assert.throws(() => svc.createPerson(db, { name: '', email: 'x@copperline.example' }), /Name is required/);
  assert.throws(() => svc.createPerson(db, { name: 'X', email: 'not-an-email' }), /valid email/);
  const p = svc.createPerson(db, { name: '  Pat Lee ', email: ' Pat@Copperline.example ', title: '' });
  assert.equal(p.name, 'Pat Lee');
  assert.equal(p.email, 'Pat@Copperline.example');
  assert.equal(p.title, null);
  assert.equal(p.is_admin, 0);
  assert.equal(p.active, 1);
  assert.equal(svc.findActivePersonByEmail(db, 'pat@COPPERLINE.example').id, p.id);

  assert.throws(() => svc.setPersonActive(db, dana, dana.id, false), /yourself/);
  const ana = byEmail(db, 'ana');
  svc.updatePerson(db, dana, ana.id, { name: ana.name, email: ana.email, title: ana.title, is_admin: '' });
  assert.throws(() => svc.updatePerson(db, dana, dana.id, { name: dana.name, email: dana.email }), /at least one active admin/);

  const lee = byEmail(db, 'lee');
  svc.setPersonActive(db, dana, lee.id, false);
  assert.equal(svc.findActivePersonByEmail(db, lee.email), null);
  assert.ok(!svc.listPeople(db, { activeOnly: true }).some((x) => x.id === lee.id));
  svc.setPersonActive(db, dana, lee.id, true);
  assert.ok(svc.listPeople(db, { activeOnly: true }).some((x) => x.id === lee.id));
});

test('workload counts: open tasks owned and active/on-hold projects owned (Live excluded)', () => {
  const { db } = seededDb();
  assert.deepEqual(svc.personWorkload(db, byEmail(db, 'dana').id), { openTasks: 4, projects: 1 });
  assert.deepEqual(svc.personWorkload(db, byEmail(db, 'ben').id), { openTasks: 2, projects: 0 });
  assert.deepEqual(svc.personWorkload(db, byEmail(db, 'lee').id), { openTasks: 0, projects: 0 });
});

test('settings: company name required, time zone must be IANA', () => {
  const { db } = seededDb();
  assert.throws(() => svc.updateSettings(db, { company_name: ' ', time_zone: 'UTC' }), /required/);
  assert.throws(() => svc.updateSettings(db, { company_name: 'Acme', time_zone: 'Nowhere/City' }), /IANA/);
  const s = svc.updateSettings(db, { company_name: ' Acme ', time_zone: 'Europe/Berlin' });
  assert.equal(s.company_name, 'Acme');
  assert.equal(s.time_zone, 'Europe/Berlin');
  assert.equal(svc.updateSettings(db, { company_name: 'Acme', time_zone: '' }).time_zone, 'UTC');
});
