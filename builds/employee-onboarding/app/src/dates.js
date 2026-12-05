// Calendar-date helpers. A "date" is a 'YYYY-MM-DD' string in the team time zone.
// Calendar arithmetic is done in UTC so it never shifts with daylight saving time.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function parseDate(value) {
  const s = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return s;
}

export function parseTime(value) {
  const s = String(value ?? '').trim();
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  if (Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return s;
}

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekday(date) {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

/** R2: start_date + offset_days; Saturday or Sunday moves to the Friday before. */
export function dueDate(startDate, offsetDays) {
  const raw = addDays(startDate, offsetDays);
  const w = weekday(raw);
  if (w === 6) return addDays(raw, -1);
  if (w === 0) return addDays(raw, -2);
  return raw;
}

/** The first Monday strictly after the given date. */
export function firstMondayAfter(date) {
  const w = weekday(date);
  const delta = ((1 - w + 7) % 7) || 7;
  return addDays(date, delta);
}

/** The Monday of the (Monday-to-Sunday) week containing the date. */
export function mondayOfWeek(date) {
  return addDays(date, -((weekday(date) + 6) % 7));
}

/** "Mon Oct 26", with ", 2027" appended when the year differs from refYear. */
export function formatDate(date, refYear) {
  if (!date) return '';
  const d = new Date(date + 'T00:00:00Z');
  let s = `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (refYear === undefined || Number(date.slice(0, 4)) !== Number(refYear)) s += `, ${date.slice(0, 4)}`;
  return s;
}

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of an instant (ms since epoch) in a time zone. */
export function zonedParts(ms, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(ms))) p[type] = value;
  const hour = p.hour === '24' ? '00' : p.hour;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${hour}:${p.minute}`,
    hour: Number(hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(Number(p.date.slice(0, 4)), Number(p.date.slice(5, 7)) - 1, Number(p.date.slice(8, 10)), p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant (ms) at which the wall clock in tz shows date + time ('HH:MM' or 'HH:MM:SS'). */
export function zonedToUtc(date, time, tz) {
  const [h, m, s = 0] = time.split(':').map(Number);
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h, m, s);
  const off1 = offsetMs(guess, tz);
  let result = guess - off1;
  const off2 = offsetMs(result, tz);
  if (off2 !== off1) result = guess - off2;
  return result;
}

export function isoUtc(ms) {
  return new Date(ms).toISOString();
}
