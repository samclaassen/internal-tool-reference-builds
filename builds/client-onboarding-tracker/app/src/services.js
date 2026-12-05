// Domain operations for Phase 1: settings, people and templates.
// Every function validates on the server and throws AppError on refusal; a refused
// action changes nothing.

import { randomUUID } from 'node:crypto';
import { tx } from './db.js';
import { addDays, formatShortDate, isValidTimeZone } from './dates.js';
import {
  AppError, bool, foldCase, isEmail, maxLength, optionalText, requireLength, text, wholeNumber,
} from './validate.js';

export const STAGES = ['kickoff', 'setup', 'training', 'live'];
export const TASK_STAGES = ['kickoff', 'setup', 'training'];
export const STAGE_LABEL = { kickoff: 'Kickoff', setup: 'Setup', training: 'Training', live: 'Live' };

export const LIMITS = {
  companyName: 100,
  personName: 100,
  personTitle: 100,
  templateName: 80,
  templateDescription: 500,
  taskTitle: 160,
  taskDescription: 1000,
  offsetMin: 0,
  offsetMax: 365,
};

const plain = (row) => (row ? { ...row } : row);
const plainAll = (rows) => rows.map((r) => ({ ...r }));

// ---------------------------------------------------------------- settings

export function getSettings(db) {
  const row = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  return row ? plain(row) : { id: 1, company_name: 'Company', time_zone: 'UTC', last_digest_on: null };
}

export function ensureSettings(db) {
  db.prepare(
    "INSERT OR IGNORE INTO settings (id, company_name, time_zone, last_digest_on) VALUES (1, 'Company', 'UTC', NULL)",
  ).run();
}

export function updateSettings(db, input) {
  const company_name = text(input.company_name);
  requireLength(company_name, 1, LIMITS.companyName, 'Company name', 'company_name');
  const time_zone = text(input.time_zone) || 'UTC';
  if (!isValidTimeZone(time_zone)) {
    throw new AppError('Time zone must be an IANA time zone name, such as America/New_York.', 400, 'time_zone');
  }
  return tx(db, () => {
    ensureSettings(db);
    db.prepare('UPDATE settings SET company_name = ?, time_zone = ? WHERE id = 1').run(company_name, time_zone);
    return getSettings(db);
  });
}

// ---------------------------------------------------------------- people

export function listPeople(db, { activeOnly = false } = {}) {
  const rows = db
    .prepare(`SELECT * FROM person ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY active DESC, name COLLATE NOCASE, email`)
    .all();
  return plainAll(rows);
}

export function getPerson(db, id) {
  if (!id) return null;
  return plain(db.prepare('SELECT * FROM person WHERE id = ?').get(String(id))) ?? null;
}

export function findPersonByEmail(db, email) {
  const e = foldCase(text(email));
  if (!e) return null;
  // Case-insensitive comparison done in JS (SQLite lower() is ASCII-only).
  return listPeople(db).find((p) => foldCase(p.email) === e) ?? null;
}

export function findActivePersonByEmail(db, email) {
  const p = findPersonByEmail(db, email);
  return p && p.active ? p : null;
}

/**
 * Open tasks owned, and projects owned that are active or on hold and not yet Live
 * (a Live project is final, so it no longer counts as work in progress). Shown in Admin -> People
 * and used by R16. Open tasks on cancelled projects don't count: a cancelled project is final, so
 * that work can never be done or reassigned.
 */
export function personWorkload(db, personId) {
  const openTasks = db.prepare(
    `SELECT COUNT(*) AS n FROM task t JOIN project p ON p.id = t.project_id
     WHERE t.owner_id = ? AND t.status = 'open' AND p.status IN ('active', 'on_hold') AND p.stage <> 'live'`,
  ).get(personId).n;
  const projects = db
    .prepare("SELECT COUNT(*) AS n FROM project WHERE owner_id = ? AND status IN ('active', 'on_hold') AND stage <> 'live'")
    .get(personId).n;
  return { openTasks: Number(openTasks), projects: Number(projects) };
}

function activeAdminCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM person WHERE active = 1 AND is_admin = 1').get().n);
}

