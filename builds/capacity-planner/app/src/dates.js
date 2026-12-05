'use strict';
// Pure calendar and formatting helpers. Dates are 'YYYY-MM-DD' strings in the
// team time zone. Calendar arithmetic is done on whole calendar days (via
// Date.UTC on the y/m/d fields), never by adding 24 hours to an instant.

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** Strict parse of 'YYYY-MM-DD'. Returns {y, m, d} or null. Never rolls over. */
function parseDate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function isRealDate(value) {
  return parseDate(value) !== null;
}

function toDateString(y, m, d) {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

function fromUtcDay(ms) {
  const dt = new Date(ms);
  return toDateString(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Add n calendar days. */
function addDays(dateStr, n) {
  const p = parseDate(dateStr);
  if (!p) throw new Error(`Not a date: ${dateStr}`);
  return fromUtcDay(Date.UTC(p.y, p.m - 1, p.d + n));
}

/** 0 = Monday ... 6 = Sunday */
function weekdayIndex(dateStr) {
  const p = parseDate(dateStr);
  if (!p) throw new Error(`Not a date: ${dateStr}`);
  const js = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); // 0 = Sunday
  return (js + 6) % 7;
}

function weekdayKey(dateStr) {
  return DAY_KEYS[weekdayIndex(dateStr)];
}

function isMonday(dateStr) {
  return isRealDate(dateStr) && weekdayIndex(dateStr) === 0;
}

function mondayOf(dateStr) {
  return addDays(dateStr, -weekdayIndex(dateStr));
}

/** Calendar days from a to b (b - a), counting whole days. */
function daysBetween(a, b) {
  const pa = parseDate(a);
  const pb = parseDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

/** R13: "Mon 23 Nov", with the year added when it isn't the current year. */
function formatDate(dateStr, todayStr) {
  const p = parseDate(dateStr);
  const base = `${DAY_NAMES[weekdayIndex(dateStr)]} ${p.d} ${MONTH_NAMES[p.m - 1]}`;
  const currentYear = todayStr ? parseDate(todayStr).y : p.y;
  return p.y === currentYear ? base : `${base} ${p.y}`;
}

/** Always with the year: "Wed 18 Nov 2026" (used by the toolbar clock). */
function formatDateWithYear(dateStr) {
  const p = parseDate(dateStr);
  return `${DAY_NAMES[weekdayIndex(dateStr)]} ${p.d} ${MONTH_NAMES[p.m - 1]} ${p.y}`;
}

/** R13 week name: "16 Nov" / "4 Jan 2027". */
function formatWeek(mondayStr, todayStr) {
  const p = parseDate(mondayStr);
  const base = `${p.d} ${MONTH_NAMES[p.m - 1]}`;
  const currentYear = todayStr ? parseDate(todayStr).y : p.y;
  return p.y === currentYear ? base : `${base} ${p.y}`;
}

/** R13 range: "Mon 23 – Wed 25 Nov", "Mon 30 Nov – Tue 1 Dec", one day: "Fri 20 Nov". */
function formatDateRange(start, end, todayStr) {
  if (start === end) return formatDate(start, todayStr);
  const a = parseDate(start);
  const b = parseDate(end);
  const currentYear = todayStr ? parseDate(todayStr).y : b.y;
  const dayA = DAY_NAMES[weekdayIndex(start)];
  const dayB = DAY_NAMES[weekdayIndex(end)];
  const endText = `${dayB} ${b.d} ${MONTH_NAMES[b.m - 1]}${b.y === currentYear ? '' : ` ${b.y}`}`;
  if (a.y === b.y && a.m === b.m) return `${dayA} ${a.d} – ${endText}`;
  if (a.y === b.y) return `${dayA} ${a.d} ${MONTH_NAMES[a.m - 1]} – ${endText}`;
  const startText = `${dayA} ${a.d} ${MONTH_NAMES[a.m - 1]}${a.y === currentYear ? '' : ` ${a.y}`}`;
  return `${startText} – ${endText}`;
}

/** R13 hours: minutes -> "36", "37.5", "-4" (up to two decimals, no trailing zeros). */
function formatHours(minutes) {
  const hours = Math.round((minutes / 60) * 100) / 100;
  if (Object.is(hours, -0)) return '0';
  return String(hours);
}

/**
 * Parse an hours amount entered in steps of 0.25 into integer minutes.
 * Accepts numbers or numeric strings. Returns null if not a number, not a
 * multiple of 0.25, or outside [minHours, maxHours].
 */
function parseHoursToMinutes(value, minHours, maxHours) {
  let num;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value)) {
    num = Number(value);
  } else {
    return null;
  }
  if (!Number.isFinite(num)) return null;
  if (!Number.isInteger(num * 4)) return null;
  if (num < minHours || num > maxHours) return null;
  return Math.round(num * 60);
}

// ---- Time zone helpers (instant <-> local wall time in a named IANA zone) ----

const fmtCache = new Map();
function partsFormatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return fmtCache.get(tz);
}

/** Wall-clock parts of an instant in a zone: {date:'YYYY-MM-DD', time:'HH:MM', seconds}. */
function zonedParts(date, tz) {
  const parts = {};
  for (const p of partsFormatter(tz).formatToParts(date)) parts[p.type] = p.value;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour}:${parts.minute}`,
    seconds: Number(parts.second),
  };
}

function offsetMs(instantMs, tz) {
  const p = zonedParts(new Date(instantMs), tz);
  const d = parseDate(p.date);
  const [h, mi] = p.time.split(':').map(Number);
  const asUtc = Date.UTC(d.y, d.m - 1, d.d, h, mi, p.seconds);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** Local wall time (dateStr 'YYYY-MM-DD', timeStr 'HH:MM') in tz -> Date (UTC instant). */
function zonedToUtc(dateStr, timeStr, tz) {
  const d = parseDate(dateStr);
  const [h, mi] = timeStr.split(':').map(Number);
  const wall = Date.UTC(d.y, d.m - 1, d.d, h, mi, 0);
  let guess = wall - offsetMs(wall, tz);
  guess = wall - offsetMs(guess, tz);
  return new Date(guess);
}

function isRealTime(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  return !!m && Number(m[1]) < 24 && Number(m[2]) < 60;
}

module.exports = {
  DAY_KEYS,
  DAY_NAMES,
  MONTH_NAMES,
  parseDate,
  isRealDate,
  isRealTime,
  addDays,
  weekdayIndex,
  weekdayKey,
  isMonday,
  mondayOf,
  daysBetween,
  formatDate,
  formatDateWithYear,
  formatWeek,
  formatDateRange,
  formatHours,
  parseHoursToMinutes,
  zonedParts,
  zonedToUtc,
};
