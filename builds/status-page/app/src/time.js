// Time-zone helpers built on Intl (no dependencies). All instants are epoch milliseconds (UTC).

const cache = new Map();
function dtf(tz, opts) {
  const key = tz + '|' + JSON.stringify(opts);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts });
    cache.set(key, f);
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

export function zonedParts(ms, tz) {
  const parts = dtf(tz, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(ms));
  const o = {};
  for (const p of parts) o[p.type] = p.value;
  return {
    year: Number(o.year),
    month: Number(o.month),
    day: Number(o.day),
    hour: Number(o.hour) % 24,
    minute: Number(o.minute),
    second: Number(o.second),
    weekday: o.weekday,
  };
}

// Offset of the zone from UTC at the given instant, in ms (e.g. -5h for CDT).
export function tzOffset(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

// Wall-clock time in a zone -> UTC instant. Day/month overflow is allowed (day 32 rolls over).
export function zonedToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const off1 = tzOffset(guess, tz);
  let t = guess - off1;
  const off2 = tzOffset(t, tz);
  if (off2 !== off1) t = guess - off2;
  return t;
}

export function startOfDay(ms, tz) {
  const p = zonedParts(ms, tz);
  return zonedToUtc(p.year, p.month, p.day, 0, 0, tz);
}

// Local midnight n calendar days after the local day containing ms.
export function addDays(ms, n, tz) {
  const p = zonedParts(ms, tz);
  return zonedToUtc(p.year, p.month, p.day + n, 0, 0, tz);
}

const pad = (n) => String(n).padStart(2, '0');

export function dateKey(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function monthKey(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${p.year}-${pad(p.month)}`;
}

export function inputDate(ms, tz) {
  return dateKey(ms, tz);
}

export function inputTime(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

// "09:00 CDT"
export function formatTime(ms, tz) {
  return dtf(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(ms));
}

// "Fri, Sep 18, 2026"
export function formatDate(ms, tz) {
  return dtf(tz, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ms));
}

// "Sun Oct 18" (the email subject style in section 10)
export function formatShortDate(ms, tz) {
  const parts = dtf(tz, { weekday: 'short', month: 'short', day: 'numeric' }).formatToParts(new Date(ms));
  const o = {};
  for (const p of parts) o[p.type] = p.value;
  return `${o.weekday} ${o.month} ${o.day}`;
}

// "Fri, Sep 18, 2026, 09:00 CDT"
export function formatDateTime(ms, tz) {
  return `${formatDate(ms, tz)}, ${formatTime(ms, tz)}`;
}

// "September 2026"
export function formatMonth(ms, tz) {
  return dtf(tz, { month: 'long', year: 'numeric' }).format(new Date(ms));
}

// "Sun, Oct 18, 02:00 to 03:00 CDT" (or with both dates when the window spans days)
export function formatWindow(startMs, endMs, tz) {
  const sameDay = dateKey(startMs, tz) === dateKey(endMs, tz);
  const startTime = dtf(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(startMs));
  if (sameDay) return `${formatShortDate(startMs, tz)}, ${startTime} to ${formatTime(endMs, tz)}`;
  return `${formatShortDate(startMs, tz)}, ${formatTime(startMs, tz)} to ${formatShortDate(endMs, tz)}, ${formatTime(endMs, tz)}`;
}

export function formatDuration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hs = `${h} hour${h === 1 ? '' : 's'}`;
  return m ? `${hs} ${m} minute${m === 1 ? '' : 's'}` : hs;
}

export const toIso = (ms) => new Date(ms).toISOString();
export const fromIso = (s) => (s ? Date.parse(s) : null);
