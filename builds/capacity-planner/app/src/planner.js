'use strict';
// Reads rows from the database and computes the Schedule, the week detail and
// phase totals with the pure functions in calc.js. Nothing here writes, and
// nothing keeps a running total (R11): every number is computed on each call.

const calc = require('./calc');
const dates = require('./dates');

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name);

const BOOKING_SELECT = `SELECT b.*, ph.name AS phase_name, ph.position AS phase_position, ph.budget_minutes,
  ph.project_id, pr.name AS project_name, pr.client AS project_client, pr.status AS project_status
  FROM booking b JOIN phase ph ON ph.id = b.phase_id JOIN project pr ON pr.id = ph.project_id`;

/** Every row the calculations need, read once. */
function loadWorld(ctx) {
  const db = ctx.db;
  const people = db.prepare('SELECT * FROM person').all();
  const peopleById = new Map(people.map((p) => [p.id, p]));
  const holidays = new Map(db.prepare('SELECT date, name FROM holiday').all().map((r) => [r.date, r.name]));
  const timeOffByPerson = new Map();
  for (const t of db.prepare('SELECT * FROM time_off').all()) {
    if (!timeOffByPerson.has(t.person_id)) timeOffByPerson.set(t.person_id, []);
    timeOffByPerson.get(t.person_id).push(t);
  }
  const bookings = db.prepare(BOOKING_SELECT).all();
  const skillsByPerson = new Map();
  for (const r of db.prepare('SELECT person_id, skill_id FROM person_skill').all()) {
    if (!skillsByPerson.has(r.person_id)) skillsByPerson.set(r.person_id, new Set());
    skillsByPerson.get(r.person_id).add(r.skill_id);
  }
  const weekCache = new Map();
  const world = {
    today: ctx.today(),
    currentWeek: ctx.currentWeek(),
    people,
    peopleById,
    holidays,
    timeOffByPerson,
    bookings,
    skillsByPerson,
    /** calc.weekCapacity for a person (cached per person and week). */
    week(personId, monday) {
      const key = `${personId}|${monday}`;
      if (!weekCache.has(key)) {
        const person = peopleById.get(personId);
        weekCache.set(key, calc.weekCapacity(person, monday, holidays, timeOffByPerson.get(personId) || []));
      }
      return weekCache.get(key);
    },
  };
  return world;
}

function bookingsOfPerson(world, personId, bookings = world.bookings) {
  return bookings.filter((b) => b.person_id === personId);
}

/**
 * A person's week: capacity, the bookings that cover it (lost projects left
 * out) with their minutes, and the section 6 totals and status.
 */
function personWeek(world, personId, monday, bookings = world.bookings) {
  const info = world.week(personId, monday);
  const lines = bookingsOfPerson(world, personId, bookings)
    .filter((b) => calc.countsOnSchedule(b.project_status) && calc.bookingCoversWeek(b, monday))
    .map((b) => ({ booking: b, minutes: calc.bookingMinutesInWeek(b, monday, info.available_days), tentative: !!b.tentative }));
  const totals = calc.weekTotals(info.capacity, lines);
  return { ...totals, week: monday, days: info.days, available_days: info.available_days, lines };
}

/** The Mondays from first to last, inclusive. */
function mondaysBetween(first, last) {
  const out = [];
  for (let w = first; w <= last; w = dates.addDays(w, 7)) out.push(w);
  return out;
}

/** A booking's minutes over all its weeks (lost or not; used by the budget arithmetic). */
function bookingTotalMinutes(world, booking) {
  let total = 0;
  for (const w of mondaysBetween(booking.first_week, booking.last_week)) {
    const avail = booking.unit === 'per_day' ? world.week(booking.person_id, w).available_days : 0;
    total += calc.bookingMinutesInWeek(booking, w, avail);
  }
  return total;
}

/** Section 7: a phase's confirmed, tentative and booked minutes over all its bookings, then the budget arithmetic. */
function phaseTotals(world, phase, bookings = world.bookings) {
  let confirmed = 0;
  let tentative = 0;
  for (const b of bookings) {
    if (b.phase_id !== phase.id) continue;
    const m = bookingTotalMinutes(world, b);
    if (b.tentative) tentative += m;
    else confirmed += m;
  }
  return calc.phaseBudget(phase.budget_minutes, confirmed, tentative);
}

