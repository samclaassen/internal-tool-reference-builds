// Phase 2 database operations: create a project, hand off, change owner, edit details,
// comment, and every task action (complete, reopen, skip, unskip, edit, add).
//
// Every action runs in one transaction (BEGIN IMMEDIATE): it re-reads the project and its
// tasks, checks the rules from projects.js, writes the change, exactly one Event row (R14)
// and any queued Notification rows (section 11). A refused action throws AppError before
// anything is written, and the transaction rolls back, so it changes nothing.

import { randomUUID } from 'node:crypto';
import { tx } from './db.js';
import { addDays, dateInZone, diffDays, formatShortDate, isValidDate } from './dates.js';
import {
  PROJECT_LIMITS, STAGE_LABEL, TASK_STAGES, canManage, checkHandoff, checkPlanning, checkProjectChange, checkTaskPlanning,
  checkTick, nextStage, planProject, projectStats, sortTasks, stageIndex,
} from './projects.js';
import { getPerson, getSettings, getTemplate, listPeople, templateTasks } from './services.js';
import { AppError, bool, charCount, foldCase, optionalText, text } from './validate.js';

const plain = (row) => (row ? { ...row } : null);
const plainAll = (rows) => rows.map((r) => ({ ...r }));

export function projectLabel(p) {
  return `${p.client_name} · ${p.name}`;
}

function throwRefusal(r) {
  if (r) throw new AppError(r.message, r.status);
}

function today(db, clock) {
  const tz = getSettings(db).time_zone;
  return { tz, today: clock.today(tz) };
}

// ---------------------------------------------------------------- reads

export function getProject(db, id) {
  if (!id) return null;
  return plain(db.prepare('SELECT * FROM project WHERE id = ?').get(String(id)));
}

export function getTasks(db, projectId) {
  return sortTasks(plainAll(db.prepare('SELECT * FROM task WHERE project_id = ?').all(projectId)));
}

export function getTask(db, projectId, taskId) {
  return plain(db.prepare('SELECT * FROM task WHERE id = ? AND project_id = ?').get(String(taskId), String(projectId)));
}

export function listProjects(db) {
  return plainAll(db.prepare('SELECT * FROM project ORDER BY client_name COLLATE NOCASE, name COLLATE NOCASE').all());
}

/** Every project with its tasks and computed stats (section 7). */
export function projectsWithStats(db, todayDate, tz) {
  const tasksBy = new Map();
  for (const t of plainAll(db.prepare('SELECT * FROM task').all())) {
    if (!tasksBy.has(t.project_id)) tasksBy.set(t.project_id, []);
    tasksBy.get(t.project_id).push(t);
  }
  const people = new Map(listPeople(db).map((p) => [p.id, p]));
  return listProjects(db).map((p) => {
    const tasks = sortTasks(tasksBy.get(p.id) || []);
    return { project: p, tasks, owner: people.get(p.owner_id), stats: projectStats(p, tasks, todayDate, tz) };
  });
}

export function getHandoffs(db, projectId) {
  return plainAll(db.prepare('SELECT * FROM handoff WHERE project_id = ? ORDER BY created_at, rowid').all(projectId));
}

export function getEvents(db, projectId) {
  return plainAll(db.prepare('SELECT * FROM event WHERE project_id = ? ORDER BY created_at, rowid').all(projectId)).map((e) => ({
    ...e, data: e.data ? JSON.parse(e.data) : null,
  }));
}

/** When each stage started: Kickoff at creation, every later stage at the handoff into it. */
export function stageStarts(project, handoffs) {
  const out = { kickoff: project.created_at, setup: null, training: null, live: null };
  for (const h of handoffs) out[h.to_stage] = h.created_at;
  return out;
}

// ---------------------------------------------------------------- writes: helpers

