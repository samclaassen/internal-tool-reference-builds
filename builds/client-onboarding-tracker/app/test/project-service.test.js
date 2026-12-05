// Server-side rules for Phase 2 actions (section 8, R1 to R16 first sentence), one Event per
// action (R14), Handoff rows, queued notifications, and the one-transaction gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ps from '../src/projectService.js';
import * as svc from '../src/services.js';
import { openDb } from '../src/db.js';
import { loadSeed } from '../src/seed.js';
import { AppError } from '../src/validate.js';
import { byEmail, nyClock, seededDb } from './helpers.js';

const proj = (db, client, name) => ({ ...db.prepare('SELECT * FROM project WHERE client_name = ?' + (name ? ' AND name = ?' : '')).get(...(name ? [client, name] : [client])) });
const task = (db, projectId, title) => ({ ...db.prepare('SELECT * FROM task WHERE project_id = ? AND title = ?').get(projectId, title) });
const count = (db, table, where = '1', ...args) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n);
const std = (db) => svc.listTemplates(db).find((t) => t.name === 'Implementation · standard');

function snapshot(db) {
  const out = {};
  for (const t of ['project', 'task', 'handoff', 'event', 'notification']) {
    out[t] = JSON.stringify(db.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
  }
  return out;
}

/** A refused action throws and changes nothing at all (R14). */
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

/** Run fn and check it wrote exactly one event of the given type. */
function oneEvent(db, type, fn) {
  const before = count(db, 'event');
  const out = fn();
  assert.equal(count(db, 'event'), before + 1, `exactly one event for ${type}`);
  const last = db.prepare('SELECT * FROM event ORDER BY rowid DESC LIMIT 1').get();
  assert.equal(last.type, type);
  return out;
}

test('create: Jo creates Ridgeway for Dana; tasks, event and queued notifications in one go (section 6, 11)', () => {
  const { db, clock } = seededDb();
  const jo = byEmail(db, 'jo');
  const dana = byEmail(db, 'dana');
  const t = std(db);
  const p = oneEvent(db, 'project_created', () => ps.createProject(db, clock, jo, {
    client_name: '  Ridgeway ', project_name: 'Partner portal', template_id: t.id, start_date: '2026-10-13', owner_id: dana.id, template_version: t.updated_at,
  }));
  assert.equal(p.client_name, 'Ridgeway');
  assert.equal(p.stage, 'kickoff');
  assert.equal(p.status, 'active');
  assert.equal(p.owner_id, dana.id);
  assert.equal(p.created_by_id, jo.id);
  assert.equal(p.template_name, 'Implementation · standard');
  assert.equal(p.stage_started_at, clock.nowIso());
  const tasks = ps.getTasks(db, p.id);
  assert.deepEqual(tasks.map((x) => x.due_date), ['2026-10-14', '2026-10-15', '2026-10-18', '2026-10-19', '2026-10-22', '2026-10-23']);
  assert.ok(tasks.every((x) => x.template_task_id && x.status === 'open'));
  const ev = db.prepare("SELECT * FROM event WHERE project_id = ? AND type = 'project_created'").get(p.id);
  assert.equal(ev.actor_id, jo.id);
  assert.deepEqual(JSON.parse(ev.data).replaced_owners, []);
  // Notifications: Dana (owner, not the creator); Kickoff started for Maya (not actor, not owner). All queued.
  const notes = db.prepare('SELECT * FROM notification WHERE project_id = ? ORDER BY kind').all(p.id).map((n) => ({ ...n }));
  assert.deepEqual(notes.map((n) => [n.kind, n.person_id, n.status, n.attempts]), [
    ['project_created', dana.id, 'queued', 0],
    ['stage_started', byEmail(db, 'maya').id, 'queued', 0],
  ]);
  assert.equal(notes[0].body, 'Jo Park created Ridgeway · Partner portal and made you the owner. Your Kickoff tasks: Confirm success criteria, due Oct 14.');
  assert.equal(notes[1].body, 'Kickoff has started on Ridgeway · Partner portal. Your tasks: Run kickoff workshop, due Oct 15.');
});

test('create: duplicates (case-insensitive), incomplete or inactive templates and inactive owners are refused', () => {
  const { db, clock } = seededDb();
  const jo = byEmail(db, 'jo');
  const dana = byEmail(db, 'dana');
  const t = std(db);
  const base = { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: t.id, start_date: '2026-10-13', owner_id: dana.id };
  ps.createProject(db, clock, jo, base);
  refused(db, () => ps.createProject(db, clock, jo, { ...base, client_name: 'ridgeway', project_name: 'Partner Portal' }), /already exists/, 409);
  ps.createProject(db, clock, jo, { ...base, project_name: 'Billing migration' });
  const draft = svc.listTemplates(db).find((x) => x.name === 'Enterprise · draft');
  refused(db, () => ps.createProject(db, clock, jo, { ...base, project_name: 'Security', template_id: draft.id }), /Incomplete: needs Setup and Training tasks/, 400);
  refused(db, () => ps.createProject(db, clock, jo, { ...base, project_name: 'X', template_id: 'nope' }), /Choose a template/);
  refused(db, () => ps.createProject(db, clock, jo, { ...base, project_name: 'X', start_date: '2026-13-01' }), /real calendar date/);
  svc.setPersonActive(db, dana, byEmail(db, 'lee').id, false);
  refused(db, () => ps.createProject(db, clock, jo, { ...base, project_name: 'X', owner_id: byEmail(db, 'lee').id }), /inactive/);
  svc.setTemplateActive(db, clock, t.id, false);
  refused(db, () => ps.createProject(db, clock, jo, { ...base, project_name: 'X' }), /inactive/);
});

test('create: inactive default owner replaced by the project owner and recorded in the event data', () => {
  const { db, clock } = seededDb();
  const dana = byEmail(db, 'dana');
  const ben = byEmail(db, 'ben');
  db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(ben.id); // R16 blocking comes in Phase 3
  const p = ps.createProject(db, clock, dana, { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: std(db).id, start_date: '2026-10-13', owner_id: dana.id });
  assert.equal(task(db, p.id, 'Verify access and permissions').owner_id, dana.id);
  const data = JSON.parse(db.prepare("SELECT data FROM event WHERE project_id = ? AND type = 'project_created'").get(p.id).data);
  assert.deepEqual(data.replaced_owners.map((r) => [r.title, r.from_name, r.to_name]), [['Verify access and permissions', 'Ben Cho', 'Dana Ruiz']]);
  const preview = ps.previewProject(db, clock, { template_id: std(db).id, start_date: '2026-10-13', owner_id: dana.id });
  assert.deepEqual(preview.plan.warnings, ['Ben Cho is inactive; assigned to Dana Ruiz.']);
});

test('create: a stale preview is refused with "The template changed. Review the new preview." and the new preview', () => {
  const { db, clock } = seededDb();
  const dana = byEmail(db, 'dana');
  const t = std(db);
  const shown = t.updated_at;
  clock.moveHours(1);
  svc.addTemplateTask(db, clock, t.id, { stage: 'setup', title: 'Configure SSO', offset_days: '7' });
  let err;
  refused(db, () => {
    try {
      ps.createProject(db, clock, dana, { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: t.id, start_date: '2026-10-13', owner_id: dana.id, template_version: shown });
    } catch (e) { err = e; throw e; }
  }, /^The template changed\. Review the new preview\.$/, 409);
  assert.equal(err.preview.plan.tasks.length, 7);
  assert.equal(err.preview.template.updated_at, std(db).updated_at);
});

test('R9 in the database: a template task added after Ridgeway exists does not reach Ridgeway', () => {
  const { db, clock } = seededDb();
  const dana = byEmail(db, 'dana');
  const t = std(db);
  const ridgeway = ps.createProject(db, clock, dana, { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: t.id, start_date: '2026-10-13', owner_id: dana.id });
  svc.addTemplateTask(db, clock, t.id, { stage: 'setup', title: 'Configure SSO', offset_days: '7' });
  svc.updateTemplate(db, clock, t.id, { name: 'Implementation · renamed', active: '1' });
  assert.equal(ps.getTasks(db, ridgeway.id).length, 6);
  assert.equal(ps.getProject(db, ridgeway.id).template_name, 'Implementation · standard');
  const later = ps.createProject(db, clock, dana, { client_name: 'Ridgeway', project_name: 'Billing', template_id: t.id, start_date: '2026-10-13', owner_id: dana.id });
  assert.equal(ps.getTasks(db, later.id).length, 7);
  assert.equal(later.template_name, 'Implementation · renamed');
});

test('section 7 walk-through: gate message, completions, handoff to Sam, second handoff refused, skip to 50%', () => {
  const { db, clock } = seededDb();
  const [dana, maya, sam, ben] = ['dana', 'maya', 'sam', 'ben'].map((k) => byEmail(db, k));
  const nw = proj(db, 'Northwind');
  refused(db, () => ps.handOff(db, clock, dana, nw.id, { to_owner_id: sam.id, from_stage: 'kickoff' }),
    /^Kickoff isn't finished: 2 open tasks \(Confirm success criteria, Run kickoff workshop\)\.$/, 409);
  oneEvent(db, 'task_completed', () => ps.completeTask(db, clock, dana, nw.id, task(db, nw.id, 'Confirm success criteria').id));
  oneEvent(db, 'task_completed', () => ps.completeTask(db, clock, maya, nw.id, task(db, nw.id, 'Run kickoff workshop').id));
  const done = task(db, nw.id, 'Run kickoff workshop');
  assert.equal(done.status, 'done');
  assert.equal(done.closed_by_id, maya.id);
  assert.equal(done.closed_at, clock.nowIso());

  const notesBefore = count(db, 'notification');
  const handoffsBefore = count(db, 'handoff', 'project_id = ?', nw.id);
  oneEvent(db, 'handed_off', () => ps.handOff(db, clock, dana, nw.id, { to_owner_id: sam.id, note: 'Data export arrives Friday', from_stage: 'kickoff' }));
  const moved = ps.getProject(db, nw.id);
  assert.equal(moved.stage, 'setup');
  assert.equal(moved.owner_id, sam.id);
  assert.equal(moved.stage_started_at, clock.nowIso());
  assert.equal(moved.live_at, null);
  assert.equal(task(db, nw.id, 'Import client data').owner_id, sam.id);
  assert.equal(task(db, nw.id, 'Verify access and permissions').owner_id, ben.id);
  assert.equal(count(db, 'handoff', 'project_id = ?', nw.id), handoffsBefore + 1);
  const h = db.prepare('SELECT * FROM handoff WHERE project_id = ? ORDER BY created_at DESC LIMIT 1').get(nw.id);
  assert.deepEqual([h.from_stage, h.to_stage, h.from_owner_id, h.to_owner_id, h.by_id, h.note], ['kickoff', 'setup', dana.id, sam.id, dana.id, 'Data export arrives Friday']);
  const ev = db.prepare("SELECT * FROM event WHERE project_id = ? AND type = 'handed_off' ORDER BY rowid DESC LIMIT 1").get(nw.id);
  assert.equal(ev.comment, 'Data export arrives Friday');
  // Two notifications: the handoff to Sam and "Setup has started" to Ben (section 11; Phase 3 check).
  const notes = db.prepare('SELECT * FROM notification ORDER BY rowid').all().slice(notesBefore).map((n) => ({ ...n }));
  assert.deepEqual(notes.map((n) => [n.kind, n.person_id]), [['handed_off', sam.id], ['stage_started', ben.id]]);
  assert.equal(notes[0].body, 'Dana Ruiz handed Northwind · Customer portal to you at Setup. Note: Data export arrives Friday. Your tasks: Import client data, due Oct 15.');
  assert.equal(notes[1].body, 'Setup has started on Northwind · Customer portal. Your tasks: Verify access and permissions, due Oct 16.');

  // A second handoff: a stale screen still showing Kickoff, then a fresh one blocked by the gate.
  refused(db, () => ps.handOff(db, clock, dana, nw.id, { to_owner_id: sam.id, from_stage: 'kickoff' }), /^This project already moved to Setup\.$/, 409);
  refused(db, () => ps.handOff(db, clock, sam, nw.id, { to_owner_id: maya.id, from_stage: 'setup' }), /Setup isn't finished: 2 open tasks/);
  // Kickoff is now locked for good (R5).
  refused(db, () => ps.reopenTask(db, clock, dana, nw.id, task(db, nw.id, 'Confirm success criteria').id), /^Kickoff is finished; its tasks are locked\.$/);
  refused(db, () => ps.editTask(db, clock, dana, nw.id, task(db, nw.id, 'Confirm success criteria').id, { title: 'X' }), /Kickoff is finished/);
  refused(db, () => ps.addTask(db, clock, dana, nw.id, { stage: 'kickoff', title: 'Late', due_date: '2026-10-20' }), /Kickoff is finished/);

  oneEvent(db, 'task_skipped', () => ps.skipTask(db, clock, sam, nw.id, task(db, nw.id, 'Import client data').id, { reason: 'Client has no legacy data' }));
  const tasks = ps.getTasks(db, nw.id);
  assert.equal(Math.round((tasks.filter((x) => x.status !== 'open').length / 6) * 100), 50);
  refused(db, () => ps.handOff(db, clock, sam, nw.id, { to_owner_id: maya.id }), /^Setup isn't finished: 1 open task \(Verify access and permissions\)\.$/);
});

test('R2: only the task owner, project owner or an admin can tick; current stage only; refusals change nothing', () => {
  const { db, clock } = seededDb();
  const [jo, maya, sam, ana] = ['jo', 'maya', 'sam', 'ana'].map((k) => byEmail(db, k));
  const nw = proj(db, 'Northwind');
  const confirm = task(db, nw.id, 'Confirm success criteria');
  refused(db, () => ps.completeTask(db, clock, jo, nw.id, confirm.id), /Only the task owner, the project owner or an admin/, 403);
  refused(db, () => ps.completeTask(db, clock, sam, nw.id, confirm.id), /Only the task owner/, 403);
  refused(db, () => ps.completeTask(db, clock, maya, nw.id, task(db, nw.id, 'Train client champions').id),
    /^Training hasn't started yet\. This task starts after Setup\.$/, 409);
  // Dana completes Maya's task: the event records who it was for.
  const dana = byEmail(db, 'dana');
  ps.completeTask(db, clock, dana, nw.id, task(db, nw.id, 'Run kickoff workshop').id);
  const ev = db.prepare("SELECT * FROM event WHERE type = 'task_completed' ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(ev.actor_id, dana.id);
  assert.equal(JSON.parse(ev.data).task_owner_id, maya.id);
  // Reopen and complete again by an admin who isn't involved.
  oneEvent(db, 'task_reopened', () => ps.reopenTask(db, clock, ana, nw.id, task(db, nw.id, 'Run kickoff workshop').id));
  const reopened = task(db, nw.id, 'Run kickoff workshop');
  assert.deepEqual([reopened.status, reopened.closed_at, reopened.closed_by_id], ['open', null, null]);
  refused(db, () => ps.reopenTask(db, clock, maya, nw.id, reopened.id), /already open/);
  // Kestrel is live: reopening is refused.
  const ke = proj(db, 'Kestrel');
  refused(db, () => ps.reopenTask(db, clock, dana, ke.id, task(db, ke.id, 'Approve go-live checklist').id), /live; its tasks are locked/);
  refused(db, () => ps.handOff(db, clock, dana, ke.id, {}), /already live/);
  refused(db, () => ps.changeOwner(db, clock, dana, ke.id, { owner_id: maya.id }), /live/);
  refused(db, () => ps.editDetails(db, clock, dana, ke.id, { client_name: 'K', project_name: 'S' }), /live/);
  refused(db, () => ps.skipTask(db, clock, dana, ke.id, task(db, ke.id, 'Approve go-live checklist').id, { reason: 'nope' }), /live/);
  // A cancelled or on-hold project (states that Phase 3 builds; set directly here).
  db.prepare("UPDATE project SET status = 'on_hold', on_hold_since = ? WHERE id = ?").run(clock.nowIso(), nw.id);
  refused(db, () => ps.completeTask(db, clock, dana, nw.id, confirm.id), /on hold/);
  refused(db, () => ps.handOff(db, clock, dana, nw.id, {}), /on hold/);
  oneEvent(db, 'task_skipped', () => ps.skipTask(db, clock, dana, nw.id, task(db, nw.id, 'Train client champions').id, { reason: 'Not needed' }));
  db.prepare("UPDATE project SET status = 'cancelled', on_hold_since = NULL WHERE id = ?").run(nw.id);
  refused(db, () => ps.completeTask(db, clock, dana, nw.id, confirm.id), /cancelled/);
  refused(db, () => ps.unskipTask(db, clock, dana, nw.id, task(db, nw.id, 'Train client champions').id), /cancelled/);
  oneEvent(db, 'commented', () => ps.addComment(db, clock, maya, nw.id, { comment: 'Comments still work on final projects.' }));
});

test('R1/R11/R12: planning actions are for the project owner and admins; skip needs 3+ characters; edit needs an open task', () => {
  const { db, clock } = seededDb();
  const [dana, maya, sam, ben, lee, jo] = ['dana', 'maya', 'sam', 'ben', 'lee', 'jo'].map((k) => byEmail(db, k));
  const bb = proj(db, 'Bluebird');
  const imp = task(db, bb.id, 'Import client data');
  const ver = task(db, bb.id, 'Verify access and permissions');
  // Ben owns the task but not the project: he can tick it, not plan it.
  refused(db, () => ps.skipTask(db, clock, ben, bb.id, ver.id, { reason: 'Because' }), /Only the project owner or an admin/, 403);
  refused(db, () => ps.editTask(db, clock, ben, bb.id, ver.id, { owner_id: lee.id }), /Only the project owner or an admin/, 403);
  refused(db, () => ps.addTask(db, clock, jo, bb.id, { stage: 'setup', title: 'X', due_date: '2026-10-20' }), /Only the project owner/, 403);
  refused(db, () => ps.changeOwner(db, clock, jo, bb.id, { owner_id: jo.id }), /Only the project owner/, 403);
  refused(db, () => ps.editDetails(db, clock, jo, bb.id, { client_name: 'B', project_name: 'C' }), /Only the project owner/, 403);
  refused(db, () => ps.handOff(db, clock, jo, bb.id, {}), /Only the project owner or an admin/, 403);
  refused(db, () => ps.skipTask(db, clock, sam, bb.id, imp.id, { reason: ' ab ' }), /at least 3 characters/, 400);
  oneEvent(db, 'task_skipped', () => ps.skipTask(db, clock, sam, bb.id, imp.id, { reason: 'Client has no legacy data' }));
  const sk = task(db, bb.id, 'Import client data');
  assert.deepEqual([sk.status, sk.skip_reason, sk.closed_by_id], ['skipped', 'Client has no legacy data', sam.id]);
  refused(db, () => ps.editTask(db, clock, sam, bb.id, imp.id, { title: 'Renamed' }), /Unskip the task first/);
  refused(db, () => ps.completeTask(db, clock, sam, bb.id, imp.id), /Unskip it first/);
  oneEvent(db, 'task_unskipped', () => ps.unskipTask(db, clock, sam, bb.id, imp.id));
  const un = task(db, bb.id, 'Import client data');
  assert.deepEqual([un.status, un.skip_reason, un.closed_at, un.closed_by_id], ['open', null, null, null]);
  ps.skipTask(db, clock, sam, bb.id, imp.id, { reason: 'Client has no legacy data' });

  // Reassign Verify to Lee: task_updated, and a task_assigned notification to Lee.
  const n0 = count(db, 'notification');
  oneEvent(db, 'task_updated', () => ps.editTask(db, clock, sam, bb.id, ver.id, { owner_id: lee.id }));
  assert.equal(task(db, bb.id, 'Verify access and permissions').owner_id, lee.id);
  const n = db.prepare('SELECT * FROM notification ORDER BY rowid DESC LIMIT 1').get();
  assert.equal(count(db, 'notification'), n0 + 1);
  assert.deepEqual([n.kind, n.person_id, n.status], ['task_assigned', lee.id, 'queued']);
  assert.equal(n.body, 'Sam Okafor assigned you Verify access and permissions on Bluebird · Analytics rollout, due Oct 11.');
  // R16: an inactive person can't be given a task.
  svc.setPersonActive(db, dana, jo.id, false);
  refused(db, () => ps.editTask(db, clock, sam, bb.id, ver.id, { owner_id: jo.id }), /inactive/);
  refused(db, () => ps.addTask(db, clock, sam, bb.id, { stage: 'setup', title: 'X', owner_id: jo.id, due_date: '2026-10-20' }), /inactive/);
  refused(db, () => ps.changeOwner(db, clock, sam, bb.id, { owner_id: jo.id }), /inactive/);
  refused(db, () => ps.editTask(db, clock, sam, bb.id, ver.id, { owner_id: lee.id }), /^Nothing changed\.$/);

  // Lee completes it (67%), Sam hands off to Maya.
  ps.completeTask(db, clock, lee, bb.id, ver.id);
  refused(db, () => ps.handOff(db, clock, sam, bb.id, { to_owner_id: jo.id }), /Jo Park is inactive/);
  ps.handOff(db, clock, sam, bb.id, { to_owner_id: maya.id, from_stage: 'setup' });
  assert.equal(ps.getProject(db, bb.id).stage, 'training');
});

test('R6/R11: due dates never before the start date; a done task must be reopened before editing', () => {
  const { db, clock } = seededDb();
  const maya = byEmail(db, 'maya');
  const dana = byEmail(db, 'dana');
  const hs = proj(db, 'Harbor Studio');
  const train = task(db, hs.id, 'Train client champions');
  ps.completeTask(db, clock, maya, hs.id, train.id);
  refused(db, () => ps.editTask(db, clock, maya, hs.id, train.id, { owner_id: dana.id }), /^Reopen the task first\.$/, 409);
  ps.reopenTask(db, clock, maya, hs.id, train.id);
  oneEvent(db, 'task_updated', () => ps.editTask(db, clock, maya, hs.id, train.id, { owner_id: dana.id }));
  const approve = task(db, hs.id, 'Approve go-live checklist');
  const dayBefore = '2026-10-03';
  assert.equal(hs.start_date, '2026-10-04');
  refused(db, () => ps.editTask(db, clock, maya, hs.id, approve.id, { due_date: dayBefore }), /can't be before the project's start date/, 400);
  refused(db, () => ps.editTask(db, clock, maya, hs.id, approve.id, { due_date: '2026-02-31' }), /real calendar date/);
  ps.editTask(db, clock, maya, hs.id, approve.id, { due_date: hs.start_date });
  refused(db, () => ps.editTask(db, clock, maya, hs.id, approve.id, { title: 't'.repeat(161) }), /1 to 160/);
  refused(db, () => ps.addTask(db, clock, maya, hs.id, { stage: 'training', title: 'Early', due_date: dayBefore }), /start date/);
  // Add: placed at the end of its stage; the Internal flag is kept.
  const added = oneEvent(db, 'task_added', () => ps.addTask(db, clock, maya, hs.id, { stage: 'training', title: 'Record training video', due_date: '2026-10-20', internal: '1' }));
  assert.deepEqual([added.position, added.visible_to_client, added.owner_id, added.template_task_id], [3, 0, maya.id, null]);
  // Edit details: R13 limits and uniqueness among projects that are not cancelled.
  refused(db, () => ps.editDetails(db, clock, maya, hs.id, { client_name: 'northwind', project_name: 'CUSTOMER PORTAL' }), /already exists/, 409);
  refused(db, () => ps.editDetails(db, clock, maya, hs.id, { client_name: '', project_name: 'X' }), /Client name is required/);
  refused(db, () => ps.editDetails(db, clock, maya, hs.id, { client_name: 'x'.repeat(81), project_name: 'X' }), /1 to 80/);
  oneEvent(db, 'project_updated', () => ps.editDetails(db, clock, maya, hs.id, { client_name: 'Harbor Studio', project_name: 'Team workspace v2' }));
  // Change owner.
  const n0 = count(db, 'notification');
  oneEvent(db, 'owner_changed', () => ps.changeOwner(db, clock, maya, hs.id, { owner_id: dana.id }));
  assert.equal(ps.getProject(db, hs.id).owner_id, dana.id);
  assert.equal(ps.getProject(db, hs.id).stage, 'training');
  assert.equal(count(db, 'notification'), n0 + 1);
  refused(db, () => ps.changeOwner(db, clock, dana, hs.id, { owner_id: dana.id }), /already owns/);
});

test('hand off to Live sets live_at and notifies admins except the actor; comments notify the owner', () => {
  const { db, clock } = seededDb();
  const [dana, maya, ana, sam] = ['dana', 'maya', 'ana', 'sam'].map((k) => byEmail(db, k));
  const hs = proj(db, 'Harbor Studio');
  ps.completeTask(db, clock, maya, hs.id, task(db, hs.id, 'Train client champions').id);
  ps.completeTask(db, clock, maya, hs.id, task(db, hs.id, 'Approve go-live checklist').id);
  const n0 = count(db, 'notification');
  ps.handOff(db, clock, dana, hs.id, { to_owner_id: dana.id, from_stage: 'training' });
  const live = ps.getProject(db, hs.id);
  assert.equal(live.stage, 'live');
  assert.equal(live.live_at, clock.nowIso());
  const notes = db.prepare('SELECT * FROM notification ORDER BY rowid').all().slice(n0);
  assert.deepEqual(notes.map((n) => [n.kind, n.person_id]), [['went_live', ana.id]]);
  assert.equal(notes[0].body, 'Harbor Studio · Team workspace is live, 9 days after its start date.');
  // Comment: to the project owner unless they wrote it.
  ps.addComment(db, clock, sam, hs.id, { comment: '  Great work.  ' });
  const c = db.prepare('SELECT * FROM notification ORDER BY rowid DESC LIMIT 1').get();
  assert.deepEqual([c.kind, c.person_id, c.body], ['commented', dana.id, 'Great work.']);
  const before = count(db, 'notification');
  ps.addComment(db, clock, dana, hs.id, { comment: 'Thanks' });
  assert.equal(count(db, 'notification'), before);
  refused(db, () => ps.addComment(db, clock, dana, hs.id, { comment: '   ' }), /Write a comment/);
});

test('gate and stage change in one transaction: two connections, one handoff; a failure mid-way rolls back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cot-'));
  const file = path.join(dir, 'race.db');
  try {
    const clock = nyClock();
    const a = openDb(file);
    loadSeed(a, clock);
    const b = openDb(file);
    const danaA = byEmail(a, 'dana');
    const samA = byEmail(a, 'sam');
    const nw = proj(a, 'Northwind');
    for (const title of ['Confirm success criteria', 'Run kickoff workshop']) ps.completeTask(a, clock, danaA, nw.id, task(a, nw.id, title).id);
    // Both screens show Kickoff. While connection A holds the write lock, B can't even start.
    a.exec('BEGIN IMMEDIATE');
    b.exec('PRAGMA busy_timeout = 0');
    assert.throws(() => ps.handOff(b, clock, danaA, nw.id, { to_owner_id: samA.id, from_stage: 'kickoff' }), /locked|busy/i);
    a.exec('ROLLBACK');
    b.exec('PRAGMA busy_timeout = 5000');
    ps.handOff(a, clock, danaA, nw.id, { to_owner_id: samA.id, from_stage: 'kickoff' });
    assert.throws(() => ps.handOff(b, clock, danaA, nw.id, { to_owner_id: samA.id, from_stage: 'kickoff' }), /^Error: This project already moved to Setup\.$|already moved to Setup/);
    assert.equal(count(b, 'handoff', 'project_id = ?', nw.id), 1);
    assert.equal(count(b, 'event', "project_id = ? AND type = 'handed_off'", nw.id), 1);

    // A failure after the stage change (here: the Handoff insert) rolls everything back.
    const bb = proj(a, 'Bluebird');
    const sam = byEmail(a, 'sam');
    ps.completeTask(a, clock, sam, bb.id, task(a, bb.id, 'Import client data').id);
    ps.completeTask(a, clock, sam, bb.id, task(a, bb.id, 'Verify access and permissions').id);
    a.exec("CREATE TEMP TRIGGER fail_handoff BEFORE INSERT ON handoff BEGIN SELECT RAISE(ABORT, 'disk on fire'); END;");
    const before = snapshot(a);
    assert.throws(() => ps.handOff(a, clock, sam, bb.id, { to_owner_id: sam.id }), /disk on fire/);
    assert.deepEqual(snapshot(a), before);
    assert.equal(ps.getProject(a, bb.id).stage, 'setup');
    a.exec('DROP TRIGGER fail_handoff');
    a.close();
    b.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('My tasks groups: Overdue, Due today, Next 7 days, Later, Waiting for an earlier stage, Paused', () => {
  const { db, clock } = seededDb();
  const today = clock.today('America/New_York');
  const g = (key) => {
    const { groups } = ps.myTasks(db, byEmail(db, key).id, today, 'America/New_York');
    return Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map((t) => `${t.title} · ${t.client_name}`)]));
  };
  const maya = g('maya');
  assert.deepEqual(maya.overdue, ['Run kickoff workshop · Northwind']);
  assert.deepEqual(maya.today, ['Train client champions · Harbor Studio']);
  assert.deepEqual(maya.waiting, ['Train client champions · Bluebird', 'Train client champions · Northwind']);
  const dana = g('dana');
  assert.deepEqual(dana.overdue, ['Confirm success criteria · Northwind']);
  assert.deepEqual(dana.next7, ['Approve go-live checklist · Harbor Studio']);
  assert.deepEqual(dana.waiting, ['Approve go-live checklist · Bluebird', 'Approve go-live checklist · Northwind']);
  const lee = g('lee');
  assert.ok(Object.values(lee).every((v) => v.length === 0));
  const bb = proj(db, 'Bluebird');
  db.prepare("UPDATE project SET status = 'on_hold' WHERE id = ?").run(bb.id);
  assert.deepEqual(g('sam').paused, ['Import client data · Bluebird']);
});

test('events are append-only and every seeded project has history', () => {
  const { db } = seededDb();
  assert.throws(() => db.prepare("UPDATE event SET comment = 'x'").run(), /append-only/);
  for (const p of ps.listProjects(db)) assert.ok(ps.getEvents(db, p.id).some((e) => e.type === 'project_created'));
});
