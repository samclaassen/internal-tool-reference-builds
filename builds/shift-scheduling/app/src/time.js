// Time helpers. Timestamps are stored as UTC ISO strings; dates and clock
// times shown to people are in the location's time zone (section 11).

const fmtCache = new Map();

function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function zonedParts(date, tz) {
  const o = {};
  for (const p of formatter(tz).formatToParts(date)) o[p.type] = p.value;
  let hour = Number(o.hour);
  if (hour === 24) hour = 0;
  return { y: Number(o.year), m: Number(o.month), d: Number(o.day), hour, minute: Number(o.minute), second: Number(o.second) };
}

// Offset (ms) of the time zone from UTC at a given instant.
function offsetMs(date, tz) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Local wall-clock date ("YYYY-MM-DD") and time ("HH:MM", may be "24:00") to a UTC Date.
export function localToUtc(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off1 = offsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = offsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

export function toLocal(date, tz) {
  const p = zonedParts(date instanceof Date ? date : new Date(date), tz);
  const date2 = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  return { date: date2, time: `${pad(p.hour)}:${pad(p.minute)}`, weekday: weekdayOf(date2) };
}

export function pad(n) {
  return String(n).padStart(2, '0');
}

export function isDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function diffDays(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

// 1 is Monday, 7 is Sunday.
export function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}

export function mondayOf(dateStr) {
  return addDays(dateStr, 1 - weekdayOf(dateStr));
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// "Oct 19"
export function fmtDate(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

// "Mon Oct 19"
export function fmtDayDate(dateStr) {
  return `${WEEKDAYS[weekdayOf(dateStr) - 1]} ${fmtDate(dateStr)}`;
}

// "Nov 2", "Oct 24 to 25", "Oct 30 to Nov 2"
export function fmtDateRange(start, end) {
  if (!end || start === end) return fmtDate(start);
  const [, m1] = start.split('-').map(Number);
  const [, m2, d2] = end.split('-').map(Number);
  if (m1 === m2 && start.slice(0, 4) === end.slice(0, 4)) return `${fmtDate(start)} to ${d2}`;
  return `${fmtDate(start)} to ${fmtDate(end)}`;
}

// "Thu Nov 5, 09:00"
export function fmtInstant(iso, tz) {
  if (!iso) return '';
  const l = toLocal(new Date(iso), tz);
  return `${fmtDayDate(l.date)}, ${l.time}`;
}

// Minutes since midnight for "HH:MM" (allows "24:00").
export function timeToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export function isTimeStr(t, { allow24 = false } = {}) {
  if (typeof t !== 'string' || !/^\d{2}:\d{2}$/.test(t)) return false;
  const [h, m] = t.split(':').map(Number);
  if (allow24 && h === 24 && m === 0) return true;
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

// Times on 15-minute steps, for select lists.
export function quarterHourTimes({ include24 = false } = {}) {
  const out = [];
  for (let m = 0; m < 24 * 60; m += 15) out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  if (include24) out.push('24:00');
  return out;
}

// "Mon to Fri", "Sat and Sun", "Every day", "Mon, Wed and Fri"
export function fmtWeekdays(days) {
  const list = [...new Set(days.map(Number))].sort((a, b) => a - b);
  if (list.length === 7) return 'Every day';
  if (list.length === 0) return '';
  const runs = [];
  for (const d of list) {
    const last = runs[runs.length - 1];
    if (last && d === last[1] + 1) last[1] = d;
    else runs.push([d, d]);
  }
  const parts = [];
  for (const [a, b] of runs) {
    if (b - a >= 2) parts.push(`${WEEKDAYS[a - 1]} to ${WEEKDAYS[b - 1]}`);
    else for (let d = a; d <= b; d++) parts.push(WEEKDAYS[d - 1]);
  }
  return joinAnd(parts);
}

export function joinAnd(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
