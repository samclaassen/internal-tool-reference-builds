// Spec section 11: every "now" read goes through clock.now(), which adds the
// development clock offset. The offset is stored in the dev_clock table so it
// survives restarts; in production it is always 0.
import { ymdInTz, zonedParts, zonedTimeToUtc, addDays } from './dates.js';

export function createClock(db, { dev = true } = {}) {
  const read = () => {
    if (!dev) return 0;
    const row = db.prepare('SELECT offset_ms FROM dev_clock WHERE id = 1').get();
    return row ? Number(row.offset_ms) : 0;
  };
  const write = (ms) => {
    if (!dev) throw new Error('The clock can only be moved in development.');
    db.prepare('INSERT INTO dev_clock (id, offset_ms) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET offset_ms = excluded.offset_ms')
      .run(Math.round(ms));
  };
  const clock = {
    offsetMs: read,
    now: () => new Date(Date.now() + read()),
    nowIso: () => clock.now().toISOString(),
    today: (tz) => ymdInTz(clock.now(), tz),
    /** Set the clock to a wall-clock date and time in the given time zone. */
    setLocal(ymd, hm, tz) {
      const target = zonedTimeToUtc(ymd, hm, tz).getTime();
      write(target - Date.now());
      return clock.now();
    },
    /** Move by whole days, keeping the same local time of day. */
    moveDays(days, tz) {
      const p = zonedParts(clock.now(), tz);
      return clock.setLocal(addDays(p.ymd, days), p.hm, tz);
    },
    setOffset(ms) { write(ms); },
    realTime() { write(0); },
  };
  return clock;
}
