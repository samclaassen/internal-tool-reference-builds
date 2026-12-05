'use strict';
// Calendar-date helpers. Dates are ISO strings 'YYYY-MM-DD'; arithmetic is done in UTC so
// time zones and daylight saving never shift a calendar date.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function toUtc(s) { return new Date(s + 'T00:00:00Z'); }
function fromUtc(d) { return d.toISOString().slice(0, 10); }

function addDays(s, n) {
  const d = toUtc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}

function daysBetween(a, b) { // b - a in days
  return Math.round((toUtc(b) - toUtc(a)) / 86400000);
}

function daysInMonth(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }

// Add calendar months; if the day does not exist in the target month, use its last day
// (Jan 31 + 1 month = Feb 28/29).
function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const total = (y * 12 + (m - 1)) + n;
  const ty = Math.floor(total / 12);
  const tm = total % 12;
  const td = Math.min(d, daysInMonth(ty, tm));
  return `${String(ty).padStart(4, '0')}-${String(tm + 1).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
}

function fmt(s) { // "Nov 2, 2026"
  if (!s) return '';
  const d = toUtc(s);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
function fmtShort(s) { // "Nov 2"
  const d = toUtc(s);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
function weekday(s) { return WEEKDAYS[toUtc(s).getUTCDay()]; }
function isWeekend(s) { const g = toUtc(s).getUTCDay(); return g === 0 || g === 6; }

// The calendar date of an instant in a time zone.
function dateInZone(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function hourInZone(ms, timeZone) {
  const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hour12: false }).format(new Date(ms));
  return Number(h) % 24;
}

module.exports = { isIsoDate, addDays, addMonths, daysBetween, fmt, fmtShort, weekday, isWeekend, dateInZone, hourInZone };
