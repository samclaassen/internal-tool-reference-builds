'use strict';
// Time helpers. All calendar dates ("YYYY-MM-DD") are dates in the company
// time zone. All timestamps are stored as UTC ISO strings.

const COMPANY_TZ = 'America/Chicago';

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: COMPANY_TZ,
  hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function zonedParts(date) {
  const out = {};
  for (const p of partsFormatter.formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

// Offset (ms) of the company time zone from UTC at the given instant.
function tzOffsetMs(date) {
  const p = zonedParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const ms = date.getTime() - (date.getTime() % 1000 + 1000) % 1000;
  return asUtc - ms;
}

// Convert a wall-clock time in the company time zone to a UTC Date.
function zonedToUtc(year, month, day, hour = 0, minute = 0, second = 0, ms = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  let off = tzOffsetMs(new Date(guess));
  let result = guess - off;
  const off2 = tzOffsetMs(new Date(result));
  if (off2 !== off) result = guess - off2;
  return new Date(result);
}

function parseDateStr(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}

function isDateStr(s) { return parseDateStr(s) !== null; }

// Company-time-zone calendar date of an instant.
function localDate(date) {
  const p = zonedParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function addDays(dateStr, n) {
  const p = parseDateStr(dateStr);
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d + n));
  return dt.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  const pa = parseDateStr(a), pb = parseDateStr(b);
  return Math.round((Date.UTC(pb.y, pb.mo - 1, pb.d) - Date.UTC(pa.y, pa.mo - 1, pa.d)) / 86400000);
}

// A due date ends at 23:59 (inclusive of that whole minute) in the company time zone.
function endOfDueDate(dateStr) {
  const p = parseDateStr(dateStr);
  return zonedToUtc(p.y, p.mo, p.d, 23, 59, 59, 999);
}

function isPast(dateStr, now) { return now.getTime() > endOfDueDate(dateStr).getTime(); }

// Parse "YYYY-MM-DD", "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS" as company-time-zone wall clock.
// A string with an explicit offset or Z is treated as an absolute instant.
function parseLocalDateTime(s) {
  s = String(s || '').trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s) && s.includes('T')) {
    const d = new Date(s);
    return isNaN(d) ? null : d;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return null;
  if (!parseDateStr(`${m[1]}-${m[2]}-${m[3]}`)) return null;
  const h = m[4] ? Number(m[4]) : 0, mi = m[5] ? Number(m[5]) : 0, se = m[6] ? Number(m[6]) : 0;
  if (h > 23 || mi > 59 || se > 59) return null;
  return zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), h, mi, se);
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Thu Oct 22"
function fmtDate(dateStr) {
  const p = parseDateStr(dateStr);
  if (!p) return '';
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d));
  return `${DOW[dt.getUTCDay()]} ${MON[p.mo - 1]} ${p.d}`;
}
// "Oct 22"
function fmtShort(dateStr) {
  const p = parseDateStr(dateStr);
  return p ? `${MON[p.mo - 1]} ${p.d}` : '';
}
// "Thu Oct 22, 2026"
function fmtDateLong(dateStr) {
  const p = parseDateStr(dateStr);
  return p ? `${fmtDate(dateStr)}, ${p.y}` : '';
}
// "Thu Oct 15, 2026, 10:00 CDT" for a UTC ISO timestamp
function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = zonedParts(d);
  const tz = new Intl.DateTimeFormat('en-US', { timeZone: COMPANY_TZ, timeZoneName: 'short' })
    .formatToParts(d).find((x) => x.type === 'timeZoneName').value;
  return `${fmtDateLong(localDate(d))}, ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${tz}`;
}

module.exports = {
  COMPANY_TZ, zonedParts, zonedToUtc, parseDateStr, isDateStr, localDate, addDays, daysBetween,
  endOfDueDate, isPast, parseLocalDateTime, fmtDate, fmtShort, fmtDateLong, fmtDateTime,
};
