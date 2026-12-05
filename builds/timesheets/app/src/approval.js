'use strict';
// Approve, reject and withdraw approval (section 7) with R6, R9, R10, R13 and R14,
// enforced on the server for every route.
const { tx } = require('./db');
const { UserError, one, getPerson, getSettings, logEvent } = require('./admin');
const T = require('./timesheet');
const { queueEmail } = require('./outbox');
const { checkBudgets, valuedEntries, totalsByStatus } = require('./projects');
const { fmtDateShort } = require('./time');
const { fmtHours, fmtMoney } = require('./format');

const STALE = 'This timesheet changed. Reload to see the latest version.';
const OWN_WEEK = "You can't approve or reject your own timesheet.";

/**
 * R7 plus approvers: how `viewer` may see this week.
 * 'self' | 'admin' | 'manager' | 'approver' | 'owner' | null.
 * The week's approver can always open it, even if they are no longer the person's manager
 * (weeks already submitted keep their approver).
 */
function weekAccess(db, viewer, week, person) {
  if (!viewer || !person) return null;
  const mode = T.viewMode(db, viewer, person);
  if (mode === 'self' || mode === 'admin' || mode === 'manager') return mode;
  if (week && (week.approver_id === viewer.id || week.approved_by === viewer.id)) return 'approver';
  if (mode === 'owner' && week && db.prepare(`SELECT 1 FROM entry e JOIN project p ON p.id = e.project_id
      WHERE e.week_id = ? AND p.owner_id = ? LIMIT 1`).get(week.id, viewer.id)) return 'owner';
  return null;
}

/** Load a week by id for an action; "Not found" unless the actor can see it. */
function loadWeek(db, actor, weekId) {
  const week = T.getWeekById(db, String(weekId || ''));
  if (!week) throw new UserError('Not found', 404);
  const person = getPerson(db, week.person_id);
  if (!weekAccess(db, actor, week, person)) throw new UserError('Not found', 404);
  return { week, person };
}

/** R13: the version the page was loaded with must still be current. */
function assertVersion(week, input) {
  const raw = input.version == null ? '' : String(one(input.version)).trim();
  if (!/^\d+$/.test(raw)) throw new UserError('This request is missing the timesheet version. Reload to see the latest version.', 400);
  if (Number(raw) !== week.version) throw new UserError(STALE, 409);
}

/** Only the week's approver approves or rejects it; nobody approves their own week. */
function assertApprover(db, actor, week) {
  if (week.person_id === actor.id) throw new UserError(OWN_WEEK, 403);
  if (week.status === 'submitted' && week.approver_id !== actor.id) {
    const approver = getPerson(db, week.approver_id);
    throw new UserError(`Only ${approver ? approver.name : 'the approver'}, the approver of this timesheet, can approve or reject it.`, 403);
  }
}

function notWaiting(db, week) {
  if (week.status === 'draft') return "This timesheet isn't submitted, so there is nothing to approve or reject.";
  const by = getPerson(db, week.approved_by);
  return `This timesheet is already approved${by ? ` by ${by.name}` : ''}.`;
}

function cleanText(v, { label, min, max }) {
  const s = v == null ? '' : String(one(v)).trim();
  if (!s) throw new UserError(`${label} is required (${min} to ${max} characters).`);
  if (s.length < min) throw new UserError(`${label} must be at least ${min} characters.`);
  if (s.length > max) throw new UserError(`${label} can be at most ${max} characters (this one has ${s.length}).`);
  return s;
}

const signature = (db) => `${getSettings(db).company_name} Timesheets`;
const firstName = (p) => p.name.split(/\s+/)[0];
const weekProjectIds = (db, weekId) => db.prepare('SELECT DISTINCT project_id FROM entry WHERE week_id = ?').all(weekId).map((r) => r.project_id);

// ---------- approve ----------

