// Server-side rules for Phase 3 actions: put on hold, resume with the proposed shift, shift
// dates and cancel (section 8, R17, R18), and R16 deactivation with "Reassign all to…".
// Every refusal changes nothing; every success writes exactly one Event (R14), or one per
// affected project for Reassign all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ps from '../src/projectService.js';
import * as life from '../src/lifecycle.js';
import * as people from '../src/people.js';
import * as svc from '../src/services.js';
import { planShift, overdueTasks } from '../src/projects.js';
import { AppError } from '../src/validate.js';
import { byEmail, nyClock, seededDb } from './helpers.js';

const proj = (db, client) => ({ ...db.prepare('SELECT * FROM project WHERE client_name = ?').get(client) });
const task = (db, projectId, title) => ({ ...db.prepare('SELECT * FROM task WHERE project_id = ? AND title = ?').get(projectId, title) });
const count = (db, table, where = '1', ...args) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n);
const dues = (db, projectId) => Object.fromEntries(db.prepare('SELECT title, due_date FROM task WHERE project_id = ?').all(projectId).map((r) => [r.title, r.due_date]));

function snapshot(db) {
  const out = {};
  for (const t of ['project', 'task', 'handoff', 'event', 'notification', 'person']) out[t] = JSON.stringify(db.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
  return out;
}

function refused(db, fn, pattern, status) {
  const before = snapshot(db);
  assert.throws(fn, (e) => {
    assert.ok(e instanceof AppError, e.stack);
    if (pattern) assert.match(e.message, pattern);
    if (status) assert.equal(e.status, status, e.message);
    return true;
  });
  assert.deepEqual(snapshot(db), before, 'a refused action changes nothing');
}

function oneEvent(db, type, fn) {
  const before = count(db, 'event');
  const out = fn();
  assert.equal(count(db, 'event'), before + 1, `exactly one event for ${type}`);
  assert.equal(db.prepare('SELECT type FROM event ORDER BY rowid DESC LIMIT 1').get().type, type);
  return out;
}

function newNotes(db, since) {
  return db.prepare('SELECT n.*, p.name AS person_name FROM notification n JOIN person p ON p.id = n.person_id ORDER BY n.rowid').all().slice(since).map((r) => ({ ...r }));
}

test('put on hold: owner or admin, reason of 3+ characters; tasks freeze, nothing overdue, planning still works (R18)', () => {
  const { db, clock } = seededDb();
  const [sam, ben, jo, dana, lee] = ['sam', 'ben', 'jo', 'dana', 'lee'].map((k) => byEmail(db, k));
  const bb = proj(db, 'Bluebird');
  refused(db, () => life.putOnHold(db, clock, jo, bb.id, { reason: 'Budget' }), /Only the project owner or an admin/, 403);
  refused(db, () => life.putOnHold(db, clock, sam, bb.id, { reason: ' ab ' }), /at least 3 characters/, 400);

  const n0 = count(db, 'notification');
  const held = oneEvent(db, 'put_on_hold', () => life.putOnHold(db, clock, sam, bb.id, { reason: 'Client paused for budget review' }));
  assert.equal(held.status, 'on_hold');
  assert.equal(held.on_hold_since, clock.nowIso());
  assert.equal(held.hold_reason, 'Client paused for budget review');
  const ev = db.prepare("SELECT * FROM event WHERE type = 'put_on_hold'").get();
  assert.equal(ev.comment, 'Client paused for budget review');
  // Ben, Maya and Dana (open-task owners) get it; Sam (the actor and owner) does not.
  const notes = newNotes(db, n0);
  assert.deepEqual(notes.map((n) => n.person_name).sort(), ['Ben Cho', 'Dana Ruiz', 'Maya Chen']);
  assert.ok(notes.every((n) => n.kind === 'on_hold' && n.status === 'queued' && n.project_id === bb.id));
  assert.equal(notes[0].body, 'Sam Okafor put Bluebird · Analytics rollout on hold. Reason: Client paused for budget review.');

  refused(db, () => life.putOnHold(db, clock, sam, bb.id, { reason: 'Again please' }), /already on hold/, 409);
  // No overdue while on hold (R7, R18).
  assert.deepEqual(overdueTasks(held, ps.getTasks(db, bb.id), clock.today('America/New_York')), []);
  // Tasks can't be completed or reopened; no handoff.
  refused(db, () => ps.completeTask(db, clock, ben, bb.id, task(db, bb.id, 'Verify access and permissions').id), /on hold/, 409);
  refused(db, () => ps.completeTask(db, clock, dana, bb.id, task(db, bb.id, 'Import client data').id), /on hold/, 409);
  refused(db, () => ps.handOff(db, clock, sam, bb.id, { to_owner_id: sam.id }), /on hold/, 409);
  // Planning still works: edit, add, skip, unskip, shift dates, change owner.
  oneEvent(db, 'task_updated', () => ps.editTask(db, clock, sam, bb.id, task(db, bb.id, 'Verify access and permissions').id, { title: 'Verify access' }));
  oneEvent(db, 'task_added', () => ps.addTask(db, clock, sam, bb.id, { stage: 'setup', title: 'Extra check', due_date: '2026-10-20' }));
  oneEvent(db, 'task_skipped', () => ps.skipTask(db, clock, sam, bb.id, task(db, bb.id, 'Extra check').id, { reason: 'Not needed' }));
  oneEvent(db, 'task_unskipped', () => ps.unskipTask(db, clock, sam, bb.id, task(db, bb.id, 'Extra check').id));
  oneEvent(db, 'dates_shifted', () => life.shiftDates(db, clock, sam, bb.id, { days: '1' }));
  oneEvent(db, 'owner_changed', () => ps.changeOwner(db, clock, sam, bb.id, { owner_id: lee.id }));
  // Lee is the owner now; Sam can no longer resume it.
  refused(db, () => life.resumeProject(db, clock, sam, bb.id, { days: '0' }), /Only the project owner or an admin/, 403);
});

test('resume proposes the whole days on hold; accepting moves every open due date; 0 and other values work (R18)', () => {
  const clock = nyClock('2026-10-13', 10, 0);
  const { db } = seededDb(clock);
  const [sam, dana] = ['sam', 'dana'].map((k) => byEmail(db, k));
  const bb = proj(db, 'Bluebird');
  life.putOnHold(db, clock, sam, bb.id, { reason: 'Client paused for budget review' });
  const before = dues(db, bb.id);
  clock.moveDays(5, 'America/New_York');
  assert.equal(life.resumeProposal(db, clock, proj(db, 'Bluebird')), 5);
  refused(db, () => life.resumeProject(db, clock, sam, bb.id, { days: '2.5' }), /whole number/, 400);
  refused(db, () => life.resumeProject(db, clock, sam, bb.id, { days: '-10' }), /before the start date.*Nothing moved/, 409);
  refused(db, () => life.resumeProject(db, clock, sam, bb.id, { days: '366' }), /−365 to 365/, 400);

  const n0 = count(db, 'notification');
  const resumed = oneEvent(db, 'resumed', () => life.resumeProject(db, clock, sam, bb.id, { days: '5' }));
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.on_hold_since, null);
  assert.equal(resumed.hold_reason, null);
  const after = dues(db, bb.id);
  assert.deepEqual(after, {
    'Confirm success criteria': before['Confirm success criteria'], // done: unchanged
    'Run kickoff workshop': before['Run kickoff workshop'],
    'Import client data': '2026-10-15',
    'Verify access and permissions': '2026-10-16',
    'Train client champions': '2026-10-19',
    'Approve go-live checklist': '2026-10-20',
  });
  const ev = JSON.parse(db.prepare("SELECT data FROM event WHERE type = 'resumed'").get().data);
  assert.equal(ev.proposed_days, 5);
  assert.equal(ev.shift_days, 5);
  assert.equal(ev.moved.length, 4);
  // Two overdue again (3 days and 2 days) on Oct 18.
  const od = overdueTasks(resumed, ps.getTasks(db, bb.id), clock.today('America/New_York'));
  assert.deepEqual(od.map((t) => [t.title, t.days_overdue]), [['Import client data', 3], ['Verify access and permissions', 2]]);
  const notes = newNotes(db, n0);
  assert.deepEqual(notes.map((n) => n.person_name).sort(), ['Ben Cho', 'Dana Ruiz', 'Maya Chen']);
  assert.ok(notes.every((n) => n.kind === 'resumed'));
  assert.equal(notes[0].body, 'Sam Okafor resumed Bluebird · Analytics rollout. Open due dates moved 5 days later.');
  refused(db, () => life.resumeProject(db, clock, sam, bb.id, {}), /not on hold/, 409);

  // Resume with 0: dates stay; an admin may resume someone else's project.
  life.putOnHold(db, clock, sam, bb.id, { reason: 'Second pause' });
  clock.moveDays(2, 'America/New_York');
  const n1 = count(db, 'notification');
  oneEvent(db, 'resumed', () => life.resumeProject(db, clock, dana, bb.id, { days: '0' }));
  assert.deepEqual(dues(db, bb.id), after);
  assert.match(newNotes(db, n1)[0].body, /Due dates did not move\.$/);
  // Left out, days defaults to the proposal.
  life.putOnHold(db, clock, sam, bb.id, { reason: 'Third pause' });
  clock.moveDays(1, 'America/New_York');
  life.resumeProject(db, clock, sam, bb.id, {});
  assert.equal(dues(db, bb.id)['Import client data'], '2026-10-16');
});