/** Active people on the schedule, sorted by name, optionally with one skill. */
function scheduledPeople(world, skillId) {
  return world.people
    .filter((p) => p.active && p.on_schedule)
    .filter((p) => !skillId || (world.skillsByPerson.get(p.id) || new Set()).has(skillId))
    .sort(byName);
}

function weeklyMinutes(person) {
  return dates.DAY_KEYS.reduce((sum, d) => sum + person[`${d}_minutes`], 0);
}

function cellText(totals) {
  return `${dates.formatHours(totals.booked)}/${dates.formatHours(totals.capacity)}`;
}

/**
 * The Schedule (screen 1): rows for active people on the schedule, one cell
 * per week for 8 weeks from `start`, an 8 weeks cell, and the Team row.
 */
function schedule(ctx, { start, skillId = null, weeksShown = 8 } = {}) {
  const world = loadWorld(ctx);
  const first = start || world.currentWeek;
  const weeks = [];
  for (let i = 0; i < weeksShown; i++) weeks.push(dates.addDays(first, 7 * i));
  const people = scheduledPeople(world, skillId);

  const teamWeeks = weeks.map(() => ({ capacity: 0, confirmed: 0, tentative: 0, booked: 0 }));
  const rows = people.map((p) => {
    const sum = { capacity: 0, confirmed: 0, tentative: 0, booked: 0 };
    const cells = weeks.map((w, i) => {
      const t = personWeek(world, p.id, w);
      for (const k of Object.keys(sum)) {
        sum[k] += t[k];
        teamWeeks[i][k] += t[k];
      }
      return {
        week: w,
        capacity: t.capacity,
        confirmed: t.confirmed,
        tentative: t.tentative,
        booked: t.booked,
        free: t.free,
        status: t.status,
        status_label: calc.statusLabel(t.status),
        text: cellText(t),
      };
    });
    const util = calc.utilizationPct(sum.confirmed, sum.capacity);
    const utilTent = calc.utilizationPct(sum.booked, sum.capacity);
    return {
      person: { id: p.id, name: p.name, title: p.title, email: p.email },
      subtitle: [p.title, `${dates.formatHours(weeklyMinutes(p))} h a week`].filter(Boolean).join(' · '),
      cells,
      eight_weeks: {
        ...sum,
        utilization: util,
        utilization_with_tentative: utilTent,
        has_tentative: sum.tentative > 0,
        text: calc.formatPct(util),
        tentative_text: sum.tentative > 0 ? `${calc.formatPct(utilTent)} with tentative` : '',
      },
    };
  });

  const teamSum = { capacity: 0, confirmed: 0, tentative: 0, booked: 0 };
  const teamCells = teamWeeks.map((t, i) => {
    for (const k of Object.keys(teamSum)) teamSum[k] += t[k];
    const util = calc.utilizationPct(t.confirmed, t.capacity);
    return { week: weeks[i], ...t, utilization: util, text: cellText(t), utilization_text: calc.formatPct(util) };
  });
  const teamUtil = calc.utilizationPct(teamSum.confirmed, teamSum.capacity);
  const teamUtilTent = calc.utilizationPct(teamSum.booked, teamSum.capacity);

  return {
    today: world.today,
    current_week: world.currentWeek,
    start: first,
    weeks: weeks.map((w) => ({ week: w, label: dates.formatWeek(w, world.today), current: w === world.currentWeek })),
    rows,
    team: {
      cells: teamCells,
      eight_weeks: {
        ...teamSum,
        utilization: teamUtil,
        utilization_with_tentative: teamUtilTent,
        text: calc.formatPct(teamUtil),
        tentative_text: `${calc.formatPct(teamUtilTent)} with tentative`,
      },
    },
  };
}

