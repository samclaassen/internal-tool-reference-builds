'use strict';
// The one clock. Every time read in the app goes through clock.now(), which
// adds the development offset (ignored in production).

function createClock(db, { dev }) {
  function getOffsetMs() {
    if (!dev) return 0;
    const row = db.prepare('SELECT offset_ms FROM dev_clock WHERE id = 1').get();
    return row ? Number(row.offset_ms) : 0;
  }
  function setOffsetMs(ms) {
    if (!dev) throw new Error('The development clock is not available in production');
    db.prepare('INSERT INTO dev_clock (id, offset_ms) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET offset_ms = excluded.offset_ms')
      .run(Math.round(ms));
  }
  function nowMs() { return Date.now() + getOffsetMs(); }
  return {
    dev,
    nowMs,
    now() { return new Date(nowMs()); },
    nowIso() { return new Date(nowMs()).toISOString(); },
    getOffsetMs,
    setOffsetMs,
    /** Set the clock so that now() returns the given instant. */
    setTo(ms) { setOffsetMs(ms - Date.now()); },
    advance(ms) { setOffsetMs(getOffsetMs() + ms); },
  };
}

module.exports = { createClock };