export function writeEvent(db, { projectId, taskId = null, actorId, type, comment = null, data = null, now }) {
  db.prepare(
    'INSERT INTO event (id, project_id, task_id, actor_id, created_at, type, comment, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(randomUUID(), projectId, taskId, actorId, now, type, comment, data ? JSON.stringify(data) : null);
  db.prepare('UPDATE project SET updated_at = ? WHERE id = ?').run(now, projectId);
}

/** Section 11: write to the outbox with status queued, inside the action's transaction. outbox.js delivers it after commit. */
export function queueNotification(db, { personId, projectId, kind, subject, body, now }) {
  db.prepare(
    `INSERT INTO notification (id, person_id, project_id, subject, body, kind, status, attempts, created_at, sent_at, error)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, NULL, NULL)`,
  ).run(randomUUID(), personId, projectId, subject, body, kind, now);
}

export function taskList(tasks, todayDate) {
  return tasks.map((t) => `${t.title}, due ${formatShortDate(t.due_date, todayDate)}`).join('; ');
}

/** "Stage started": owners of open tasks in the stage, except the actor and the project owner; one per person. */
function queueStageStarted(db, { project, tasks, stage, actorId, now, todayDate }) {
  const byOwner = new Map();
  for (const t of tasks) {
    if (t.stage !== stage || t.status !== 'open') continue;
    if (t.owner_id === actorId || t.owner_id === project.owner_id) continue;
    if (!byOwner.has(t.owner_id)) byOwner.set(t.owner_id, []);
    byOwner.get(t.owner_id).push(t);
  }
  for (const [personId, list] of byOwner) {
    queueNotification(db, {
      personId,
      projectId: project.id,
      kind: 'stage_started',
      subject: `${STAGE_LABEL[stage]} has started on ${projectLabel(project)}`,
      body: `${STAGE_LABEL[stage]} has started on ${projectLabel(project)}. Your tasks: ${taskList(list, todayDate)}.`,
      now,
    });
  }
}

function yourTasks(project, tasks, personId, todayDate) {
  const mine = tasks.filter((t) => t.stage === project.stage && t.status === 'open' && t.owner_id === personId);
  return mine.length ? ` Your tasks: ${taskList(mine, todayDate)}.` : '';
}

export function requireActivePerson(db, id, field, what) {
  const person = getPerson(db, text(id));
  if (!person) throw new AppError(`Choose ${what}.`, 400, field);
  if (!person.active) throw new AppError(`${person.name} is inactive and can't ${field === 'owner_id' && what === 'an owner' ? 'own tasks' : 'own a project'}.`, 400, field);
  return person;
}

export function loadForUpdate(db, projectId) {
  const project = getProject(db, projectId);
  if (!project) throw new AppError('Project not found.', 404);
  return project;
}

function loadTaskForUpdate(db, projectId, taskId) {
  const project = loadForUpdate(db, projectId);
  const task = getTask(db, project.id, taskId);
  if (!task) throw new AppError('Task not found.', 404);
  return { project, task };
}

// ---------------------------------------------------------------- create (section 6)

function planInput(db, input, todayDate) {
  const template = getTemplate(db, text(input.template_id));
  return {
    template,
    plan: planProject({
      clientName: input.client_name,
      projectName: input.project_name ?? input.name,
      startDate: text(input.start_date),
      ownerId: text(input.owner_id),
      template,
      templateTasks: template ? templateTasks(db, template.id) : [],
      people: listPeople(db),
      existingProjects: listProjects(db),
      today: todayDate,
    }),
  };
}

/** The New project preview. Never writes. */
export function previewProject(db, clock, input) {
  const { today: todayDate } = today(db, clock);
  return { today: todayDate, ...planInput(db, input, todayDate) };
}

export class StaleTemplateError extends AppError {
  constructor(preview) {
    super('The template changed. Review the new preview.', 409, 'template_id');
    this.preview = preview;
  }
}

/**
 * input: client_name, project_name (or name), template_id, start_date, owner_id, and
 * template_version (the template's updated_at when the preview was shown; optional).
 */
export function createProject(db, clock, actor, input) {
  return tx(db, () => {
    const { today: todayDate } = today(db, clock);
    const { template, plan } = planInput(db, input, todayDate);
    const shownVersion = optionalText(input.template_version);
    if (template && shownVersion && shownVersion !== template.updated_at) {
      throw new StaleTemplateError({ today: todayDate, template, plan });
    }
    if (plan.errors.length) {
      const e = plan.errors[0];
      const err = new AppError(e.message, e.status, e.field);
      err.errors = plan.errors;
      throw err;
    }
    const now = clock.nowIso();
    const owner = getPerson(db, text(input.owner_id));
    const id = randomUUID();
    const clientName = text(input.client_name);
    const name = text(input.project_name ?? input.name);
    const startDate = text(input.start_date);
    db.prepare(
      `INSERT INTO project (id, client_name, name, template_id, template_name, owner_id, created_by_id, start_date, stage, status,
        stage_started_at, on_hold_since, hold_reason, cancelled_at, cancel_reason, live_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'kickoff', 'active', ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(id, clientName, name, template.id, template.name, owner.id, actor.id, startDate, now, now, now);
    const ins = db.prepare(
      `INSERT INTO task (id, project_id, template_task_id, stage, position, title, description, visible_to_client, owner_id, due_date,
        status, skip_reason, closed_at, closed_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, NULL, ?, ?)`,
    );
    const tasks = plan.tasks.map((t) => {
      const taskId = randomUUID();
      ins.run(taskId, id, t.template_task_id, t.stage, t.position, t.title, t.description, t.visible_to_client, t.owner_id, t.due_date, now, now);
      return { ...t, id: taskId, project_id: id };
    });
    writeEvent(db, {
      projectId: id,
      actorId: actor.id,
      type: 'project_created',
      now,
      data: {
        template_id: template.id,
        template_name: template.name,
        template_version: template.updated_at,
        start_date: startDate,
        owner_id: owner.id,
        task_count: tasks.length,
        replaced_owners: plan.replacedOwners.map((r) => ({
          template_task_id: r.template_task_id, title: r.title, from_id: r.from_id, from_name: r.from_name, to_id: r.to_id, to_name: r.to_name,
        })),
      },
    });
    const project = getProject(db, id);
    // Section 11: project created (to the owner unless they created it) and Kickoff started.
    if (owner.id !== actor.id) {
      const mine = tasks.filter((t) => t.stage === 'kickoff' && t.owner_id === owner.id);
      queueNotification(db, {
        personId: owner.id,
        projectId: id,
        kind: 'project_created',
        subject: `You own ${projectLabel(project)}`,
        body: `${actor.name} created ${projectLabel(project)} and made you the owner.${mine.length ? ` Your Kickoff tasks: ${taskList(mine, todayDate)}.` : ''}`,
        now,
      });
    }
    queueStageStarted(db, { project, tasks, stage: 'kickoff', actorId: actor.id, now, todayDate });
    return project;
  });
}

// ---------------------------------------------------------------- hand off (R3, R4)

export function handOff(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    const tasks = getTasks(db, project.id);
    const expected = optionalText(input.from_stage);
    throwRefusal(checkHandoff(actor, project, tasks, expected));
    const to = nextStage(project.stage);
    const next = requireActivePerson(db, input.to_owner_id || project.owner_id, 'to_owner_id', 'a next owner');
    const note = optionalText(input.note);
    if (note && charCount(note) > PROJECT_LIMITS.note) {
      throw new AppError(`The note must be at most ${PROJECT_LIMITS.note} characters.`, 400, 'note');
    }
    const now = clock.nowIso();
    const { today: todayDate } = today(db, clock);
    // The gate and the stage change happen in this one transaction; the WHERE clause is a
    // second guard so the same stage can never be left twice.
    const res = db.prepare(
      `UPDATE project SET stage = ?, owner_id = ?, stage_started_at = ?, live_at = CASE WHEN ? = 'live' THEN ? ELSE live_at END, updated_at = ?
       WHERE id = ? AND stage = ? AND status = 'active'`,
    ).run(to, next.id, now, to, now, now, project.id, project.stage);
    if (Number(res.changes) !== 1) throw new AppError(`This project already moved to ${STAGE_LABEL[getProject(db, project.id).stage]}.`, 409);
    db.prepare(
      `INSERT INTO handoff (id, project_id, from_stage, to_stage, from_owner_id, to_owner_id, note, by_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), project.id, project.stage, to, project.owner_id, next.id, note, actor.id, now);
    writeEvent(db, {
      projectId: project.id,
      actorId: actor.id,
      type: 'handed_off',
      comment: note,
      now,
      data: { from_stage: project.stage, to_stage: to, from_owner_id: project.owner_id, to_owner_id: next.id },
    });
    const moved = getProject(db, project.id);
    if (next.id !== actor.id) {
      queueNotification(db, {
        personId: next.id,
        projectId: project.id,
        kind: 'handed_off',
        subject: `${projectLabel(moved)} is yours at ${STAGE_LABEL[to]}`,
        body: `${actor.name} handed ${projectLabel(moved)} to you at ${STAGE_LABEL[to]}.${note ? ` Note: ${/[.!?]$/.test(note) ? note : `${note}.`}` : ''}${yourTasks(moved, tasks, next.id, todayDate)}`,
        now,
      });
    }
    if (to === 'live') {
      const days = diffDays(dateInZone(new Date(now), today(db, clock).tz), moved.start_date);
      for (const admin of listPeople(db, { activeOnly: true }).filter((p) => p.is_admin && p.id !== actor.id)) {
        queueNotification(db, {
          personId: admin.id,
          projectId: project.id,
          kind: 'went_live',
          subject: `${projectLabel(moved)} is live`,
          body: `${projectLabel(moved)} is live, ${days} ${days === 1 ? 'day' : 'days'} after its start date.`,
          now,
        });
      }
    } else {
      queueStageStarted(db, { project: moved, tasks, stage: to, actorId: actor.id, now, todayDate });
    }
    return moved;
  });
}

// ---------------------------------------------------------------- change owner, edit details

export function changeOwner(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkProjectChange(actor, project));
    const next = requireActivePerson(db, input.owner_id, 'owner_id', 'a new owner');
    if (next.id === project.owner_id) throw new AppError(`${next.name} already owns this project.`, 400, 'owner_id');
    const now = clock.nowIso();
    const { today: todayDate } = today(db, clock);
    db.prepare('UPDATE project SET owner_id = ?, updated_at = ? WHERE id = ?').run(next.id, now, project.id);
    writeEvent(db, {
      projectId: project.id, actorId: actor.id, type: 'owner_changed', now,
      data: { from_owner_id: project.owner_id, to_owner_id: next.id },
    });
    const updated = getProject(db, project.id);
    if (next.id !== actor.id) {
      queueNotification(db, {
        personId: next.id,
        projectId: project.id,
        kind: 'owner_changed',
        subject: `You own ${projectLabel(updated)}`,
        body: `${actor.name} made you the owner of ${projectLabel(updated)} at ${STAGE_LABEL[updated.stage]}.${yourTasks(updated, getTasks(db, project.id), next.id, todayDate)}`,
        now,
      });
    }
    return updated;
  });
}

