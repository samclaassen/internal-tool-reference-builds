import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { loadSeed } from '../src/seed.js';
import { zonedTimeToUtc } from '../src/dates.js';

/** A clock whose real time is fixed at `iso` (moves still work as offsets). */
export function fixedClock(iso = '2026-10-13T14:00:00Z') {
  const t = new Date(iso).getTime();
  return createClock({ realNow: () => t });
}

/** Clock fixed at a wall-clock time in New York. */
export function nyClock(date = '2026-10-13', hh = 10, mm = 0) {
  return fixedClock(zonedTimeToUtc(date, hh, mm, 'America/New_York').toISOString());
}

export function seededDb(clock = nyClock()) {
  const db = openDb(':memory:');
  loadSeed(db, clock);
  return { db, clock };
}

export function byEmail(db, key) {
  return { ...db.prepare('SELECT * FROM person WHERE email = ?').get(`${key}@copperline.example`) };
}
