'use strict';
// Activity log (section 9, screen 5): the append-only event table (R14), filtered and described.
const A = require('./admin');
const { UserError, one } = A;
const { EVENT_TYPES } = require('./db');
const { isDateString, zonedToUtcMs, addDays, fmtDateShort, weekdayIndex, WEEKDAYS } = require('./time');
const { fmtHours, fmtMoney } = require('./format');

const PAGE_SIZE = 50;

const TYPE_LABELS = {
  entry_added: 'Entry added',
  entry_edited: 'Entry edited',
  entry_deleted: 'Entry deleted',
  submitted: 'Submitted',
  withdrawn: 'Withdrawn',
  approved: 'Approved',
  rejected: 'Rejected',
  approval_withdrawn: 'Approval withdrawn',
  budget_warning: 'Budget warning',
  reminded: 'Reminder sent',
  project_changed: 'Project changed',
};

/** Parse the filters. Unknown ids are refused with a clear message. */
function parseFilters(db, query, tz) {
  const get = (k) => String(one(query[k]) ?? '').trim();
  const f = { type: get('type'), person_id: get('person_id'), project_id: get('project_id'), week_id: get('week_id'),
    from: get('from'), to: get('to'), page: 1 };
  if (f.type && !EVENT_TYPES.includes(f.type)) throw new UserError('Choose an event type from the list.');
  if (f.person_id && !A.getPerson(db, f.person_id)) throw new UserError('Choose a person from the list.');
  if (f.project_id && !A.getProject(db, f.project_id)) throw new UserError('Choose a project from the list.');
  if (f.week_id && !db.prepare('SELECT 1 FROM week WHERE id = ?').get(f.week_id)) throw new UserError('That timesheet does not exist.');
  if (f.from && !isDateString(f.from)) throw new UserError('Enter the start date as YYYY-MM-DD.');
  if (f.to && !isDateString(f.to)) throw new UserError('Enter the end date as YYYY-MM-DD.');
  if (f.from && f.to && f.from > f.to) throw new UserError('The start date must be on or before the end date.');
  const page = get('page');
  if (page) {
    if (!/^\d{1,6}$/.test(page) || Number(page) < 1) throw new UserError('Page must be a whole number from 1.');
    f.page = Number(page);
  }
  f.fromIso = f.from ? new Date(zonedToUtcMs(f.from, '00:00', tz)).toISOString() : null;
  f.toIso = f.to ? new Date(zonedToUtcMs(addDays(f.to, 1), '00:00', tz)).toISOString() : null;
  return f;
}