export function editDetails(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    throwRefusal(checkProjectChange(actor, project));
    const clientName = text(input.client_name);
    const name = text(input.project_name ?? input.name);
    const cn = charCount(clientName);
    if (cn === 0) throw new AppError('Client name is required.', 400, 'client_name');
    if (cn > PROJECT_LIMITS.clientName) throw new AppError(`Client name must be 1 to ${PROJECT_LIMITS.clientName} characters.`, 400, 'client_name');
    const pn = charCount(name);
    if (pn === 0) throw new AppError('Project name is required.', 400, 'name');
    if (pn > PROJECT_LIMITS.projectName) throw new AppError(`Project name must be 1 to ${PROJECT_LIMITS.projectName} characters.`, 400, 'name');
    if (clientName === project.client_name && name === project.name) throw new AppError('Nothing changed.', 400);
    const key = `${foldCase(clientName)}\u0000${foldCase(name)}`;
    const clash = listProjects(db).find((p) => p.id !== project.id && p.status !== 'cancelled'
      && `${foldCase(p.client_name)}\u0000${foldCase(p.name)}` === key);
    if (clash) throw new AppError(`${projectLabel(clash)} already exists.`, 409, 'name');
    const now = clock.nowIso();
    db.prepare('UPDATE project SET client_name = ?, name = ?, updated_at = ? WHERE id = ?').run(clientName, name, now, project.id);
    const data = {};
    if (clientName !== project.client_name) data.client_name = { from: project.client_name, to: clientName };
    if (name !== project.name) data.name = { from: project.name, to: name };
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'project_updated', now, data });
    return getProject(db, project.id);
  });
}

