'use strict';
// Section 7 and R5: when each schedule's inspections are created, when they
// are due, and when they become missed. Pure functions: no database; "now" is
// passed in (it comes from the one clock, section 11).
const { addDays, localToUtc, localDateStr, fmtDateShort } = require('./clock');

const EVERY = ['daily', 'weekly', 'monthly'];
const EVERY_LABEL = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
// weekday uses ISO numbering: 1 = Monday ... 7 = Sunday.
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MISSED_AFTER_MS = 12 * 3600 * 1000; // due time plus 12 hours
const LEAD_DAYS = { daily: 0, weekly: 3, monthly: 3 }; // created at 00:00 this many days before the due date

function isoWeekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return js === 0 ? 7 : js;
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

// Is dateStr (YYYY-MM-DD, company time) a due date for this schedule? Monthly
// schedules on the 29th to 31st fall on the last day of shorter months.
function isDueDate(schedule, dateStr) {
  if (schedule.every === 'daily') return true;
  if (schedule.every === 'weekly') return isoWeekday(dateStr) === Number(schedule.weekday);
  if (schedule.every === 'monthly') {
    const [y, m, d] = dateStr.split('-').map(Number);
    return d === Math.min(Number(schedule.day_of_month), daysInMonth(y, m));
  }
  return false;
}

// One occurrence: its due date, due time (UTC), creation time and missed time.
function occurrence(schedule, dateStr, tz) {
  const due = localToUtc(dateStr, schedule.due_time, tz);
  const create = localToUtc(addDays(dateStr, -(LEAD_DAYS[schedule.every] || 0)), '00:00', tz);
  return {
    date: dateStr,
    due_at: due.toISOString(),
    create_at: create.toISOString(),
    missed_at: new Date(due.getTime() + MISSED_AFTER_MS).toISOString(),
    // The company-time day, as UTC bounds, used to find an existing inspection for it.
    day_start: localToUtc(dateStr, '00:00', tz).toISOString(),
    day_end: localToUtc(addDays(dateStr, 1), '00:00', tz).toISOString(),
  };
}

// Occurrences the job should have created by now: their creation time has
// passed and they are not yet past their missed time. (Occurrences that were
// skipped entirely while the job wasn't running are not back-filled.)
function openOccurrences(schedule, now, tz) {
  if (!schedule.active) return [];
  const t = now.getTime();
  const today = localDateStr(now, tz);
  const out = [];
  for (let k = -3; k <= 4; k++) {
    const date = addDays(today, k);
    if (!isDueDate(schedule, date)) continue;
    const o = occurrence(schedule, date, tz);
    if (Date.parse(o.create_at) <= t && t < Date.parse(o.missed_at)) out.push(o);
  }
  return out;
}

// The next occurrence that is not yet past its missed time (for the Schedules screen).
function nextOccurrence(schedule, now, tz) {
  const t = now.getTime();
  const today = localDateStr(now, tz);
  for (let k = -1; k <= 400; k++) {
    const date = addDays(today, k);
    if (!isDueDate(schedule, date)) continue;
    const o = occurrence(schedule, date, tz);
    if (t < Date.parse(o.missed_at)) return o;
  }
  return null;
}

// A due (or started) scheduled inspection not completed by due time + 12 hours is missed.
function isPastMissedTime(insp, now) {
  if (!insp || !insp.schedule_id || !insp.due_at) return false;
  if (insp.status !== 'due' && insp.status !== 'in_progress') return false;
  return now.getTime() >= Date.parse(insp.due_at) + MISSED_AFTER_MS;
}
function missedAt(insp) {
  return insp && insp.due_at ? new Date(Date.parse(insp.due_at) + MISSED_AFTER_MS).toISOString() : null;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function describe(schedule) {
  if (schedule.every === 'daily') return `Every day at ${schedule.due_time}`;
  if (schedule.every === 'weekly') return `Every ${WEEKDAYS[Number(schedule.weekday) - 1] || '?'} at ${schedule.due_time}`;
  const d = Number(schedule.day_of_month);
  return `Monthly on the ${ordinal(d)}${d >= 29 ? ' (or the last day of shorter months)' : ''} at ${schedule.due_time}`;
}

// Read and check the schedule form. Returns { input, errors }.
function readScheduleInput(body) {
  const v = (k) => (body[k] === undefined || body[k] === null ? '' : String(Array.isArray(body[k]) ? body[k][body[k].length - 1] : body[k]).trim());
  const every = v('every');
  const input = {
    template_id: v('template_id'),
    site_id: v('site_id'),
    every,
    weekday: every === 'weekly' ? Number(v('weekday')) : null,
    day_of_month: every === 'monthly' ? Number(v('day_of_month')) : null,
    due_time: v('due_time'),
    assignee_id: v('assignee_id') || null,
    active: ['1', 'true', 'on'].includes(v('active')),
  };
  const errors = [];
  if (!EVERY.includes(every)) errors.push('Choose how often: daily, weekly or monthly.');
  if (every === 'weekly' && !(Number.isInteger(input.weekday) && input.weekday >= 1 && input.weekday <= 7)) errors.push('Choose the day of the week.');
  if (every === 'monthly' && !(Number.isInteger(input.day_of_month) && input.day_of_month >= 1 && input.day_of_month <= 31)) errors.push('Choose a day of the month from 1 to 31.');
  const m = /^(\d{1,2}):(\d{2})$/.exec(input.due_time);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) errors.push('Enter the due time as HH:MM, for example 09:00.');
  else input.due_time = `${m[1].padStart(2, '0')}:${m[2]}`;
  return { input, errors };
}

module.exports = {
  EVERY, EVERY_LABEL, WEEKDAYS, MISSED_AFTER_MS, LEAD_DAYS, isoWeekday, daysInMonth, isDueDate, occurrence,
  openOccurrences, nextOccurrence, isPastMissedTime, missedAt, describe, readScheduleInput, ordinal, fmtDateShort,
};
