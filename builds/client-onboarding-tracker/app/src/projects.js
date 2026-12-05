// Pure functions for Phase 2: project creation (section 6), progress, overdue and days in
// stage (section 7), and the permission and state rules for project and task actions
// (section 8, R1 to R5, R11, R12). Nothing here reads the database or the clock: callers
// pass in "today" and the rows, so the same inputs always give the same result.

import { addDays, dateInZone, diffDays, formatShortDate, isValidDate } from './dates.js';
import { charCount, foldCase } from './validate.js';

export const STAGES = ['kickoff', 'setup', 'training', 'live'];
export const TASK_STAGES = ['kickoff', 'setup', 'training'];
export const STAGE_LABEL = { kickoff: 'Kickoff', setup: 'Setup', training: 'Training', live: 'Live' };
export const STATUS_LABEL = { active: 'Active', on_hold: 'On hold', cancelled: 'Cancelled' };

export const PROJECT_LIMITS = { clientName: 80, projectName: 100, taskTitle: 160, taskDescription: 1000, note: 1000, comment: 2000, skipReasonMin: 3 };

export function stageIndex(stage) {
  return STAGES.indexOf(stage);
}

export function nextStage(stage) {
  const i = stageIndex(stage);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
}

export function previousStage(stage) {
  const i = stageIndex(stage);
  return i > 0 ? STAGES[i - 1] : null;
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || a.position - b.position);
}

/** R10, restated here so planProject stays pure. */
function templateProblem(template, templateTasks) {
  if (!template) return 'Choose a template.';
  const missing = TASK_STAGES.filter((s) => !templateTasks.some((t) => t.stage === s));
  if (!template.active) return `${template.name} is inactive and can't start a project.`;
  if (missing.length) {
    const words = missing.map((s) => STAGE_LABEL[s]);
    const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
    return `${template.name} can't start a project yet. Incomplete: needs ${list} tasks.`;
  }
  return null;
}

/**
 * Section 6: build a project from a template, without saving anything.
 *
 * input: {
 *   clientName, projectName, startDate (YYYY-MM-DD), ownerId,
 *   template ({ id, name, active, updated_at }), templateTasks (rows of TemplateTask),
 *   people (every Person, active or not), existingProjects ([{ client_name, name, status }]),
 *   today (YYYY-MM-DD, only used for the "already overdue" warning)
 * }
 * Returns { errors: [{ field, message, status }], tasks, replacedOwners, warnings, overdueCount }.
 * tasks are given whenever the template, start date and owner are usable, so the New project
 * preview can show them before the names are typed.
 */
