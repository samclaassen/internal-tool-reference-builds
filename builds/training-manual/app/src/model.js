'use strict';
// Data access, events (R10), assignments (R1), visibility (R7) and progress loading (R2).
const crypto = require('node:crypto');
const clock = require('./clock');
const { addDays, maxYmd, localDate } = require('./dates');
const { computeProgress, compareTraining } = require('./progress');
const outbox = require('./outbox');
const emails = require('./emails');

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// ---------- events (R10: every change writes an event; append-only) ----------
function logEvent(ctx, actorId, type, data) {
  ctx.db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
    .run(newId('ev'), clock.nowIso(ctx), actorId || null, type, JSON.stringify(data || {}));
}

// ---------- settings & people ----------
function getSettings(ctx) {
  return ctx.db.prepare('SELECT * FROM settings WHERE id = 1').get();
}

function getPerson(ctx, id) {
  return id ? ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(id) : undefined;
}

function getPersonByEmail(ctx, email) {
  return ctx.db.prepare('SELECT * FROM person WHERE email = ?').get(normalizeEmail(email));
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function listPeople(ctx) {
  return ctx.db.prepare('SELECT * FROM person ORDER BY name COLLATE NOCASE').all();
}

function listRoles(ctx) {
  return ctx.db.prepare('SELECT * FROM role ORDER BY name COLLATE NOCASE').all();
}

function rolesOfPerson(ctx, personId) {
  return ctx.db.prepare(`SELECT r.* FROM role r JOIN person_role pr ON pr.role_id = r.id
    WHERE pr.person_id = ? ORDER BY r.name COLLATE NOCASE`).all(personId);
}

function peopleWithRole(ctx, roleId) {
  return ctx.db.prepare(`SELECT p.* FROM person p JOIN person_role pr ON pr.person_id = p.id
    WHERE pr.role_id = ? ORDER BY p.name COLLATE NOCASE`).all(roleId);
}

function isEditor(ctx, person) {
  return !!ctx.db.prepare('SELECT 1 FROM subject WHERE owner_id = ? LIMIT 1').get(person.id);
}

function isManager(ctx, person) {
  return !!ctx.db.prepare('SELECT 1 FROM person WHERE manager_id = ? AND active = 1 LIMIT 1').get(person.id);
}

// ---------- R7: managers see the progress of the people they manage ----------
// "The people they manage" are a manager's direct reports (person.manager_id). Admins see everyone.
function directReports(ctx, managerId) {
  return ctx.db.prepare('SELECT * FROM person WHERE manager_id = ? AND active = 1 ORDER BY name COLLATE NOCASE').all(managerId);
}

function canSeeTeamProgress(ctx, viewer) {
  return !!(viewer && (viewer.is_admin || isManager(ctx, viewer)));
}

function canSeePersonProgress(viewer, person) {
  return !!(viewer && person && (viewer.is_admin || viewer.id === person.id || person.manager_id === viewer.id));
}

// The people on a viewer's Team progress grid: every active person for admins, else active direct reports.
function teamMembers(ctx, viewer) {
  if (viewer.is_admin) return ctx.db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name COLLATE NOCASE').all();
  return directReports(ctx, viewer.id);
}

// ---------- subjects ----------
function getSubject(ctx, id) {
  return id ? ctx.db.prepare('SELECT * FROM subject WHERE id = ?').get(id) : undefined;
}

function listSubjects(ctx) {
  return ctx.db.prepare('SELECT * FROM subject ORDER BY title COLLATE NOCASE').all();
}

function stepsOf(ctx, subjectId) {
  return ctx.db.prepare('SELECT * FROM step WHERE subject_id = ? ORDER BY position').all(subjectId);
}

function questionsOf(ctx, subjectId) {
  return ctx.db.prepare('SELECT * FROM question WHERE subject_id = ? ORDER BY position').all(subjectId)
    .map((q) => ({ ...q, options: JSON.parse(q.options) }));
}

function questionCount(ctx, subjectId) {
  return ctx.db.prepare('SELECT COUNT(*) AS n FROM question WHERE subject_id = ?').get(subjectId).n;
}

function roleAssignmentsOf(ctx, subjectId) {
  return ctx.db.prepare(`SELECT r.* FROM role r JOIN role_assignment ra ON ra.role_id = r.id
    WHERE ra.subject_id = ? ORDER BY r.name COLLATE NOCASE`).all(subjectId);
}

function personAssignment(ctx, subjectId, personId) {
  return ctx.db.prepare('SELECT * FROM person_assignment WHERE subject_id = ? AND person_id = ?')
    .get(subjectId, personId);
}

// ---------- R6: verification ----------
// A published subject is due for verification verify_every_days after verified_at (calendar days in
// the company time zone). From that day until it is verified again it "Needs review".
function verificationDueOn(ctx, subject) {
  if (!subject.verified_at) return null;
  return addDays(localDate(new Date(subject.verified_at), clock.timeZone(ctx)), Number(subject.verify_every_days) || 0);
}

function needsReview(ctx, subject, today) {
  if (subject.status !== 'published') return false;
  const due = verificationDueOn(ctx, subject);
  return !!due && (today || clock.today(ctx)) >= due;
}

// ---------- R1: assignments ----------
// Due date = assignment date + due_days, or start date + due_days for people who start later.
function dueDateFor(assignedOn, startDate, dueDays) {
  return addDays(maxYmd(assignedOn, startDate || assignedOn), Number(dueDays) || 0);
}

function ensureAssigned(ctx, subject, person, actorId, via) {
  if (!person.active || subject.status === 'archived') return false;
  if (personAssignment(ctx, subject.id, person.id)) return false;
  const dueOn = dueDateFor(clock.today(ctx), person.start_date, subject.due_days);
  ctx.db.prepare('INSERT INTO person_assignment (subject_id, person_id, assigned_at, due_on) VALUES (?, ?, ?, ?)')
    .run(subject.id, person.id, clock.nowIso(ctx), dueOn);
  logEvent(ctx, actorId, 'assignment.created', { subject_id: subject.id, person_id: person.id, due_on: dueOn, via });
  // Section 10: the learner is emailed when assigned. Drafts are invisible, so their people are
  // emailed when the subject is first published instead (see emailAssigned in the publish flow).
  if (subject.status === 'published') emailAssigned(ctx, actorId, subject, person, dueOn);
  return true;
}

// Write the "New training: <title> (due <date>)" email to the outbox (flush it after the transaction).
function emailAssigned(ctx, actorId, subject, person, dueOn) {
  const fresh = getSubject(ctx, subject.id) || subject;
  const msg = emails.assigned({
    person, subject: fresh, dueOn, today: clock.today(ctx), company: getSettings(ctx).company_name, baseUrl: ctx.baseUrl,
  });
  return outbox.queue(ctx, actorId, {
    kind: 'assigned', to: person.email, subject: msg.subject, body: msg.body,
    data: { subject_id: subject.id, person_id: person.id },
  });
}

// First publish of a draft: nobody could see it, so due dates count from publishing for people who
// haven't started, and everyone already assigned gets the assignment email.
function onFirstPublish(ctx, actorId, subject) {
  const now = clock.nowIso(ctx);
  const today = clock.today(ctx);
  const rows = ctx.db.prepare(`SELECT pa.*, p.start_date, p.active FROM person_assignment pa
    JOIN person p ON p.id = pa.person_id WHERE pa.subject_id = ?`).all(subject.id);
  for (const pa of rows) {
    const started = ctx.db.prepare(`SELECT 1 FROM step_read sr JOIN step st ON st.id = sr.step_id
      WHERE sr.person_id = ? AND st.subject_id = ? LIMIT 1`).get(pa.person_id, subject.id);
    let dueOn = pa.due_on;
    if (!started) {
      dueOn = dueDateFor(today, pa.start_date, subject.due_days);
      ctx.db.prepare('UPDATE person_assignment SET assigned_at = ?, due_on = ? WHERE subject_id = ? AND person_id = ?')
        .run(now, dueOn, subject.id, pa.person_id);
    }
    if (pa.active) emailAssigned(ctx, actorId, subject, getPerson(ctx, pa.person_id), dueOn);
  }
}

// Bring a subject's person assignments up to date with assign_to_all and its role assignments.
function syncSubjectAssignments(ctx, subjectId, actorId) {
  const subject = getSubject(ctx, subjectId);
  if (!subject || subject.status === 'archived') return 0;
  let n = 0;
  if (subject.assign_to_all) {
    for (const p of ctx.db.prepare('SELECT * FROM person WHERE active = 1').all()) {
      if (ensureAssigned(ctx, subject, p, actorId, 'everyone')) n++;
    }
  }
  for (const role of roleAssignmentsOf(ctx, subjectId)) {
    for (const p of peopleWithRole(ctx, role.id)) {
      if (ensureAssigned(ctx, subject, p, actorId, `role:${role.name}`)) n++;
    }
  }
  return n;
}

// Bring a person's assignments up to date (new person, gained a role, reactivated).
function syncPersonAssignments(ctx, personId, actorId) {
  const person = getPerson(ctx, personId);
  if (!person || !person.active) return 0;
  let n = 0;
  for (const s of ctx.db.prepare("SELECT * FROM subject WHERE assign_to_all = 1 AND status != 'archived'").all()) {
    if (ensureAssigned(ctx, s, person, actorId, 'everyone')) n++;
  }
  const viaRole = ctx.db.prepare(`SELECT s.*, r.name AS role_name FROM subject s
    JOIN role_assignment ra ON ra.subject_id = s.id
    JOIN person_role pr ON pr.role_id = ra.role_id AND pr.person_id = ?
    JOIN role r ON r.id = ra.role_id
    WHERE s.status != 'archived'`).all(personId);
  for (const s of viaRole) {
    if (ensureAssigned(ctx, s, person, actorId, `role:${s.role_name}`)) n++;
  }
  return n;
}

// Why is this person assigned? Used to explain (and refuse) removal of role/everyone assignments.
function assignmentBasis(ctx, subject, personId) {
  const basis = [];
  if (subject.assign_to_all) basis.push('Everyone');
  const roles = ctx.db.prepare(`SELECT r.name FROM role r JOIN role_assignment ra ON ra.role_id = r.id
    JOIN person_role pr ON pr.role_id = r.id WHERE ra.subject_id = ? AND pr.person_id = ?
    ORDER BY r.name`).all(subject.id, personId);
  for (const r of roles) basis.push(r.name);
  return basis;
}

// ---------- R7: visibility ----------
function canEditSubject(person, subject) {
  return !!(person && subject && (person.is_admin || subject.owner_id === person.id));
}

function canReadSubject(ctx, person, subject) {
  if (!person || !subject) return false;
  if (canEditSubject(person, subject)) return true; // admins see everything; owners preview their own
  if (subject.status !== 'published') return false;
  if (subject.open_to_everyone) return true;
  return !!personAssignment(ctx, subject.id, person.id);
}

// ---------- section 7: policy version texts ----------
// The exact text of each published policy version is kept in the append-only event log
// (event type policy.version_published, data.steps), so it can never change after publishing.
const SNAPSHOT_EVENT = 'policy.version_published';

function policySnapshot(ctx, subjectId, version) {
  const row = ctx.db.prepare(`SELECT at, data FROM event WHERE type = ? AND json_extract(data, '$.subject_id') = ?
    AND json_extract(data, '$.version') = ? ORDER BY at DESC LIMIT 1`).get(SNAPSHOT_EVENT, subjectId, Number(version));
  return row ? { ...JSON.parse(row.data), at: row.at } : null;
}

function policyVersions(ctx, subjectId) {
  return ctx.db.prepare('SELECT * FROM policy_version WHERE subject_id = ? ORDER BY version').all(subjectId);
}

// The steps a learner reads and is measured on. Processes: the live steps. Published policies:
// the text of the current version (edits to the steps are a working copy until the next version).
function subjectSteps(ctx, subject) {
  if (subject.kind === 'policy' && subject.version) {
    const snap = policySnapshot(ctx, subject.id, subject.version);
    if (snap) return snap.steps.map((st) => ({ ...st, subject_id: subject.id, addedAt: null }));
  }
  return subject.kind === 'process' ? stepsWithAddedAt(ctx, subject.id)
    : stepsOf(ctx, subject.id).map((st) => ({ ...st, addedAt: null }));
}

// ---------- R2: progress ----------
function stepsWithAddedAt(ctx, subjectId) {
  const added = new Map();
  const rows = ctx.db.prepare(`SELECT at, json_extract(data, '$.step_id') AS step_id FROM event
    WHERE type = 'step.added' AND json_extract(data, '$.subject_id') = ?`).all(subjectId);
  for (const r of rows) added.set(r.step_id, r.at);
  return stepsOf(ctx, subjectId).map((s) => ({ ...s, addedAt: added.get(s.id) || null }));
}

function progressFor(ctx, personId, subject, dueOn, cache) {
  const c = cache || {};
  const key = subject.id;
  c.steps = c.steps || {};
  c.q = c.q || {};
  c.pv = c.pv || {};
  if (!c.steps[key]) c.steps[key] = subjectSteps(ctx, subject);
  if (c.q[key] === undefined) c.q[key] = questionCount(ctx, subject.id);
  if (!c.pv[key]) c.pv[key] = policyVersions(ctx, subject.id);
  const steps = c.steps[key];
  const reads = readsOf(ctx, personId, steps);
  const attempts = ctx.db.prepare('SELECT at, score_percent, passed FROM quiz_attempt WHERE person_id = ? AND subject_id = ?')
    .all(personId, subject.id);
  const signatures = subject.kind === 'policy'
    ? ctx.db.prepare('SELECT version, signed_at FROM signature WHERE person_id = ? AND subject_id = ?').all(personId, subject.id)
    : [];
  return computeProgress({
    kind: subject.kind,
    version: subject.version,
    steps,
    reads,
    hasQuiz: c.q[key] > 0,
    attempts,
    signatures,
    policyVersions: c.pv[key],
    dueOn,
    today: c.today || clock.today(ctx),
  });
}

function readsOf(ctx, personId, steps) {
  return ctx.db.prepare(`SELECT step_id, read_at FROM step_read WHERE person_id = ?
    AND step_id IN (SELECT value FROM json_each(?))`).all(personId, JSON.stringify(steps.map((st) => st.id)));
}

function readStepIds(ctx, personId, steps) {
  return new Set(readsOf(ctx, personId, steps).map((r) => r.step_id));
}

// Screen 1: assigned published subjects (overdue first), then published subjects open to everyone.
function myTraining(ctx, personId) {
  const cache = { today: clock.today(ctx) };
  const assigned = ctx.db.prepare(`SELECT s.*, pa.assigned_at, pa.due_on FROM subject s
    JOIN person_assignment pa ON pa.subject_id = s.id
    WHERE pa.person_id = ? AND s.status = 'published'`).all(personId)
    .map((s) => ({ ...s, progress: progressFor(ctx, personId, s, s.due_on, cache) }))
    .sort(compareTraining);
  const open = ctx.db.prepare(`SELECT s.* FROM subject s WHERE s.status = 'published' AND s.open_to_everyone = 1
    AND NOT EXISTS (SELECT 1 FROM person_assignment pa WHERE pa.subject_id = s.id AND pa.person_id = ?)
    ORDER BY s.title COLLATE NOCASE`).all(personId)
    .map((s) => ({ ...s, progress: progressFor(ctx, personId, s, null, cache) }));
  return { assigned, open };
}

// Progress of everyone assigned to a subject (shown to its owner and admins in the editor).
function subjectAssignees(ctx, subject) {
  const cache = { today: clock.today(ctx) };
  return ctx.db.prepare(`SELECT p.*, pa.assigned_at, pa.due_on FROM person_assignment pa
    JOIN person p ON p.id = pa.person_id WHERE pa.subject_id = ? ORDER BY p.name COLLATE NOCASE`).all(subject.id)
    .map((p) => ({
      ...p,
      progress: progressFor(ctx, p.id, subject, p.due_on, cache),
      basis: assignmentBasis(ctx, subject, p.id),
    }));
}

module.exports = {
  newId, logEvent, getSettings, getPerson, getPersonByEmail, normalizeEmail, normalizeName,
  listPeople, listRoles, rolesOfPerson, peopleWithRole, isEditor, isManager,
  directReports, canSeeTeamProgress, canSeePersonProgress, teamMembers, verificationDueOn, needsReview,
  getSubject, listSubjects, stepsOf, questionCount, roleAssignmentsOf, personAssignment,
  dueDateFor, ensureAssigned, emailAssigned, onFirstPublish, syncSubjectAssignments, syncPersonAssignments, assignmentBasis,
  canEditSubject, canReadSubject, progressFor, readStepIds, myTraining, subjectAssignees,
  SNAPSHOT_EVENT, policySnapshot, policyVersions, subjectSteps, questionsOf,
};
