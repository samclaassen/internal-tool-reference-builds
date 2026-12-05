'use strict';
// Calendar and time-zone helpers. Dates are 'YYYY-MM-DD' strings in the team
// time zone; instants are UTC milliseconds / ISO strings.

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const formatterCache = new Map();
function formatter(tz) {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    formatterCache.set(tz, f);
  }
  return f;
}

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function partsInZone(ms, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(ms))) p[type] = value;
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second),
  };
}

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

/** Offset of the zone from UTC at instant ms, in milliseconds. */
function zoneOffsetMs(ms, tz) {
  const p = partsInZone(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Convert a wall-clock date + 'HH:MM' in tz to a UTC instant (ms). */
function zonedToUtcMs(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [H, M] = timeStr.split(':').map(Number);
  const local = Date.UTC(y, m - 1, d, H, M);
  let guess = local - zoneOffsetMs(local, tz);
  guess = local - zoneOffsetMs(guess, tz);
  return guess;
}

function dateInZone(ms, tz) {
  const p = partsInZone(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

function timeInZone(ms, tz) {
  const p = partsInZone(ms, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

function isDateString(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Monday ... 6 = Sunday */
function weekdayIndex(dateStr) {
  return (new Date(dateStr + 'T00:00:00Z').getUTCDay() + 6) % 7;
}

function mondayOf(dateStr) {
  return addDays(dateStr, -weekdayIndex(dateStr));
}

function fmtDateShort(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

function fmtDateLong(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** e.g. "Tue Oct 13, 2026 09:00" in the team zone. */
function fmtInstant(ms, tz) {
  const date = dateInZone(ms, tz);
  return `${WEEKDAYS[weekdayIndex(date)].slice(0, 3)} ${fmtDateLong(date)} ${timeInZone(ms, tz)}`;
}

module.exports = {
  WEEKDAYS, MONTHS, isValidTimeZone, partsInZone, zoneOffsetMs, zonedToUtcMs, dateInZone,
  timeInZone, isDateString, addDays, weekdayIndex, mondayOf, fmtDateShort, fmtDateLong, fmtInstant, pad,
};