test('shift dates (R17): owner or admin; whole days −365..365 but not 0; only open tasks move; nothing moves if one lands before the start', () => {
  const { db, clock } = seededDb();
  const [sam, jo, dana] = ['sam', 'jo', 'dana'].map((k) => byEmail(db, k));
  const bb = proj(db, 'Bluebird'); // start Oct 5; open: Import Oct 10, Verify Oct 11, Train Oct 14, Approve Oct 15
  refused(db, () => life.shiftDates(db, clock, jo, bb.id, { days: '2' }), /Only the project owner or an admin/, 403);
  for (const bad of ['0', '', 'x', '1.5', '366', '-366']) refused(db, () => life.shiftDates(db, clock, sam, bb.id, { days: bad }), /whole number from −365 to 365, not 0|−365 to 365/, 400);
  refused(db, () => life.shiftDates(db, clock, sam, bb.id, { days: '-6' }), /would move 1 task before the start date \(Oct 5, 2026\): Import client data\. Nothing moved\./, 409);
  const before = dues(db, bb.id);
  const r = oneEvent(db, 'dates_shifted', () => life.shiftDates(db, clock, sam, bb.id, { days: '-5' }));
  assert.equal(r.moved, 4);
  assert.deepEqual(dues(db, bb.id), { ...before, 'Import client data': '2026-10-05', 'Verify access and permissions': '2026-10-06', 'Train client champions': '2026-10-09', 'Approve go-live checklist': '2026-10-10' });
  const data = JSON.parse(db.prepare("SELECT data FROM event WHERE type = 'dates_shifted'").get().data);
  assert.equal(data.days, -5);
  assert.deepEqual(data.moved[0], { id: task(db, bb.id, 'Import client data').id, title: 'Import client data', from: '2026-10-10', to: '2026-10-05' });
  oneEvent(db, 'dates_shifted', () => life.shiftDates(db, clock, dana, bb.id, { days: '365' }));
  assert.equal(task(db, bb.id, 'Import client data').due_date, '2027-10-05');
  // No notifications for a shift (section 11 lists none).
  assert.equal(count(db, 'notification'), 0);
  // Live and cancelled projects can't be shifted.
  refused(db, () => life.shiftDates(db, clock, dana, proj(db, 'Kestrel').id, { days: '1' }), /live/, 409);
  // Pure planShift: zero allowed only for Resume.
  assert.equal(planShift(bb, [], 0, { allowZero: true }).refusal, null);
  assert.match(planShift(bb, [], 3).refusal.message, /no open tasks/);
});

