// Section 11: every "now" read in the app goes through now(), which adds the
// development clock offset. The offset lives in memory and is reset by /dev/reset.
let offsetMs = 0;

export function now() {
  return new Date(Date.now() + offsetMs);
}

export function nowIso() {
  return now().toISOString();
}

export function advanceClock(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || !Number.isInteger(m)) throw new Error('minutes must be an integer');
  offsetMs += m * 60_000;
  return offsetMinutes();
}

export function resetClock() {
  offsetMs = 0;
}

export function offsetMinutes() {
  return Math.round(offsetMs / 60_000);
}

// ISO timestamp for "now plus/minus some minutes".
export function isoFromNow(minutes) {
  return new Date(now().getTime() + minutes * 60_000).toISOString();
}
