'use strict';
// Time off (screen 7) with R7. Members add time off only for themselves,
// starting today or later, and remove only their own while its first day is
// today or later. Planners and admins add and remove anyone's, on any dates.
// Time off is never edited: remove it and add it again.

const { randomUUID } = require('node:crypto');
const { AppError } = require('./context');
const dates = require('./dates');
const planner = require('./planner');
const notify = require('./notify');

const MSG = {
  order: "The last day can't be before the first day.",
  maxDays: 'Time off can cover at most 366 days.',
  past: "Time off can't start in the past. Ask a planner to record it.",
  onlyOwn: 'You can only remove your own time off.',
  started: 'This time off has started. Ask a planner to remove it.',
  alreadyDeleted: 'This was already deleted.',
  realDate: 'Enter a real date.',
  partDay: 'Enter 0.25 to 24 hours a day, in steps of 0.25.',
  plannersOnly: 'Planners only.',
  activeOnly: 'Only active people can be given time off.',
  // Not given by the spec:
  pickPerson: 'Pick a person.',
};

function bad(message, status = 400) {
  return new AppError(status, message);
}

const isPlanner = (person) => person.role === 'planner' || person.role === 'admin';

function rangeText(t, today) {
  return dates.formatDateRange(t.start_date, t.end_date, today);
}

function amountText(t) {
  if (t.part_day_minutes == null) return 'full days';
  const h = `${dates.formatHours(t.part_day_minutes)} h`;
  return t.start_date === t.end_date ? h : `${h} a day`;
}

function present(t, person, today, viewer) {
  const mine = viewer && viewer.id === t.person_id;
  let canRemove = false;
  if (viewer) canRemove = isPlanner(viewer) || (mine && t.start_date >= today);
  return {
    id: t.id,
    person_id: t.person_id,
    person_name: person ? person.name : '',
    start_date: t.start_date,
    end_date: t.end_date,
    part_day_minutes: t.part_day_minutes,
    part_day_hours: t.part_day_minutes == null ? null : Number(dates.formatHours(t.part_day_minutes)),
    range: rangeText(t, today),
    amount: amountText(t),
    text: `${person ? person.name : ''} · ${rangeText(t, today)} · ${amountText(t)}`,
    can_remove: canRemove,
    created_by: t.created_by,
    created_at: t.created_at,
  };
}

function sortRows(a, b) {
  return a.start_date.localeCompare(b.start_date) || planner.byName({ name: a.person_name }, { name: b.person_name });
}

/** Upcoming (ending today or later) and Past (ended in the last 365 days). */
function listTimeOff(ctx, viewer) {
  const today = ctx.today();
  const pastFrom = dates.addDays(today, -365);
  const people = new Map(ctx.db.prepare('SELECT id, name FROM person').all().map((p) => [p.id, p]));
  const rows = ctx.db.prepare('SELECT * FROM time_off').all().map((t) => present(t, people.get(t.person_id), today, viewer));
  return {
    today,
    upcoming: rows.filter((t) => t.end_date >= today).sort(sortRows),
    past: rows.filter((t) => t.end_date < today && t.end_date >= pastFrom).sort(sortRows),
  };
}

function parsePartDay(input) {
  // Full days unless a part day is asked for: part_day true / kind "part" / part_day_hours given.
  const kind = input.kind;
  const hoursGiven = input.part_day_hours !== undefined && input.part_day_hours !== null && input.part_day_hours !== '';
  const wantsPart = kind === 'part' || input.part_day === true || (kind !== 'full' && input.part_day !== false && hoursGiven);
  if (!wantsPart) return null;
  const minutes = dates.parseHoursToMinutes(hoursGiven ? input.part_day_hours : '', 0.25, 24);
  if (minutes === null) throw bad(MSG.partDay);
  return minutes;
}

function createTimeOff(ctx, actor, input) {
  input = input && typeof input === 'object' ? input : {};
  return notify.change(ctx, (notices) => {
    const today = ctx.today();
    const personId = input.person_id ? String(input.person_id) : actor.id;
    if (!isPlanner(actor) && personId !== actor.id) throw bad(MSG.plannersOnly, 403);
    const person = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(personId);
    if (!person) throw bad(MSG.pickPerson);
    if (!person.active) throw bad(MSG.activeOnly, 409);

    const start = typeof input.start_date === 'string' ? input.start_date.trim() : '';
    if (!dates.isRealDate(start)) throw bad(MSG.realDate);
    let endRaw = typeof input.end_date === 'string' ? input.end_date.trim() : '';
    if (endRaw === '') endRaw = start; // one day when the last day is left empty
    if (!dates.isRealDate(endRaw)) throw bad(MSG.realDate);
    const end = endRaw;
    if (end < start) throw bad(MSG.order);
    if (dates.daysBetween(start, end) + 1 > 366) throw bad(MSG.maxDays);
    const partDay = parsePartDay(input);

    if (!isPlanner(actor) && start < today) throw bad(MSG.past);

    const overlap = ctx.db
      .prepare('SELECT * FROM time_off WHERE person_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date LIMIT 1')
      .get(person.id, end, start);
    if (overlap) {
      const range = rangeText(overlap, today);
      throw bad(person.id === actor.id ? `Overlaps your time off, ${range}.` : `Overlaps ${person.name}'s time off, ${range}.`, 409);
    }

    const id = randomUUID();
    // Section 11: time off can make the person's weeks Over; compare before and after.
    const over = notify.compareOver(ctx, actor, [person.id], () => {
      ctx.db
        .prepare('INSERT INTO time_off (id, person_id, start_date, end_date, part_day_minutes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, person.id, start, end, partDay, actor.id, ctx.nowIso());
    });
    const row = ctx.db.prepare('SELECT * FROM time_off WHERE id = ?').get(id);
    notices.push(...notify.timeOffNotice(ctx, actor, row, 'time_off_added'), ...over.notices);
    return present(row, person, today, actor);
  });
}

function deleteTimeOff(ctx, actor, id) {
  return notify.change(ctx, (notices) => {
    const today = ctx.today();
    const row = ctx.db.prepare('SELECT * FROM time_off WHERE id = ?').get(String(id));
    if (!row) throw bad(MSG.alreadyDeleted, 404);
    if (!isPlanner(actor)) {
      if (row.person_id !== actor.id) throw bad(MSG.onlyOwn, 403);
      if (row.start_date < today) throw bad(MSG.started, 409);
    }
    const person = ctx.db.prepare('SELECT id, name FROM person WHERE id = ?').get(row.person_id);
    ctx.db.prepare('DELETE FROM time_off WHERE id = ?').run(row.id);
    notices.push(...notify.timeOffNotice(ctx, actor, row, 'time_off_removed'));
    return { deleted: present(row, person, today, null) };
  });
}

/** People the time off form offers: members only themselves, planners and admins every active person. */
function personOptions(ctx, viewer) {
  if (!isPlanner(viewer)) return [{ id: viewer.id, name: viewer.name }];
  return ctx.db.prepare('SELECT id, name FROM person WHERE active = 1').all().sort(planner.byName);
}

module.exports = { MSG, listTimeOff, createTimeOff, deleteTimeOff, personOptions };