test('cancel: admins only, reason required, active or on hold but not Live; final afterwards; owner and open-task owners told', () => {
  const { db, clock } = seededDb();
  const [sam, maya, dana] = ['sam', 'maya', 'dana'].map((k) => byEmail(db, k));
  const hs = proj(db, 'Harbor Studio');
  refused(db, () => life.cancelProject(db, clock, sam, hs.id, { reason: 'Client churned' }), /Only an admin/, 403);
  refused(db, () => life.cancelProject(db, clock, maya, hs.id, { reason: 'Client churned' }), /Only an admin/, 403);
  refused(db, () => life.cancelProject(db, clock, dana, hs.id, { reason: 'no' }), /at least 3 characters/, 400);
  refused(db, () => life.cancelProject(db, clock, dana, proj(db, 'Kestrel').id, { reason: 'Client churned' }), /live/, 409);

  const n0 = count(db, 'notification');
  const c = oneEvent(db, 'cancelled', () => life.cancelProject(db, clock, dana, hs.id, { reason: 'Client churned' }));
  assert.deepEqual([c.status, c.cancelled_at, c.cancel_reason], ['cancelled', clock.nowIso(), 'Client churned']);
  const notes = newNotes(db, n0);
  assert.deepEqual(notes.map((n) => [n.person_name, n.kind]), [['Maya Chen', 'cancelled']]);
  assert.equal(notes[0].body, 'Dana Ruiz cancelled Harbor Studio · Team workspace. Reason: Client churned.');
  // Final: tasks locked, no hold, no shift, no second cancel, no owner change.
  refused(db, () => ps.completeTask(db, clock, maya, hs.id, task(db, hs.id, 'Train client champions').id), /cancelled/, 409);
  refused(db, () => life.putOnHold(db, clock, dana, hs.id, { reason: 'Hold it' }), /cancelled/, 409);
  refused(db, () => life.shiftDates(db, clock, dana, hs.id, { days: '1' }), /cancelled/, 409);
  refused(db, () => life.cancelProject(db, clock, dana, hs.id, { reason: 'Again' }), /already cancelled/, 409);
  refused(db, () => ps.changeOwner(db, clock, dana, hs.id, { owner_id: sam.id }), /cancelled/, 409);
  // Comments still work on a final project.
  oneEvent(db, 'commented', () => ps.addComment(db, clock, sam, hs.id, { comment: 'Sad to see them go.' }));

  // A project on hold can be cancelled too; the hold fields are cleared and kept in the event.
  const bb = proj(db, 'Bluebird');
  life.putOnHold(db, clock, sam, bb.id, { reason: 'Client paused' });
  const c2 = life.cancelProject(db, clock, dana, bb.id, { reason: 'Never came back' });
  assert.deepEqual([c2.status, c2.on_hold_since, c2.hold_reason], ['cancelled', null, null]);
  const data = JSON.parse(db.prepare("SELECT data FROM event WHERE type = 'cancelled' AND project_id = ?").get(bb.id).data);
  assert.equal(data.from_status, 'on_hold');
  assert.equal(data.hold_reason, 'Client paused');
});