export function planProject(input) {
  const errors = [];
  const people = new Map((input.people || []).map((p) => [p.id, p]));
  const clientName = String(input.clientName ?? '').trim();
  const projectName = String(input.projectName ?? '').trim();
  const startDate = String(input.startDate ?? '').trim();
  const owner = input.ownerId ? people.get(String(input.ownerId)) : null;
  const template = input.template || null;
  const templateTasks = input.templateTasks || [];

  // 1. Validate (R13, R10, R16).
  const cn = charCount(clientName);
  if (cn === 0) errors.push({ field: 'client_name', message: 'Client name is required.', status: 400 });
  else if (cn > PROJECT_LIMITS.clientName) errors.push({ field: 'client_name', message: `Client name must be 1 to ${PROJECT_LIMITS.clientName} characters.`, status: 400 });
  const pn = charCount(projectName);
  if (pn === 0) errors.push({ field: 'name', message: 'Project name is required.', status: 400 });
  else if (pn > PROJECT_LIMITS.projectName) errors.push({ field: 'name', message: `Project name must be 1 to ${PROJECT_LIMITS.projectName} characters.`, status: 400 });
  if (cn > 0 && pn > 0) {
    const key = `${foldCase(clientName)}\u0000${foldCase(projectName)}`;
    const clash = (input.existingProjects || []).find(
      (p) => p.status !== 'cancelled' && `${foldCase(p.client_name)}\u0000${foldCase(p.name)}` === key,
    );
    if (clash) errors.push({ field: 'name', message: `${clash.client_name} · ${clash.name} already exists.`, status: 409 });
  }
  const dateOk = isValidDate(startDate);
  if (!dateOk) errors.push({ field: 'start_date', message: 'Start date must be a real calendar date (YYYY-MM-DD).', status: 400 });
  if (!owner) errors.push({ field: 'owner_id', message: 'Choose a project owner.', status: 400 });
  else if (!owner.active) errors.push({ field: 'owner_id', message: `${owner.name} is inactive and can't own a project.`, status: 400 });
  const tplProblem = templateProblem(template, templateTasks);
  if (tplProblem) errors.push({ field: 'template_id', message: tplProblem, status: 400 });

  const result = { errors, tasks: [], replacedOwners: [], warnings: [], overdueCount: 0 };
  if (!dateOk || !owner || !owner.active || tplProblem) return result;

  // 2-4. Copy tasks in stage order then position; due = start + offset (calendar days); owners.
  const ordered = sortTasks(templateTasks);
  const replacedBy = new Map();
  for (const tt of ordered) {
    let ownerId = owner.id;
    let replaced = null;
    if (tt.default_owner_id) {
      const d = people.get(tt.default_owner_id);
      if (d && d.active) ownerId = d.id;
      else if (d) {
        replaced = { template_task_id: tt.id, title: tt.title, from_id: d.id, from_name: d.name, to_id: owner.id, to_name: owner.name };
        result.replacedOwners.push(replaced);
        replacedBy.set(d.id, replaced);
      }
    }
    result.tasks.push({
      template_task_id: tt.id,
      stage: tt.stage,
      position: tt.position,
      title: tt.title,
      description: tt.description ?? null,
      visible_to_client: tt.visible_to_client ? 1 : 0,
      owner_id: ownerId,
      owner_name: people.get(ownerId).name,
      due_date: addDays(startDate, tt.offset_days),
      status: 'open',
      replaced,
    });
  }

  if (input.today && isValidDate(input.today)) {
    result.overdueCount = result.tasks.filter((t) => t.due_date < input.today).length;
    if (result.overdueCount) {
      result.warnings.push(`${plural(result.overdueCount, 'task')} will already be overdue.`);
    }
  }
  for (const r of replacedBy.values()) result.warnings.push(`${r.from_name} is inactive; assigned to ${r.to_name}.`);
  return result;
}

// ---------------------------------------------------------------- section 7

/** R8: (done + skipped) / all, as a whole percent rounded half up. No tasks: 0%. */
export function progress(tasks) {
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === 'done').length;
  const skipped = tasks.filter((t) => t.status === 'skipped').length;
  const closed = done + skipped;
  // Integer arithmetic avoids floating-point surprises at exactly .5.
  const percent = total === 0 ? 0 : Math.floor((200 * closed + total) / (2 * total));
  return { total, done, skipped, closed, open: total - closed, percent };
}

/** R7: open, project active, due before today. Any stage counts. Sorted by due date then stage order. */
export function overdueTasks(project, tasks, today) {
  if (project.status !== 'active') return [];
  return sortTasks(tasks)
    .filter((t) => t.status === 'open' && t.due_date < today)
    .map((t) => ({ ...t, days_overdue: diffDays(today, t.due_date) }))
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || stageIndex(a.stage) - stageIndex(b.stage) || a.position - b.position);
}

/** Open tasks on an active project due exactly today (any stage, like overdue). */
export function dueTodayTasks(project, tasks, today) {
  if (project.status !== 'active') return [];
  return sortTasks(tasks).filter((t) => t.status === 'open' && t.due_date === today);
}

/** today - the date of stage_started_at in the team time zone. */
export function daysInStage(project, today, tz) {
  return diffDays(today, dateInZone(new Date(project.stage_started_at), tz));
}

export function liveDate(project, tz) {
  return project.live_at ? dateInZone(new Date(project.live_at), tz) : null;
}

export function projectStats(project, tasks, today, tz) {
  return {
    progress: progress(tasks),
    overdue: overdueTasks(project, tasks, today),
    dueToday: dueTodayTasks(project, tasks, today),
    daysInStage: daysInStage(project, today, tz),
    liveDate: liveDate(project, tz),
  };
}

