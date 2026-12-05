// Section 11: every "now" read goes through this clock, which adds the
// development clock offset (stored in app_setting so it survives restarts).

const KEY = 'clock_offset_ms';
const DAY_MS = 24 * 60 * 60 * 1000;

export function createClock(db, { realNow = () => Date.now() } = {}) {
  const read = db.prepare('SELECT value FROM app_setting WHERE key = ?');
  const write = db.prepare(
    'INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  function offsetMs() {
    const row = read.get(KEY);
    return row ? Number(row.value) || 0 : 0;
  }

  return {
    offsetMs,
    /** Current app time as a Date. */
    now() { return new Date(realNow() + offsetMs()); },
    /** Current app time as an ISO 8601 UTC string. */
    nowIso() { return new Date(realNow() + offsetMs()).toISOString(); },
    /** Move the clock forward by ms (never backwards). */
    advance(ms) {
      if (!Number.isFinite(ms) || ms <= 0) throw new Error('The clock can only move forward.');
      write.run(KEY, String(offsetMs() + Math.round(ms)));
    },
    /** Back to the real time. */
    reset() { write.run(KEY, '0'); },
    DAY_MS,
  };
}

export { DAY_MS };
