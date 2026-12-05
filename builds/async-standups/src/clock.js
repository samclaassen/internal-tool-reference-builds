'use strict';
// Section 13: every server-side read of the current time goes through now().
// In development the clock is stored on the server (app_setting "dev_clock")
// and now() returns it; in production now() is the real time.

const { getSetting, setSetting } = require('./db');

const CLOCK_KEY = 'dev_clock';

function createClock(db, { production }) {
  return {
    now() {
      if (!production) {
        const stored = getSetting(db, CLOCK_KEY);
        if (stored) return Date.parse(stored);
      }
      return Date.now();
    },
    set(ms) {
      if (production) throw new Error('The development clock does not exist in production.');
      setSetting(db, CLOCK_KEY, new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    },
  };
}

module.exports = { createClock, CLOCK_KEY };
