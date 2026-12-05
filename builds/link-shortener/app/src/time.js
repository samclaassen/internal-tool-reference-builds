'use strict';
// Time-zone helpers built on Intl (no libraries). All stored timestamps are UTC
// ISO strings; these helpers convert to and from the team time zone.

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const fmtCache = new Map();
function partsFormatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return fmtCache.get(tz);
}

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Wall-clock parts of `date` in `tz`.
function tzParts(date, tz) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(date)) {
    if (p.type === 'weekday') out.weekday = p.value;
    else if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out; // { year, month, day, hour, minute, second, weekday }
}

function tzOffsetMs(date, tz) {
  const p = tzParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Wall-clock time in tz -> UTC Date (handles DST changes).
function zonedToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const off1 = tzOffsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = tzOffsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

// "YYYY-MM-DDTHH:MM" (datetime-local) in tz -> Date, or null if it doesn't parse.
function parseLocalDateTime(s, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(String(s || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const date = zonedToUtc(y, mo, d, h, mi, tz);
  const back = tzParts(date, tz);
  if (back.day !== d || back.month !== mo) return null; // e.g. Feb 31
  return date;
}

const pad = (n) => String(n).padStart(2, '0');

// Date -> "YYYY-MM-DDTHH:MM" in tz (for datetime-local inputs).
function toLocalInput(date, tz) {
  if (!date) return '';
  const p = tzParts(new Date(date), tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

function formatDateTime(date, tz) {
  if (!date) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(date));
}

function formatDate(date, tz) {
  if (!date) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(date));
}

// 09:00 team time on the calendar day that `realNow` falls on in tz.
function nineAmOnDayOf(realNow, tz) {
  const p = tzParts(realNow, tz);
  return zonedToUtc(p.year, p.month, p.day, 9, 0, tz);
}

module.exports = {
  DAY_MS, HOUR_MS, isValidTimeZone, tzParts, tzOffsetMs, zonedToUtc, parseLocalDateTime,
  toLocalInput, formatDateTime, formatDate, nineAmOnDayOf,
};
