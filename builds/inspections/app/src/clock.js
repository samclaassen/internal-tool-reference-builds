'use strict';
// Section 11: every "now" read goes through Clock.now(), which adds the
// development clock offset (always 0 in production). Also time-zone helpers.

const fmtCache = new Map();
function getFmt(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function zonedParts(date, tz) {
  const o = {};
  for (const p of getFmt(tz).formatToParts(date)) o[p.type] = p.value;
  return {
    year: +o.year, month: +o.month, day: +o.day, hour: (+o.hour) % 24,
    minute: +o.minute, second: +o.second, weekday: o.weekday,
  };
}

function tzOffsetMs(date, tz) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Local wall-clock time in tz -> UTC Date.
function zonedToUtc(y, mo, d, hh, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, hh, mi);
  const off1 = tzOffsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = tzOffsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

const pad = (n) => String(n).padStart(2, '0');

function localDateStr(date, tz) {
  const p = zonedParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
function localTimeStr(date, tz) {
  const p = zonedParts(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function localToUtc(dateStr, timeStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mi] = (timeStr || '00:00').split(':').map(Number);
  return zonedToUtc(y, m, d, hh, mi, tz);
}
function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
function fmtDateShort(dateStr) {
  if (!dateStr) return '';
  const [, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}
function fmtDateTime(iso, tz) {
  if (!iso) return '';
  const p = zonedParts(new Date(iso), tz);
  return `${p.weekday}, ${MONTHS[p.month - 1]} ${p.day}, ${p.year}, ${pad(p.hour)}:${pad(p.minute)}`;
}
function fmtShortDateTime(iso, tz) {
  if (!iso) return '';
  const p = zonedParts(new Date(iso), tz);
  return `${MONTHS[p.month - 1]} ${p.day}, ${pad(p.hour)}:${pad(p.minute)}`;
}

class Clock {
  constructor(db, { production = false } = {}) {
    this.db = db;
    this.production = production;
    this.offsetMs = 0;
    if (!production) {
      const row = db.get("SELECT value FROM app_meta WHERE key = 'clock_offset_ms'");
      this.offsetMs = row ? Number(row.value) || 0 : 0;
    }
  }
  now() {
    return new Date(Date.now() + (this.production ? 0 : this.offsetMs));
  }
  setOffset(ms) {
    if (this.production) return;
    this.offsetMs = Math.round(ms);
    this.db.run(
      "INSERT INTO app_meta (key, value) VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(this.offsetMs),
    );
  }
  advance(ms) { this.setOffset(this.offsetMs + ms); }
  setTo(date) { this.setOffset(date.getTime() - Date.now()); }
}

module.exports = {
  Clock, zonedParts, zonedToUtc, tzOffsetMs, localDateStr, localTimeStr, addDays, localToUtc,
  isValidTimeZone, fmtDate, fmtDateShort, fmtDateTime, fmtShortDateTime, MONTHS,
};
