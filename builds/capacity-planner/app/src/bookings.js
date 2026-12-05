'use strict';
// Bookings (screen 3): validation (R2 to R5), the live preview, add, change
// and delete. The preview and the save run the same checks and the same
// calculations (R11). Callers check "Planners only." first (R1).

const { randomUUID } = require('node:crypto');
const { AppError } = require('./context');
const dates = require('./dates');
const calc = require('./calc');
const planner = require('./planner');
const notify = require('./notify');

const MSG = {
  monday: 'Weeks start on a Monday.',
  weekOrder: "The last week can't be before the first week.",
  maxWeeks: 'A booking can cover at most 52 weeks.',
  realDate: 'Enter a real date.',
  perDay: 'Enter 0.25 to 24 hours a day, in steps of 0.25.',
  perWeek: 'Enter 0.25 to 168 hours a week, in steps of 0.25.',
  changed: 'Someone else changed this booking. Reload to see the latest.',
  alreadyDeleted: 'This was already deleted.',
  // Not given by the spec:
  pickPerson: 'Pick a person.',
  pickPhase: 'Pick a project and phase.',
  unit: 'Choose hours a day or hours a week.',
  note: 'Keep the note to 200 characters or fewer.',
  tentativeValue: 'Choose whether the booking is tentative.',
};

const cannotBeBooked = (name) => `${name} can't be booked. Only active people on the schedule can.`;
const projectReadOnly = (project) => `${project.name} is ${project.status}, so it can't change.`;
const tentativeProject = (project) => `${project.name} is tentative, so its bookings are too.`;

function bad(message, status = 400) {
  return new AppError(status, message);
}

function parseBoolean(value) {
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes') return true;
  if (value === false || value === 0 || value === '0' || value === 'false' || value === 'off' || value === 'no' || value === '') return false;
  return null;
}

const has = (input, k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined && input[k] !== null;

function phaseWithProject(ctx, phaseId) {
  return ctx.db
    .prepare(
      `SELECT ph.*, pr.name AS project_name, pr.status AS project_status, pr.client AS project_client
       FROM phase ph JOIN project pr ON pr.id = ph.project_id WHERE ph.id = ?`
    )
    .get(String(phaseId));
}

function checkWeek(value) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!dates.isRealDate(v)) throw bad(MSG.realDate);
  if (!dates.isMonday(v)) throw bad(MSG.monday);
  return v;
}

/**
 * Validate a booking request against the database. `existing` is the stored
 * booking row for a change (fields left out keep their stored values) or null
 * for a new booking. Returns the normalized booking plus its person and phase.
 */
function checkBooking(ctx, input, existing) {
  input = input && typeof input === 'object' ? input : {};

  // A booking that already exists: its person and project must still allow changes (R4, R5).
  if (existing) {
    const oldPerson = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(existing.person_id);
    if (!oldPerson || !oldPerson.active || !oldPerson.on_schedule) throw bad(cannotBeBooked(oldPerson ? oldPerson.name : 'This person'), 409);
    const oldPhase = phaseWithProject(ctx, existing.phase_id);
    if (oldPhase.project_status === 'closed' || oldPhase.project_status === 'lost') {
      throw bad(projectReadOnly({ name: oldPhase.project_name, status: oldPhase.project_status }), 409);
    }
  }

  // Person (R4)
  const personId = has(input, 'person_id') ? String(input.person_id) : existing ? existing.person_id : '';
  if (!personId) throw bad(MSG.pickPerson);
  const person = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(personId);
  if (!person) throw bad(MSG.pickPerson);
  if (!person.active || !person.on_schedule) throw bad(cannotBeBooked(person.name), 409);

  // Phase and project (R5)
  const phaseId = has(input, 'phase_id') ? String(input.phase_id) : existing ? existing.phase_id : '';
  if (!phaseId) throw bad(MSG.pickPhase);
  const phase = phaseWithProject(ctx, phaseId);
  if (!phase) throw bad(MSG.pickPhase);
  const project = { id: phase.project_id, name: phase.project_name, status: phase.project_status };
  if (project.status === 'closed' || project.status === 'lost') throw bad(projectReadOnly(project), 409);

  // Weeks (R2)
  const firstWeek = checkWeek(has(input, 'first_week') ? input.first_week : existing ? existing.first_week : '');
  let lastRaw = has(input, 'last_week') ? input.last_week : existing ? existing.last_week : '';
  if (typeof lastRaw === 'string' && lastRaw.trim() === '' && !existing) lastRaw = firstWeek; // one week when left empty
  const lastWeek = checkWeek(lastRaw);
  if (lastWeek < firstWeek) throw bad(MSG.weekOrder);
  if (dates.daysBetween(firstWeek, lastWeek) / 7 + 1 > 52) throw bad(MSG.maxWeeks);

  // Hours (R3)
  const unit = has(input, 'unit') ? input.unit : existing ? existing.unit : '';
  if (unit !== 'per_day' && unit !== 'per_week') throw bad(MSG.unit);
  const hoursValue = has(input, 'hours') ? input.hours : existing ? existing.minutes / 60 : '';
  const minutes =
    unit === 'per_day' ? dates.parseHoursToMinutes(hoursValue, 0.25, 24) : dates.parseHoursToMinutes(hoursValue, 0.25, 168);
  if (minutes === null) throw bad(unit === 'per_day' ? MSG.perDay : MSG.perWeek);

  // Tentative (R5). Left out: tentative on a tentative project, otherwise the stored value (or unticked).
  let tentative;
  if (has(input, 'tentative')) {
    tentative = parseBoolean(input.tentative);
    if (tentative === null) throw bad(MSG.tentativeValue);
  } else if (project.status === 'tentative') tentative = true;
  else tentative = existing ? !!existing.tentative : false;
  if (project.status === 'tentative' && !tentative) throw bad(tentativeProject(project), 409);

  // Note
  let note = has(input, 'note') ? input.note : existing ? existing.note : null;
  note = typeof note === 'string' ? note.trim() : note == null ? null : String(note);
  if (note === '') note = null;
  if (note !== null && [...note].length > 200) throw bad(MSG.note);

  return {
    booking: {
      id: existing ? existing.id : null,
      person_id: person.id,
      phase_id: phase.id,
      first_week: firstWeek,
      last_week: lastWeek,
      unit,
      minutes,
      tentative: tentative ? 1 : 0,
      note,
    },
    person,
    phase,
    project,
  };
}

