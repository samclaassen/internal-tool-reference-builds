'use strict';
// The app context and the one now() function. Every server-side read of the
// current time goes through ctx.now(). In development it returns the clock
// stored on the server (app_setting 'clock') when one is set; in production
// the stored clock is ignored and the real time is used.

const dates = require('./dates');

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createContext({ db, production = false, timeZone = 'America/New_York', emailDomain = 'larkspur.example', emailProvider = null }) {
  const ctx = {
    db,
    production,
    timeZone,
    emailDomain,
    emailProvider,
    /** The single source of the current time. */
    now() {
      if (!production) {
        const row = db.prepare("SELECT value FROM app_setting WHERE key = 'clock'").get();
        if (row) return new Date(row.value);
      }
      return new Date();
    },
    nowIso() {
      return ctx.now().toISOString();
    },
    /** Today's date (YYYY-MM-DD) in the team time zone. */
    today() {
      return dates.zonedParts(ctx.now(), timeZone).date;
    },
    /** Monday of the current week. */
    currentWeek() {
      return dates.mondayOf(ctx.today());
    },
  };
  return ctx;
}

// ---- Development clock (only reachable through the dev toolbar routes) ----

function setClock(ctx, instant) {
  ctx.db
    .prepare("INSERT INTO app_setting (key, value) VALUES ('clock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(instant.toISOString());
}

/** Set the clock to a local date and time in the team time zone. */
function setClockLocal(ctx, dateStr, timeStr) {
  if (!dates.isRealDate(dateStr)) throw new AppError(400, 'Enter a real date.');
  if (!dates.isRealTime(timeStr)) throw new AppError(400, 'Enter a real time.');
  setClock(ctx, dates.zonedToUtc(dateStr, timeStr, ctx.timeZone));
}

/** Move the clock by whole calendar days in the team time zone, keeping the wall time. */
function advanceClock(ctx, days) {
  const local = dates.zonedParts(ctx.now(), ctx.timeZone);
  setClock(ctx, dates.zonedToUtc(dates.addDays(local.date, days), local.time, ctx.timeZone));
}

function clockState(ctx) {
  const now = ctx.now();
  const local = dates.zonedParts(now, ctx.timeZone);
  return {
    now: now.toISOString(),
    today: local.date,
    time: local.time,
    current_week: dates.mondayOf(local.date),
    label: `Today: ${dates.formatDateWithYear(local.date)}`,
  };
}

module.exports = { AppError, createContext, setClock, setClockLocal, advanceClock, clockState };
