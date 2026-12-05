'use strict';
// All time reads go through clock.now(), which adds the development clock offset (section 11).
const { getMeta, setMeta } = require('./db');
const { dateInTimeZone } = require('./dates');

const DAY_MS = 86400000;

function createClock(db, { dev }) {
  function offsetMs() {
    if (!dev) return 0;
    return Number(getMeta(db, 'clock_offset_ms') || 0);
  }
  return {
    now() {
      return new Date(Date.now() + offsetMs());
    },
    nowIso() {
      return this.now().toISOString();
    },
    today(tz) {
      return dateInTimeZone(this.now().getTime(), tz);
    },
    offsetDays() {
      return Math.round(offsetMs() / DAY_MS);
    },
    moveForwardDays(days) {
      if (!dev) throw new Error('The clock can only be moved in development.');
      setMeta(db, 'clock_offset_ms', offsetMs() + days * DAY_MS);
    },
    resetToRealTime() {
      setMeta(db, 'clock_offset_ms', 0);
    },
  };
}

module.exports = { createClock };
