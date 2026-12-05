'use strict';
// Projects and phases (section 7, screens 4 and 5): the list, the project page,
// create, edit, the status transitions (Confirm, Mark lost, Close) and phases
// (add, edit, delete), with R5 and R10. Every status check runs inside the same
// transaction as the change (R12). Numbers come from planner/calc (R11).
// Callers check "Planners only." first (R1).

const { randomUUID } = require('node:crypto');
const { transaction } = require('./db');
const { AppError } = require('./context');
const dates = require('./dates');
const calc = require('./calc');
const planner = require('./planner');
const { nextTimestamp } = require('./bookings');
const notify = require('./notify');

const MSG = {
  onlyConfirm: 'Only tentative projects can be confirmed.',
  onlyLost: 'Only tentative projects can be marked lost.',
  onlyClose: 'Only confirmed projects can be closed.',
  needsPhase: 'A project needs at least one phase.',
  budget: 'Enter a whole number of hours from 1 to 100,000, or leave it empty.',
  alreadyDeleted: 'This was already deleted.',
  // Not given by the spec:
  projectName: 'Enter a project name of 1 to 80 characters.',
  client: 'Keep the client to 80 characters or fewer.',
  status: 'Choose Tentative or Confirmed.',
  phaseName: 'Enter a phase name of 1 to 60 characters.',
  projectGone: 'This project no longer exists. Reload to see the latest.',
  phaseGone: 'This phase no longer exists. Reload to see the latest.',
};

const STATUS_TEXT = { tentative: 'Tentative', confirmed: 'Confirmed', closed: 'Closed', lost: 'Lost' };
const LOST_NOTE = "Lost: these hours don't count on the schedule.";

const readOnly = (project) => `${project.name} is ${project.status}, so it can't change.`;
const duplicateProject = (name) => `There's already a project called ${name}.`;
const duplicatePhase = (name) => `This project already has a phase called ${name}.`;
const closeBlocked = (name, n) =>
  n === 1
    ? `${name} has 1 booking that runs after this week. End or delete it first.`
    : `${name} has ${n} bookings that run after this week. End or delete them first.`;
const phaseHasBookings = (name, n) =>
  n === 1 ? `${name} has 1 booking. Move or delete it first.` : `${name} has ${n} bookings. Move or delete them first.`;

const charLength = (s) => [...s].length;
const has = (input, k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
const isOpen = (status) => status === 'tentative' || status === 'confirmed';

function bad(message, status = 400) {
  return new AppError(status, message);
}

// ---------------------------------------------------------------- Checks

function checkProjectName(ctx, value, exceptId) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (charLength(name) < 1 || charLength(name) > 80) throw bad(MSG.projectName);
  const clash = ctx.db.prepare('SELECT name FROM project WHERE name = ? COLLATE NOCASE AND id != ?').get(name, exceptId || '');
  if (clash) throw bad(duplicateProject(clash.name), 409);
  return name;
}

function checkClient(value) {
  if (value == null) return null;
  if (typeof value !== 'string') throw bad(MSG.client);
  const client = value.trim();
  if (client === '') return null;
  if (charLength(client) > 80) throw bad(MSG.client);
  return client;
}

function checkPhaseName(ctx, projectId, value, exceptId) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (charLength(name) < 1 || charLength(name) > 60) throw bad(MSG.phaseName);
  const clash = ctx.db
    .prepare('SELECT name FROM phase WHERE project_id = ? AND name = ? COLLATE NOCASE AND id != ?')
    .get(projectId || '', name, exceptId || '');
  if (clash) throw bad(duplicatePhase(clash.name), 409);
  return name;
}

/** R3 phase budget: a whole number of hours from 1 to 100,000, or empty. Returns minutes or null. */
function parseBudget(value) {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) n = Number(value);
  else throw bad(MSG.budget);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw bad(MSG.budget);
  return n * 60;
}

function getProjectRow(ctx, id) {
  return ctx.db.prepare('SELECT * FROM project WHERE id = ?').get(String(id)) || null;
}

