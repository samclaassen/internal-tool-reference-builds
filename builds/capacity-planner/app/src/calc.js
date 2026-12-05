'use strict';
// Section 6 (capacity and bookings) and the section 7 budget arithmetic, as
// pure functions: no database, no clock. Every screen, the booking preview and
// the save call these (R11). All amounts are integer minutes.

const dates = require('./dates');

const STATUS_LABELS = { over: 'Over', tentative_over: 'Tentative over', off: 'Off' };

/** Hours label: minutes -> "8 h", "37.5 h". */
function h(minutes) {
  return `${dates.formatHours(minutes)} h`;
}

function workingMinutes(person, date) {
  return person[`${dates.weekdayKey(date)}_minutes`] || 0;
}

/** The person's time off covering a date (full days win over part days). */
function timeOffOn(timeOffs, date) {
  let found = null;
  for (const t of timeOffs || []) {
    if (t.start_date <= date && t.end_date >= date) {
      if (t.part_day_minutes == null) return t;
      if (!found || t.part_day_minutes > found.part_day_minutes) found = t;
    }
  }
  return found;
}

function holidayName(holidays, date) {
  if (!holidays) return undefined;
  if (holidays instanceof Map) return holidays.get(date);
  return Object.prototype.hasOwnProperty.call(holidays, date) ? holidays[date] : undefined;
}

/**
 * One day (section 6). The first matching rule decides.
 * person: {mon_minutes..sun_minutes}; holidays: Map date -> name; timeOffs: the person's TimeOff rows.
 * Returns {date, minutes, available, label, rule}.
 */
function dayCapacity(person, date, holidays, timeOffs) {
  const holiday = holidayName(holidays, date);
  if (holiday !== undefined) return { date, minutes: 0, available: false, label: holiday, rule: 'holiday' };
  const working = workingMinutes(person, date);
  if (working === 0) return { date, minutes: 0, available: false, label: 'Not a working day', rule: 'not_working' };
  const off = timeOffOn(timeOffs, date);
  if (off && (off.part_day_minutes == null || off.part_day_minutes >= working)) {
    return { date, minutes: 0, available: false, label: 'Time off', rule: 'time_off' };
  }
  if (off) {
    const left = working - off.part_day_minutes;
    return { date, minutes: left, available: true, label: `${h(left)} (time off ${h(off.part_day_minutes)})`, rule: 'part_day' };
  }
  return { date, minutes: working, available: true, label: h(working), rule: 'working' };
}

/** The seven dates of a week, stepping one calendar day at a time. */
function weekDates(monday) {
  const out = [];
  for (let i = 0; i < 7; i++) out.push(dates.addDays(monday, i));
  return out;
}

/** One week: {week, days, capacity, available_days}. */
function weekCapacity(person, monday, holidays, timeOffs) {
  const days = weekDates(monday).map((d) => dayCapacity(person, d, holidays, timeOffs));
  return {
    week: monday,
    days,
    capacity: days.reduce((sum, d) => sum + d.minutes, 0),
    available_days: days.filter((d) => d.available).length,
  };
}

/** Whether a booking covers a week (first_week <= week <= last_week). */
function bookingCoversWeek(booking, week) {
  return booking.first_week <= week && week <= booking.last_week;
}

/**
 * A booking's minutes in a week, given the person's available days that week.
 * per_week: the booking's minutes whatever the week holds; per_day: minutes x available days.
 * (Whether a lost project counts is decided by the caller with countsOnSchedule.)
 */
function bookingMinutesInWeek(booking, week, availableDays) {
  if (!bookingCoversWeek(booking, week)) return 0;
  if (booking.unit === 'per_week') return booking.minutes;
  return booking.minutes * availableDays;
}

/** A booking counts on the schedule unless its project is lost. */
function countsOnSchedule(projectStatus) {
  return projectStatus !== 'lost';
}

/** Status, first match wins: off, over, tentative_over, or null. */
function weekStatus(capacity, confirmed, booked) {
  if (capacity === 0 && booked === 0) return 'off';
  if (confirmed > capacity) return 'over';
  if (booked > capacity) return 'tentative_over';
  return null;
}

/** Week totals from the capacity and the bookings' minutes ([{minutes, tentative}]). */
function weekTotals(capacity, items) {
  let confirmed = 0;
  let tentative = 0;
  for (const it of items || []) {
    if (it.tentative) tentative += it.minutes;
    else confirmed += it.minutes;
  }
  const booked = confirmed + tentative;
  return { capacity, confirmed, tentative, booked, free: capacity - booked, status: weekStatus(capacity, confirmed, booked) };
}

/** Whole percentage, rounded half up; null when capacity is 0. Add up hours first, then call this. */
function utilizationPct(part, capacity) {
  if (!capacity || capacity <= 0) return null;
  // floor(part * 100 / capacity + 0.5) in integer arithmetic (minutes are integers).
  return Math.floor((200 * part + capacity) / (2 * capacity));
}