/**
 * The person's weeks and the phase after this change, computed with the same
 * functions as the Schedule. `checked` comes from checkBooking.
 */
function previewFor(ctx, checked, replacesId) {
  const world = planner.loadWorld(ctx);
  const { booking, person, phase, project } = checked;
  const candidate = {
    ...booking,
    id: replacesId || '(new)',
    created_at: '9999',
    phase_name: phase.name,
    phase_position: phase.position,
    budget_minutes: phase.budget_minutes,
    project_id: project.id,
    project_name: project.name,
    project_status: project.status,
  };
  const after = world.bookings.filter((b) => b.id !== replacesId).concat([candidate]);
  const weeks = planner.mondaysBetween(booking.first_week, booking.last_week).map((w) => {
    const t = planner.personWeek(world, person.id, w, after);
    const amount = calc.statusWithAmount(t);
    return {
      week: w,
      capacity: t.capacity,
      confirmed: t.confirmed,
      tentative: t.tentative,
      booked: t.booked,
      free: t.free,
      status: t.status,
      this_booking: calc.bookingMinutesInWeek(candidate, w, t.available_days),
      text: `Week of ${dates.formatWeek(w, world.today)}: ${calc.h(t.booked)} of ${calc.h(t.capacity)}${amount ? ` · ${amount}` : ''}`,
    };
  });
  const budget = planner.phaseTotals(world, phase, after);
  const phaseLabel = `${project.name} (${phase.name})`;
  const phaseText =
    budget.budget == null
      ? `${phaseLabel}: ${calc.h(budget.booked)} · No budget`
      : `${phaseLabel}: ${calc.h(budget.booked)} of ${calc.h(budget.budget)} · ${budget.left_label}`;
  return {
    person: { id: person.id, name: person.name },
    weeks,
    phase: { id: phase.id, name: phase.name, project_id: project.id, project_name: project.name, ...budget, text: phaseText },
  };
}

function getBookingRow(ctx, id) {
  return ctx.db.prepare('SELECT * FROM booking WHERE id = ?').get(String(id)) || null;
}

function presentBooking(ctx, id) {
  const b = ctx.db.prepare(`${planner.BOOKING_SELECT} WHERE b.id = ?`).get(String(id));
  if (!b) return null;
  const person = ctx.db.prepare('SELECT name FROM person WHERE id = ?').get(b.person_id);
  return {
    id: b.id,
    person_id: b.person_id,
    person_name: person ? person.name : null,
    phase_id: b.phase_id,
    phase_name: b.phase_name,
    project_id: b.project_id,
    project_name: b.project_name,
    project_status: b.project_status,
    first_week: b.first_week,
    last_week: b.last_week,
    unit: b.unit,
    minutes: b.minutes,
    hours: Number(dates.formatHours(b.minutes)),
    amount: calc.amountLabel(b.unit, b.minutes),
    tentative: !!b.tentative,
    note: b.note,
    created_by: b.created_by,
    created_at: b.created_at,
    updated_by: b.updated_by,
    updated_at: b.updated_at,
  };
}