function getPhaseRow(ctx, id) {
  return ctx.db.prepare('SELECT * FROM phase WHERE id = ?').get(String(id)) || null;
}

/** R5: closed and lost projects (and their phases) are read-only. */
function requireOpen(project) {
  if (!isOpen(project.status)) throw bad(readOnly(project), 409);
}

// ---------------------------------------------------------------- Reads

/** "week of 7 Dec" / "weeks of 16 Nov to 14 Dec" (R13). */
function weeksText(first, last, today) {
  if (first === last) return `week of ${dates.formatWeek(first, today)}`;
  return `weeks of ${dates.formatWeek(first, today)} to ${dates.formatWeek(last, today)}`;
}

function phaseView(world, phase, lost) {
  const t = planner.phaseTotals(world, phase);
  const noBudget = t.budget == null;
  return {
    id: phase.id,
    project_id: phase.project_id,
    name: phase.name,
    position: phase.position,
    budget_minutes: phase.budget_minutes,
    budget_hours: noBudget ? null : phase.budget_minutes / 60,
    ...t,
    flag: lost ? null : t.flag,
    budget_text: noBudget ? 'No budget' : calc.h(t.budget),
    confirmed_text: calc.h(t.confirmed),
    tentative_text: calc.h(t.tentative),
    booked_text: calc.h(t.booked),
    left_text: noBudget ? '–' : t.left_label,
    used_text: noBudget ? '–' : `${t.used}%`,
    flag_text: lost ? '' : calc.flagLabel(t.flag),
  };
}

function projectSummary(world, project, phaseRows) {
  const lost = project.status === 'lost';
  const phases = phaseRows.map((ph) => phaseView(world, ph, lost));
  const totals = calc.projectBudget(phases);
  const flag = lost ? null : totals.flag;
  return {
    id: project.id,
    name: project.name,
    client: project.client,
    status: project.status,
    status_text: STATUS_TEXT[project.status],
    created_by: project.created_by,
    created_at: project.created_at,
    status_changed_by: project.status_changed_by,
    status_changed_at: project.status_changed_at,
    budget: totals.budget,
    confirmed: totals.confirmed,
    tentative: totals.tentative,
    booked: totals.booked,
    flag,
    budget_text: totals.budget == null ? 'No budget' : calc.h(totals.budget),
    booked_text: calc.h(totals.booked),
    flag_text: calc.flagLabel(flag),
    editable: isOpen(project.status),
    phases,
  };
}

function phasesByProject(ctx) {
  const map = new Map();
  for (const ph of ctx.db.prepare('SELECT * FROM phase ORDER BY position, created_at, name').all()) {
    if (!map.has(ph.project_id)) map.set(ph.project_id, []);
    map.get(ph.project_id).push(ph);
  }
  return map;
}

/** Projects (screen 4): tentative and confirmed sorted by name, then closed and lost sorted by name. */
function listProjects(ctx) {
  const world = planner.loadWorld(ctx);
  const phases = phasesByProject(ctx);
  const all = ctx.db
    .prepare('SELECT * FROM project')
    .all()
    .sort(planner.byName)
    .map((p) => {
      const s = projectSummary(world, p, phases.get(p.id) || []);
      delete s.phases;
      return s;
    });
  return {
    active: all.filter((p) => isOpen(p.status)),
    closed_and_lost: all.filter((p) => !isOpen(p.status)),
  };
}

