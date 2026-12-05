// Section 11: every "now" read goes through now(), which adds the development clock offset.
// The offset lives in app_state so it survives restarts; "Reset to seed data" sets it back to 0.
import { getState, setState } from './db.js';

const KEY = 'clock_offset_ms';

export function getClockOffset(db) {
  return Number(getState(db, KEY, '0')) || 0;
}

export function setClockOffset(db, ms) {
  setState(db, KEY, Math.round(ms));
}

export function now(db) {
  return Date.now() + getClockOffset(db);
}

// Moves the app clock so that "now" equals the given instant.
export function setClockTo(db, instantMs) {
  setClockOffset(db, instantMs - Date.now());
}

export function advanceClock(db, minutes) {
  setClockOffset(db, getClockOffset(db) + minutes * 60000);
}