/** Live preview: validates like the save, writes nothing. */
function preview(ctx, actor, input) {
  input = input && typeof input === 'object' ? input : {};
  let existing = null;
  if (has(input, 'booking_id') && input.booking_id !== '') {
    existing = getBookingRow(ctx, input.booking_id);
    if (!existing) throw bad(MSG.alreadyDeleted, 404);
  }
  const checked = checkBooking(ctx, input, existing);
  return previewFor(ctx, checked, existing ? existing.id : null);
}

/**
 * A new updated_at that is always later than the stored one, so the R12 check
 * still sees a change when the (development) clock stands still.
 */
function nextTimestamp(ctx, previous) {
  let now = ctx.now().getTime();
  if (previous) {
    const prev = Date.parse(previous);
    if (Number.isFinite(prev) && now <= prev) now = prev + 1;
  }
  return new Date(now).toISOString();
}

function createBooking(ctx, actor, input) {
  return notify.change(ctx, (notices) => {
    const checked = checkBooking(ctx, input, null);
    const b = checked.booking;
    const id = randomUUID();
    const now = ctx.nowIso();
    // Section 11: compare the person's weeks before and after, in this transaction.
    const over = notify.compareOver(ctx, actor, [b.person_id], () => {
      ctx.db
        .prepare(
          `INSERT INTO booking (id, person_id, phase_id, first_week, last_week, unit, minutes, tentative, note,
           created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, b.person_id, b.phase_id, b.first_week, b.last_week, b.unit, b.minutes, b.tentative, b.note, actor.id, now, actor.id, now);
    });
    const saved = presentBooking(ctx, id);
    notices.push(...notify.bookingNotices(ctx, actor, null, saved), ...over.notices);
    return { booking: saved, after: previewFor(ctx, { ...checked, booking: { ...b, id } }, id) };
  });
}

function updateBooking(ctx, actor, id, input) {
  input = input && typeof input === 'object' ? input : {};
  return notify.change(ctx, (notices) => {
    const existing = getBookingRow(ctx, id);
    if (!existing) throw bad(MSG.alreadyDeleted, 404);
    // R12: the form sends the updated_at it loaded.
    if (typeof input.updated_at !== 'string' || input.updated_at !== existing.updated_at) throw bad(MSG.changed, 409);
    const checked = checkBooking(ctx, input, existing);
    const b = checked.booking;
    const before = presentBooking(ctx, existing.id);
    // Section 11: the booking's person before and after.
    const over = notify.compareOver(ctx, actor, [existing.person_id, b.person_id], () => {
      ctx.db
        .prepare(
          `UPDATE booking SET person_id = ?, phase_id = ?, first_week = ?, last_week = ?, unit = ?, minutes = ?,
           tentative = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?`
        )
        .run(b.person_id, b.phase_id, b.first_week, b.last_week, b.unit, b.minutes, b.tentative, b.note, actor.id, nextTimestamp(ctx, existing.updated_at), existing.id);
    });
    const saved = presentBooking(ctx, existing.id);
    notices.push(...notify.bookingNotices(ctx, actor, before, saved), ...over.notices);
    return { booking: saved, after: previewFor(ctx, checked, existing.id) };
  });
}

function deleteBooking(ctx, actor, id) {
  return notify.change(ctx, (notices) => {
    const existing = getBookingRow(ctx, id);
    if (!existing) throw bad(MSG.alreadyDeleted, 404);
    const phase = phaseWithProject(ctx, existing.phase_id);
    if (phase.project_status === 'closed' || phase.project_status === 'lost') {
      throw bad(projectReadOnly({ name: phase.project_name, status: phase.project_status }), 409);
    }
    const shown = presentBooking(ctx, existing.id);
    ctx.db.prepare('DELETE FROM booking WHERE id = ?').run(existing.id);
    notices.push(...notify.bookingNotices(ctx, actor, shown, null));
    return { deleted: shown };
  });
}

/** What the booking form offers: active people on the schedule; tentative and confirmed projects with their phases. */
function formOptions(ctx) {
  const people = ctx.db
    .prepare('SELECT id, name, title FROM person WHERE active = 1 AND on_schedule = 1')
    .all()
    .sort(planner.byName);
  const projects = ctx.db
    .prepare("SELECT id, name, client, status FROM project WHERE status IN ('tentative', 'confirmed')")
    .all()
    .sort(planner.byName);
  const phaseStmt = ctx.db.prepare('SELECT id, name, budget_minutes, position FROM phase WHERE project_id = ? ORDER BY position, name');
  return {
    people,
    projects: projects.map((p) => ({ ...p, phases: phaseStmt.all(p.id) })),
  };
}

module.exports = {
  MSG,
  checkBooking,
  previewFor,
  preview,
  presentBooking,
  createBooking,
  updateBooking,
  deleteBooking,
  formOptions,
  nextTimestamp,
};
