'use strict';
// Date and time helpers. Calendar dates are 'YYYY-MM-DD' strings in the
// company time zone; timestamps are UTC ISO strings.

const DAY_MS = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function partsInTz(date, tz) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const out = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  return {
    year: Number(out.year), month: Number(out.month), day: Number(out.day),
    hour: Number(out.hour) % 24, minute: Number(out.minute), second: Number(out.second),
  };
}

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

/** Calendar date ('YYYY-MM-DD') of a moment in a time zone. */
function dateInTz(date, tz) {
  const p = partsInTz(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Wall-clock time ('HH:MM') of a moment in a time zone. */
function timeInTz(date, tz) {
  const p = partsInTz(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function dateToUtcMs(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDays(s, n) {
  const dt = new Date(dateToUtcMs(s) + n * DAY_MS);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Whole days from a to b (b - a). */
function daysBetween(a, b) {
  return Math.round((dateToUtcMs(b) - dateToUtcMs(a)) / DAY_MS);
}

function weekdayOf(s) {
  return WEEKDAYS[new Date(dateToUtcMs(s)).getUTCDay()];
}

/** Offset (ms) of a time zone from UTC at a given instant. */
function tzOffsetMs(ts, tz) {
  const p = partsInTz(new Date(ts), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/** Convert a wall-clock date and time in a time zone to a UTC Date. */
function zonedToUtc(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = (timeStr || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ts = guess - tzOffsetMs(guess, tz);
  const second = guess - tzOffsetMs(ts, tz);
  if (second !== ts) ts = second;
  return new Date(ts);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Oct 15, 2026' for a calendar date string. */
function formatDateStr(s, withYear = true) {
  const [y, m, d] = s.split('-').map(Number);
  return withYear ? `${MONTHS[m - 1]} ${d}, ${y}` : `${MONTHS[m - 1]} ${d}`;
}

/** 'Thu, Oct 15, 2026, 10:00' for an instant, in a time zone. */
function formatDateTime(date, tz) {
  const ds = dateInTz(date, tz);
  return `${weekdayOf(ds).slice(0, 3)}, ${formatDateStr(ds)}, ${timeInTz(date, tz)}`;
}

module.exports = {
  DAY_MS, WEEKDAYS, isValidTimeZone, dateInTz, timeInTz, isValidDateStr, addDays,
  daysBetween, weekdayOf, zonedToUtc, formatDateStr, formatDateTime, tzOffsetMs,
};