// ---------------------------------------------------------------- comment

export function addComment(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    const comment = text(input.comment);
    if (!comment) throw new AppError('Write a comment first.', 400, 'comment');
    if (charCount(comment) > PROJECT_LIMITS.comment) {
      throw new AppError(`A comment must be at most ${PROJECT_LIMITS.comment} characters.`, 400, 'comment');
    }
    const now = clock.nowIso();
    writeEvent(db, { projectId: project.id, actorId: actor.id, type: 'commented', comment, now });
    if (project.owner_id !== actor.id) {
      queueNotification(db, {
        personId: project.owner_id,
        projectId: project.id,
        kind: 'commented',
        subject: `${actor.name} commented on ${projectLabel(project)}`,
        body: comment,
        now,
      });
    }
    return getProject(db, project.id);
  });
}

// ---------------------------------------------------------------- task actions

export function completeTask(db, clock, actor, projectId, taskId) {
  return tick(db, clock, actor, projectId, taskId, 'complete');
}

export function reopenTask(db, clock, actor, projectId, taskId) {
  return tick(db, clock, actor, projectId, taskId, 'reopen');
}

function tick(db, clock, actor, projectId, taskId, action) {
  return tx(db, () => {
    const { project, task } = loadTaskForUpdate(db, projectId, taskId);
    throwRefusal(checkTick(actor, project, task, action));
    const now = clock.nowIso();
    if (action === 'complete') {
      db.prepare("UPDATE task SET status = 'done', closed_at = ?, closed_by_id = ?, updated_at = ? WHERE id = ? AND status = 'open'")
        .run(now, actor.id, now, task.id);
    } else {
      db.prepare("UPDATE task SET status = 'open', closed_at = NULL, closed_by_id = NULL, updated_at = ? WHERE id = ? AND status = 'done'")
        .run(now, task.id);
    }
    writeEvent(db, {
      projectId: project.id,
      taskId: task.id,
      actorId: actor.id,
      type: action === 'complete' ? 'task_completed' : 'task_reopened',
      now,
      data: { title: task.title, task_owner_id: task.owner_id, ...(action === 'reopen' ? { closed_by_id: task.closed_by_id } : {}) },
    });
    return getTask(db, project.id, task.id);
  });
}

