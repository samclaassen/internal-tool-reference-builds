'use strict';
// Calendar helpers. Dates without time ("YYYY-MM-DD") are calendar days in the company time zone.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Calendar date of an instant in a time zone, as YYYY-MM-DD.
function localDate(date, tz) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

function isYmd(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'))
    && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

function maxYmd(a, b) {
  return a > b ? a : b;
}

function weekday(ymd) {
  return WEEKDAYS[new Date(ymd + 'T00:00:00Z').getUTCDay()];
}

// "Oct 26", or "Oct 26, 2025" when the year differs from the reference year.
function fmtDate(ymd, refYmd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const base = `${MONTHS[m - 1]} ${d}`;
  return refYmd && refYmd.slice(0, 4) === ymd.slice(0, 4) ? base : `${base}, ${y}`;
}

// Timestamp (ISO, UTC) shown as a local date and time.
function fmtTimestamp(iso, tz) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}

// An instant on a local calendar date (noon UTC stays on the same date for all American zones).
function noonUtc(ymd) {
  return new Date(ymd + 'T12:00:00.000Z').toISOString();
}

module.exports = {
  isValidTimeZone, localDate, isYmd, addDays, daysBetween, maxYmd, weekday, fmtDate, fmtTimestamp, noonUtc,
};
