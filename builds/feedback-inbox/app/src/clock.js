// Section 13: "now" is read through one function that adds the development clock offset.
import { getMeta, setMeta } from './db.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;

export function createClock(db, { realNow = () => Date.now() } = {}) {
  const offsetMs = () => Number(getMeta(db, 'clock_offset_ms') || 0);
  return {
    // The one function every part of the app uses for the current time.
    now() {
      return new Date(realNow() + offsetMs());
    },
    nowIso() {
      return this.now().toISOString();
    },
    offsetMs,
    advance(ms) {
      if (!Number.isFinite(ms) || ms <= 0) throw new Error('The clock can only move forward.');
      setMeta(db, 'clock_offset_ms', offsetMs() + Math.round(ms));
    },
    resetOffset() {
      setMeta(db, 'clock_offset_ms', 0);
    },
  };
}