export function skipTask(db, clock, actor, projectId, taskId, input = {}) {
  return tx(db, () => {
    const { project, task } = loadTaskForUpdate(db, projectId, taskId);
    throwRefusal(checkTaskPlanning(actor, project, task, 'skip'));
    const reason = text(input.reason ?? input.skip_reason);
    if (charCount(reason) < PROJECT_LIMITS.skipReasonMin) {
      throw new AppError('Give a reason of at least 3 characters for skipping.', 400, 'reason');
    }
    if (charCount(reason) > PROJECT_LIMITS.note) throw new AppError('The reason must be at most 1000 characters.', 400, 'reason');
    const now = clock.nowIso();
    db.prepare("UPDATE task SET status = 'skipped', skip_reason = ?, closed_at = ?, closed_by_id = ?, updated_at = ? WHERE id = ?")
      .run(reason, now, actor.id, now, task.id);
    writeEvent(db, {
      projectId: project.id, taskId: task.id, actorId: actor.id, type: 'task_skipped', comment: reason, now,
      data: { title: task.title, task_owner_id: task.owner_id },
    });
    return getTask(db, project.id, task.id);
  });
}

export function unskipTask(db, clock, actor, projectId, taskId) {
  return tx(db, () => {
    const { project, task } = loadTaskForUpdate(db, projectId, taskId);
    throwRefusal(checkTaskPlanning(actor, project, task, 'unskip'));
    const now = clock.nowIso();
    db.prepare("UPDATE task SET status = 'open', skip_reason = NULL, closed_at = NULL, closed_by_id = NULL, updated_at = ? WHERE id = ?")
      .run(now, task.id);
    writeEvent(db, {
      projectId: project.id, taskId: task.id, actorId: actor.id, type: 'task_unskipped', now,
      data: { title: task.title, previous_reason: task.skip_reason },
    });
    return getTask(db, project.id, task.id);
  });
}