/** Events newest first. person_id matches the actor or the timesheet's person. */
function listEvents(db, f) {
  const where = [];
  const args = [];
  if (f.type) { where.push('ev.type = ?'); args.push(f.type); }
  if (f.person_id) {
    where.push(`(ev.actor_id = ? OR w.person_id = ? OR (ev.type = 'reminded' AND json_extract(ev.data, '$.person_id') = ?))`);
    args.push(f.person_id, f.person_id, f.person_id);
  }
  if (f.project_id) { where.push('ev.project_id = ?'); args.push(f.project_id); }
  if (f.week_id) { where.push('ev.week_id = ?'); args.push(f.week_id); }
  if (f.fromIso) { where.push('ev.created_at >= ?'); args.push(f.fromIso); }
  if (f.toIso) { where.push('ev.created_at < ?'); args.push(f.toIso); }
  const sqlWhere = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT count(*) AS n FROM event ev LEFT JOIN week w ON w.id = ev.week_id ${sqlWhere}`).get(...args).n;
  const rows = db.prepare(`SELECT ev.*, ev.rowid AS seq, a.name AS actor_name, w.person_id AS week_person_id, w.week_start,
      wp.name AS week_person_name, p.name AS project_name, c.name AS client_name
    FROM event ev LEFT JOIN person a ON a.id = ev.actor_id LEFT JOIN week w ON w.id = ev.week_id
    LEFT JOIN person wp ON wp.id = w.person_id LEFT JOIN project p ON p.id = ev.project_id LEFT JOIN client c ON c.id = p.client_id
    ${sqlWhere} ORDER BY ev.created_at DESC, ev.rowid DESC LIMIT ? OFFSET ?`).all(...args, PAGE_SIZE, (f.page - 1) * PAGE_SIZE);
  for (const r of rows) {
    try { r.data = JSON.parse(r.data); } catch { r.data = {}; }
  }
  return { total, rows, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

// ---------- descriptions ----------

const fmtDay = (d) => (isDateString(d) ? `${WEEKDAYS[weekdayIndex(d)].slice(0, 3)} ${fmtDateShort(d)}` : String(d));

function personName(db, id, cache) {
  if (!id) return '';
  if (!cache.has(id)) cache.set(id, (A.getPerson(db, id) || {}).name || id);
  return cache.get(id);
}
function projectName(db, id, cache) {
  if (!id) return '';
  const key = `p:${id}`;
  if (!cache.has(key)) { const p = A.getProject(db, id); cache.set(key, p ? A.projectLabel(p) : id); }
  return cache.get(key);
}

const FIELD_LABELS = { project_id: 'project', date: 'date', minutes: 'time', note: 'note', client_id: 'client', name: 'name',
  owner_id: 'owner', billable: 'billable', rate_cents: 'rate', budget_minutes: 'budget', archived: 'archived' };

function fmtField(db, field, v, cache) {
  if (v == null || v === '') return 'none';
  if (field === 'minutes' || field === 'budget_minutes') return fmtHours(v);
  if (field === 'rate_cents') return `${fmtMoney(v)}/h`;
  if (field === 'project_id') return projectName(db, v, cache);
  if (field === 'owner_id') return personName(db, v, cache);
  if (field === 'client_id') return (A.getClient(db, v) || {}).name || v;
  if (field === 'billable' || field === 'archived') return v ? 'yes' : 'no';
  if (field === 'date') return fmtDay(v);
  return `"${v}"`;
}

function changesText(db, changes, cache) {
  return Object.entries(changes || {}).map(([k, [a, b]]) => `${FIELD_LABELS[k] || k} ${fmtField(db, k, a, cache)} → ${fmtField(db, k, b, cache)}`).join('; ');
}

/** One plain-text sentence describing an event (rendered as text, never HTML). */
function describe(db, ev, cache = new Map()) {
  const d = ev.data || {};
  const who = ev.actor_name || 'System';
  const weekOf = ev.week_start ? `week of ${fmtDateShort(ev.week_start)}` : 'a week';
  const whose = ev.week_person_name && ev.week_person_id !== ev.actor_id ? `${ev.week_person_name}'s ${weekOf}` : `their ${weekOf}`;
  const proj = ev.project_id ? projectName(db, ev.project_id, cache) : '';
  switch (ev.type) {
    case 'entry_added':
      return `${who} added ${fmtHours(d.minutes || 0)} on ${proj} for ${fmtDay(d.date)}${d.note ? ` ("${d.note}")` : ''}.`;
    case 'entry_edited':
      return `${who} edited an entry on ${proj}: ${changesText(db, d.changes, cache)}.`;
    case 'entry_deleted':
      return `${who} deleted ${fmtHours(d.minutes || 0)} on ${proj} for ${fmtDay(d.date)}.`;
    case 'submitted':
      return `${who} submitted ${whose} (${fmtHours(d.total_minutes || 0)}) to ${personName(db, d.approver_id, cache) || 'the approver'}`
        + `${d.empty_note ? `, with the note "${d.empty_note}"` : ''}.`;
    case 'withdrawn':
      return `${who} withdrew ${whose} before approval${d.approver_id ? ` (it was waiting for ${personName(db, d.approver_id, cache)})` : ''}.`;
    case 'approved':
      return `${who} approved ${whose} (${fmtHours(d.total_minutes || 0)}${d.value_cents ? `, ${fmtMoney(d.value_cents)}` : ''}). Rates are fixed on its entries.`;
    case 'rejected':
      return `${who} rejected ${whose}: "${d.comment || ''}".`;
    case 'approval_withdrawn':
      return `${who} withdrew the approval of ${whose}${d.approved_by ? ` (approved by ${personName(db, d.approved_by, cache)})` : ''}: "${d.reason || ''}".`;
    case 'budget_warning':
      return `${proj} reached ${d.threshold}% of its budget (${fmtHours(d.used_minutes || 0)} of ${fmtHours(d.budget_minutes || 0)}); `
        + 'the project owner was emailed.';
    case 'reminded':
      return `Reminded ${personName(db, d.person_id || ev.week_person_id, cache)} to submit the ${weekOf}`
        + ` (${d.reminder === 'overdue' ? 'last week still a draft' : 'weekly reminder'}; ${fmtHours(d.entered_minutes || 0)} entered`
        + `${d.below_capacity ? `, below the ${fmtHours(d.capacity_minutes || 0)} capacity` : ''}).`;
    case 'project_changed':
      if (d.action === 'created') return `${who} created ${proj}.`;
      if (d.action === 'assignment_added') return `${who} assigned ${d.person_name || personName(db, d.person_id, cache)} to ${proj}.`;
      if (d.action === 'assignment_removed') return `${who} removed ${d.person_name || personName(db, d.person_id, cache)} from ${proj}.`;
      return `${who} changed ${proj}: ${changesText(db, d.changes, cache)}.`;
    default:
      return `${who}: ${ev.type}.`;
  }
}

module.exports = { PAGE_SIZE, TYPE_LABELS, parseFilters, listEvents, describe };