/** Days overdue / due today as text (never colour only). */
export function dueLabel(task, project, today) {
  if (task.status !== 'open' || project.status !== 'active') return '';
  const d = diffDays(today, task.due_date);
  if (d > 0) return `${plural(d, 'day')} overdue`;
  if (d === 0) return 'due today';
  return '';
}

// ---------------------------------------------------------------- rules (R1 to R5, R11, R12)
// Each check returns null when allowed, or { message, status } when refused.

const refuse = (message, status = 409) => ({ message, status });

export function isFinal(project) {
  return project.stage === 'live' || project.status === 'cancelled';
}

/** R1: changes beyond create, comment and own-task ticks are for the project owner and admins. */
export function canManage(user, project) {
  return !!user && (!!user.is_admin || project.owner_id === user.id);
}

function finalRefusal(project, what) {
  if (project.status === 'cancelled') return refuse(`This project is cancelled; ${what}.`);
  if (project.stage === 'live') return refuse(`This project is live; ${what}.`);
  return null;
}

/** The task's stage relative to the current stage: earlier ones are locked for good (R5). */
function stageLock(project, task) {
  const ts = stageIndex(task.stage);
  const ps = stageIndex(project.stage);
  if (ts < ps) return refuse(`${STAGE_LABEL[task.stage]} is finished; its tasks are locked.`);
  return null;
}

/** R2: complete (open -> done) or reopen (done -> open). */
export function checkTick(user, project, task, action) {
  const allowed = !!user && (user.is_admin || project.owner_id === user.id || task.owner_id === user.id);
  if (!allowed) {
    return refuse(`Only the task owner, the project owner or an admin can ${action === 'complete' ? 'complete' : 'reopen'} this task.`, 403);
  }
  const fin = finalRefusal(project, 'its tasks are locked');
  if (fin) return fin;
  const lock = stageLock(project, task);
  if (lock) return lock;
  if (stageIndex(task.stage) > stageIndex(project.stage)) {
    return refuse(`${STAGE_LABEL[task.stage]} hasn't started yet. This task starts after ${STAGE_LABEL[previousStage(task.stage)]}.`);
  }
  if (project.status !== 'active') {
    return refuse('This project is on hold. Its tasks can be completed or reopened after it resumes.');
  }
  if (action === 'complete') {
    if (task.status === 'done') return refuse('This task is already done.');
    if (task.status === 'skipped') return refuse('This task was skipped. Unskip it first.');
  } else {
    if (task.status === 'open') return refuse('This task is already open.');
    if (task.status === 'skipped') return refuse('This task was skipped. Use Unskip instead.');
  }
  return null;
}

/** Planning actions on a task or a stage (skip, unskip, edit, add): owner/admin, current or later stage, active or on hold. */
export function checkPlanning(user, project, stage) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can do this.', 403);
  const fin = finalRefusal(project, 'its tasks are locked');
  if (fin) return fin;
  if (!TASK_STAGES.includes(stage)) return refuse('Stage must be Kickoff, Setup or Training.', 400);
  if (stageIndex(stage) < stageIndex(project.stage)) return refuse(`${STAGE_LABEL[stage]} is finished; its tasks are locked.`);
  return null;
}

export function checkTaskPlanning(user, project, task, action) {
  const base = checkPlanning(user, project, task.stage);
  if (base) return base;
  if (action === 'skip') {
    if (task.status === 'skipped') return refuse('This task is already skipped.');
    if (task.status === 'done') return refuse('Reopen the task first.');
  } else if (action === 'unskip') {
    if (task.status !== 'skipped') return refuse('This task is not skipped.');
  } else if (action === 'edit') {
    if (task.status === 'done') return refuse('Reopen the task first.');
    if (task.status === 'skipped') return refuse('Unskip the task first.');
  }
  return null;
}

/** Change owner and edit details: owner/admin, active or on hold, not Live (section 8). */
export function checkProjectChange(user, project) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can do this.', 403);
  return finalRefusal(project, 'it can no longer be changed');
}

/**
 * R3/R4 gate. expectedStage is the stage the person saw when they pressed Hand off; if the
 * project has moved since, refuse with "This project already moved to Setup." (section 14).
 */