/** "52%" or "–" when there is no capacity. */
function formatPct(pct) {
  return pct == null ? '–' : `${pct}%`;
}

function statusLabel(status) {
  return status ? STATUS_LABELS[status] : '';
}

/** Status with its amount (booked - capacity): "Over by 20 h", "Tentative over by 4 h", "Off", or "". */
function statusWithAmount(totals) {
  if (totals.status === 'over') return `Over by ${h(totals.booked - totals.capacity)}`;
  if (totals.status === 'tentative_over') return `Tentative over by ${h(totals.booked - totals.capacity)}`;
  if (totals.status === 'off') return 'Off';
  return '';
}

/** "8 h a day" / "24 h a week". */
function amountLabel(unit, minutes) {
  return `${h(minutes)} ${unit === 'per_day' ? 'a day' : 'a week'}`;
}

/**
 * Section 7 budget arithmetic for one phase.
 * Returns {budget, confirmed, tentative, booked, left, used, flag, left_label}.
 * Without a budget: left/used/flag are null and left_label is "No budget".
 */
function phaseBudget(budgetMinutes, confirmed, tentative) {
  const booked = confirmed + tentative;
  if (budgetMinutes == null) {
    return { budget: null, confirmed, tentative, booked, left: null, used: null, flag: null, left_label: 'No budget' };
  }
  const left = budgetMinutes - booked;
  let flag = null;
  if (confirmed > budgetMinutes) flag = 'over_budget';
  else if (booked > budgetMinutes) flag = 'tentative_over_budget';
  return {
    budget: budgetMinutes,
    confirmed,
    tentative,
    booked,
    left,
    used: utilizationPct(booked, budgetMinutes),
    flag,
    left_label: left < 0 ? `Over by ${h(-left)}` : `${h(left)} left`,
  };
}

const FLAG_LABELS = { over_budget: 'Over budget', tentative_over_budget: 'Tentative over budget' };
const FLAG_RANK = { over_budget: 2, tentative_over_budget: 1 };

function flagLabel(flag) {
  return flag ? FLAG_LABELS[flag] : '';
}

/**
 * A project's totals from its phases' budget results (section 7): budget is the
 * sum of the phases' budgets (null, "No budget", when none has one), booked the
 * sum over all phases, and the flag the worst phase flag.
 */
function projectBudget(phaseResults) {
  let budget = null;
  let confirmed = 0;
  let tentative = 0;
  let flag = null;
  for (const r of phaseResults) {
    if (r.budget != null) budget = (budget || 0) + r.budget;
    confirmed += r.confirmed;
    tentative += r.tentative;
    if (r.flag && (!flag || FLAG_RANK[r.flag] > FLAG_RANK[flag])) flag = r.flag;
  }
  return { budget, confirmed, tentative, booked: confirmed + tentative, flag };
}

// ---- Section 8: Who has time ----

/**
 * One person's availability over several weeks. weeks: [{week, capacity,
 * confirmed, tentative}] (section 6 week totals). free = capacity - confirmed -
 * tentative, or capacity - confirmed when tentative bookings don't count as busy;
 * the same for each week. Hours are added up first.
 */
function availability(weeks, countTentative = true) {
  let capacity = 0;
  let confirmed = 0;
  let tentative = 0;
  const perWeek = weeks.map((w) => {
    capacity += w.capacity;
    confirmed += w.confirmed;
    tentative += w.tentative;
    return { week: w.week, free: w.capacity - w.confirmed - (countTentative ? w.tentative : 0) };
  });
  return { capacity, confirmed, tentative, free: capacity - confirmed - (countTentative ? tentative : 0), weeks: perWeek };
}

/** "24 h free", "0 h free" or "Over by 12 h". */
function freeLabel(minutes) {
  return minutes < 0 ? `Over by ${h(-minutes)}` : `${h(minutes)} free`;
}

/** Most free hours first, then by name. */
function sortByFree(rows) {
  return [...rows].sort(
    (a, b) =>
      b.free - a.free ||
      a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
      a.name.localeCompare(b.name)
  );
}

module.exports = {
  FLAG_LABELS,
  flagLabel,
  projectBudget,
  availability,
  freeLabel,
  sortByFree,
  STATUS_LABELS,
  h,
  workingMinutes,
  timeOffOn,
  dayCapacity,
  weekDates,
  weekCapacity,
  bookingCoversWeek,
  bookingMinutesInWeek,
  countsOnSchedule,
  weekStatus,
  weekTotals,
  utilizationPct,
  formatPct,
  statusLabel,
  statusWithAmount,
  amountLabel,
  phaseBudget,
};