/** The project page (screen 5): the project, its phases with the budget arithmetic, and its bookings. */
function getProject(ctx, id) {
  const project = getProjectRow(ctx, id);
  if (!project) return null;
  const world = planner.loadWorld(ctx);
  const phaseRows = phasesByProject(ctx).get(project.id) || [];
  const summary = projectSummary(world, project, phaseRows);
  const phaseIds = new Set(phaseRows.map((p) => p.id));
  const bookings = world.bookings
    .filter((b) => phaseIds.has(b.phase_id))
    .map((b) => {
      const person = world.peopleById.get(b.person_id);
      return { b, personName: person ? person.name : '' };
    })
    .sort(
      (x, y) =>
        x.b.first_week.localeCompare(y.b.first_week) ||
        x.personName.localeCompare(y.personName, 'en', { sensitivity: 'base' }) ||
        x.b.phase_position - y.b.phase_position ||
        x.b.created_at.localeCompare(y.b.created_at) ||
        x.b.id.localeCompare(y.b.id)
    )
    .map(({ b, personName }) => {
      const total = planner.bookingTotalMinutes(world, b);
      const person = world.peopleById.get(b.person_id);
      return {
        id: b.id,
        person_id: b.person_id,
        person_name: personName,
        person_active: !!(person && person.active),
        phase_id: b.phase_id,
        phase_name: b.phase_name,
        first_week: b.first_week,
        last_week: b.last_week,
        unit: b.unit,
        minutes: b.minutes,
        tentative: !!b.tentative,
        note: b.note,
        total_minutes: total,
        weeks_text: weeksText(b.first_week, b.last_week, world.today),
        amount_text: calc.amountLabel(b.unit, b.minutes),
        status_text: b.tentative ? 'Tentative' : 'Confirmed',
        total_text: calc.h(total),
        updated_at: b.updated_at,
        editable: summary.editable,
      };
    });
  return {
    ...summary,
    lost_note: project.status === 'lost' ? LOST_NOTE : null,
    actions: {
      confirm: project.status === 'tentative',
      mark_lost: project.status === 'tentative',
      close: project.status === 'confirmed',
    },
    bookings,
  };
}

// ---------------------------------------------------------------- Changes

