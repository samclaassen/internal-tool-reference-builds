// Phase 3 project actions: put on hold, resume (with the proposed shift), shift dates and
// cancel (section 8, R17, R18). Same pattern as projectService.js: one BEGIN IMMEDIATE
// transaction re-reads the project, checks the rules, writes the change, exactly one Event
// (R14) and any outbox rows (section 11). A refusal throws before anything is written.

import { tx } from './db.js';
import { getSettings, listPeople } from './services.js';
import {
  REASON_MIN, checkCancel, checkHold, checkResume, checkShift, planShift, proposedResumeShift,
} from './projects.js';
import {
  getProject, getTasks, loadForUpdate, projectLabel, queueNotification, writeEvent,
} from './projectService.js';
import { AppError, charCount, text, wholeNumber } from './validate.js';

const REASON_MAX = 1000;

function throwRefusal(r) {
  if (r) throw new AppError(r.message, r.status);
}

function tzToday(db, clock) {
  const tz = getSettings(db).time_zone;
  return { tz, today: clock.today(tz) };
}

function cleanReason(value, what) {
  const reason = text(value);
  if (charCount(reason) < REASON_MIN) throw new AppError(`Give a reason of at least ${REASON_MIN} characters for ${what}.`, 400, 'reason');
  if (charCount(reason) > REASON_MAX) throw new AppError(`The reason must be at most ${REASON_MAX} characters.`, 400, 'reason');
  return reason;
}

function cleanDays(value, { allowZero }) {
  const n = wholeNumber(value);
  if (n === null) throw new AppError(`Days must be a whole number from −365 to 365${allowZero ? '' : ', not 0'}.`, 400, 'days');
  return n;
}

/** Add a full stop unless the text already ends a sentence. */
function sentence(s) {
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function daysPhrase(n) {
  return `${Math.abs(n)} ${Math.abs(n) === 1 ? 'day' : 'days'}`;
}

/**
 * Section 11 "On hold, resumed, cancelled": the project owner and the owners of open tasks on
 * the project, except the actor. One row per person; inactive people are left out.
 */
function lifecycleRecipients(db, project, tasks, actorId) {
  const active = new Set(listPeople(db, { activeOnly: true }).map((p) => p.id));
  const ids = [project.owner_id, ...tasks.filter((t) => t.status === 'open').map((t) => t.owner_id)];
  return [...new Set(ids)].filter((id) => id !== actorId && active.has(id));
}

function queueLifecycle(db, { project, tasks, actor, kind, subject, body, now }) {
  for (const personId of lifecycleRecipients(db, project, tasks, actor.id)) {
    queueNotification(db, { personId, projectId: project.id, kind, subject, body, now });
  }
}

function applyMoves(db, moves, now) {
  const upd = db.prepare("UPDATE task SET due_date = ?, updated_at = ? WHERE id = ? AND status = 'open'");
  for (const m of moves) upd.run(m.to, now, m.id);
}

// ---------------------------------------------------------------- put on hold

export function putOnHold(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkHold(actor, project));
    const reason = cleanReason(input.reason ?? input.hold_reason, 'putting the project on hold');
    const now = clock.nowIso();
    db.prepare("UPDATE project SET status = 'on_hold', on_hold_since = ?, hold_reason = ?, updated_at = ? WHERE id = ? AND status = 'active'")
      .run(now, reason, now, project.id);
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'put_on_hold', comment: reason, now, data: { stage: project.stage } });
    const updated = getProject(db, project.id);
    const label = projectLabel(updated);
    queueLifecycle(db, {
      project: updated,
      tasks: getTasks(db, project.id),
      actor,
      kind: 'on_hold',
      subject: `${label} is on hold`,
      body: `${actor.name} put ${label} on hold. Reason: ${sentence(reason)}`,
      now,
    });
    return updated;
  });
}

// ---------------------------------------------------------------- resume (R18)

/** What the Resume dialog proposes: the whole days since on_hold_since. */
export function resumeProposal(db, clock, project) {
  const { tz, today } = tzToday(db, clock);
  return proposedResumeShift(project, today, tz);
}

/**
 * input.days: the shift to apply to every open task (any whole number from −365 to 365,
 * including 0). Left out, it defaults to the proposal.
 */
export function resumeProject(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkResume(actor, project));
    const { tz, today } = tzToday(db, clock);
    const proposed = proposedResumeShift(project, today, tz);
    const days = input.days === undefined || text(input.days) === '' ? proposed : cleanDays(input.days, { allowZero: true });
    const tasks = getTasks(db, project.id);
    const plan = planShift(project, tasks, days, { allowZero: true });
    throwRefusal(plan.refusal);
    const now = clock.nowIso();
    applyMoves(db, plan.moves, now);
    db.prepare("UPDATE project SET status = 'active', on_hold_since = NULL, hold_reason = NULL, updated_at = ? WHERE id = ? AND status = 'on_hold'")
      .run(now, project.id);
    writeEvent(db, {
      projectId: project.id,
      actorId: actor.id,
      type: 'resumed',
      now,
      data: {
        on_hold_since: project.on_hold_since,
        hold_reason: project.hold_reason,
        proposed_days: proposed,
        shift_days: days,
        moved: plan.moves,
      },
    });
    const updated = getProject(db, project.id);
    const label = projectLabel(updated);
    const moved = days === 0 || plan.moves.length === 0
      ? 'Due dates did not move.'
      : `Open due dates moved ${daysPhrase(days)} ${days > 0 ? 'later' : 'earlier'}.`;
    queueLifecycle(db, {
      project: updated,
      tasks: getTasks(db, project.id),
      actor,
      kind: 'resumed',
      subject: `${label} has resumed`,
      body: `${actor.name} resumed ${label}. ${moved}`,
      now,
    });
    return updated;
  });
}

// ---------------------------------------------------------------- shift dates (R17)

export function shiftDates(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkShift(actor, project));
    const days = cleanDays(input.days, { allowZero: false });
    const plan = planShift(project, getTasks(db, project.id), days);
    throwRefusal(plan.refusal);
    const now = clock.nowIso();
    applyMoves(db, plan.moves, now);
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'dates_shifted', now, data: { days, moved: plan.moves } });
    return { project: getProject(db, project.id), days, moved: plan.moves.length };
  });
}

// ---------------------------------------------------------------- cancel

export function cancelProject(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkCancel(actor, project));
    const reason = cleanReason(input.reason ?? input.cancel_reason, 'cancelling');
    const now = clock.nowIso();
    const tasks = getTasks(db, project.id);
    db.prepare(
      `UPDATE project SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, on_hold_since = NULL, hold_reason = NULL, updated_at = ?
       WHERE id = ? AND status IN ('active', 'on_hold') AND stage <> 'live'`,
    ).run(now, reason, now, project.id);
    writeEvent(db, {
      projectId: project.id,
      actorId: actor.id,
      type: 'cancelled',
      comment: reason,
      now,
      data: { stage: project.stage, from_status: project.status, on_hold_since: project.on_hold_since, hold_reason: project.hold_reason },
    });
    const updated = getProject(db, project.id);
    const label = projectLabel(updated);
    queueLifecycle(db, {
      project: updated,
      tasks,
      actor,
      kind: 'cancelled',
      subject: `${label} was cancelled`,
      body: `${actor.name} cancelled ${label}. Reason: ${sentence(reason)}`,
      now,
    });
    return updated;
  });
}

