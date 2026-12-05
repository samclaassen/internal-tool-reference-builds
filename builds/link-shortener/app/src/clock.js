'use strict';
// Section 11: every "now" read goes through clock.now(), which adds the
// development clock offset. In production the offset is ignored.

function createClock(db, { enabled }) {
  const read = () => {
    const row = db.prepare("SELECT value FROM dev_state WHERE key = 'clock_offset_ms'").get();
    return row ? Number(row.value) || 0 : 0;
  };
  const write = (ms) => {
    db.prepare("INSERT INTO dev_state (key, value) VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(Math.round(ms)));
  };

  return {
    enabled,
    offsetMs() { return enabled ? read() : 0; },
    now() { return new Date(Date.now() + (enabled ? read() : 0)); },
    nowIso() { return this.now().toISOString(); },
    setTo(date) {
      if (!enabled) throw new Error('The development clock is disabled in production.');
      write(new Date(date).getTime() - Date.now());
    },
    forward(ms) {
      if (!enabled) throw new Error('The development clock is disabled in production.');
      if (!(ms > 0)) throw new Error('Move the clock forward by a positive amount.');
      write(read() + ms);
    },
  };
}

module.exports = { createClock };