function bookingLineOrder(a, b) {
  return (
    a.booking.project_name.localeCompare(b.booking.project_name, 'en', { sensitivity: 'base' }) ||
    a.booking.phase_position - b.booking.phase_position ||
    a.booking.created_at.localeCompare(b.booking.created_at) ||
    a.booking.id.localeCompare(b.booking.id)
  );
}

/** Week detail (screen 2) for one person and week. */
function weekDetail(ctx, personId, monday) {
  const world = loadWorld(ctx);
  const person = world.peopleById.get(personId);
  if (!person) return null;
  const t = personWeek(world, personId, monday);
  const today = world.today;
  return {
    person: { id: person.id, name: person.name, active: !!person.active, on_schedule: !!person.on_schedule },
    week: monday,
    heading: `${person.name}, week of ${dates.formatWeek(monday, today)}`,
    days: t.days.map((d) => ({ ...d, text: `${dates.formatDate(d.date, today)}: ${d.label}` })),
    capacity: t.capacity,
    capacity_text: `Capacity: ${calc.h(t.capacity)}`,
    bookings: [...t.lines].sort(bookingLineOrder).map((l) => {
      const b = l.booking;
      return {
        id: b.id,
        project_name: b.project_name,
        project_status: b.project_status,
        phase_name: b.phase_name,
        minutes: l.minutes,
        tentative: !!b.tentative,
        unit: b.unit,
        amount: calc.amountLabel(b.unit, b.minutes),
        editable: b.project_status === 'tentative' || b.project_status === 'confirmed',
        text: `${b.project_name} (${b.phase_name}): ${calc.h(l.minutes)} · ${calc.amountLabel(b.unit, b.minutes)} · ${b.tentative ? 'Tentative' : 'Confirmed'}`,
      };
    }),
    confirmed: t.confirmed,
    tentative: t.tentative,
    booked: t.booked,
    free: t.free,
    status: t.status,
    status_label: calc.statusLabel(t.status),
    status_text: calc.statusWithAmount(t),
    booked_text: `Booked: ${calc.h(t.booked)} of ${calc.h(t.capacity)}`,
  };
}

/**
 * Who has time (section 8). Active people on the schedule with the skill (any
 * when skillId is null), over the weeks firstWeek..lastWeek (Mondays, already
 * checked): capacity, confirmed, tentative, free and each week's free hours,
 * sorted by free hours (most first), then name. Reads only.
 */
function whoHasTime(ctx, { skillId = null, firstWeek, lastWeek, countTentative = true }) {
  const world = loadWorld(ctx);
  const weeks = mondaysBetween(firstWeek, lastWeek);
  const skillNames = new Map(ctx.db.prepare('SELECT id, name FROM skill').all().map((r) => [r.id, r.name]));
  const rows = scheduledPeople(world, skillId).map((p) => {
    const a = calc.availability(
      weeks.map((w) => personWeek(world, p.id, w)),
      countTentative
    );
    const skills = [...(world.skillsByPerson.get(p.id) || [])]
      .map((id) => skillNames.get(id))
      .filter(Boolean)
      .sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base' }));
    return {
      person_id: p.id,
      name: p.name,
      title: p.title,
      skills,
      skills_text: skills.join(', '),
      capacity: a.capacity,
      confirmed: a.confirmed,
      tentative: a.tentative,
      free: a.free,
      capacity_text: calc.h(a.capacity),
      confirmed_text: calc.h(a.confirmed),
      tentative_text: calc.h(a.tentative),
      free_text: calc.freeLabel(a.free),
      weeks: a.weeks.map((w) => ({ week: w.week, free: w.free, text: dates.formatHours(w.free) })),
    };
  });
  return {
    first_week: firstWeek,
    last_week: lastWeek,
    count_tentative: !!countTentative,
    weeks: weeks.map((w) => ({ week: w, label: dates.formatWeek(w, world.today) })),
    rows: calc.sortByFree(rows),
  };
}

module.exports = {
  whoHasTime,
  BOOKING_SELECT,
  loadWorld,
  personWeek,
  mondaysBetween,
  bookingTotalMinutes,
  phaseTotals,
  scheduledPeople,
  schedule,
  weekDetail,
  byName,
};
