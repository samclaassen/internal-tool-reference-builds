// Phase 4 domain logic: the personal calendar feed (R7) and the week CSV
// export (section 12). The print view lives in routes/export.js because it is
// only HTML.

import { getSettings, logEvent, newToken } from './db.js';
import { now } from './clock.js';
import { fmtDayDate } from './time.js';
import { shiftCostCents, shiftLocal, shiftMinutes, weekShifts } from './schedule.js';

// ---------------------------------------------------------------- R7 calendar feed

export const FEED_PAST_DAYS = 14;
export const FEED_FUTURE_DAYS = 60;
const DAY_MS = 86400000;

// Tokens are base64url (newToken); anything else can't be one.
export function isTokenShape(s) {
  return typeof s === 'string' && /^[A-Za-z0-9_-]{16,100}$/.test(s);
}

// The active person a feed token belongs to, or null (unknown, regenerated or inactive).
export function personByCalendarToken(db, token) {
  if (!isTokenShape(token)) return null;
  const p = db.prepare('SELECT * FROM person WHERE calendar_token = ?').get(token);
  return p && p.active ? p : null;
}

// The person's published shifts that overlap [now - 14 days, now + 60 days].
export function feedShifts(db, personId, at = now()) {
  const from = new Date(at.getTime() - FEED_PAST_DAYS * DAY_MS).toISOString();
  const to = new Date(at.getTime() + FEED_FUTURE_DAYS * DAY_MS).toISOString();
  return db.prepare(`SELECT s.*, pos.name position_name FROM shift s
    JOIN week w ON w.id = s.week_id JOIN position pos ON pos.id = s.position_id
    WHERE s.person_id = ? AND w.status = 'published' AND s.ends_at > ? AND s.starts_at < ?
    ORDER BY s.starts_at, s.id`).all(personId, from, to);
}

// RFC 5545 text escaping.
function icsText(s) {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// "20261019T100000Z"
function icsUtc(iso) {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

// Fold lines longer than 75 octets (continuation lines start with a space),
// never splitting a UTF-8 character.
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let cur = '';
  let curBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (curBytes + n > limit) {
      parts.push(cur);
      cur = '';
      curBytes = 0;
      limit = 74; // the leading space counts
    }
    cur += ch;
    curBytes += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

// What each feed entry says, shared by the .ics and the on-screen preview.
export function feedEntry(s, tz) {
  const l = shiftLocal(s, tz);
  return {
    id: s.id,
    date: l.date,
    start: l.start,
    end: l.end,
    position: s.position_name,
    summary: `${s.position_name} shift, ${l.start} to ${l.end}`,
    when: `${fmtDayDate(l.date)}, ${l.start} to ${l.end}`,
  };
}

export function buildIcs(db, person, { at = now(), host = 'shift-scheduling' } = {}) {
  const settings = getSettings(db);
  const tz = settings.time_zone;
  const loc = settings.location_name;
  const stamp = icsUtc(at.toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${icsText(loc)}//Shift Scheduling//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(`${loc} shifts (${person.name})`)}`,
    `X-WR-TIMEZONE:${tz}`,
    `X-WR-CALDESC:${icsText(`${person.name}'s published shifts at ${loc}, from ${FEED_PAST_DAYS} days ago to ${FEED_FUTURE_DAYS} days ahead. Times are ${tz}.`)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const s of feedShifts(db, person.id, at)) {
    const e = feedEntry(s, tz);
    const desc = [`${e.position} at ${loc}`, `${e.when} (${tz})`];
    if (s.note) desc.push(`Note: ${s.note}`);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@${host}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsUtc(s.starts_at)}`,
      `DTEND:${icsUtc(s.ends_at)}`,
      `SUMMARY:${icsText(e.summary)}`,
      `DESCRIPTION:${icsText(desc.join('\n'))}`,
      `LOCATION:${icsText(loc)}`,
      `CATEGORIES:${icsText(e.position)}`,
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// Regenerating the token disables the old link (R7). The token itself is
// never written to the event log.
export function regenerateCalendarToken(db, person, actor) {
  const token = newToken();
  db.prepare('UPDATE person SET calendar_token = ? WHERE id = ?').run(token, person.id);
  const self = actor.id === person.id;
  logEvent(db, {
    actor_id: actor.id,
    type: 'person.calendar_link_regenerated',
    data: { person_id: person.id, summary: self ? 'made a new calendar feed link; the old link no longer works' : `made a new calendar feed link for ${person.name}; the old link no longer works` },
  });
  return token;
}

// ---------------------------------------------------------------- CSV export (section 12)

export const CSV_HEADER = ['Person', 'Position', 'Date', 'Start', 'End', 'Hours', 'Cost'];

// Quote when needed; neutralise spreadsheet formulas in text cells.
function csvCell(v, { text = false } = {}) {
  let s = String(v ?? '');
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// One row per shift: person (or "Open"), position, date, start, end, hours,
// cost. Rows are grouped by person (alphabetical, open shifts last), then by
// start time. Cost follows R6, in dollars with two decimals.
export function weekCsvRows(db, week) {
  const tz = getSettings(db).time_zone;
  const cache = new Map();
  const rows = weekShifts(db, week.id).map((s) => {
    const l = shiftLocal(s, tz);
    const minutes = shiftMinutes(s);
    const cost = shiftCostCents(db, s, cache);
    return {
      person: s.person_id ? s.person_name : 'Open',
      open: !s.person_id,
      position: s.position_name,
      date: l.date,
      start: l.start,
      end: l.end,
      starts_at: s.starts_at,
      minutes,
      cost,
      hours: (minutes / 60).toFixed(2),
      costText: (cost / 100).toFixed(2),
    };
  });
  rows.sort((a, b) => (a.open - b.open) || (a.open ? 0 : a.person.localeCompare(b.person)) || a.starts_at.localeCompare(b.starts_at) || a.position.localeCompare(b.position));
  return rows;
}

export function weekCsv(db, week) {
  const rows = weekCsvRows(db, week);
  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push([
      csvCell(r.person, { text: true }), csvCell(r.position, { text: true }), r.date, r.start, r.end, r.hours, r.costText,
    ].join(','));
  }
  // UTF-8 byte order mark so spreadsheet apps read names such as "Café" correctly.
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function csvFileName(settings, week) {
  const slug = String(settings.location_name || 'schedule').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_]+/g, '-') || 'schedule';
  return `${slug}-week-of-${week.week_start}${week.status === 'draft' ? '-draft' : ''}.csv`;
}

