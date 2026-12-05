'use strict';
// Time-zone helpers built only on Intl.DateTimeFormat (no libraries).
// Instants are handled as epoch milliseconds and stored as UTC ISO strings
// ("2026-10-14T13:50:00Z"). Calendar dates are plain "YYYY-MM-DD" strings.

const DAY_MS = 24 * 60 * 60 * 1000;

// ICU (which Node uses) still reports some zones under their legacy names.
// The list we offer contains both the ICU names and the current IANA names.
const MODERN_NAMES = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Europe/Kiev': 'Europe/Kyiv',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'America/Godthab': 'America/Nuuk',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Louisville': 'America/Kentucky/Louisville',
  'Pacific/Truk': 'Pacific/Chuuk',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Africa/Asmera': 'Africa/Asmara',
};

let zoneList = null;
function timeZones() {
  if (zoneList) return zoneList;
  const set = new Set(['UTC']);
  for (const z of Intl.supportedValuesOf('timeZone')) {
    set.add(z);
    const modern = MODERN_NAMES[z];
    if (modern) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: modern }); set.add(modern); } catch { /* not supported */ }
    }
  }
  zoneList = [...set].sort();
  return zoneList;
}
let zoneSet = null;
function isValidTimeZone(z) {
  if (typeof z !== 'string' || !z) return false;
  if (!zoneSet) zoneSet = new Set(timeZones());
  return zoneSet.has(z);
}

const fmtCache = new Map();
function formatter(zone) {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(zone, f);
  }
  return f;
}

// Wall-clock parts of an instant in a zone.
function zonedParts(ms, zone) {
  const out = {};
  for (const p of formatter(zone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return { year: out.year, month: out.month, day: out.day, hour: out.hour, minute: out.minute, second: out.second };
}

// Offset of the zone (local minus UTC) at an instant, in ms.
function offsetMs(ms, zone) {
  const t = Math.floor(ms / 1000) * 1000;
  const p = zonedParts(t, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
}

function parseDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) throw new Error(`Bad date: ${dateStr}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function parseTime(timeStr) {
  const m = /^(\d{2}):(\d{2})$/.exec(timeStr || '');
  if (!m) throw new Error(`Bad time: ${timeStr}`);
  return [Number(m[1]), Number(m[2])];
}

// Local date + time in a zone -> UTC epoch ms, using the time-zone database
// for that date. A local time that does not exist (clocks jump forward) moves
// forward by the length of the gap; one that happens twice uses the first.
function localToUtcMs(dateStr, timeStr, zone) {
  const [y, mo, d] = parseDate(dateStr);
  const [h, mi] = parseTime(timeStr);
  const wall = Date.UTC(y, mo - 1, d, h, mi, 0);
  const before = offsetMs(wall - DAY_MS, zone);
  const after = offsetMs(wall + DAY_MS, zone);
  const candidates = [];
  for (const o of new Set([before, after])) {
    const t = wall - o;
    if (offsetMs(t, zone) === o) candidates.push(t);
  }
  if (candidates.length) return Math.min(...candidates);
  // Gap: interpret with the offset in force before the jump, which lands the
  // same distance past the jump as the requested time was past its start.
  return wall - before;
}

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

function dateInZone(ms, zone) {
  const p = zonedParts(ms, zone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}
function timeInZone(ms, zone) {
  const p = zonedParts(ms, zone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

// Calendar arithmetic on plain dates (not on instants).
function addDays(dateStr, n) {
  const [y, m, d] = parseDate(dateStr);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
// ISO weekday, 1 = Monday ... 7 = Sunday.
function isoWeekday(dateStr) {
  const [y, m, d] = parseDate(dateStr);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

function toIso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
function fromIso(s) { return Date.parse(s); }

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const [y, m, d] = parseDate(s);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function isValidTime(s) {
  const m = /^(\d{2}):(\d{2})$/.exec(s || '');
  return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

module.exports = {
  DAY_MS, timeZones, isValidTimeZone, zonedParts, offsetMs, localToUtcMs,
  dateInZone, timeInZone, addDays, isoWeekday, toIso, fromIso, isValidDate, isValidTime, pad,
};