test('R16: deactivating someone who owns open tasks or active/on-hold projects is refused with the counts', () => {
  const { db, clock } = seededDb();
  const [dana, ben, sam, lee, maya] = ['dana', 'ben', 'sam', 'lee', 'maya'].map((k) => byEmail(db, k));
  refused(db, () => people.setActive(db, dana, ben.id, false), /^Ben Cho still owns 2 open tasks and 0 projects that are active or on hold\./, 409);
  refused(db, () => people.setActive(db, dana, sam.id, false), /^Sam Okafor still owns 2 open tasks and 1 project that is active or on hold\./, 409);
  people.setActive(db, dana, lee.id, false); // owns nothing
  assert.equal(svc.getPerson(db, lee.id).active, 0);
  people.setActive(db, dana, lee.id, true);
  // Open tasks on a cancelled project don't block: that work can never be done.
  assert.deepEqual(svc.personWorkload(db, maya.id), { openTasks: 4, projects: 1 });
  life.cancelProject(db, clock, dana, proj(db, 'Harbor Studio').id, { reason: 'Client churned' });
  assert.deepEqual(svc.personWorkload(db, maya.id), { openTasks: 3, projects: 0 }); // Harbor Studio's Train client champions no longer counts
});

test('Reassign all to…: moves open tasks and owned projects in one transaction, one event per project, one email listing everything', () => {
  const { db, clock } = seededDb();
  const [dana, ben, lee, jo, sam, maya] = ['dana', 'ben', 'lee', 'jo', 'sam', 'maya'].map((k) => byEmail(db, k));
  refused(db, () => people.reassignAll(db, clock, jo, ben.id, { to_person_id: lee.id }), /Admins only/, 403);
  refused(db, () => people.reassignAll(db, clock, dana, ben.id, { to_person_id: ben.id }), /someone other than Ben Cho/, 400);
  refused(db, () => people.reassignAll(db, clock, dana, ben.id, {}), /Choose who/, 400);
  refused(db, () => people.reassignAll(db, clock, dana, lee.id, { to_person_id: jo.id }), /owns no open tasks or projects/, 409);
  people.setActive(db, dana, jo.id, false);
  refused(db, () => people.reassignAll(db, clock, dana, ben.id, { to_person_id: jo.id }), /Jo Park is inactive/, 400);

  const e0 = count(db, 'event');
  const n0 = count(db, 'notification');
  const r = people.reassignAll(db, clock, dana, ben.id, { to_person_id: lee.id });
  assert.deepEqual([r.tasks, r.projects, r.affected], [2, 0, 2]);
  assert.equal(count(db, 'event'), e0 + 2, 'one reassigned event per affected project');
  assert.deepEqual(db.prepare('SELECT type FROM event ORDER BY rowid DESC LIMIT 2').all().map((x) => x.type), ['reassigned', 'reassigned']);
  for (const client of ['Northwind', 'Bluebird']) assert.equal(task(db, proj(db, client).id, 'Verify access and permissions').owner_id, lee.id);
  // Done tasks stay with Ben (history).
  for (const client of ['Harbor Studio', 'Kestrel']) assert.equal(task(db, proj(db, client).id, 'Verify access and permissions').owner_id, ben.id);
  const notes = newNotes(db, n0);
  assert.equal(notes.length, 1);
  assert.deepEqual([notes[0].person_name, notes[0].kind, notes[0].project_id], ['Lee Park', 'task_assigned', null]);
  assert.equal(notes[0].body, "Dana Ruiz reassigned Ben Cho's work to you. Tasks: Verify access and permissions on Bluebird · Analytics rollout, due Oct 11; Verify access and permissions on Northwind · Customer portal, due Oct 16.");
  // Ben can now be deactivated.
  people.setActive(db, dana, ben.id, false);
  assert.equal(svc.getPerson(db, ben.id).active, 0);

  // Sam owns Bluebird and two open tasks: project ownership and tasks move together, one event.
  const e1 = count(db, 'event');
  const n1 = count(db, 'notification');
  const r2 = people.reassignAll(db, clock, dana, sam.id, { to_person_id: maya.id });
  assert.deepEqual([r2.tasks, r2.projects, r2.affected], [2, 1, 2]);
  assert.equal(count(db, 'event'), e1 + 2);
  assert.equal(proj(db, 'Bluebird').owner_id, maya.id);
  const bbEvent = JSON.parse(db.prepare("SELECT data FROM event WHERE type = 'reassigned' AND project_id = ? ORDER BY rowid DESC LIMIT 1").get(proj(db, 'Bluebird').id).data);
  assert.equal(bbEvent.project_owner, true);
  assert.equal(bbEvent.tasks.length, 1);
  const n = newNotes(db, n1);
  assert.equal(n.length, 1);
  assert.match(n[0].body, /Projects you now own: Bluebird · Analytics rollout\.$/);
  assert.equal(n[0].subject, 'Dana Ruiz assigned you 2 tasks and 1 project from Sam Okafor');
  // The admin reassigning to themselves gets no email.
  const n2 = count(db, 'notification');
  people.reassignAll(db, clock, dana, maya.id, { to_person_id: dana.id });
  assert.equal(count(db, 'notification'), n2);
});