function cleanPersonInput(input) {
  const name = text(input.name);
  requireLength(name, 1, LIMITS.personName, 'Name', 'name');
  const title = optionalText(input.title);
  maxLength(title, LIMITS.personTitle, 'Title', 'title');
  const email = text(input.email);
  if (!email) throw new AppError('Email is required.', 400, 'email');
  if (!isEmail(email)) throw new AppError('Enter a valid email address.', 400, 'email');
  return { name, title, email, is_admin: bool(input.is_admin) ? 1 : 0 };
}

function assertEmailFree(db, email, exceptId = null) {
  const other = findPersonByEmail(db, email);
  if (other && other.id !== exceptId) {
    throw new AppError(`${other.name} already uses ${other.email}.`, 409, 'email');
  }
}

export function createPerson(db, input) {
  const p = cleanPersonInput(input);
  return tx(db, () => {
    assertEmailFree(db, p.email);
    const id = randomUUID();
    db.prepare('INSERT INTO person (id, name, title, email, is_admin, active) VALUES (?, ?, ?, ?, ?, 1)').run(
      id, p.name, p.title, p.email, p.is_admin,
    );
    return getPerson(db, id);
  });
}

export function updatePerson(db, actor, id, input) {
  const p = cleanPersonInput(input);
  return tx(db, () => {
    const existing = getPerson(db, id);
    if (!existing) throw new AppError('Person not found.', 404);
    assertEmailFree(db, p.email, existing.id);
    if (existing.is_admin && existing.active && !p.is_admin && activeAdminCount(db) <= 1) {
      throw new AppError('There must be at least one active admin.', 409, 'is_admin');
    }
    db.prepare('UPDATE person SET name = ?, title = ?, email = ?, is_admin = ? WHERE id = ?').run(
      p.name, p.title, p.email, p.is_admin, existing.id,
    );
    return getPerson(db, existing.id);
  });
}

export function setPersonActive(db, actor, id, active) {
  return tx(db, () => {
    const existing = getPerson(db, id);
    if (!existing) throw new AppError('Person not found.', 404);
    if (!active) {
      if (!existing.active) return existing;
      if (actor && actor.id === existing.id) throw new AppError("You can't deactivate yourself.", 409);
      if (existing.is_admin && activeAdminCount(db) <= 1) {
        throw new AppError('There must be at least one active admin.', 409);
      }
    }
    db.prepare('UPDATE person SET active = ? WHERE id = ?').run(active ? 1 : 0, existing.id);
    return getPerson(db, existing.id);
  });
}

// ---------------------------------------------------------------- templates

export function listTemplates(db) {
  return plainAll(db.prepare('SELECT * FROM template ORDER BY name COLLATE NOCASE').all());
}

export function getTemplate(db, id) {
  if (!id) return null;
  return plain(db.prepare('SELECT * FROM template WHERE id = ?').get(String(id))) ?? null;
}

/** Template tasks in stage order (Kickoff, Setup, Training), then by position. */
export function templateTasks(db, templateId) {
  const rows = plainAll(db.prepare('SELECT * FROM template_task WHERE template_id = ?').all(templateId));
  return rows.sort(
    (a, b) => TASK_STAGES.indexOf(a.stage) - TASK_STAGES.indexOf(b.stage) || a.position - b.position,
  );
}