function approveWeek(db, clock, actor, weekId, input = {}) {
  return tx(db, () => {
    const { week, person } = loadWeek(db, actor, weekId);
    assertApprover(db, actor, week);
    assertVersion(week, input);
    if (week.status !== 'submitted') throw new UserError(notWaiting(db, week), 409);
    const now = clock.nowIso();
    // R9: copy each entry's project rate onto the entry (null for non-billable projects).
    db.prepare(`UPDATE entry SET rate_cents = (SELECT CASE WHEN p.billable = 1 THEN p.rate_cents END FROM project p WHERE p.id = entry.project_id)
      WHERE week_id = ?`).run(week.id);
    db.prepare("UPDATE week SET status = 'approved', approved_at = ?, approved_by = ?, version = version + 1 WHERE id = ?")
      .run(now, actor.id, week.id);
    const totals = totalsByStatus(valuedEntries(db, { weekId: week.id })).all;
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, type: 'approved',
      data: { total_minutes: totals.minutes, billable_minutes: totals.billable_minutes, value_cents: totals.value_cents } });
    const weekOf = fmtDateShort(week.week_start);
    queueEmail(db, clock, {
      kind: 'approved',
      person,
      subject: `Approved: your timesheet for the week of ${weekOf}`,
      body: [
        `Hi ${firstName(person)},`, '',
        `${actor.name} approved your timesheet for the week of ${T.fmtWeekRange(week.week_start)} (${fmtHours(totals.minutes)}).`,
        'It is now locked. If something needs fixing, ask an admin to withdraw the approval.', '', signature(db),
      ].join('\n'),
    });
    // R10: budgets are checked right after every approve.
    const warnings = checkBudgets(db, clock, weekProjectIds(db, week.id));
    return { week: T.getWeekById(db, week.id), person, warnings };
  });
}

// ---------- reject ----------

function rejectWeek(db, clock, actor, weekId, input = {}) {
  return tx(db, () => {
    const { week, person } = loadWeek(db, actor, weekId);
    assertApprover(db, actor, week);
    assertVersion(week, input);
    if (week.status !== 'submitted') throw new UserError(notWaiting(db, week), 409);
    const comment = cleanText(input.comment, { label: 'A comment saying what needs to change', min: 5, max: 300 });
    db.prepare("UPDATE week SET status = 'draft', submitted_at = NULL, approver_id = NULL, version = version + 1 WHERE id = ?").run(week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, type: 'rejected',
      data: { comment, approver_id: week.approver_id, submitted_at: week.submitted_at } });
    const weekOf = fmtDateShort(week.week_start);
    queueEmail(db, clock, {
      kind: 'rejected',
      person,
      subject: `Changes needed on your timesheet for the week of ${weekOf}`,
      body: [
        `Hi ${firstName(person)},`, '',
        `${actor.name} sent your timesheet for the week of ${T.fmtWeekRange(week.week_start)} back with this comment:`, '',
        `"${comment}"`, '',
        "It's a draft again. Make the changes and submit it again.", '', signature(db),
      ].join('\n'),
    });
    return { week: T.getWeekById(db, week.id), person, comment };
  });
}

// ---------- withdraw approval (admin) ----------

