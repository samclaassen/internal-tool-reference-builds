'use strict';
// Section 9 screen 6 and section 12: reports (completion by subject and role, overdue list,
// verification due list) and the CSV export of training records. Progress is the section 6 engine
// (R2), the same as everywhere else.
const m = require('./model');
const clock = require('./clock');
const { HttpError } = require('./http');
const { localDate, isYmd, daysBetween } = require('./dates');
const { STATUS } = require('./progress');

const DATE_FIELDS = { assigned: 'assignedOn', due: 'dueOn', completed: 'completedOn' };

// Role names per person id.
function rolesByPerson(ctx) {
  const map = new Map();
  for (const r of ctx.db.prepare(`SELECT pr.person_id, r.id, r.name FROM person_role pr JOIN role r ON r.id = pr.role_id
    ORDER BY r.name COLLATE NOCASE`).all()) {
    if (!map.has(r.person_id)) map.set(r.person_id, []);
    map.get(r.person_id).push({ id: r.id, name: r.name });
  }
  return map;
}

/**
 * One record per person and assigned subject.
 * Current (default): active people on published subjects (section 13: deactivated people drop out of
 * current reports; archived subjects are no longer assigned).
 * includeInactive: also inactive people and archived subjects, for audits (records stay). Archived
 * subjects are never Overdue: nobody is expected to complete them any more.
 * Drafts are never included: nobody can read them yet.
 */
function trainingRecords(ctx, { includeInactive = false } = {}) {
  const today = clock.today(ctx);
  const tz = clock.timeZone(ctx);
  const cache = { today };
  const roles = rolesByPerson(ctx);
  const subjects = new Map();
  const where = includeInactive ? "s.status IN ('published', 'archived')" : "s.status = 'published' AND p.active = 1";
  const rows = ctx.db.prepare(`SELECT pa.subject_id, pa.person_id, pa.assigned_at, pa.due_on,
      p.name AS person_name, p.email, p.active, p.manager_id
    FROM person_assignment pa JOIN person p ON p.id = pa.person_id JOIN subject s ON s.id = pa.subject_id
    WHERE ${where} ORDER BY p.name COLLATE NOCASE, s.title COLLATE NOCASE`).all();
  return rows.map((r) => {
    if (!subjects.has(r.subject_id)) subjects.set(r.subject_id, m.getSubject(ctx, r.subject_id));
    const subject = subjects.get(r.subject_id);
    const archived = subject.status === 'archived';
    const progress = m.progressFor(ctx, r.person_id, subject, archived ? null : r.due_on, cache);
    return {
      person: { id: r.person_id, name: r.person_name, email: r.email, active: !!r.active, manager_id: r.manager_id },
      roles: roles.get(r.person_id) || [],
      subject,
      assignedAt: r.assigned_at,
      assignedOn: localDate(new Date(r.assigned_at), tz),
      dueOn: r.due_on,
      progress,
      completedOn: progress.completedAt ? localDate(new Date(progress.completedAt), tz) : null,
    };
  });
}

// Completion by subject and role: for each published subject, a row for everyone assigned
// (role key "all"), one per role held by anyone assigned (a person with two roles counts in both),
// and "No role" for assignees without a role.
function completionReport(ctx, records) {
  const recs = records || trainingRecords(ctx);
  const subjects = ctx.db.prepare("SELECT * FROM subject WHERE status = 'published' ORDER BY title COLLATE NOCASE").all();
  const tally = () => ({ completed: 0, total: 0, overdue: 0, needsSignature: 0 });
  const add = (t, rec) => {
    t.total++;
    if (rec.progress.status === STATUS.COMPLETED) t.completed++;
    if (rec.progress.status === STATUS.OVERDUE) t.overdue++;
    if (rec.progress.status === STATUS.NEEDS_SIGNATURE) t.needsSignature++;
  };
  return subjects.map((subject) => {
    const mine = recs.filter((r) => r.subject.id === subject.id);
    const all = tally();
    const byRole = new Map();
    const noRole = tally();
    for (const rec of mine) {
      add(all, rec);
      if (!rec.roles.length) add(noRole, rec);
      for (const role of rec.roles) {
        if (!byRole.has(role.id)) byRole.set(role.id, { role, ...tally() });
        add(byRole.get(role.id), rec);
      }
    }
    const rows = [{ key: 'all', label: 'Everyone assigned', roleId: null, ...all }];
    for (const r of [...byRole.values()].sort((a, b) => a.role.name.localeCompare(b.role.name))) {
      rows.push({ key: r.role.id, label: r.role.name, roleId: r.role.id, completed: r.completed, total: r.total, overdue: r.overdue, needsSignature: r.needsSignature });
    }
    if (noRole.total) rows.push({ key: 'no-role', label: 'No role', roleId: null, ...noRole });
    return { subject, rows };
  });
}

