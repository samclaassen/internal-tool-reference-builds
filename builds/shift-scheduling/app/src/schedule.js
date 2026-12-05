// Schedule domain logic for Phase 2: conflict checks (section 6), override
// notes (R4), labor cost (R6), week summaries, publishing (R2), copying last
// week, and the publish / changed-shift / open-shift emails (section 10).
// Everything here runs on the server; routes call into it.

import { newId, logEvent, getSettings } from './db.js';
import { nowIso } from './clock.js';
import { enqueue } from './notify.js';
import { firstName, fmtHours } from './rules.js';
import {
  addDays, fmtDate, fmtDateRange, fmtDayDate, localToUtc, toLocal, weekdayOf, WEEKDAYS_LONG,
} from './time.js';

export const OVERRIDE_MIN = 5;
export const OVERRIDE_MAX = 200;

const plural = (n, one, many) => (n === 1 ? one : many);

export function shiftMinutes(s) {
  return Math.round((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60000);
}

// "8 hours", "1 hour", "7.5 hours"
export function hoursText(minutes) {
  const h = fmtHours(minutes);
  return `${h} ${h === '1' ? 'hour' : 'hours'}`;
}

// Local pieces of a shift: date it starts on, start and end clock times.
export function shiftLocal(s, tz) {
  const a = toLocal(new Date(s.starts_at), tz);
  const b = toLocal(new Date(s.ends_at), tz);
  return { date: a.date, start: a.time, end: b.time, endDate: b.date, weekday: a.weekday };
}

// "Mon Oct 19, 14:00 to 22:00, Barista"
export function describeShift(s, tz, positionName) {
  const l = shiftLocal(s, tz);
  return `${fmtDayDate(l.date)}, ${l.start} to ${l.end}${positionName ? `, ${positionName}` : ''}`;
}

// Local date + "HH:MM" start/end to UTC ISO instants. An end at or before the
// start ends the next day (R1).
export function shiftInstants(date, start, end, tz) {
  const s = localToUtc(date, start, tz);
  let e = localToUtc(date, end, tz);
  if (end <= start) e = localToUtc(addDays(date, 1), end, tz);
  return { starts_at: s.toISOString(), ends_at: e.toISOString() };
}

// ---------------------------------------------------------------- R6 cost

// Average wage (cents/hour, may be fractional) of active people holding the position.
export function positionAverageWage(db, positionId) {
  const r = db.prepare(`SELECT AVG(p.wage_cents) a FROM person p JOIN person_position pp ON pp.person_id = p.id
    WHERE pp.position_id = ? AND p.active = 1`).get(positionId);
  return r && r.a !== null ? Number(r.a) : 0;
}

// Shift cost in cents: minutes x wage / 60, rounded to the cent. Assigned
// shifts use the person's current wage; open shifts the position average.
export function shiftCostCents(db, s, cache = new Map()) {
  let wage;
  if (s.person_id) {
    const key = `p:${s.person_id}`;
    if (!cache.has(key)) cache.set(key, db.prepare('SELECT wage_cents FROM person WHERE id = ?').get(s.person_id)?.wage_cents ?? 0);
    wage = cache.get(key);
  } else {
    const key = `pos:${s.position_id}`;
    if (!cache.has(key)) cache.set(key, positionAverageWage(db, s.position_id));
    wage = cache.get(key);
  }
  return Math.round((shiftMinutes(s) * wage) / 60);
}

// ---------------------------------------------------------------- Section 6 checks

// Local dates a shift touches (a shift ending exactly at midnight does not touch the next day).
function datesTouched(s, tz) {
  const first = toLocal(new Date(s.starts_at), tz).date;
  const last = toLocal(new Date(Date.parse(s.ends_at) - 1), tz).date;
  const out = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

function availabilityMessage(person, a) {
  const day = `${WEEKDAYS_LONG[a.weekday - 1]}s`;
  const allDay = a.start_time === '00:00' && a.end_time === '24:00';
  const when = allDay ? day : `${day} from ${a.start_time} to ${a.end_time}`;
  return `${firstName(person)} is unavailable on ${when}${a.note ? ` (${a.note})` : ''}.`;
}

// Check a candidate shift { id?, week_id, position_id, starts_at, ends_at, person_id }.
// Returns { hard: [messages], warnings: [messages] }. Open shifts have no conflicts.
export function checkShift(db, cand, settings = getSettings(db)) {
  const hard = [];
  const warnings = [];
  if (!cand.person_id) return { hard, warnings };
  const tz = settings.time_zone;
  const person = db.prepare('SELECT * FROM person WHERE id = ?').get(cand.person_id);
  if (!person) return { hard: ['Choose a person who exists.'], warnings };
  const name = firstName(person);
  const selfId = cand.id || '';

  // Hard: overlap with another of the person's shifts (any week, draft or published).
  const overlaps = db.prepare(`SELECT s.*, p.name position_name FROM shift s JOIN position p ON p.id = s.position_id
    WHERE s.person_id = ? AND s.id != ? AND s.starts_at < ? AND s.ends_at > ? ORDER BY s.starts_at`)
    .all(person.id, selfId, cand.ends_at, cand.starts_at);
  for (const o of overlaps) hard.push(`${name} already has a shift that overlaps: ${describeShift(o, tz, o.position_name)}.`);

  // Hard: approved time off on any date the shift touches.
  const dates = datesTouched(cand, tz);
  const timeOff = db.prepare(`SELECT * FROM time_off WHERE person_id = ? AND status = 'approved'
    AND start_date <= ? AND end_date >= ? ORDER BY start_date`).all(person.id, dates[dates.length - 1], dates[0]);
  for (const t of timeOff) hard.push(`${name} has approved time off ${fmtDateRange(t.start_date, t.end_date)}.`);

  // Hard: position.
  const holds = db.prepare('SELECT 1 FROM person_position WHERE person_id = ? AND position_id = ?').get(person.id, cand.position_id);
  if (!holds) {
    const pos = db.prepare('SELECT name FROM position WHERE id = ?').get(cand.position_id);
    hard.push(`${name} isn't set up for ${pos ? pos.name : 'that position'}.`);
  }

  // Hard: inactive person.
  if (!person.active) hard.push(`${name} is inactive.`);

  // Warning: recurring unavailability overlapping the shift (each local day it touches).
  const avail = db.prepare('SELECT * FROM availability WHERE person_id = ? ORDER BY weekday, start_time').all(person.id);
  const seen = new Set();
  const cs = Date.parse(cand.starts_at);
  const ce = Date.parse(cand.ends_at);
  for (const d of dates) {
    const wd = weekdayOf(d);
    for (const a of avail) {
      if (a.weekday !== wd || seen.has(a.id)) continue;
      const as = localToUtc(d, a.start_time, tz).getTime();
      const ae = a.end_time === '24:00' ? localToUtc(addDays(d, 1), '00:00', tz).getTime() : localToUtc(d, a.end_time, tz).getTime();
      if (as < ce && ae > cs) {
        seen.add(a.id);
        warnings.push(availabilityMessage(person, a));
      }
    }
  }

  // Warning: short rest before or after the person's other shifts.
  const minRest = Number(settings.min_rest_minutes) || 0;
  if (minRest > 0) {
    const windowMs = minRest * 60000;
    const minText = hoursText(minRest);
    const candDate = toLocal(new Date(cand.starts_at), tz).date;
    const before = db.prepare(`SELECT * FROM shift WHERE person_id = ? AND id != ? AND ends_at <= ? AND ends_at > ? ORDER BY ends_at DESC`)
      .all(person.id, selfId, cand.starts_at, new Date(cs - windowMs).toISOString());
    for (const o of before) {
      const rest = Math.round((cs - Date.parse(o.ends_at)) / 60000);
      const od = toLocal(new Date(o.starts_at), tz).date;
      const label = od === candDate ? `${WEEKDAYS_LONG[weekdayOf(od) - 1]}'s earlier shift` : `${WEEKDAYS_LONG[weekdayOf(od) - 1]}'s shift`;
      warnings.push(`Only ${hoursText(rest)} of rest after ${label} (${minText} minimum).`);
    }
    const after = db.prepare(`SELECT * FROM shift WHERE person_id = ? AND id != ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at`)
      .all(person.id, selfId, cand.ends_at, new Date(ce + windowMs).toISOString());
    for (const o of after) {
      const rest = Math.round((Date.parse(o.starts_at) - ce) / 60000);
      const od = toLocal(new Date(o.starts_at), tz).date;
      const label = od === candDate ? `${WEEKDAYS_LONG[weekdayOf(od) - 1]}'s later shift` : `${WEEKDAYS_LONG[weekdayOf(od) - 1]}'s shift`;
      warnings.push(`Only ${hoursText(rest)} of rest before ${label} (${minText} minimum).`);
    }
  }

  // Warning: weekly hours over the maximum (the week the shift starts in).
  const others = db.prepare('SELECT starts_at, ends_at FROM shift WHERE person_id = ? AND week_id = ? AND id != ?').all(person.id, cand.week_id, selfId);
  const total = others.reduce((a, s) => a + shiftMinutes(s), 0) + shiftMinutes(cand);
  if (total > person.max_weekly_minutes) {
    warnings.push(`${name} would have ${fmtHours(total)} hours this week (${fmtHours(person.max_weekly_minutes)} maximum).`);
  }

  return { hard, warnings };
}

// R4: override note validation. Returns an error message or null.
export function overrideNoteError(note, warnings) {
  if (!warnings.length) return null;
  const n = String(note || '').trim();
  if (!n) return `Add an override note (${OVERRIDE_MIN} to ${OVERRIDE_MAX} characters) to save despite the ${plural(warnings.length, 'warning', 'warnings')}.`;
  if (n.length < OVERRIDE_MIN || n.length > OVERRIDE_MAX) return `The override note must be ${OVERRIDE_MIN} to ${OVERRIDE_MAX} characters.`;
  return null;
}

// ---------------------------------------------------------------- Weeks

export function getWeekByStart(db, weekStart) {
  return db.prepare('SELECT * FROM week WHERE week_start = ?').get(weekStart);
}

export function weekShifts(db, weekId) {
  return db.prepare(`SELECT s.*, pos.name position_name, p.name person_name, p.active person_active
    FROM shift s JOIN position pos ON pos.id = s.position_id LEFT JOIN person p ON p.id = s.person_id
    WHERE s.week_id = ? ORDER BY s.starts_at, pos.name, s.id`).all(weekId);
}

// Everything the manager grid needs: per-shift checks and cost, per-day and
// per-week hours and labor, and each person's hours against their maximum.
export function weekSummary(db, week, settings = getSettings(db)) {
  const tz = settings.time_zone;
  const cache = new Map();
  const days = Array.from({ length: 7 }, (_, i) => addDays(week.week_start, i));
  const perDay = Object.fromEntries(days.map((d) => [d, { minutes: 0, cost: 0, count: 0 }]));
  const perPerson = new Map();
  const shifts = weekShifts(db, week.id).map((s) => {
    const local = shiftLocal(s, tz);
    const minutes = shiftMinutes(s);
    const cost = shiftCostCents(db, s, cache);
    const checks = checkShift(db, s, settings);
    const pending = db.prepare(`SELECT kind, status FROM shift_request WHERE shift_id = ? AND status IN ('pending_target', 'pending_manager')`).all(s.id);
    if (perDay[local.date]) {
      perDay[local.date].minutes += minutes;
      perDay[local.date].cost += cost;
      perDay[local.date].count += 1;
    }
    if (s.person_id) perPerson.set(s.person_id, (perPerson.get(s.person_id) || 0) + minutes);
    return { ...s, local, minutes, cost, checks, pending, needsNote: checks.warnings.length > 0 && !s.override_note };
  });
  const totalMinutes = shifts.reduce((a, s) => a + s.minutes, 0);
  const totalCost = shifts.reduce((a, s) => a + s.cost, 0);
  return { week, days, shifts, perDay, perPerson, totalMinutes, totalCost };
}

// R2: a week with any hard conflict cannot be published, and every warning
// must have an override note. Returns a list of problems (empty = publishable).
export function publishProblems(db, week, settings = getSettings(db)) {
  const tz = settings.time_zone;
  const problems = [];
  for (const s of weekShifts(db, week.id)) {
    if (!s.person_id) continue;
    const { hard, warnings } = checkShift(db, s, settings);
    const label = `${s.person_name}, ${describeShift(s, tz, s.position_name)}`;
    for (const h of hard) problems.push(`${label}: ${h}`);
    if (warnings.length && !s.override_note) problems.push(`${label}: ${warnings.join(' ')} Add an override note or change the shift.`);
  }
  return problems;
}

// ---------------------------------------------------------------- Emails (section 10)

function locationName(db) {
  return getSettings(db).location_name;
}

function eligiblePeople(db, positionId) {
  return db.prepare(`SELECT p.* FROM person p JOIN person_position pp ON pp.person_id = p.id
    WHERE pp.position_id = ? AND p.active = 1 ORDER BY p.name`).all(positionId);
}

// "Open shift: Barista, Sat Oct 24, 08:00 to 16:00" to each eligible person.
export function announceOpenShift(db, s, { exclude = [] } = {}) {
  const tz = getSettings(db).time_zone;
  const pos = db.prepare('SELECT name FROM position WHERE id = ?').get(s.position_id).name;
  const l = shiftLocal(s, tz);
  const subject = `Open shift: ${pos}, ${fmtDayDate(l.date)}, ${l.start} to ${l.end}`;
  const loc = locationName(db);
  let n = 0;
  for (const p of eligiblePeople(db, s.position_id)) {
    if (exclude.includes(p.id)) continue;
    enqueue(db, {
      kind: 'open_shift',
      to_email: p.email,
      subject,
      body: `Hi ${firstName(p)},\n\nThere is an open ${pos} shift on ${fmtDayDate(l.date)} from ${l.start} to ${l.end} (${hoursText(shiftMinutes(s))}).\n\nIf you would like it, open the schedule at ${loc}.\n\n${loc}`,
    });
    n++;
  }
  return n;
}

// "Your shift on Mon Oct 19 changed" with before and after.
export function emailShiftChanged(db, person, { before, after, dateForSubject }) {
  const loc = locationName(db);
  enqueue(db, {
    kind: 'shift_changed',
    to_email: person.email,
    subject: `Your shift on ${fmtDayDate(dateForSubject)} changed`,
    body: `Hi ${firstName(person)},\n\nA shift on the published schedule changed.\n\nBefore: ${before}\nAfter: ${after}\n\n${loc}`,
  });
}

// Publishing: one email per person with shifts, and each open shift announced.
export function publishEmails(db, week) {
  const settings = getSettings(db);
  const tz = settings.time_zone;
  const shifts = weekShifts(db, week.id);
  const byPerson = new Map();
  for (const s of shifts) {
    if (!s.person_id) continue;
    if (!byPerson.has(s.person_id)) byPerson.set(s.person_id, []);
    byPerson.get(s.person_id).push(s);
  }
  const loc = settings.location_name;
  let personal = 0;
  for (const [pid, list] of byPerson) {
    const p = db.prepare('SELECT * FROM person WHERE id = ?').get(pid);
    const lines = list.map((s) => {
      const l = shiftLocal(s, tz);
      return `${fmtDayDate(l.date)}: ${s.position_name}, ${l.start} to ${l.end}${s.note ? ` (${s.note})` : ''}`;
    });
    const total = list.reduce((a, s) => a + shiftMinutes(s), 0);
    enqueue(db, {
      kind: 'week_published',
      to_email: p.email,
      subject: `Your shifts for the week of ${fmtDate(week.week_start)}`,
      body: `Hi ${firstName(p)},\n\nThe schedule for the week of ${fmtDate(week.week_start)} is published. Your shifts:\n\n${lines.join('\n')}\n\nTotal: ${hoursText(total)}.\n\n${loc}`,
    });
    personal++;
  }
  let announced = 0;
  for (const s of shifts) if (!s.person_id) announced += announceOpenShift(db, s);
  return { personal, announced, openShifts: shifts.filter((s) => !s.person_id).length };
}

// Section 7: when a manager edits, reassigns or deletes a shift, pending
// requests on it are cancelled and their people told.
export function cancelPendingRequests(db, shift, actorId, why) {
  const tz = getSettings(db).time_zone;
  const reqs = db.prepare(`SELECT * FROM shift_request WHERE shift_id = ? AND status IN ('pending_target', 'pending_manager') ORDER BY rowid`).all(shift.id);
  const day = fmtDayDate(shiftLocal(shift, tz).date);
  const loc = locationName(db);
  for (const r of reqs) {
    db.prepare("UPDATE shift_request SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE id = ?").run(actorId, nowIso(), r.id);
    logEvent(db, { actor_id: actorId, type: 'request.cancelled', shift_id: shift.id, data: { request_id: r.id, kind: r.kind, reason: why } });
    const requester = db.prepare('SELECT * FROM person WHERE id = ?').get(r.requested_by);
    if (requester) {
      enqueue(db, {
        kind: 'request_cancelled',
        to_email: requester.email,
        subject: `Cancelled: your ${r.kind} for ${day}`,
        body: `Hi ${firstName(requester)},\n\nYour ${r.kind} request for the shift on ${day} was cancelled because a manager ${why}.\n\n${loc}`,
      });
    }
    if (r.target_person_id) {
      const target = db.prepare('SELECT * FROM person WHERE id = ?').get(r.target_person_id);
      if (target) {
        enqueue(db, {
          kind: 'request_cancelled',
          to_email: target.email,
          subject: `Cancelled: ${requester ? requester.name : 'a'}'s swap for ${day}`,
          body: `Hi ${firstName(target)},\n\nThe swap request${requester ? ` from ${requester.name}` : ''} for the shift on ${day} was cancelled because a manager ${why}.\n\n${loc}`,
        });
      }
    }
  }
  return reqs.length;
}

// ---------------------------------------------------------------- Copy last week

// Copy every shift of the previous week into the (empty, draft) target week,
// keeping local times. Shifts whose person would have a hard conflict are
// copied as open shifts; override notes are not copied (R4).
export function copyWeekInto(db, fromWeek, toWeek, actorId, settings = getSettings(db)) {
  const tz = settings.time_zone;
  const src = weekShifts(db, fromWeek.id);
  const ins = db.prepare(`INSERT INTO shift (id, week_id, position_id, starts_at, ends_at, person_id, note, override_note)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`);
  const opened = [];
  let warned = 0;
  for (const s of src) {
    const l = shiftLocal(s, tz);
    const date = addDays(l.date, 7);
    const times = shiftInstants(date, l.start, l.end, tz);
    const cand = { week_id: toWeek.id, position_id: s.position_id, ...times, person_id: s.person_id };
    let personId = s.person_id;
    if (personId) {
      const c = checkShift(db, cand, settings);
      if (c.hard.length) {
        opened.push(`${s.person_name}, ${fmtDayDate(date)}: ${c.hard.join(' ')}`);
        personId = null;
      } else if (c.warnings.length) warned++;
    }
    const id = newId('shf');
    ins.run(id, toWeek.id, s.position_id, times.starts_at, times.ends_at, personId, s.note);
  }
  logEvent(db, { actor_id: actorId, type: 'week.copied', week_id: toWeek.id, data: { from_week: fromWeek.week_start, to_week: toWeek.week_start, shifts: src.length, opened, with_warnings: warned } });
  return { copied: src.length, opened, warned };
}