function withdrawApproval(db, clock, actor, weekId, input = {}) {
  return tx(db, () => {
    const { week, person } = loadWeek(db, actor, weekId);
    if (!actor.is_admin) throw new UserError('Only admins can withdraw an approval.', 403);
    assertVersion(week, input);
    if (week.status !== 'approved') {
      throw new UserError(week.status === 'submitted'
        ? "This timesheet isn't approved yet, so there is no approval to withdraw."
        : "This timesheet isn't approved, so there is no approval to withdraw.", 409);
    }
    const reason = cleanText(input.reason, { label: 'A reason for withdrawing the approval', min: 5, max: 300 });
    const approver = getPerson(db, week.approved_by) || getPerson(db, week.approver_id);
    // R9: rates on entries are cleared; the week values at current rates again until re-approved.
    db.prepare('UPDATE entry SET rate_cents = NULL WHERE week_id = ?').run(week.id);
    db.prepare(`UPDATE week SET status = 'draft', submitted_at = NULL, approver_id = NULL, approved_at = NULL, approved_by = NULL,
      version = version + 1 WHERE id = ?`).run(week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, type: 'approval_withdrawn',
      data: { reason, approved_by: week.approved_by, approved_at: week.approved_at, approver_id: week.approver_id } });
    const weekOf = fmtDateShort(week.week_start);
    const subject = `Approval withdrawn: week of ${weekOf}`;
    const recipients = [person];
    if (approver && approver.id !== person.id) recipients.push(approver);
    for (const r of recipients) {
      const isPerson = r.id === person.id;
      queueEmail(db, clock, {
        kind: 'approval_withdrawn',
        person: r,
        subject,
        body: [
          `Hi ${firstName(r)},`, '',
          `${actor.name} withdrew the approval of ${isPerson ? 'your' : `${person.name}'s`} timesheet for the week of ${T.fmtWeekRange(week.week_start)}. The reason:`, '',
          `"${reason}"`, '',
          isPerson ? "It's a draft again, so you can edit it. Submit it again when it's ready."
            : `It's a draft again. ${person.name} can edit it and submit it again for approval.`,
          '', signature(db),
        ].join('\n'),
      });
    }
    return { week: T.getWeekById(db, week.id), person, approver };
  });
}

// ---------- lists for the Approvals screen ----------

function weekTotals(db, weekId) {
  return totalsByStatus(valuedEntries(db, { weekId })).all;
}

/** Submitted weeks waiting for this approver, oldest first. */
function waitingFor(db, approverId) {
  return db.prepare(`SELECT w.*, p.name AS person_name FROM week w JOIN person p ON p.id = w.person_id
    WHERE w.status = 'submitted' AND w.approver_id = ? AND w.person_id <> ?
    ORDER BY w.week_start, w.submitted_at, p.name COLLATE NOCASE`).all(approverId, approverId)
    .map((w) => ({ ...w, totals: weekTotals(db, w.id) }));
}

const waitingCount = (db, approverId) => db.prepare(
  "SELECT count(*) AS n FROM week WHERE status = 'submitted' AND approver_id = ? AND person_id <> ?").get(approverId, approverId).n;

/** Approved weeks, newest first (for admins, who can withdraw an approval). */
function approvedWeeks(db, limit = 50) {
  return db.prepare(`SELECT w.*, p.name AS person_name, a.name AS approved_by_name FROM week w JOIN person p ON p.id = w.person_id
    LEFT JOIN person a ON a.id = w.approved_by WHERE w.status = 'approved'
    ORDER BY w.week_start DESC, w.approved_at DESC, p.name COLLATE NOCASE LIMIT ?`).all(limit)
    .map((w) => ({ ...w, totals: weekTotals(db, w.id) }));
}

/** The last reject or approval-withdrawn on a draft week, to show the person why it came back. */
function lastReturn(db, week) {
  if (!week || week.status !== 'draft') return null;
  const ev = db.prepare(`SELECT * FROM event WHERE week_id = ? AND type IN ('submitted', 'withdrawn', 'approved', 'rejected', 'approval_withdrawn')
    ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(week.id);
  if (!ev || (ev.type !== 'rejected' && ev.type !== 'approval_withdrawn')) return null;
  const data = JSON.parse(ev.data);
  return { type: ev.type, by: getPerson(db, ev.actor_id), text: ev.type === 'rejected' ? data.comment : data.reason, at: ev.created_at };
}

module.exports = {
  STALE, OWN_WEEK, weekAccess, approveWeek, rejectWeek, withdrawApproval, waitingFor, waitingCount, approvedWeeks,
  weekTotals, lastReturn, fmtMoney,
};