function overdueList(ctx, records) {
  return (records || trainingRecords(ctx))
    .filter((r) => r.progress.status === STATUS.OVERDUE)
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : a.person.name.localeCompare(b.person.name)));
}

// Published subjects due for verification (R6), most overdue first.
function verificationDueList(ctx) {
  const today = clock.today(ctx);
  const tz = clock.timeZone(ctx);
  return ctx.db.prepare("SELECT * FROM subject WHERE status = 'published' ORDER BY title COLLATE NOCASE").all()
    .filter((s) => m.needsReview(ctx, s, today))
    .map((s) => ({
      subject: s,
      owner: m.getPerson(ctx, s.owner_id),
      verifiedOn: s.verified_at ? localDate(new Date(s.verified_at), tz) : null,
      dueOn: m.verificationDueOn(ctx, s),
    }))
    .map((v) => ({ ...v, daysOverdue: daysBetween(v.dueOn, today) }))
    .sort((a, b) => b.daysOverdue - a.daysOverdue || a.subject.title.localeCompare(b.subject.title));
}

// ---------- section 12: export ----------
// Filters: subject id, role id, date range (from/to, inclusive) on the assigned, due or completed date.
function parseExportFilters(ctx, q) {
  const get = (k) => String(q.get(k) || '').trim();
  const f = {
    subject: get('subject'), role: get('role'), from: get('from'), to: get('to'),
    dateField: get('date_field') || 'assigned', includeInactive: q.get('include_inactive') === '1',
  };
  if (f.subject && !m.getSubject(ctx, f.subject)) throw new HttpError(400, 'Unknown subject.');
  if (f.role && !ctx.db.prepare('SELECT 1 FROM role WHERE id = ?').get(f.role)) throw new HttpError(400, 'Unknown role.');
  if (!DATE_FIELDS[f.dateField]) throw new HttpError(400, 'The date range applies to assigned, due or completed.');
  for (const k of ['from', 'to']) if (f[k] && !isYmd(f[k])) throw new HttpError(400, 'Dates must be YYYY-MM-DD.');
  if (f.from && f.to && f.from > f.to) throw new HttpError(400, 'The start of the date range is after its end.');
  return f;
}

function filterRecords(records, f) {
  const field = DATE_FIELDS[f.dateField || 'assigned'];
  return records.filter((r) => {
    if (f.subject && r.subject.id !== f.subject) return false;
    if (f.role && !r.roles.some((x) => x.id === f.role)) return false;
    if (f.from || f.to) {
      const d = r[field];
      if (!d) return false;
      if (f.from && d < f.from) return false;
      if (f.to && d > f.to) return false;
    }
    return true;
  });
}

const CSV_HEADER = ['Person', 'Role', 'Subject', 'Kind', 'Assigned on', 'Due on', 'Status', 'Steps read',
  'Best quiz score (%)', 'Signed version', 'Signed at (UTC)', 'Completed at (UTC)'];

function utc(iso) {
  return iso ? new Date(iso).toISOString().replace(/\.\d{3}Z$/, 'Z') : '';
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // Spreadsheet formula injection: text starting with = + - @ (or a tab/CR) is prefixed with '.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvRow(rec) {
  const p = rec.progress;
  return [
    rec.person.name + (rec.person.active ? '' : ' (inactive)'),
    rec.roles.map((r) => r.name).join('; '),
    rec.subject.title,
    rec.subject.kind,
    rec.assignedOn,
    rec.dueOn,
    rec.subject.status === 'archived' ? `${p.status} (archived)` : p.status,
    `${p.readCount} of ${p.stepCount}`,
    p.bestScore === null ? '' : p.bestScore,
    rec.subject.kind === 'policy' && p.signedVersion ? p.signedVersion : '',
    rec.subject.kind === 'policy' ? utc(p.signedAt) : '',
    utc(p.completedAt),
  ];
}

function toCsv(records) {
  return [CSV_HEADER, ...records.map(csvRow)].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// Minimal RFC 4180 parser (used by tests and handy for checking an export).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

module.exports = {
  trainingRecords, completionReport, overdueList, verificationDueList,
  parseExportFilters, filterRecords, toCsv, csvCell, parseCsv, CSV_HEADER, DATE_FIELDS,
};
