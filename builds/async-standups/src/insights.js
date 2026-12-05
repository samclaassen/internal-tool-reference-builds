'use strict';
// Phase 4: Insights (section 10, screen 7) and the Reports CSV export
// (screen 8). participation(), parseRange() and toCsv() are pure: no
// database, no clock reads. The load* functions only SELECT (R18).

const { AppError, canManage } = require('./access');
const { addDays, dateInZone, isValidDate, fromIso } = require('./tz');
const { slugify } = require('./access');
const { answerDisplay } = require('./checkins');

const MAX_RANGE_DAYS = 92;
const DEFAULT_RANGE_DAYS = 14;

const MSG = {
  insightsRefusal: (name) => `Only managers of ${name} and admins can see insights.`,
  exportRefusal: (name) => `Only managers of ${name} and admins can export reports.`,
  rangeFormat: 'Pick the start and end dates as YYYY-MM-DD.',
  rangeOrder: 'The end date is before the start date.',
  rangeLength: `A range can be at most ${MAX_RANGE_DAYS} days.`,
};

// ---------- section 10: the participation calculation (pure) ----------

// Whole percentage, rounded half up, with integer arithmetic:
// floor((200 × reported + counted) ÷ (2 × counted)). null when counted is 0.
function ratePercent(reported, counted) {
  if (!counted) return null;
  return Math.floor((200 * reported + counted) / (2 * counted));
}

// "6 of 7 (86%)"; with counted 0 the rate shows "–": "0 of 0 (–)".
function reportedText(reported, counted) {
  const rate = ratePercent(reported, counted);
  return `${reported} of ${counted} (${rate === null ? '–' : `${rate}%`})`;
}

function emptyCounts() {
  return { on_time: 0, late: 0, missed: 0, away: 0, open: 0 };
}

// Adds one check-in to a set of counts. An open check-in whose closes_at has
// passed counts as missed; one still inside its window is not counted.
function addCheckIn(counts, checkIn, now) {
  switch (checkIn.status) {
    case 'on_time': counts.on_time++; break;
    case 'late': counts.late++; break;
    case 'missed': counts.missed++; break;
    case 'away': counts.away++; break;
    case 'open':
      if (fromIso(checkIn.closes_at) <= now) counts.missed++;
      else counts.open++;
      break;
    default: break;
  }
}

function finish(counts) {
  const reported = counts.on_time + counts.late;
  const counted = reported + counts.missed;
  return { ...counts, reported, counted, rate: ratePercent(reported, counted), reported_text: reportedText(reported, counted) };
}

