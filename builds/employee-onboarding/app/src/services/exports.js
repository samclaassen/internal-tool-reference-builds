import { zonedParts } from '../dates.js';
import { STATUS_LABELS, TASK_STATUS_LABELS } from '../rules.js';

// Section 12: CSV exports for the people team. The queries select an allowlist of columns:
// check-in notes, skip reasons and cancel reasons are never read, so they cannot appear.

export const ONBOARDING_COLUMNS = ['Onboarding ID', 'New hire', 'Title', 'Manager', 'Start date', 'Status',
  'Tasks done', 'Tasks skipped', 'Tasks open', 'Overdue'];
export const TASK_COLUMNS = ['Onboarding ID', 'Onboarding', 'Title', 'Owner', 'Due date', 'Status', 'Done date'];

/** One CSV cell (RFC 4180), with spreadsheet formula injection neutralised. */
export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A UTF-8 CSV document (with a byte-order mark so spreadsheet apps read accents correctly). */
export function toCsv(header, rows) {
  return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// The exporter's own onboarding is left out, as on the Onboardings screen (R10 comes first).
function scope(person, status) {
  const where = ['o.new_hire_id <> :me'];
  const args = { me: person.id };
  if (status) { where.push('o.status = :status'); args.status = status; }
  return { where: where.join(' AND '), args };
}

export function onboardingsCsv(db, person, today, status = null) {
  const { where, args } = scope(person, status);
  const rows = db.prepare(`SELECT o.id, nh.name AS new_hire_name, o.title, m.name AS manager_name, o.start_date, o.status,
      (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status = 'done') AS done,
      (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status = 'skipped') AS skipped,
      (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status = 'open') AS open,
      CASE WHEN o.status IN ('upcoming', 'in_progress')
        THEN (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status = 'open' AND t.due_date < :today)
        ELSE 0 END AS overdue
    FROM onboarding o JOIN person nh ON nh.id = o.new_hire_id JOIN person m ON m.id = o.manager_id
    WHERE ${where}
    ORDER BY o.start_date, nh.name COLLATE NOCASE, o.rowid`).all({ ...args, today });
  return toCsv(ONBOARDING_COLUMNS, rows.map((o) => [
    o.id, o.new_hire_name, o.title ?? '', o.manager_name, o.start_date, STATUS_LABELS[o.status],
    o.done, o.skipped, o.open, o.overdue,
  ]));
}

export function tasksCsv(db, person, timeZone, status = null) {
  const { where, args } = scope(person, status);
  const rows = db.prepare(`SELECT o.id AS onboarding_id, nh.name AS new_hire_name, t.title, p.name AS owner_name,
      t.due_date, t.status, t.done_at
    FROM task t
    JOIN onboarding o ON o.id = t.onboarding_id
    JOIN person nh ON nh.id = o.new_hire_id
    JOIN person p ON p.id = t.owner_id
    WHERE ${where}
    ORDER BY o.start_date, nh.name COLLATE NOCASE, o.rowid, t.rowid`).all(args);
  return toCsv(TASK_COLUMNS, rows.map((t) => [
    t.onboarding_id, t.new_hire_name, t.title, t.owner_name, t.due_date, TASK_STATUS_LABELS[t.status],
    t.status === 'done' && t.done_at ? zonedParts(Date.parse(t.done_at), timeZone).date : '',
  ]));
}
