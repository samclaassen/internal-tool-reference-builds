// Time zone and display helpers. Nothing in this file reads the current time:
// callers pass in a moment (milliseconds since the epoch) from the clock (src/clock.js).

const formatters = new Map();

function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of a moment in a time zone. */
export function zonedParts(ms, timeZone) {
  const out = {};
  for (const p of formatter(timeZone).formatToParts(ms)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

/** Offset of the zone from UTC at a moment, in milliseconds (New York in October: -4h). */
export function tzOffsetMs(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

function parseDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!m) throw new Error(`Bad date: ${dateStr}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseTime(timeStr) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(timeStr));
  if (!m) throw new Error(`Bad time: ${timeStr}`);
  return [Number(m[1]), Number(m[2])];
}

export function isDateString(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export function isTimeString(s) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(s));
  return !!m && Number(m[1]) < 24 && Number(m[2]) < 60;
}

/** The UTC moment of a wall-clock date and time ("2026-10-13", "10:00") in a zone. */
export function zonedToUtcMs(dateStr, timeStr, timeZone) {
  const [y, mo, d] = parseDate(dateStr);
  const [h, mi] = parseTime(timeStr);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off1 = tzOffsetMs(guess, timeZone);
  let t = guess - off1;
  const off2 = tzOffsetMs(t, timeZone);
  if (off2 !== off1) t = guess - off2;
  return t;
}

const pad = (n) => String(n).padStart(2, '0');

/** Calendar date (YYYY-MM-DD) of a moment in a zone. */
export function localDate(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 24-hour time (HH:MM) of a moment in a zone. */
export function localTime(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

export function addDays(dateStr, n) {
  const [y, m, d] = parseDate(dateStr);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** UTC ISO 8601 without milliseconds: 2026-10-13T14:00:00Z */
export function isoZ(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function parseIso(iso) {
  return Date.parse(iso);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Tue 13 Oct", with the year when it isn't the year of `todayStr` (R16). */
export function formatDate(dateStr, todayStr, { alwaysYear = false } = {}) {
  const [y, m, d] = parseDate(dateStr);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const base = `${wd} ${d} ${MONTHS[m - 1]}`;
  const showYear = alwaysYear || !todayStr || parseDate(todayStr)[0] !== y;
  return showYear ? `${base} ${y}` : base;
}
