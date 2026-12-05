'use strict';
// Export (screen 8): the Weekly load CSV and the Bookings CSV for a range of
// weeks (R2, at most 52 weeks). Numbers come from the same section 6 functions
// as the Schedule (R11). Reads only. Callers check "Planners only." first (R1).

const { AppError } = require('./context');
const dates = require('./dates');
const calc = require('./calc');
const planner = require('./planner');

const MSG = {
  realDate: 'Enter a real date.',
  monday: 'Weeks start on a Monday.',
  weekOrder: "The last week can't be before the first week.",
  maxWeeks: 'Pick up to 52 weeks.',
};
const MAX_WEEKS = 52;

const WEEKLY_HEADER = [
  'person', 'email', 'week_start', 'capacity_hours', 'confirmed_hours', 'tentative_hours',
  'booked_hours', 'free_hours', 'utilization_pct', 'status',
];
const BOOKINGS_HEADER = [
  'week_start', 'person', 'email', 'project', 'client', 'phase', 'hours', 'status', 'unit', 'booking_id', 'updated_at',
];

function bad(message) {
  return new AppError(400, message);
}

function checkWeek(value) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!dates.isRealDate(v)) throw bad(MSG.realDate);
  if (!dates.isMonday(v)) throw bad(MSG.monday);
  return v;
}

/** R2 for the export range; an empty last week means the first week. Returns {first_week, last_week}. */
function checkRange(firstRaw, lastRaw) {
  const first = checkWeek(firstRaw);
  const lastBlank = lastRaw == null || (typeof lastRaw === 'string' && lastRaw.trim() === '');
  const last = lastBlank ? first : checkWeek(lastRaw);
  if (last < first) throw bad(MSG.weekOrder);
  if (dates.daysBetween(first, last) / 7 + 1 > MAX_WEEKS) throw bad(MSG.maxWeeks);
  return { first_week: first, last_week: last };
}

function filenames(range) {
  return {
    weekly_load: `weekly-load-${range.first_week}-to-${range.last_week}.csv`,
    bookings: `bookings-${range.first_week}-to-${range.last_week}.csv`,
  };
}

/** Quote a field when it holds a comma, a quote or a line break; missing values are empty. */
function csvField(value) {
  if (value == null) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows joined with LF; no line break after the last row. A file with no rows still has its header. */
function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\n');
}

const hours = (minutes) => dates.formatHours(minutes);

/** UTC ISO 8601 to the second: "2026-10-26T14:00:00Z". */
function isoUtc(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const cmp = (a, b) => String(a || '').localeCompare(String(b || ''), 'en', { sensitivity: 'base' }) || String(a || '').localeCompare(String(b || ''));

/**
 * Weekly load: one row per active person on the schedule per week, ordered by
 * week then name.
 */
function weeklyLoadRows(ctx, range) {
  const world = planner.loadWorld(ctx);
  const people = planner.scheduledPeople(world, null);
  const rows = [];
  for (const w of planner.mondaysBetween(range.first_week, range.last_week)) {
    for (const p of people) {
      const t = planner.personWeek(world, p.id, w);
      const util = calc.utilizationPct(t.confirmed, t.capacity);
      rows.push([
        p.name,
        p.email,
        w,
        hours(t.capacity),
        hours(t.confirmed),
        hours(t.tentative),
        hours(t.booked),
        hours(t.free),
        util == null ? '' : String(util),
        t.status || 'ok',
      ]);
    }
  }
  return rows;
}

/**
 * Bookings: one row per booking per week in which it has more than 0 hours,
 * leaving out lost projects, ordered by week, person, project, phase, then
 * created_at. Bookings of inactive people are included.
 */
function bookingRows(ctx, range) {
  const world = planner.loadWorld(ctx);
  const out = [];
  for (const w of planner.mondaysBetween(range.first_week, range.last_week)) {
    for (const b of world.bookings) {
      if (!calc.countsOnSchedule(b.project_status) || !calc.bookingCoversWeek(b, w)) continue;
      const minutes = calc.bookingMinutesInWeek(b, w, world.week(b.person_id, w).available_days);
      if (minutes <= 0) continue;
      const person = world.peopleById.get(b.person_id) || {};
      out.push({ w, b, person, minutes });
    }
  }
  out.sort(
    (x, y) =>
      x.w.localeCompare(y.w) ||
      cmp(x.person.name, y.person.name) ||
      cmp(x.b.project_name, y.b.project_name) ||
      cmp(x.b.phase_name, y.b.phase_name) ||
      x.b.created_at.localeCompare(y.b.created_at) ||
      x.b.id.localeCompare(y.b.id)
  );
  return out.map(({ w, b, person, minutes }) => [
    w,
    person.name,
    person.email,
    b.project_name,
    b.project_client,
    b.phase_name,
    hours(minutes),
    b.tentative ? 'tentative' : 'confirmed',
    b.unit,
    b.id,
    isoUtc(b.updated_at),
  ]);
}

function weeklyLoadCsv(ctx, firstRaw, lastRaw) {
  const range = checkRange(firstRaw, lastRaw);
  return { filename: filenames(range).weekly_load, csv: toCsv(WEEKLY_HEADER, weeklyLoadRows(ctx, range)) };
}

function bookingsCsv(ctx, firstRaw, lastRaw) {
  const range = checkRange(firstRaw, lastRaw);
  return { filename: filenames(range).bookings, csv: toCsv(BOOKINGS_HEADER, bookingRows(ctx, range)) };
}

/** What the Export page checks before a download: the range, the file names and the row counts. */
function check(ctx, firstRaw, lastRaw) {
  const range = checkRange(firstRaw, lastRaw);
  return {
    ...range,
    filenames: filenames(range),
    weekly_load_url: `/api/export/weekly-load.csv?first_week=${range.first_week}&last_week=${range.last_week}`,
    bookings_url: `/api/export/bookings.csv?first_week=${range.first_week}&last_week=${range.last_week}`,
    weekly_load_rows: weeklyLoadRows(ctx, range).length,
    bookings_rows: bookingRows(ctx, range).length,
  };
}

module.exports = {
  MSG,
  WEEKLY_HEADER,
  BOOKINGS_HEADER,
  checkRange,
  filenames,
  csvField,
  toCsv,
  isoUtc,
  weeklyLoadRows,
  bookingRows,
  weeklyLoadCsv,
  bookingsCsv,
  check,
};
