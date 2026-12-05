// Calendar-date helpers. Business dates are 'YYYY-MM-DD' strings in the company
// time zone; timestamps are UTC ISO strings. Calendar math is done in UTC so it
// never drifts with daylight saving time.

const MS_DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isValidYMD(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidHM(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

function toMs(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromMs(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(s, n) {
  return fromMs(toMs(s) + n * MS_DAY);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a, b) {
  return Math.round((toMs(b) - toMs(a)) / MS_DAY);
}

export function weekday(s) {
  return new Date(toMs(s)).getUTCDay();
}

export function isBusinessDay(s) {
  const w = weekday(s);
  return w !== 0 && w !== 6;
}

export function nextBusinessDay(s) {
  let d = s;
  while (!isBusinessDay(d)) d = addDays(d, 1);
  return d;
}

/** The date a schedule step falls due: due_date + offset, moved off weekends. */
export function stepDate(dueDate, offsetDays) {
  return nextBusinessDay(addDays(dueDate, offsetDays));
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function zonedParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: Number(p.year), m: Number(p.month), d: Number(p.day),
    H: Number(p.hour), M: Number(p.minute), S: Number(p.second),
    ymd: `${p.year}-${p.month}-${p.day}`,
    hm: `${p.hour}:${p.minute}`,
  };
}

export function ymdInTz(date, tz) {
  return zonedParts(date, tz).ymd;
}

/** Convert a wall-clock date and time in a time zone to the UTC instant. */
export function zonedTimeToUtc(ymd, hm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [H, M] = hm.split(':').map(Number);
  const target = Date.UTC(y, m - 1, d, H, M, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S);
    guess += target - asUtc;
  }
  return new Date(guess);
}

/** "Oct 15, 2026" */
export function fmtDate(s) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** "Thu, Oct 15, 2026" */
export function fmtDateLong(s) {
  if (!s) return '';
  return `${WEEKDAYS[weekday(s)]}, ${fmtDate(s)}`;
}

/** "Oct 15" */
export function fmtDateShort(s) {
  if (!s) return '';
  const [, m, d] = s.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

/** A UTC timestamp shown in the company time zone: "Oct 15, 2026 10:00". */
export function fmtTimestamp(iso, tz) {
  if (!iso) return '';
  const p = zonedParts(new Date(iso), tz);
  return `${fmtDate(p.ymd)} ${p.hm}`;
}
