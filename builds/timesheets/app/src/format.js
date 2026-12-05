'use strict';
// Display and parsing helpers for money (integer cents) and durations (integer minutes).

function fmtMoney(cents) {
  if (cents == null) return '';
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${neg ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** R1: hours as decimals with two places, "7.50 h". */
function fmtHours(minutes) {
  return `${(minutes / 60).toFixed(2)} h`;
}

/** Reports: "7:30". */
function fmtHM(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Budgets and capacities: "120 h" when whole, otherwise "7.50 h". */
function fmtHoursShort(minutes) {
  if (minutes == null) return '';
  return minutes % 60 === 0 ? `${minutes / 60} h` : fmtHours(minutes);
}

/** Hours input to minutes for budgets and capacity. Returns null for an
 * unparseable value. Accepts "40", "37.5", "37.50" or "37:30". */
function parseHoursToMinutes(input) {
  const s = String(input).trim().replace(/\s*h$/i, '');
  let m = /^(\d{1,7}):([0-5]\d)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const hundredths = Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
  const minutesTimes100 = hundredths * 60;
  if (minutesTimes100 % 100 !== 0) return NaN; // not a whole number of minutes
  return minutesTimes100 / 100;
}

/** Dollar input ("150", "150.00", "$1,000.5") to integer cents, or null. */
function parseDollarsToCents(input) {
  const s = String(input).trim().replace(/^\$/, '').replace(/,/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
}

module.exports = { fmtMoney, fmtHours, fmtHM, fmtHoursShort, parseHoursToMinutes, parseDollarsToCents };
