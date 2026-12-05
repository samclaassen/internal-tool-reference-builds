import { getState, setState, getSettings } from './db.js';
import { zonedParts, zonedToUtc, addDays } from './dates.js';

export const DEFAULT_TIME_ZONE = 'America/New_York';

/**
 * Every time read in the app goes through clock.now(), which adds the development
 * clock offset (section 11). In production the offset is always 0.
 */
export function createClock({ db, production, realNow = () => Date.now() }) {
  const getOffset = () => (production ? 0 : Number(getState(db, 'clock_offset_ms') ?? 0));
  const timeZone = () => getSettings(db)?.time_zone || DEFAULT_TIME_ZONE;

  const clock = {
    realNow,
    getOffset,
    timeZone,
    now: () => realNow() + getOffset(),
    nowIso: () => new Date(clock.now()).toISOString(),
    /** Today's calendar date in the team time zone. */
    today: () => zonedParts(clock.now(), timeZone()).date,
    /** Wall-clock parts of "now" in the team time zone. */
    local: () => zonedParts(clock.now(), timeZone()),
    /** The real (offset-free) date in a time zone; the seed day is based on this. */
    realToday: (tz = timeZone()) => zonedParts(realNow(), tz).date,
    setOffset(ms) {
      if (production) throw new Error('The development clock is off in production.');
      setState(db, 'clock_offset_ms', String(Math.round(ms)));
    },
    /** Set the clock so the team-time wall clock shows date + time. */
    setLocal(date, time, tz = timeZone()) {
      clock.setOffset(zonedToUtc(date, time, tz) - realNow());
    },
    /** Same wall-clock time, next calendar day (DST-safe). */
    forwardOneDay() {
      const p = clock.local();
      const time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
      clock.setOffset(zonedToUtc(addDays(p.date, 1), time, timeZone()) - realNow());
    },
  };
  return clock;
}
