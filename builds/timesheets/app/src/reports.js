'use strict';
// Reports (section 9, screen 4) and the invoicing exports (section 12).
const A = require('./admin');
const { UserError, one } = A;
const { EFFECTIVE_RATE_SQL, entryValueCents } = require('./projects');
const { addDays, isDateString, mondayOf, fmtDateShort, fmtInstant } = require('./time');
const { fmtHM } = require('./format');

const GROUPS = { client: 'Client', project: 'Project', person: 'Person' };
const MAX_RANGE_DAYS = 3660;

// ---------- input ----------

/** Date range presets relative to today (team time). */
function presets(today) {
  const [y, m] = today.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const firstOfMonth = `${y}-${pad(m)}-01`;
  const lastMonthEnd = addDays(firstOfMonth, -1);
  const thisMonday = mondayOf(today);
  return [
    { key: 'last30', label: 'Last 30 days', from: addDays(today, -29), to: today },
    { key: 'this_week', label: 'This week', from: thisMonday, to: addDays(thisMonday, 6) },
    { key: 'last_week', label: 'Last week', from: addDays(thisMonday, -7), to: addDays(thisMonday, -1) },
    { key: 'this_month', label: 'This month', from: firstOfMonth, to: addDays(`${m === 12 ? y + 1 : y}-${pad(m === 12 ? 1 : m + 1)}-01`, -1) },
    { key: 'last_month', label: 'Last month', from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
    { key: 'this_year', label: 'This year', from: `${y}-01-01`, to: `${y}-12-31` },
  ];
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** Parse ?from=&to= (default: the last 30 days, today included). Throws a UserError with a clear message. */
function parseRange(query, today) {
  const get = (k) => String(one(query[k]) ?? '').trim();
  const fromRaw = get('from');
  const toRaw = get('to');
  const def = presets(today)[0];
  const from = fromRaw || def.from;
  const to = toRaw || def.to;
  if (!isDateString(from)) throw new UserError('Enter the start date as YYYY-MM-DD.');
  if (!isDateString(to)) throw new UserError('Enter the end date as YYYY-MM-DD.');
  if (from > to) throw new UserError('The start date must be on or before the end date.');
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw new UserError('Choose a date range of at most 10 years.');
  return { from, to };
}

function parseGroup(query) {
  const g = String(one(query.group) ?? '').trim() || 'client';
  if (!GROUPS[g]) throw new UserError('Group by client, project or person.');
  return g;
}

/** Client choice for the exports: a client id, "internal" (no client) or "all". */
function parseClient(db, query) {
  const v = String(one(query.client_id) ?? '').trim();
  if (!v) throw new UserError('Choose a client for the export (or All clients).');
  if (v === 'all') return { id: 'all', name: 'All clients' };
  if (v === 'internal') return { id: 'internal', name: 'Internal (no client)' };
  const c = A.getClient(db, v);
  if (!c) throw new UserError('Choose a client from the list.');
  return { id: c.id, name: c.name };
}

function clientSql(client) {
  if (client.id === 'all') return ['1 = 1', []];
  if (client.id === 'internal') return ['p.client_id IS NULL', []];
  return ['p.client_id = ?', [client.id]];
}

// ---------- visibility (R7) ----------

/**
 * R7 for reports: admins see every entry; everyone else sees their own entries, their direct
 * reports' entries, entries on weeks they approve or approved, and every entry on projects they own.
 */
function visibilitySql(user) {
  if (user.is_admin) return ['1 = 1', []];
  return ['(e.person_id = ? OR pe.manager_id = ? OR p.owner_id = ? OR w.approver_id = ? OR w.approved_by = ?)',
    [user.id, user.id, user.id, user.id, user.id]];
}

function scopeText(user) {
  if (user.is_admin) return 'Everyone\'s hours.';
  return 'Your own hours, your direct reports\' hours, timesheets you approve, and all hours on projects you own.';
}

// ---------- report ----------

const bucket = () => ({ minutes: 0, billable_minutes: 0, value_cents: 0 });
function add(b, r) {
  b.minutes += r.minutes;
  if (r.value_cents != null) { b.billable_minutes += r.minutes; b.value_cents += r.value_cents; }
}

/** Submitted and approved entries in the range that the viewer may see, with their R9 values. */
function reportEntries(db, user, { from, to }) {
  const [vis, visArgs] = visibilitySql(user);
  const rows = db.prepare(`SELECT e.*, w.status, w.week_start, pe.name AS person_name, p.name AS project_name, p.client_id,
      c.name AS client_name, ${EFFECTIVE_RATE_SQL} AS effective_rate
    FROM entry e JOIN week w ON w.id = e.week_id JOIN project p ON p.id = e.project_id
    LEFT JOIN client c ON c.id = p.client_id JOIN person pe ON pe.id = e.person_id
    WHERE w.status IN ('submitted', 'approved') AND e.date BETWEEN ? AND ? AND ${vis}
    ORDER BY e.date, pe.name COLLATE NOCASE, e.rowid`).all(from, to, ...visArgs);
  for (const r of rows) r.value_cents = entryValueCents(r.minutes, r.effective_rate);
  return rows;
}

function groupKey(r, group) {
  if (group === 'client') return r.client_id ? { key: r.client_id, label: r.client_name, last: false } : { key: '', label: 'Internal (no client)', last: true };
  if (group === 'project') return { key: r.project_id, label: `${r.client_name || 'Internal'} · ${r.project_name}`, last: !r.client_id };
  return { key: r.person_id, label: r.person_name, last: false };
}

/** Section 9 screen 4: hours, billable hours, billable value, approved versus submitted, grouped. */
function buildReport(db, user, { from, to, group }) {
  const groups = new Map();
  const total = { all: bucket(), approved: bucket(), submitted: bucket() };
  for (const r of reportEntries(db, user, { from, to })) {
    const k = groupKey(r, group);
    if (!groups.has(k.key)) groups.set(k.key, { ...k, all: bucket(), approved: bucket(), submitted: bucket() });
    const g = groups.get(k.key);
    add(g.all, r); add(g[r.status], r);
    add(total.all, r); add(total[r.status], r);
  }
  const rows = [...groups.values()].sort((a, b) => (a.last - b.last) || a.label.localeCompare(b.label));
  // Draft hours in the range are not counted; show how many there are so nobody is surprised.
  const [vis, visArgs] = visibilitySql(user);
  const draft = db.prepare(`SELECT ifnull(sum(e.minutes), 0) AS m FROM entry e JOIN week w ON w.id = e.week_id
    JOIN project p ON p.id = e.project_id JOIN person pe ON pe.id = e.person_id
    WHERE w.status = 'draft' AND e.date BETWEEN ? AND ? AND ${vis}`).get(from, to, ...visArgs).m;
  return { from, to, group, rows, total, draft_minutes: draft };
}

// ---------- CSV ----------

/** RFC 4180 field; cells that a spreadsheet would run as a formula are prefixed with an apostrophe. */
function csvField(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(rows) {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}
const hoursDec = (m) => (m / 60).toFixed(2);
const money = (c) => (c == null ? '' : (c / 100).toFixed(2));
function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'export';
}

function reportCsv(report) {
  const head = [GROUPS[report.group], 'Hours', 'Hours (h:mm)', 'Billable hours', 'Billable value',
    'Approved hours', 'Approved value', 'Submitted hours', 'Submitted value'];
  // Value is blank where there are no billable hours (non-billable work has no value, R9).
  const value = (b) => (b.billable_minutes ? money(b.value_cents) : '');
  const line = (label, g) => [label, hoursDec(g.all.minutes), fmtHM(g.all.minutes), hoursDec(g.all.billable_minutes), value(g.all),
    hoursDec(g.approved.minutes), value(g.approved), hoursDec(g.submitted.minutes), value(g.submitted)];
  return toCsv([head, ...report.rows.map((g) => line(g.label, g)), line('Total', report.total)]);
}

// ---------- section 12 exports (admins) ----------

/** Approved entries for a date range and client, with the rate fixed at approval (R9). */
function approvedEntries(db, { from, to, client }) {
  const [cs, cArgs] = clientSql(client);
  const rows = db.prepare(`SELECT e.*, pe.name AS person_name, p.name AS project_name, c.name AS client_name, w.week_start
    FROM entry e JOIN week w ON w.id = e.week_id JOIN project p ON p.id = e.project_id
    LEFT JOIN client c ON c.id = p.client_id JOIN person pe ON pe.id = e.person_id
    WHERE w.status = 'approved' AND e.date BETWEEN ? AND ? AND ${cs}
    ORDER BY e.date, c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE, pe.name COLLATE NOCASE, e.rowid`).all(from, to, ...cArgs);
  for (const r of rows) r.value_cents = entryValueCents(r.minutes, r.rate_cents);
  return rows;
}

function approvedCsv(rows) {
  return toCsv([
    ['Date', 'Client', 'Project', 'Person', 'Hours', 'Note', 'Rate', 'Value'],
    ...rows.map((r) => [r.date, r.client_name || 'Internal', r.project_name, r.person_name, hoursDec(r.minutes), r.note || '',
      money(r.rate_cents), money(r.value_cents)]),
  ]);
}

/**
 * Submitted-but-unapproved weeks with entries in the range (for the client, when one is chosen),
 * so finance can chase them. Hours and values count those entries, at current rates (R9).
 */
function submittedWeeks(db, { from, to, client }) {
  const [cs, cArgs] = clientSql(client);
  const weeks = db.prepare(`SELECT w.*, pe.name AS person_name, pe.email AS person_email, ap.name AS approver_name, ap.email AS approver_email
    FROM week w JOIN person pe ON pe.id = w.person_id LEFT JOIN person ap ON ap.id = w.approver_id
    WHERE w.status = 'submitted' AND w.week_start <= ? AND date(w.week_start, '+6 days') >= ?
    ORDER BY w.week_start, pe.name COLLATE NOCASE`).all(to, from);
  const entryStmt = db.prepare(`SELECT e.minutes, ${EFFECTIVE_RATE_SQL} AS effective_rate
    FROM entry e JOIN week w ON w.id = e.week_id JOIN project p ON p.id = e.project_id
    WHERE e.week_id = ? AND e.date BETWEEN ? AND ? AND ${cs}`);
  const out = [];
  for (const w of weeks) {
    const entries = entryStmt.all(w.id, from, to, ...cArgs);
    const hasAny = db.prepare('SELECT 1 FROM entry WHERE week_id = ? LIMIT 1').get(w.id);
    // A submitted week with no hours (empty_note) is listed only when exporting all clients.
    if (!entries.length && (hasAny || client.id !== 'all')) continue;
    const b = bucket();
    for (const e of entries) add(b, { minutes: e.minutes, value_cents: entryValueCents(e.minutes, e.effective_rate) });
    out.push({ ...w, totals: b });
  }
  return out;
}

function submittedCsv(weeks, tz) {
  return toCsv([
    ['Week start', 'Week end', 'Person', 'Email', 'Submitted', 'Approver', 'Approver email', 'Hours', 'Billable hours', 'Billable value', 'Note'],
    ...weeks.map((w) => [w.week_start, addDays(w.week_start, 6), w.person_name, w.person_email,
      w.submitted_at ? fmtInstant(Date.parse(w.submitted_at), tz) : '', w.approver_name || '', w.approver_email || '',
      hoursDec(w.totals.minutes), hoursDec(w.totals.billable_minutes), money(w.totals.value_cents), w.empty_note || '']),
  ]);
}

function exportFilename(kind, client, { from, to }) {
  return `${kind}_${slug(client.name)}_${from}_to_${to}.csv`;
}

module.exports = {
  GROUPS, presets, parseRange, parseGroup, parseClient, buildReport, reportCsv, scopeText,
  approvedEntries, approvedCsv, submittedWeeks, submittedCsv, exportFilename, csvField, toCsv, fmtDateShort,
};
