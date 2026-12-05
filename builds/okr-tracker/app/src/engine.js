'use strict';
// Progress, pace, rounding and value formatting (section 6, R3).
// All arithmetic is exact: values are integer hundredths and progress is a
// rational number (BigInt numerator/denominator). No floats are used for
// decisions or rounding.

const { daysBetween } = require('./time');

function gcd(a, b) {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) { [a, b] = [b, a % b]; }
  return a || 1n;
}

function frac(n, d) {
  n = BigInt(n); d = BigInt(d);
  if (d === 0n) throw new Error('zero denominator');
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

const ZERO = frac(0, 1);
const ONE = frac(1, 1);

function add(a, b) { return frac(a.n * b.d + b.n * a.d, a.d * b.d); }
function sub(a, b) { return frac(a.n * b.d - b.n * a.d, a.d * b.d); }
function cmp(a, b) {
  const l = a.n * b.d, r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
}

/**
 * Key result progress (section 6).
 * Returns { value: fraction in [0,1], exceeded: boolean }.
 */
function krProgress(kr) {
  if (kr.metric === 'milestone') {
    return { value: Number(kr.current_x100) >= 100 ? ONE : ZERO, exceeded: false };
  }
  const start = BigInt(kr.start_x100);
  const target = BigInt(kr.target_x100);
  const current = BigInt(kr.current_x100);
  if (target === start) return { value: ZERO, exceeded: false };
  const raw = frac(current - start, target - start);
  if (cmp(raw, ZERO) < 0) return { value: ZERO, exceeded: false };
  if (cmp(raw, ONE) > 0) return { value: ONE, exceeded: true };
  return { value: raw, exceeded: false };
}

/** Objective progress: plain average of its key results' exact progress. */
function objectiveProgress(krs) {
  if (!krs.length) return ZERO;
  let sum = ZERO;
  for (const kr of krs) sum = add(sum, krProgress(kr).value);
  return frac(sum.n, sum.d * BigInt(krs.length));
}

/** Average of stored basis-point values, as a fraction of 1. */
function averageBp(bps) {
  if (!bps.length) return ZERO;
  const total = bps.reduce((s, b) => s + BigInt(b), 0n);
  return frac(total, 10000n * BigInt(bps.length));
}

/** Whole percent, rounded half up from the exact value (37.5% -> 38). */
function toPercent(f) {
  // round(100 n / d) half up, for n >= 0: floor((200n + d) / 2d)
  const n = f.n, d = f.d;
  if (n < 0n) return -toPercent({ n: -n, d }); // progress is never negative; symmetric fallback
  return Number((200n * n + d) / (2n * d));
}

/** Basis points (1% = 100), rounded half up. Used for final_progress_bp. */
function toBp(f) {
  return Number((20000n * f.n + f.d) / (2n * f.d));
}

/** Score 0.0 to 1.0 with one decimal, from basis points (6875 -> '0.7'). */
function formatScore(bp) {
  const tenths = Math.floor((Number(bp) + 500) / 1000);
  return (tenths / 10).toFixed(1);
}

/** Cycle elapsed: day number and the share of the cycle that has passed. */
function cycleElapsed(cycle, today) {
  const total = daysBetween(cycle.starts_on, cycle.ends_on) + 1;
  let day;
  if (today < cycle.starts_on) day = 0;
  else if (today > cycle.ends_on) day = total;
  else day = daysBetween(cycle.starts_on, today) + 1;
  return { day, total, fraction: frac(day, total), before: today < cycle.starts_on, after: today > cycle.ends_on };
}

/**
 * Pace for a key result: 'done' | 'ahead' | 'on_pace' | 'behind' | null.
 * null means "no pace" (milestones that are not done).
 */
function krPace(kr, elapsedFraction) {
  const { value } = krProgress(kr);
  if (cmp(value, ONE) === 0) return 'done';
  if (kr.metric === 'milestone') return null;
  const tenPoints = frac(1, 10);
  if (cmp(value, add(elapsedFraction, tenPoints)) >= 0) return 'ahead';
  if (cmp(value, sub(elapsedFraction, tenPoints)) < 0) return 'behind';
  return 'on_pace';
}

const PACE_LABELS = { done: 'Done', ahead: 'Ahead', on_pace: 'On pace', behind: 'Behind' };
function paceLabel(p) { return p ? PACE_LABELS[p] : 'No pace'; }

const CONFIDENCE_LABELS = { on_track: 'On track', at_risk: 'At risk', off_track: 'Off track' };
function confidenceLabel(c) { return c ? CONFIDENCE_LABELS[c] : 'No check-in yet'; }

// ---------- values (integer hundredths) ----------

function formatNumberX100(x100, { forceCents = false } = {}) {
  const v = BigInt(x100);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const intPart = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let fracPart = (abs % 100n).toString().padStart(2, '0');
  if (!forceCents) fracPart = fracPart.replace(/0+$/, '');
  return (neg ? '-' : '') + intPart + (fracPart ? '.' + fracPart : '');
}

/** Human display of a stored value for a key result. */
function formatValue(x100, metric, unit) {
  if (x100 === null || x100 === undefined) return '';
  switch (metric) {
    case 'percent': return formatNumberX100(x100) + '%';
    case 'currency': {
      const v = BigInt(x100);
      const cents = (v < 0n ? -v : v) % 100n !== 0n;
      const s = formatNumberX100(v < 0n ? -v : v, { forceCents: cents });
      return (v < 0n ? '-$' : '$') + s;
    }
    case 'milestone': return Number(x100) >= 100 ? 'Done' : 'Not done';
    default: return (formatNumberX100(x100) + (unit ? ' ' + unit : '')).trim();
  }
}

/** Plain value for an input box (no thousands separators). */
function inputValue(x100, metric) {
  if (x100 === null || x100 === undefined || metric === 'milestone') return '';
  return formatNumberX100(x100).replace(/,/g, '');
}

const MAX_ABS_X100 = 100000000000000n; // 1 trillion in hundredths

/**
 * Parse user input into integer hundredths without floats.
 * Accepts "8.5", "8.5%", "$40,000", "40000.00", "-3".
 * Returns { ok: true, value } or { ok: false, error }.
 */
function parseValue(input, metric, label = 'Value') {
  let s = String(input ?? '').trim();
  if (metric === 'currency') s = s.replace(/^(-?)\s*\$/, '$1');
  if (metric === 'percent') s = s.replace(/%$/, '');
  s = s.replace(/,/g, '').replace(/\s+/g, '');
  if (s === '') return { ok: false, error: `${label} is required.` };
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s) || /^(-?)()\.(\d{1,2})$/.exec(s);
  if (!m) {
    if (/^-?\d*\.\d{3,}$/.test(s)) return { ok: false, error: `${label} can have at most 2 decimal places.` };
    return { ok: false, error: `${label} must be a number.` };
  }
  const intPart = BigInt(m[2] || '0');
  const fracPart = BigInt((m[3] || '').padEnd(2, '0') || '0');
  let v = intPart * 100n + fracPart;
  if (m[1] === '-') v = -v;
  if (v > MAX_ABS_X100 || v < -MAX_ABS_X100) return { ok: false, error: `${label} is too large.` };
  return { ok: true, value: Number(v) };
}

module.exports = {
  frac, cmp, add, sub, ZERO, ONE,
  krProgress, objectiveProgress, averageBp, toPercent, toBp, formatScore,
  cycleElapsed, krPace, paceLabel, confidenceLabel, CONFIDENCE_LABELS, PACE_LABELS,
  formatValue, inputValue, parseValue, formatNumberX100,
};
