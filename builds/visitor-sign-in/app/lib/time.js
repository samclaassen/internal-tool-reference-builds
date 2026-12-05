// All "now" reads go through now() (section 11). The development clock offset lives in the db.
let offsetProvider = () => 0;
export function setOffsetProvider(fn) { offsetProvider = fn; }
export function now() { return new Date(Date.now() + offsetProvider()); }

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return fmtCache.get(tz);
}

// Local calendar parts of an instant in the office time zone.
export function localParts(date, tz) {
  const p = {};
  for (const part of fmt(tz).formatToParts(new Date(date))) p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour % 24, M: +p.minute, S: +p.second, weekday: p.weekday };
}

function tzOffsetMs(utcMs, tz) {
  const p = localParts(utcMs, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// Instant for a wall-clock time in the office time zone.
export function zonedToUtc(y, m, d, H, M, tz) {
  const guess = Date.UTC(y, m - 1, d, H, M);
  let ts = guess - tzOffsetMs(guess, tz);
  const off2 = tzOffsetMs(ts, tz);
  ts = guess - off2;
  return new Date(ts);
}

export function localDate(date, tz) { // YYYY-MM-DD
  const p = localParts(date, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
export function localTime(date, tz) { // HH:MM
  if (!date) return '';
  const p = localParts(date, tz);
  return `${String(p.H).padStart(2, '0')}:${String(p.M).padStart(2, '0')}`;
}
export function addDaysToDate(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}
export function atLocal(ymd, hhmm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [H, M] = hhmm.split(':').map(Number);
  return zonedToUtc(y, m, d, H, M, tz);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// "Fri Oct 16" for a YYYY-MM-DD
export function dayLabel(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[wd]} ${MONTHS[m - 1]} ${d}`;
}
export function monthDay(ymd) {
  const [, m, d] = ymd.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}
