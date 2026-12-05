// Schedule (steps) and templates: reads and admin edits, with R9 and events (R10).
import { newId, writeEvent, tx } from './db.js';
import { validateTemplate, MERGE_FIELDS, mergeValues, renderTemplate } from './templates.js';
import { addDays } from './dates.js';

export class ValidationError extends Error {
  constructor(errors) { super(Object.values(errors).join(' ')); this.errors = errors; }
}

export const MAX_OFFSET = 365;

export function listSteps(db) {
  return db.prepare(`SELECT s.*, t.name AS template_name FROM step s JOIN template t ON t.id = s.template_id
    ORDER BY s.offset_days, s.position`).all();
}

export function listTemplates(db) {
  const rows = db.prepare('SELECT * FROM template ORDER BY name COLLATE NOCASE').all();
  const used = db.prepare('SELECT id, name, template_id FROM step ORDER BY offset_days').all();
  return rows.map((t) => ({ ...t, used_by: used.filter((s) => s.template_id === t.id).map((s) => s.name) }));
}

export function getStep(db, id) {
  return db.prepare('SELECT * FROM step WHERE id = ?').get(id) || null;
}

export function getTemplate(db, id) {
  return db.prepare('SELECT * FROM template WHERE id = ?').get(id) || null;
}

/** Positions follow the order of the schedule (offset_days). */
function renumber(db) {
  const steps = db.prepare('SELECT id FROM step ORDER BY offset_days, position').all();
  const upd = db.prepare('UPDATE step SET position = ? WHERE id = ?');
  steps.forEach((s, i) => upd.run(i + 1, s.id));
}

function parseOffset(v) {
  const s = String(v ?? '').trim().replace(/^\+/, '');
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Math.abs(n) <= MAX_OFFSET ? n : null;
}

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'on' || v === 'true' || v === 'yes';

export function validateStep(db, input, id = null) {
  const errors = {};
  const name = String(input.name ?? '').trim();
  const offset = parseOffset(input.offset_days);
  const templateId = String(input.template_id ?? '').trim();
  if (!name) errors.name = 'Give the step a name.';
  else if (db.prepare('SELECT 1 FROM step WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, id || '')) {
    errors.name = `There is already a step called "${name}".`;
  }
  if (offset == null) errors.offset_days = `Days must be a whole number from -${MAX_OFFSET} to ${MAX_OFFSET} (negative is before the due date).`;
  else {
    const clash = db.prepare('SELECT name FROM step WHERE offset_days = ? AND id <> ?').get(offset, id || '');
    if (clash) errors.offset_days = `"${clash.name}" is already at ${offset} days. Each step needs its own day.`;
  }
  if (!templateId || !getTemplate(db, templateId)) errors.template_id = 'Choose a template.';
  return { errors, values: { name, offset_days: offset, template_id: templateId, active: truthy(input.active) ? 1 : 0 } };
}

export function saveStep(db, { id = null, input, actor, nowIso }) {
  return tx(db, () => {
    const before = id ? getStep(db, id) : null;
    if (id && !before) throw new ValidationError({ id: 'No such step.' });
    const { errors, values } = validateStep(db, input, id);
    if (Object.keys(errors).length) throw new ValidationError(errors);
    let stepId = id;
    if (before) {
      db.prepare('UPDATE step SET name = ?, offset_days = ?, template_id = ?, active = ? WHERE id = ?')
        .run(values.name, values.offset_days, values.template_id, values.active, id);
    } else {
      stepId = newId('step');
      db.prepare('INSERT INTO step (id, name, offset_days, template_id, position, active) VALUES (?, ?, ?, ?, 0, ?)')
        .run(stepId, values.name, values.offset_days, values.template_id, values.active);
    }
    renumber(db);
    const after = getStep(db, stepId);
    writeEvent(db, { at: nowIso, actor, type: before ? 'step.updated' : 'step.created', data: { step_id: stepId, before, after } });
    return after;
  });
}

export function validateTemplateInput(db, input, id = null) {
  const values = {
    name: String(input.name ?? '').trim(),
    subject: String(input.subject ?? '').trim(),
    body: String(input.body ?? '').replace(/\r\n/g, '\n'),
  };
  const errors = validateTemplate(values);
  if (!errors.name && db.prepare('SELECT 1 FROM template WHERE name = ? COLLATE NOCASE AND id <> ?').get(values.name, id || '')) {
    errors.name = `There is already a template called "${values.name}".`;
  }
  return { errors, values };
}

export function saveTemplate(db, { id = null, input, actor, nowIso }) {
  return tx(db, () => {
    const before = id ? getTemplate(db, id) : null;
    if (id && !before) throw new ValidationError({ id: 'No such template.' });
    const { errors, values } = validateTemplateInput(db, input, id);
    if (Object.keys(errors).length) throw new ValidationError(errors);
    let tplId = id;
    if (before) {
      db.prepare('UPDATE template SET name = ?, subject = ?, body = ? WHERE id = ?').run(values.name, values.subject, values.body, id);
    } else {
      tplId = newId('tpl');
      db.prepare('INSERT INTO template (id, name, subject, body) VALUES (?, ?, ?, ?)').run(tplId, values.name, values.subject, values.body);
    }
    const after = getTemplate(db, tplId);
    writeEvent(db, { at: nowIso, actor, type: before ? 'template.updated' : 'template.created', data: { template_id: tplId, before, after } });
    return after;
  });
}

/** A sample rendering of a template, for the editor (two invoices for a made-up customer). */
export function sampleRender(template, { today, fromName }) {
  const invoices = [
    { number: 'INV-0001', due_date: addDays(today, -7), days_overdue: 7, balance_cents: 250000, pay_link: 'https://pay.example/INV-0001' },
    { number: 'INV-0002', due_date: addDays(today, 3), days_overdue: -3, balance_cents: 480000, pay_link: null },
  ];
  return renderTemplate(template, mergeValues({ customerName: 'Sample Customer Ltd', invoices, fromName }));
}

export { MERGE_FIELDS };
