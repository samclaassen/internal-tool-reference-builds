// The one clock. Every date and time calculation in the app reads "now" from here.
// In development the clock can be moved forward or back; the move is stored as an
// offset from the real time (so the app clock keeps ticking) and persisted to a
// small JSON file so it survives restarts and "Reload seed data".

import fs from 'node:fs';
import path from 'node:path';
import { addDays, dateInZone, zonedParts, zonedTimeToUtc } from './dates.js';

export function createClock({ file = null, realNow = () => Date.now(), allowMove = true } = {}) {
  let offsetMs = 0;
  if (file && allowMove) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Number.isFinite(saved.offsetMs)) offsetMs = saved.offsetMs;
    } catch {
      // no saved clock
    }
  }

  function persist() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ offsetMs }, null, 2));
  }

  function guard() {
    if (!allowMove) throw new Error('The clock can only be moved in development.');
  }

  const clock = {
    /** Current app time as a Date. */
    now() {
      return new Date(realNow() + offsetMs);
    },
    nowIso() {
      return clock.now().toISOString();
    },
    /** Today's date (YYYY-MM-DD) in the given IANA time zone. */
    today(tz) {
      return dateInZone(clock.now(), tz);
    },
    offsetMs() {
      return offsetMs;
    },
    isMoved() {
      return offsetMs !== 0;
    },
    /** Move by whole calendar days in the team time zone, keeping the wall-clock time. */
    moveDays(n, tz) {
      guard();
      const now = clock.now();
      const p = zonedParts(now, tz);
      const target = zonedTimeToUtc(addDays(p.date, n), p.hh, p.mm, tz, p.ss);
      offsetMs += target.getTime() - now.getTime();
      persist();
    },
    moveHours(n) {
      guard();
      offsetMs += Number(n) * 3600000;
      persist();
    },
    /** Set the app clock to a wall-clock date and time in the team time zone. */
    setTo(dateStr, hh, mm, tz) {
      guard();
      const target = zonedTimeToUtc(dateStr, hh, mm, tz);
      offsetMs = target.getTime() - realNow();
      persist();
    },
    reset() {
      guard();
      offsetMs = 0;
      persist();
    },
  };
  return clock;
}