function cleanDueDate(value, project) {
  const due = text(value);
  if (!isValidDate(due)) throw new AppError('Due date must be a real calendar date (YYYY-MM-DD).', 400, 'due_date');
  if (due < project.start_date) {
    throw new AppError(`The due date can't be before the project's start date (${formatShortDate(project.start_date)}, ${project.start_date.slice(0, 4)}).`, 400, 'due_date');
  }
  return due;
}

function cleanTitle(value) {
  const title = text(value);
  const n = charCount(title);
  if (n === 0) throw new AppError('Task title is required.', 400, 'title');
  if (n > PROJECT_LIMITS.taskTitle) throw new AppError(`Task title must be 1 to ${PROJECT_LIMITS.taskTitle} characters.`, 400, 'title');
  return title;
}

function visibility(input, fallback) {
  if (input.internal !== undefined) return bool(input.internal) ? 0 : 1;
  if (input.visible_to_client !== undefined) return bool(input.visible_to_client) ? 1 : 0;
  return fallback;
}

function queueAssigned(db, { actor, project, task, now, todayDate }) {
  if (task.owner_id === actor.id) return;
  queueNotification(db, {
    personId: task.owner_id,
    projectId: project.id,
    kind: 'task_assigned',
    subject: `${actor.name} assigned you ${task.title}`,
    body: `${actor.name} assigned you ${task.title} on ${projectLabel(project)}, due ${formatShortDate(task.due_date, todayDate)}.`,
    now,
  });
}

/** R11: title, owner, due date and client visibility of an open task. Fields left out stay as they are. */
export function editTask(db, clock, actor, projectId, taskId, input = {}) {
  return tx(db, () => {
    const { project, task } = loadTaskForUpdate(db, projectId, taskId);
    throwRefusal(checkTaskPlanning(actor, project, task, 'edit'));
    const title = input.title === undefined ? task.title : cleanTitle(input.title);
    let ownerId = task.owner_id;
    if (input.owner_id !== undefined && text(input.owner_id) !== task.owner_id) {
      ownerId = requireActivePerson(db, input.owner_id, 'owner_id', 'an owner').id;
    }
    const due = input.due_date === undefined ? task.due_date : cleanDueDate(input.due_date, project);
    const visible = visibility(input, task.visible_to_client);
    const changes = {};
    if (title !== task.title) changes.title = { from: task.title, to: title };
    if (ownerId !== task.owner_id) changes.owner_id = { from: task.owner_id, to: ownerId };
    if (due !== task.due_date) changes.due_date = { from: task.due_date, to: due };
    if (visible !== task.visible_to_client) changes.visible_to_client = { from: task.visible_to_client, to: visible };
    if (Object.keys(changes).length === 0) throw new AppError('Nothing changed.', 400);
    const now = clock.nowIso();
    db.prepare('UPDATE task SET title = ?, owner_id = ?, due_date = ?, visible_to_client = ?, updated_at = ? WHERE id = ?')
      .run(title, ownerId, due, visible, now, task.id);
    writeEvent(db, { projectId: project.id, taskId: task.id, actorId: actor.id, type: 'task_updated', now, data: { title, changes } });
    const updated = getTask(db, project.id, task.id);
    if (changes.owner_id) queueAssigned(db, { actor, project, task: updated, now, todayDate: today(db, clock).today });
    return updated;
  });
}