// Participation for one standup and a range of report dates.
// In:
//   checkIns [{ person_id, report_date, status, closes_at }] (this standup's)
//   people   { [person_id]: { name, email, removed } }
//   from, to report dates "YYYY-MM-DD", inclusive
//   now      epoch ms
// Out: { from, to, rows, team }. rows has one entry per person with at least
// one check-in in the range, sorted by name (then email), each with on_time,
// late, missed, away, open, reported, counted, rate (whole % or null) and
// reported_text ("6 of 7 (86%)"). The team row adds up the counts across
// people first and then divides; it never averages personal percentages.
function participation({ checkIns, people = {}, from, to, now }) {
  const byPerson = new Map();
  for (const c of checkIns) {
    if (c.report_date < from || c.report_date > to) continue;
    if (!byPerson.has(c.person_id)) byPerson.set(c.person_id, emptyCounts());
    addCheckIn(byPerson.get(c.person_id), c, now);
  }
  const rows = [...byPerson.entries()].map(([personId, counts]) => {
    const p = people[personId] || {};
    return { person_id: personId, name: p.name || personId, email: p.email || '', removed: !!p.removed, ...finish(counts) };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  const total = emptyCounts();
  for (const r of rows) for (const k of Object.keys(total)) total[k] += r[k];
  return { from, to, rows, team: finish(total) };
}

// ---------- the date range (pure) ----------

// Inclusive number of calendar days from a to b.
function daysBetweenInclusive(a, b) {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86400000) + 1;
}

// The default range: the 14 calendar days that end yesterday in the
// standup's time zone.
function defaultRange(standup, now) {
  const today = dateInZone(now, standup.time_zone);
  const to = addDays(today, -1);
  return { from: addDays(to, -(DEFAULT_RANGE_DAYS - 1)), to };
}

// Validates a requested range; a missing end takes the default's value.
function parseRange(input, defaults) {
  const pick = (v) => {
    const s = Array.isArray(v) ? v[v.length - 1] : v;
    return s === undefined || s === null ? '' : String(s).trim();
  };
  const fromIn = pick(input.from);
  const toIn = pick(input.to);
  const from = fromIn || defaults.from;
  const to = toIn || defaults.to;
  if (!isValidDate(from) || !isValidDate(to)) throw new AppError(400, MSG.rangeFormat);
  if (to < from) throw new AppError(400, MSG.rangeOrder);
  if (daysBetweenInclusive(from, to) > MAX_RANGE_DAYS) throw new AppError(400, MSG.rangeLength);
  return { from, to };
}

// ---------- CSV (pure) ----------

const CSV_COLUMNS = ['standup', 'report_date', 'person', 'email', 'schedule_zone', 'status', 'prompt_at', 'due_at',
  'submitted_at', 'edited_at', 'question', 'answer'];

// Fields with commas, quotes or line breaks are quoted; quotes are doubled.
function csvField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// Rows are separated by CRLF (RFC 4180). Line breaks inside a quoted answer
// stay as typed.
function toCsv(rows, columns = CSV_COLUMNS) {
  const lines = [columns.map(csvField).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvField(r[c])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

// "product-daily-2026-10-13-to-2026-10-14.csv"
function exportFileName(standupName, from, to) {
  return `${slugify(standupName).toLowerCase()}-${from}-to-${to}.csv`;
}

// Pure: builds the export rows from check-ins and their answers.
// In: standupName, checkIns [{ id, report_date, name, email, schedule_zone,
//     status, prompt_at, due_at, submitted_at, edited_at }],
//     answersByCheckIn { [check_in_id]: [{ question_text, kind, text,
//     choice, position }] }
// Out: rows ordered by report date, person name and question position. A
// check-in with no answers gets one row with question and answer empty.
function exportRows({ standupName, checkIns, answersByCheckIn }) {
  const sorted = [...checkIns].sort((a, b) => a.report_date.localeCompare(b.report_date)
    || a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  const rows = [];
  for (const c of sorted) {
    const base = {
      standup: standupName, report_date: c.report_date, person: c.name, email: c.email, schedule_zone: c.schedule_zone,
      status: c.status, prompt_at: c.prompt_at || '', due_at: c.due_at || '', submitted_at: c.submitted_at || '', edited_at: c.edited_at || '',
    };
    const answers = [...(answersByCheckIn[c.id] || [])].sort((a, b) => a.position - b.position);
    if (!answers.length) { rows.push({ ...base, question: '', answer: '' }); continue; }
    for (const a of answers) rows.push({ ...base, question: a.question_text, answer: answerDisplay(a) });
  }
  return rows;
}

// ---------- loaders (SELECT only) ----------

function requireInsights(db, user, standup) {
  if (!canManage(db, user, standup)) throw new AppError(403, MSG.insightsRefusal(standup.name));
}
function requireExport(db, user, standup) {
  if (!canManage(db, user, standup)) throw new AppError(403, MSG.exportRefusal(standup.name));
}

function rangeCheckIns(db, standup, from, to) {
  return db.prepare(`SELECT c.*, p.name, p.email FROM check_in c JOIN person p ON p.id = c.person_id
    WHERE c.standup_id = ? AND c.report_date BETWEEN ? AND ?`).all(standup.id, from, to);
}

// A person is marked "Removed" when they are no longer a member of the
// standup (removed_at set, which deactivation also does, or no member row).
function peopleFor(db, standup, checkIns) {
  const people = {};
  const memberStmt = db.prepare('SELECT removed_at FROM member WHERE standup_id = ? AND person_id = ?');
  for (const c of checkIns) {
    if (people[c.person_id]) continue;
    const m = memberStmt.get(standup.id, c.person_id);
    people[c.person_id] = { name: c.name, email: c.email, removed: !m || !!m.removed_at };
  }
  return people;
}

function loadInsights(db, user, standup, query, now) {
  requireInsights(db, user, standup);
  const defaults = defaultRange(standup, now);
  const { from, to } = parseRange(query, defaults);
  const checkIns = rangeCheckIns(db, standup, from, to);
  const result = participation({ checkIns, people: peopleFor(db, standup, checkIns), from, to, now });
  return { standup_id: standup.id, standup_name: standup.name, default_from: defaults.from, default_to: defaults.to, ...result };
}

function loadExport(db, user, standup, query, now) {
  requireExport(db, user, standup);
  const { from, to } = parseRange(query, defaultRange(standup, now));
  const checkIns = rangeCheckIns(db, standup, from, to);
  const answersByCheckIn = {};
  const ansStmt = db.prepare(`SELECT a.*, q.position FROM answer a JOIN question q ON q.id = a.question_id
    WHERE a.check_in_id = ? ORDER BY q.position, a.question_text`);
  for (const c of checkIns) answersByCheckIn[c.id] = ansStmt.all(c.id);
  const rows = exportRows({ standupName: standup.name, checkIns, answersByCheckIn });
  return { from, to, filename: exportFileName(standup.name, from, to), rows, csv: toCsv(rows) };
}

module.exports = {
  MSG, MAX_RANGE_DAYS, CSV_COLUMNS, ratePercent, reportedText, participation, defaultRange, parseRange,
  csvField, toCsv, exportFileName, exportRows, loadInsights, loadExport, requireInsights, requireExport,
};
