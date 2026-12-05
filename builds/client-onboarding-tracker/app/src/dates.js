// Calendar-date and time-zone helpers.
// R15: date arithmetic is done on calendar dates (YYYY-MM-DD), never by adding
// 24-hour periods to timestamps. "Today" is the date in the team time zone.

const DAY_MS = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

export function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

export function isValidDate(s) {
  return parseDate(s) !== null;
}

function toUtcMs(s) {
  const p = parseDate(s);
  if (!p) throw new Error(`Invalid date: ${s}`);
  return Date.UTC(p.y, p.m - 1, p.d);
}

function fromUtcMs(ms) {
  const dt = new Date(ms);
  return `${pad(dt.getUTCFullYear(), 4)}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Add n calendar days to a YYYY-MM-DD date. */
export function addDays(s, n) {
  const p = parseDate(s);
  if (!p) throw new Error(`Invalid date: ${s}`);
  return fromUtcMs(Date.UTC(p.y, p.m - 1, p.d + Number(n)));
}

/** a - b in whole calendar days. */
export function diffDays(a, b) {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / DAY_MS);
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || tz.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function timeZoneList() {
  const list = new Set(['UTC']);
  for (const z of Intl.supportedValuesOf('timeZone')) list.add(z);
  return [...list].sort((a, b) => (a === 'UTC' ? -1 : b === 'UTC' ? 1 : a.localeCompare(b)));
}

const fmtCache = new Map();
function partsFormatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(instant, tz) {
  const ms = instant instanceof Date ? instant.getTime() : Number(instant);
  const out = {};
  for (const part of partsFormatter(tz).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  if (out.hour === 24) out.hour = 0;
  return {
    y: out.year,
    m: out.month,
    d: out.day,
    hh: out.hour,
    mm: out.minute,
    ss: out.second,
    date: `${pad(out.year, 4)}-${pad(out.month)}-${pad(out.day)}`,
  };
}

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function dateInZone(instant, tz) {
  return zonedParts(instant, tz).date;
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  return asUtc - (Math.floor(ms / 1000) * 1000);
}

/** The UTC instant of a wall-clock time on a date in a time zone. */
export function zonedTimeToUtc(dateStr, hh, mm, tz, ss = 0) {
  const p = parseDate(dateStr);
  if (!p) throw new Error(`Invalid date: ${dateStr}`);
  const guess = Date.UTC(p.y, p.m - 1, p.d, hh, mm, ss);
  let t = guess - offsetMs(guess, tz);
  const off2 = offsetMs(t, tz);
  if (guess - off2 !== t) t = guess - off2;
  return new Date(t);
}

/** "Oct 14", or "Jan 2, 2027" when the year differs from the reference date's year. */
export function formatShortDate(dateStr, refDateStr) {
  const p = parseDate(dateStr);
  if (!p) return String(dateStr ?? '');
  const base = `${MONTHS[p.m - 1]} ${p.d}`;
  const ref = refDateStr ? parseDate(refDateStr) : null;
  if (ref && ref.y !== p.y) return `${base}, ${p.y}`;
  return base;
}

/** "Thu, Oct 30, 2026" */
export function formatLongDate(dateStr) {
  const p = parseDate(dateStr);
  if (!p) return String(dateStr ?? '');
  const wd = WEEKDAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
  return `${wd}, ${MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
}

/** "Oct 14, 2026, 16:00" in the team time zone. */
export function formatDateTime(isoOrDate, tz) {
  if (!isoOrDate) return '';
  const p = zonedParts(new Date(isoOrDate), tz);
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y}, ${pad(p.hh)}:${pad(p.mm)}`;
}

export function formatTime(isoOrDate, tz) {
  const p = zonedParts(new Date(isoOrDate), tz);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}
