// Every "now" read goes through now(), which adds the development clock offset
// (section 11). In production the offset is always 0.

let offsetMs = 0;
let enabled = true;

export function now() {
  return new Date(Date.now() + (enabled ? offsetMs : 0));
}

export function nowIso() {
  return now().toISOString();
}

export function getOffsetMs() {
  return enabled ? offsetMs : 0;
}

export function setOffsetMs(ms) {
  offsetMs = Math.round(Number(ms) || 0);
}

export function setClockEnabled(on) {
  enabled = !!on;
}
