// The one now() function (section 13). Every server-side read of the current time goes through here.
// In development it returns the development clock stored in the database (when set);
// in production it returns the real time and never looks at the development clock.
import { getMeta, setMeta, getSettings } from './db.js';
import { localDate, localTime, zonedToUtcMs, addDays, isoZ } from './time.js';

export const DEV_CLOCK_KEY = 'dev_clock';

export function createClock(db, { dev }) {
  function realNow() {
    return Date.now();
  }

  /** Current moment in milliseconds since the epoch. */
  function nowMs() {
    if (dev) {
      const stored = getMeta(db, DEV_CLOCK_KEY);
      if (stored) return Date.parse(stored);
    }
    return realNow();
  }

  function timeZone() {
    return getSettings(db).time_zone;
  }

  return {
    nowMs,
    /** Current moment as UTC ISO text. */
    nowIso: () => isoZ(nowMs()),
    /** Today's date (YYYY-MM-DD) in the team time zone. */
    today: () => localDate(nowMs(), timeZone()),
    timeZone,
    /** Development only: set the clock to a wall-clock date and time in the team zone. */
    setLocal(dateStr, timeStr) {
      if (!dev) throw new Error('The development clock does not exist in production.');
      setMeta(db, DEV_CLOCK_KEY, isoZ(zonedToUtcMs(dateStr, timeStr, timeZone())));
    },
    /** Development only: move the clock forward one calendar day in the team zone, keeping the time. */
    plusDay() {
      if (!dev) throw new Error('The development clock does not exist in production.');
      const tz = timeZone();
      const ms = nowMs();
      setMeta(db, DEV_CLOCK_KEY, isoZ(zonedToUtcMs(addDays(localDate(ms, tz), 1), localTime(ms, tz), tz)));
    },
  };
}