function joinWords(words) {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * R10: a template can start a project only if it is active and has at least one task in
 * each of Kickoff, Setup and Training. Returns { status, label, missing, usable, counts }.
 */
export function templateStatus(template, tasks) {
  const counts = { kickoff: 0, setup: 0, training: 0 };
  for (const t of tasks) counts[t.stage] += 1;
  const missing = TASK_STAGES.filter((s) => counts[s] === 0);
  const incompleteLabel = missing.length
    ? `Incomplete: needs ${joinWords(missing.map((s) => STAGE_LABEL[s]))} tasks`
    : null;
  if (!template.active) {
    return { status: 'inactive', label: 'Inactive', incompleteLabel, missing, usable: false, counts };
  }
  if (missing.length) {
    return { status: 'incomplete', label: incompleteLabel, incompleteLabel, missing, usable: false, counts };
  }
  return { status: 'usable', label: 'Usable', incompleteLabel: null, missing, usable: true, counts };
}

function cleanTemplateInput(input) {
  const name = text(input.name);
  requireLength(name, 1, LIMITS.templateName, 'Template name', 'name');
  const description = optionalText(input.description);
  maxLength(description, LIMITS.templateDescription, 'Description', 'description');
  return { name, description, active: input.active === undefined ? 1 : bool(input.active) ? 1 : 0 };
}

function assertTemplateNameFree(db, name, exceptId = null) {
  const key = foldCase(name);
  const clash = listTemplates(db).find((t) => foldCase(t.name) === key && t.id !== exceptId);
  if (clash) throw new AppError(`A template named "${clash.name}" already exists.`, 409, 'name');
}

export function createTemplate(db, clock, input) {
  const t = cleanTemplateInput(input);
  return tx(db, () => {
    assertTemplateNameFree(db, t.name);
    const id = randomUUID();
    const now = clock.nowIso();
    db.prepare(
      'INSERT INTO template (id, name, description, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, t.name, t.description, t.active, now, now);
    return getTemplate(db, id);
  });
}

export function updateTemplate(db, clock, id, input) {
  const t = cleanTemplateInput(input);
  return tx(db, () => {
    const existing = getTemplate(db, id);
    if (!existing) throw new AppError('Template not found.', 404);
    assertTemplateNameFree(db, t.name, existing.id);
    db.prepare('UPDATE template SET name = ?, description = ?, active = ?, updated_at = ? WHERE id = ?').run(
      t.name, t.description, t.active, clock.nowIso(), existing.id,
    );
    return getTemplate(db, existing.id);
  });
}

export function setTemplateActive(db, clock, id, active) {
  return tx(db, () => {
    const existing = getTemplate(db, id);
    if (!existing) throw new AppError('Template not found.', 404);
    db.prepare('UPDATE template SET active = ?, updated_at = ? WHERE id = ?').run(
      active ? 1 : 0, clock.nowIso(), existing.id,
    );
    return getTemplate(db, existing.id);
  });
}

function touchTemplate(db, clock, templateId) {
  db.prepare('UPDATE template SET updated_at = ? WHERE id = ?').run(clock.nowIso(), templateId);
}

function getTemplateTask(db, templateId, taskId) {
  return plain(db.prepare('SELECT * FROM template_task WHERE id = ? AND template_id = ?').get(String(taskId), templateId)) ?? null;
}

export { getTemplateTask };

function cleanTemplateTaskInput(db, input, existing = null) {
  const stage = text(input.stage);
  if (!TASK_STAGES.includes(stage)) throw new AppError('Stage must be Kickoff, Setup or Training.', 400, 'stage');
  const title = text(input.title);
  requireLength(title, 1, LIMITS.taskTitle, 'Task title', 'title');
  const description = optionalText(input.description);
  maxLength(description, LIMITS.taskDescription, 'Description', 'description');
  const offset = wholeNumber(input.offset_days);
  if (offset === null || offset < LIMITS.offsetMin || offset > LIMITS.offsetMax) {
    throw new AppError(
      `Offset days must be a whole number from ${LIMITS.offsetMin} to ${LIMITS.offsetMax}.`, 400, 'offset_days',
    );
  }
  let default_owner_id = optionalText(input.default_owner_id);
  if (default_owner_id) {
    const person = getPerson(db, default_owner_id);
    if (!person) throw new AppError('Default owner not found.', 400, 'default_owner_id');
    // Only active people can be picked (R16). An inactive owner that is already set may be kept unchanged.
    const keepingExisting = existing && existing.default_owner_id === person.id;
    if (!person.active && !keepingExisting) {
      throw new AppError(`${person.name} is inactive and can't be a default owner.`, 400, 'default_owner_id');
    }
  }
  // The form sends "internal"; API callers may send visible_to_client.
  let visible = 1;
  if (input.internal !== undefined) visible = bool(input.internal) ? 0 : 1;
  else if (input.visible_to_client !== undefined) visible = bool(input.visible_to_client) ? 1 : 0;
  return { stage, title, description, offset_days: offset, default_owner_id, visible_to_client: visible };
}

function nextPosition(db, templateId, stage) {
  const row = db
    .prepare('SELECT COALESCE(MAX(position), 0) AS p FROM template_task WHERE template_id = ? AND stage = ?')
    .get(templateId, stage);
  return Number(row.p) + 1;
}

function renumber(db, templateId, stage) {
  const rows = db
    .prepare('SELECT id FROM template_task WHERE template_id = ? AND stage = ? ORDER BY position, rowid')
    .all(templateId, stage);
  const upd = db.prepare('UPDATE template_task SET position = ? WHERE id = ?');
  rows.forEach((r, i) => upd.run(i + 1, r.id));
}

export function addTemplateTask(db, clock, templateId, input) {
  return tx(db, () => {
    const template = getTemplate(db, templateId);
    if (!template) throw new AppError('Template not found.', 404);
    const t = cleanTemplateTaskInput(db, input);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO template_task (id, template_id, stage, position, title, description, default_owner_id, offset_days, visible_to_client)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, template.id, t.stage, nextPosition(db, template.id, t.stage), t.title, t.description,
      t.default_owner_id, t.offset_days, t.visible_to_client);
    touchTemplate(db, clock, template.id);
    return getTemplateTask(db, template.id, id);
  });
}

export function updateTemplateTask(db, clock, templateId, taskId, input) {
  return tx(db, () => {
    const existing = getTemplateTask(db, templateId, taskId);
    if (!existing) throw new AppError('Template task not found.', 404);
    const t = cleanTemplateTaskInput(db, input, existing);
    let position = existing.position;
    if (t.stage !== existing.stage) position = nextPosition(db, templateId, t.stage);
    db.prepare(
      `UPDATE template_task SET stage = ?, position = ?, title = ?, description = ?, default_owner_id = ?,
       offset_days = ?, visible_to_client = ? WHERE id = ?`,
    ).run(t.stage, position, t.title, t.description, t.default_owner_id, t.offset_days, t.visible_to_client, existing.id);
    if (t.stage !== existing.stage) renumber(db, templateId, existing.stage);
    touchTemplate(db, clock, templateId);
    return getTemplateTask(db, templateId, existing.id);
  });
}

export function removeTemplateTask(db, clock, templateId, taskId) {
  return tx(db, () => {
    const existing = getTemplateTask(db, templateId, taskId);
    if (!existing) throw new AppError('Template task not found.', 404);
    db.prepare('DELETE FROM template_task WHERE id = ?').run(existing.id);
    renumber(db, templateId, existing.stage);
    touchTemplate(db, clock, templateId);
  });
}

export function moveTemplateTask(db, clock, templateId, taskId, direction) {
  if (direction !== 'up' && direction !== 'down') throw new AppError('Direction must be up or down.');
  return tx(db, () => {
    const existing = getTemplateTask(db, templateId, taskId);
    if (!existing) throw new AppError('Template task not found.', 404);
    renumber(db, templateId, existing.stage);
    const siblings = db
      .prepare('SELECT id, position FROM template_task WHERE template_id = ? AND stage = ? ORDER BY position')
      .all(templateId, existing.stage);
    const i = siblings.findIndex((s) => s.id === existing.id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= siblings.length) return; // already at the edge: nothing to do
    const upd = db.prepare('UPDATE template_task SET position = ? WHERE id = ?');
    upd.run(siblings[j].position, siblings[i].id);
    upd.run(siblings[i].position, siblings[j].id);
    touchTemplate(db, clock, templateId);
  });
}

/**
 * The live example under the template editor: what a project starting `startDate`
 * would get. Owner = default owner if set and active, otherwise the project owner (section 6).
 */
export function templateExample(db, templateId, startDate) {
  const people = new Map(listPeople(db).map((p) => [p.id, p]));
  return templateTasks(db, templateId).map((t) => {
    const owner = t.default_owner_id ? people.get(t.default_owner_id) : null;
    const due = addDays(startDate, t.offset_days);
    return {
      id: t.id,
      stage: t.stage,
      title: t.title,
      ownerName: owner && owner.active ? owner.name : null,
      due_date: due,
      dueLabel: formatShortDate(due, startDate),
      internal: !t.visible_to_client,
    };
  });
}