function createProject(ctx, actor, input) {
  input = input && typeof input === 'object' ? input : {};
  return transaction(ctx.db, () => {
    const name = checkProjectName(ctx, input.name, null);
    const client = checkClient(input.client);
    const status = input.status;
    if (status !== 'tentative' && status !== 'confirmed') throw bad(MSG.status);
    const phaseName = checkPhaseName(ctx, null, input.phase_name, null);
    const budget = parseBudget(input.phase_budget);
    const id = randomUUID();
    const now = ctx.nowIso();
    ctx.db
      .prepare('INSERT INTO project (id, name, client, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, client, status, actor.id, now);
    ctx.db
      .prepare('INSERT INTO phase (id, project_id, name, budget_minutes, position, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(randomUUID(), id, phaseName, budget, now);
    return getProject(ctx, id);
  });
}

/** Edit name and client (R5, R10). Fields left out keep their values. */
function updateProject(ctx, actor, id, input) {
  input = input && typeof input === 'object' ? input : {};
  return transaction(ctx.db, () => {
    const project = getProjectRow(ctx, id);
    if (!project) throw bad(MSG.projectGone, 404);
    requireOpen(project);
    const name = has(input, 'name') ? checkProjectName(ctx, input.name, project.id) : project.name;
    const client = has(input, 'client') ? checkClient(input.client) : project.client;
    ctx.db.prepare('UPDATE project SET name = ?, client = ? WHERE id = ?').run(name, client, project.id);
    return getProject(ctx, project.id);
  });
}

/**
 * Confirm, Mark lost and Close (section 7 transitions). The status is read and
 * checked inside the same transaction as the change.
 */
function changeStatus(ctx, actor, id, action) {
  return notify.change(ctx, (notices) => {
    const project = getProjectRow(ctx, id);
    if (!project) throw bad(MSG.projectGone, 404);
    const now = ctx.nowIso();
    const setStatus = (to) =>
      ctx.db
        .prepare('UPDATE project SET status = ?, status_changed_by = ?, status_changed_at = ? WHERE id = ?')
        .run(to, actor.id, now, project.id);
    if (action === 'confirm') {
      if (project.status !== 'tentative') throw bad(MSG.onlyConfirm, 409);
      const projectBookings = ctx.db
        .prepare(`${planner.BOOKING_SELECT} WHERE ph.project_id = ?`)
        .all(project.id);
      // Every booking on the project becomes confirmed, in this transaction. Section 11:
      // compare the weeks of everyone with a booking on it before and after.
      const over = notify.compareOver(ctx, actor, projectBookings.map((b) => b.person_id), () => {
        const upd = ctx.db.prepare('UPDATE booking SET tentative = 0, updated_by = ?, updated_at = ? WHERE id = ?');
        for (const b of projectBookings) if (b.tentative) upd.run(actor.id, nextTimestamp(ctx, b.updated_at), b.id);
        setStatus('confirmed');
      });
      // Confirming sends project_confirmed (no booking_changed) and over_capacity.
      notices.push(...notify.projectConfirmedNotices(ctx, actor, project, projectBookings), ...over.notices);
    } else if (action === 'mark_lost') {
      if (project.status !== 'tentative') throw bad(MSG.onlyLost, 409);
      setStatus('lost');
    } else if (action === 'close') {
      if (project.status !== 'confirmed') throw bad(MSG.onlyClose, 409);
      const n = ctx.db
        .prepare(
          `SELECT COUNT(*) AS n FROM booking b JOIN phase ph ON ph.id = b.phase_id
           WHERE ph.project_id = ? AND b.last_week > ?`
        )
        .get(project.id, ctx.currentWeek()).n;
      if (n > 0) throw bad(closeBlocked(project.name, n), 409);
      setStatus('closed');
    } else {
      throw bad('Unknown action.', 404);
    }
    return getProject(ctx, project.id);
  });
}

function addPhase(ctx, actor, projectId, input) {
  input = input && typeof input === 'object' ? input : {};
  return transaction(ctx.db, () => {
    const project = getProjectRow(ctx, projectId);
    if (!project) throw bad(MSG.projectGone, 404);
    requireOpen(project);
    const name = checkPhaseName(ctx, project.id, input.name, null);
    const budget = parseBudget(input.budget);
    const pos = ctx.db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM phase WHERE project_id = ?').get(project.id).p;
    const id = randomUUID();
    ctx.db
      .prepare('INSERT INTO phase (id, project_id, name, budget_minutes, position, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, project.id, name, budget, pos, ctx.nowIso());
    return getProject(ctx, project.id);
  });
}

/** Edit a phase's name and budget. Fields left out keep their values; an empty budget means no budget. */
function updatePhase(ctx, actor, phaseId, input) {
  input = input && typeof input === 'object' ? input : {};
  return transaction(ctx.db, () => {
    const phase = getPhaseRow(ctx, phaseId);
    if (!phase) throw bad(MSG.phaseGone, 404);
    const project = getProjectRow(ctx, phase.project_id);
    requireOpen(project);
    const name = has(input, 'name') ? checkPhaseName(ctx, project.id, input.name, phase.id) : phase.name;
    const budget = has(input, 'budget') ? parseBudget(input.budget) : phase.budget_minutes;
    ctx.db.prepare('UPDATE phase SET name = ?, budget_minutes = ? WHERE id = ?').run(name, budget, phase.id);
    return getProject(ctx, project.id);
  });
}

function deletePhase(ctx, actor, phaseId) {
  return transaction(ctx.db, () => {
    const phase = getPhaseRow(ctx, phaseId);
    if (!phase) throw bad(MSG.alreadyDeleted, 404);
    const project = getProjectRow(ctx, phase.project_id);
    requireOpen(project);
    const phases = ctx.db.prepare('SELECT COUNT(*) AS n FROM phase WHERE project_id = ?').get(project.id).n;
    if (phases <= 1) throw bad(MSG.needsPhase, 409);
    const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM booking WHERE phase_id = ?').get(phase.id).n;
    if (n > 0) throw bad(phaseHasBookings(phase.name, n), 409);
    ctx.db.prepare('DELETE FROM phase WHERE id = ?').run(phase.id);
    return getProject(ctx, project.id);
  });
}

module.exports = {
  MSG,
  LOST_NOTE,
  STATUS_TEXT,
  weeksText,
  parseBudget,
  listProjects,
  getProject,
  createProject,
  updateProject,
  changeStatus,
  addPhase,
  updatePhase,
  deletePhase,
};