/** Add a task to the current or a later stage, at the end of that stage. */
export function addTask(db, clock, actor, projectId, input = {}) {
  return tx(db, () => {
    const project = loadForUpdate(db, projectId);
    const stage = text(input.stage);
    throwRefusal(checkPlanning(actor, project, stage));
    const title = cleanTitle(input.title);
    const description = optionalText(input.description);
    if (description && charCount(description) > PROJECT_LIMITS.taskDescription) {
      throw new AppError(`Description must be at most ${PROJECT_LIMITS.taskDescription} characters.`, 400, 'description');
    }
    const owner = requireActivePerson(db, input.owner_id || project.owner_id, 'owner_id', 'an owner');
    const due = cleanDueDate(input.due_date, project);
    const visible = visibility(input, 1);
    const pos = Number(db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM task WHERE project_id = ? AND stage = ?').get(project.id, stage).p) + 1;
    const now = clock.nowIso();
    const id = randomUUID();
    db.prepare(
      `INSERT INTO task (id, project_id, template_task_id, stage, position, title, description, visible_to_client, owner_id, due_date,
        status, skip_reason, closed_at, closed_by_id, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, NULL, ?, ?)`,
    ).run(id, project.id, stage, pos, title, description, visible, owner.id, due, now, now);
    writeEvent(db, {
      projectId: project.id, taskId: id, actorId: actor.id, type: 'task_added', now,
      data: { title, stage, owner_id: owner.id, due_date: due, visible_to_client: visible },
    });
    const task = getTask(db, project.id, id);
    queueAssigned(db, { actor, project, task, now, todayDate: today(db, clock).today });
    return task;
  });
}

// ---------------------------------------------------------------- screen queries

/** My tasks (screen 4): the person's open tasks, grouped. Cancelled projects are left out. */
export function myTasks(db, personId, todayDate, tz) {
  const rows = plainAll(db.prepare(
    `SELECT t.*, p.client_name, p.name AS project_name, p.stage AS project_stage, p.status AS project_status
     FROM task t JOIN project p ON p.id = t.project_id
     WHERE t.owner_id = ? AND t.status = 'open' AND p.status <> 'cancelled' AND p.stage <> 'live'`,
  ).all(personId));
  const groups = { overdue: [], today: [], next7: [], later: [], waiting: [], paused: [] };
  const week = addDays(todayDate, 7);
  for (const r of rows) {
    if (r.project_status === 'on_hold') groups.paused.push(r);
    else if (stageIndex(r.stage) > stageIndex(r.project_stage)) groups.waiting.push(r);
    else if (r.due_date < todayDate) groups.overdue.push(r);
    else if (r.due_date === todayDate) groups.today.push(r);
    else if (r.due_date <= week) groups.next7.push(r);
    else groups.later.push(r);
  }
  const sort = (a, b) => a.due_date.localeCompare(b.due_date)
    || a.client_name.localeCompare(b.client_name, 'en', { sensitivity: 'base' })
    || a.project_name.localeCompare(b.project_name, 'en', { sensitivity: 'base' })
    || stageIndex(a.stage) - stageIndex(b.stage) || a.position - b.position;
  for (const k of Object.keys(groups)) groups[k].sort(sort);
  return { groups, total: rows.length, tz };
}

export { canManage, TASK_STAGES };