export function checkHandoff(user, project, tasks, expectedStage = null) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can hand off this project.', 403);
  if (expectedStage && expectedStage !== project.stage) {
    return refuse(`This project already moved to ${STAGE_LABEL[project.stage]}.`);
  }
  if (project.status === 'cancelled') return refuse('This project is cancelled; it can no longer be handed off.');
  if (project.stage === 'live') return refuse('This project is already live.');
  if (project.status !== 'active') return refuse('This project is on hold. Resume it before handing off.');
  const open = sortTasks(tasks).filter((t) => t.stage === project.stage && t.status === 'open');
  if (open.length) {
    return refuse(`${STAGE_LABEL[project.stage]} isn't finished: ${plural(open.length, 'open task')} (${open.map((t) => t.title).join(', ')}).`);
  }
  return null;
}

/** "Oct 14" relative to today's year. */
export function shortDate(date, today) {
  return formatShortDate(date, today);
}

// ---------------------------------------------------------------- Phase 3: hold, resume, shift dates, cancel
// (section 8, R17, R18). Same convention: null when allowed, { message, status } when refused.

export const SHIFT_LIMIT = 365;
export const REASON_MIN = 3;

/** Put on hold: project owner or admin; active and not Live. */
export function checkHold(user, project) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can put this project on hold.', 403);
  const fin = finalRefusal(project, 'it can no longer be put on hold');
  if (fin) return fin;
  if (project.status === 'on_hold') return refuse('This project is already on hold.');
  return null;
}

/** Resume: project owner or admin; on hold. */
export function checkResume(user, project) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can resume this project.', 403);
  const fin = finalRefusal(project, 'it can no longer be resumed');
  if (fin) return fin;
  if (project.status !== 'on_hold') return refuse('This project is not on hold.');
  return null;
}

/** Shift dates: project owner or admin; active or on hold, not Live. */
export function checkShift(user, project) {
  if (!canManage(user, project)) return refuse('Only the project owner or an admin can shift dates.', 403);
  return finalRefusal(project, 'its dates can no longer be shifted');
}

/** Cancel: admins only; active or on hold, not Live. */
export function checkCancel(user, project) {
  if (!user || !user.is_admin) return refuse('Only an admin can cancel a project.', 403);
  if (project.status === 'cancelled') return refuse('This project is already cancelled.');
  if (project.stage === 'live') return refuse('This project is live; it can no longer be cancelled.');
  return null;
}

/**
 * R17: move the due date of every open task by n calendar days. Pure.
 * Returns { moves: [{ id, title, from, to }], refusal } where refusal is set (and nothing
 * should move) when any new due date would fall before the project's start date.
 * allowZero is used by Resume (R18), which may move dates by 0.
 */
export function planShift(project, tasks, n, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(n) || n < -SHIFT_LIMIT || n > SHIFT_LIMIT || (n === 0 && !allowZero)) {
    return {
      moves: [],
      refusal: refuse(`Days must be a whole number from −${SHIFT_LIMIT} to ${SHIFT_LIMIT}${allowZero ? '' : ', not 0'}.`, 400),
    };
  }
  const open = sortTasks(tasks).filter((t) => t.status === 'open');
  if (n === 0) return { moves: [], refusal: null };
  if (!open.length) return { moves: [], refusal: refuse('There are no open tasks to shift.') };
  const moves = open.map((t) => ({ id: t.id, title: t.title, from: t.due_date, to: addDays(t.due_date, n) }));
  const early = moves.filter((m) => m.to < project.start_date);
  if (early.length) {
    return {
      moves: [],
      refusal: refuse(`Shifting by ${n} ${Math.abs(n) === 1 ? 'day' : 'days'} would move ${plural(early.length, 'task')} before the start date (${formatShortDate(project.start_date)}, ${project.start_date.slice(0, 4)}): ${early.map((m) => m.title).join(', ')}. Nothing moved.`),
    };
  }
  return { moves, refusal: null };
}

/** R18: Resume proposes the whole days since on_hold_since (team time zone), capped to the shift range. */
export function proposedResumeShift(project, today, tz) {
  if (!project.on_hold_since) return 0;
  const days = diffDays(today, dateInZone(new Date(project.on_hold_since), tz));
  return Math.max(-SHIFT_LIMIT, Math.min(SHIFT_LIMIT, days));
}
