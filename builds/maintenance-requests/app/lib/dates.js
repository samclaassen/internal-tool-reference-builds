// Date helpers. Calendar dates are 'YYYY-MM-DD' strings in the org's time zone.
export function todayIn(tz, ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function parts(ymd) { const [y, m, d] = ymd.split('-').map(Number); return { y, m, d }; }
function fmt(y, m, d) { return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
export function addDays(ymd, n) {
  const { y, m, d } = parts(ymd);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
// Calendar months; the 31st moves to the last day of shorter months.
export function addMonths(ymd, n) {
  const { y, m, d } = parts(ymd);
  const idx = (y * 12 + (m - 1)) + n;
  const ny = Math.floor(idx / 12), nm = (idx % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}
export function addInterval(ymd, n, unit) {
  if (unit === 'days') return addDays(ymd, n);
  if (unit === 'weeks') return addDays(ymd, 7 * n);
  if (unit === 'months') return addMonths(ymd, n);
  throw new Error('bad unit ' + unit);
}
export function diffDays(a, b) { // b - a in days
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDate(ymd) { const { m, d } = parts(ymd); return `${MON[m - 1]} ${d}`; }
export function dowDate(ymd) { const { y, m, d } = parts(ymd); return `${DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${MON[m - 1]} ${d}`; }
function tzOffsetMs(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}
// Local wall time in tz -> UTC ISO string.
export function localToUtc(ymd, hhmm, tz) {
  const { y, m, d } = parts(ymd); const [hh, mm] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz);
  return new Date(t).toISOString();
}
export function localDateOf(iso, tz) { return todayIn(tz, Date.parse(iso)); }
export function monthRange(ym) { const [y, m] = ym.split('-').map(Number); return [fmt(y, m, 1), fmt(y, m, daysInMonth(y, m))]; }
export function isYmd(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')); }
