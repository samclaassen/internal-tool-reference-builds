import { tx, newId } from '../db.js';
import { invalid, notFound } from '../errors.js';
import { ROLES } from '../rules.js';

// Templates and their tasks (section 5, R6). Onboardings copy tasks at creation, so
// nothing here ever touches the onboarding or task tables.

export function listTemplates(db) {
  const templates = db.prepare(`SELECT * FROM template ORDER BY CASE kind WHEN 'base' THEN 0 ELSE 1 END, active DESC, name COLLATE NOCASE`).all();
  const tasks = db.prepare('SELECT * FROM template_task ORDER BY template_id, position').all();
  for (const t of templates) t.tasks = tasks.filter((x) => x.template_id === t.id);
  return templates;
}

export function getTemplate(db, id) {
  const t = db.prepare('SELECT * FROM template WHERE id = ?').get(id);
  if (!t) throw notFound('Not found');
  t.tasks = db.prepare('SELECT * FROM template_task WHERE template_id = ? ORDER BY position').all(id);
  return t;
}

function getTemplateTask(db, templateId, taskId) {
  const tt = db.prepare('SELECT * FROM template_task WHERE id = ? AND template_id = ?').get(taskId, templateId);
  if (!tt) throw notFound('Not found');
  return tt;
}

function cleanName(db, name, excludeId) {
  const errors = [];
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n) errors.push('Give the template a name.');
  else if (n.length > 80) errors.push('Template names can be at most 80 characters.');
  else {
    const clash = db.prepare('SELECT id FROM template WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(n, excludeId ?? null);
    if (clash) errors.push(`A template named "${n}" already exists.`);
  }
  return { name: n, errors };
}

function cleanKind(kind) {
  return ['base', 'add_on'].includes(kind) ? { kind, errors: [] } : { kind, errors: ['Choose base template or add-on.'] };
}

/** Validate template-task input (R6 offsets, section 5 lengths). */
export function cleanTask(input) {
  const errors = [];
  const title = String(input.title ?? '').trim();
  if (!title) errors.push('Give the task a title.');
  else if (title.length > 120) errors.push('Task titles can be at most 120 characters.');
  const descRaw = String(input.description ?? '').trim();
  const description = descRaw || null;
  if (descRaw.length > 1000) errors.push('Task descriptions can be at most 1,000 characters.');
  const owner_role = String(input.owner_role ?? '');
  if (!ROLES.includes(owner_role)) errors.push('Choose who owns the task: manager, IT, people team, buddy or new hire.');
  const offRaw = String(input.offset_days ?? '').trim();
  const offset_days = Number(offRaw);
  if (!/^[-+]?\d+$/.test(offRaw) || offset_days < -60 || offset_days > 120) {
    errors.push('Offset must be a whole number of days between -60 and 120 (0 is the start date).');
  }
  const is_check_in = input.is_check_in === '1' || input.is_check_in === 'on' || input.is_check_in === true ? 1 : 0;
  if (is_check_in && ROLES.includes(owner_role) && !['manager', 'people'].includes(owner_role)) {
    errors.push('Check-ins must be owned by the manager or the people team, because only they can read check-in notes.');
  }
  return { value: { title, description, owner_role, offset_days, is_check_in }, errors };
}

/** Create a template. A base template must be created with its first task (R6). */
export function createTemplate(db, input) {
  const { name, errors: nameErrors } = cleanName(db, input.name);
  const { kind, errors: kindErrors } = cleanKind(input.kind);
  const errors = [...nameErrors, ...kindErrors];
  const hasTask = String(input.title ?? '').trim() !== '' || kind === 'base';
  let task = null;
  if (hasTask) {
    const cleaned = cleanTask(input);
    task = cleaned.value;
    if (kind === 'base' && !task.title) errors.push('A base template needs at least one task.');
    errors.push(...cleaned.errors.filter((e) => !(kind === 'base' && !task.title && e === 'Give the task a title.')));
  }
  if (errors.length) throw invalid(errors);
  const id = newId('tpl');
  tx(db, () => {
    db.prepare('INSERT INTO template (id, name, kind, active) VALUES (?, ?, ?, 1)').run(id, name, kind);
    if (task) insertTask(db, id, task);
  });
  return id;
}

/** Rename or change the kind of a template (R6). */
export function updateTemplate(db, id, input) {
  const t = getTemplate(db, id);
  const { name, errors: nameErrors } = cleanName(db, input.name, id);
  const { kind, errors: kindErrors } = cleanKind(input.kind ?? t.kind);
  const errors = [...nameErrors, ...kindErrors];
  if (kind === 'base' && t.tasks.length === 0) errors.push('A base template needs at least one task. Add a task before making it a base template.');
  if (errors.length) throw invalid(errors);
  db.prepare('UPDATE template SET name = ?, kind = ? WHERE id = ?').run(name, kind, id);
}

export function setTemplateActive(db, id, active) {
  getTemplate(db, id);
  db.prepare('UPDATE template SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

function insertTask(db, templateId, task) {
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM template_task WHERE template_id = ?').get(templateId).p;
  const id = newId('tt');
  db.prepare(`INSERT INTO template_task (id, template_id, title, description, owner_role, offset_days, is_check_in, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, templateId, task.title, task.description, task.owner_role, task.offset_days, task.is_check_in, pos);
  return id;
}

export function addTemplateTask(db, templateId, input) {
  getTemplate(db, templateId);
  const { value, errors } = cleanTask(input);
  if (errors.length) throw invalid(errors);
  return insertTask(db, templateId, value);
}

export function updateTemplateTask(db, templateId, taskId, input) {
  getTemplate(db, templateId);
  getTemplateTask(db, templateId, taskId);
  const { value, errors } = cleanTask(input);
  if (errors.length) throw invalid(errors);
  db.prepare(`UPDATE template_task SET title = ?, description = ?, owner_role = ?, offset_days = ?, is_check_in = ? WHERE id = ?`)
    .run(value.title, value.description, value.owner_role, value.offset_days, value.is_check_in, taskId);
}

export function deleteTemplateTask(db, templateId, taskId) {
  const t = getTemplate(db, templateId);
  getTemplateTask(db, templateId, taskId);
  if (t.kind === 'base' && t.tasks.length <= 1) {
    throw invalid(`A base template needs at least one task, so the last task of ${t.name} cannot be removed.`);
  }
  tx(db, () => {
    db.prepare('DELETE FROM template_task WHERE id = ?').run(taskId);
    renumber(db, templateId);
  });
}

export function moveTemplateTask(db, templateId, taskId, direction) {
  const t = getTemplate(db, templateId);
  const idx = t.tasks.findIndex((x) => x.id === taskId);
  if (idx < 0) throw notFound('Not found');
  const swapWith = direction === 'up' ? idx - 1 : idx + 1;
  if (!['up', 'down'].includes(direction)) throw invalid('Move a task up or down.');
  if (swapWith < 0 || swapWith >= t.tasks.length) return;
  const order = t.tasks.map((x) => x.id);
  [order[idx], order[swapWith]] = [order[swapWith], order[idx]];
  tx(db, () => {
    const upd = db.prepare('UPDATE template_task SET position = ? WHERE id = ?');
    order.forEach((id, i) => upd.run(i + 1, id));
  });
}

function renumber(db, templateId) {
  const rows = db.prepare('SELECT id FROM template_task WHERE template_id = ? ORDER BY position').all(templateId);
  const upd = db.prepare('UPDATE template_task SET position = ? WHERE id = ?');
  rows.forEach((r, i) => upd.run(i + 1, r.id));
}
