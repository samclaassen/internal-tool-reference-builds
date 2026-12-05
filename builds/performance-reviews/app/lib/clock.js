'use strict';
// Section 11: every "now" read goes through clock.now(), which adds the
// development clock offset (stored in app_settings so it survives restarts).
const { localDate } = require('./time');

function createClock(db, { realNow = () => Date.now() } = {}) {
  const get = db.prepare("SELECT value FROM app_settings WHERE key = 'clock_offset_ms'");
  const put = db.prepare("INSERT INTO app_settings (key, value) VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  function offsetMs() {
    const row = get.get();
    return row ? Number(row.value) || 0 : 0;
  }
  function now() { return new Date(realNow() + offsetMs()); }
  return {
    now,
    nowIso: () => now().toISOString(),
    today: () => localDate(now()),
    offsetMs,
    setTo(date) { put.run(String(date.getTime() - realNow())); },
    advanceDays(days) { put.run(String(offsetMs() + Math.round(Number(days) * 86400000))); },
    clear() { put.run('0'); },
  };
}

module.exports = { createClock };
