// Booking rules (section 6, R2, R3). Pure functions: the server passes in what they need.
import { parts, daysBetween, addDays, fmtDay, toMin, dayName } from './time.mjs';

function daysText(days) {
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const sorted = [...days].sort((a, b) => a - b);
  const contiguous = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (sorted.length > 2 && contiguous) return `${names[sorted[0]]} to ${names[sorted[sorted.length - 1]]}`;
  return sorted.map((d) => names[d]).join(', ');
}
export function hoursMessage(s) {
  return `Rooms can be booked from ${s.office_open} to ${s.office_close}, ${daysText(s.office_days)}, in 15-minute steps.`;
}
export function lengthMessage(s) {
  const h = s.room_max_minutes / 60;
  return Number.isInteger(h) ? `Rooms can be booked for up to ${h} hour${h === 1 ? '' : 's'}.` : `Rooms can be booked for up to ${s.room_max_minutes} minutes.`;
}

/**
 * Check a room booking in the order of section 6; returns the first failure message, or null.
 * args: { s (settings), space, startMs, endMs, oneOff, nowMs, canBookRestricted, groupName, clash(startMs, endMs) -> null | {kind, ...} , skipPastCheck }
 */
export function checkRoom(a) {
  const { s, space, startMs, endMs } = a;
  const tz = s.time_zone;
  const st = parts(startMs, tz), en = parts(endMs, tz);
  // 1. Office hours and 15-minute steps.
  const sameDay = st.date === en.date;
  if (!(endMs > startMs) || !sameDay || !s.office_days.includes(st.weekday) || toMin(st.time) < toMin(s.office_open) || toMin(en.time) > toMin(s.office_close)
    || toMin(st.time) % 15 !== 0 || toMin(en.time) % 15 !== 0 || st.ss !== 0 || en.ss !== 0) return { rule: 1, message: hoursMessage(s) };
  // 2. Length.
  if ((endMs - startMs) / 60000 > s.room_max_minutes) return { rule: 2, message: lengthMessage(s) };
  // 3. How far ahead (one-off bookings only), and not in the past.
  if (!a.skipPastCheck && endMs <= a.nowMs) return { rule: 3, message: "Bookings can't start in the past." };
  if (!a.skipPastCheck && startMs < a.nowMs - 60000 && !a.allowStartedStart) return { rule: 3, message: "Bookings can't start in the past." };
  if (a.oneOff) {
    const today = parts(a.nowMs, tz).date;
    if (daysBetween(today, st.date) > s.room_advance_days) return { rule: 3, message: `Rooms can be booked up to ${s.room_advance_days} days ahead.` };
  }
  // 4. Restricted space.
  if (space.restricted_to_group_id && !a.canBookRestricted) return { rule: 4, message: `Only ${a.groupName} can book the ${space.name}.` };
  // 5. Overlap with a booking (booked or checked in) or a block.
  const c = a.clash(startMs, endMs);
  if (c) return { rule: 5, message: clashMessage(space, c, tz) };
  return null;
}

export function clashMessage(space, c, tz) {
  if (c.kind === 'block') return `${space.name} is blocked: ${c.reason.toLowerCase()}`;
  return `${space.name} is booked ${parts(c.startMs, tz).time} to ${parts(c.endMs, tz).time} by ${c.personName}.`;
}

/** Desk rules: a whole office day, not in the past, at most desk_advance_days ahead, one desk per person per day. */
export function checkDesk({ s, date, nowMs, mine, takenBy, deskName }) {
  const today = parts(nowMs, s.time_zone).date;
  const wd = new Date(date + 'T12:00:00Z').getUTCDay();
  if (!s.office_days.includes(wd)) return 'Desks can be booked for office days only.';
  if (date < today) return "Desks can't be booked for past days.";
  if (daysBetween(today, date) > s.desk_advance_days) return `Desks can be booked up to ${s.desk_advance_days} days ahead.`;
  if (mine) return `You already have desk ${mine} on ${fmtDay(date)}.`;
  if (takenBy) return `Desk ${deskName} is taken by ${takenBy} on ${fmtDay(date)}.`;
  return null;
}

/** Weekly dates from firstDate to lastDate inclusive (R3: at most 12). */
export function weeklyDates(firstDate, lastDate) {
  const out = [];
  for (let d = firstDate; d <= lastDate; d = addDays(d, 7)) out.push(d);
  return out;
}
export const MAX_SERIES_WEEKS = 12;
export const everyText = (wd) => `every ${dayName(wd)}`;

