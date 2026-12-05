// Business rules needed in Phase 1: R5 (time off vs shifts) and R8
// (deactivating people with future shifts), plus input parsing.

import { addDays, fmtDate, fmtDayDate, joinAnd, localToUtc, toLocal } from './time.js';

export function firstName(person) {
  return String(person.name).trim().split(/\s+/)[0];
}

function plural(n, one, many) {
  return n === 1 ? one : many;
}

// Shifts (draft or published) assigned to the person that touch any date in
// [startDate, endDate] in the team's time zone.
export function shiftsTouchingDates(db, personId, startDate, endDate, tz) {
  const from = localToUtc(startDate, '00:00', tz).toISOString();
  const to = localToUtc(addDays(endDate, 1), '00:00', tz).toISOString();
  return db.prepare(`SELECT * FROM shift WHERE person_id = ? AND starts_at < ? AND ends_at > ? ORDER BY starts_at`)
    .all(personId, to, from);
}

// R5: "Ben has 1 shift on Oct 19. Reassign it first."
export function timeOffClashMessage(person, shifts, tz) {
  if (!shifts.length) return null;
  const dates = [...new Set(shifts.map((s) => toLocal(new Date(s.starts_at), tz).date))].map(fmtDate);
  const n = shifts.length;
  return `${firstName(person)} has ${n} ${plural(n, 'shift', 'shifts')} on ${joinAnd(dates)}. Reassign ${plural(n, 'it', 'them')} first.`;
}

// Shifts (draft or published) assigned to the person that have not finished yet.
export function futureShifts(db, personId, nowIso, positionId = null) {
  if (positionId) {
    return db.prepare('SELECT * FROM shift WHERE person_id = ? AND ends_at > ? AND position_id = ? ORDER BY starts_at')
      .all(personId, nowIso, positionId);
  }
  return db.prepare('SELECT * FROM shift WHERE person_id = ? AND ends_at > ? ORDER BY starts_at').all(personId, nowIso);
}

function shiftDays(shifts, tz) {
  return joinAnd([...new Set(shifts.map((s) => fmtDayDate(toLocal(new Date(s.starts_at), tz).date)))]);
}

// R8: deactivating a person with future shifts is refused.
export function deactivationMessage(person, shifts, tz) {
  if (!shifts.length) return null;
  const n = shifts.length;
  return `${firstName(person)} has ${n} future ${plural(n, 'shift', 'shifts')} (${shiftDays(shifts, tz)}). Reassign or open ${plural(n, 'it', 'them')} before deactivating ${firstName(person)}.`;
}

export function positionRemovalMessage(person, positionName, shifts, tz) {
  if (!shifts.length) return null;
  const n = shifts.length;
  return `${firstName(person)} has ${n} future ${positionName} ${plural(n, 'shift', 'shifts')} (${shiftDays(shifts, tz)}). Reassign or open ${plural(n, 'it', 'them')} before removing ${positionName}.`;
}

// "$17.50", "17.5", "17" -> cents. Returns null when invalid.
export function parseMoneyToCents(input) {
  const s = String(input ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

export function fmtMoney(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${neg ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

// Hours ("35", "37.5") -> minutes, on 15-minute steps. Returns null when invalid.
export function parseHoursToMinutes(input) {
  const s = String(input ?? '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const minutes = Math.round(Number(s) * 60);
  if (minutes % 15 !== 0 || minutes > 168 * 60) return null;
  return minutes;
}

export function fmtHours(minutes) {
  const h = minutes / 60;
  return Number.isInteger(h) ? String(h) : String(Math.round(h * 100) / 100);
}

export function normalizeEmail(s) {
  return String(s ?? '').trim().toLowerCase();
}

export function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

// Template/shift shape (R1): 15-minute steps, 2 to 12 hours, may cross midnight.
export function templateDurationMinutes(start, end) {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let d = eh * 60 + em - (sh * 60 + sm);
  if (d <= 0) d += 24 * 60;
  return d;
}
