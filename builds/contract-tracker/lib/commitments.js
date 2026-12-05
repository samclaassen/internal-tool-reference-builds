'use strict';
const D = require('./dates');

// R7: committed value for the next 12 months.
// Window = today through the day before today + 12 months. For each active or ending contract with a value,
// annual_value_cents × (days of the window its current term covers ÷ days in the window); the next term is
// added only when the decision is renew. Evergreen contracts cover the whole window.
function windowOf(today) {
  const end = D.addDays(D.addMonths(today, 12), -1);
  return { start: today, end, days: D.daysBetween(today, end) + 1 };
}
function overlap(aStart, aEnd, bStart, bEnd) { // inclusive dates; aEnd may be null (open)
  const s = aStart > bStart ? aStart : bStart;
  const e = aEnd === null || aEnd > bEnd ? bEnd : aEnd;
  return e < s ? 0 : D.daysBetween(s, e) + 1;
}
function contractCommitment(c, today) {
  if (!['active', 'ending'].includes(c.status) || !c.annual_value_cents) return { cents: 0, days: 0 };
  const w = windowOf(today);
  let days = overlap(c.start_date, c.end_date || null, w.start, w.end);
  if (c.end_date && c.auto_renew && c.decision === 'renew') {
    // the decided roll-over: the next term only (a renew decision covers one renewal)
    days += overlap(D.addDays(c.end_date, 1), D.addMonths(c.end_date, c.renewal_term_months), w.start, w.end);
  }
  return { cents: Math.round(c.annual_value_cents * days / w.days), days, windowDays: w.days };
}
function committedByType(contracts, today) {
  const byType = new Map(); let total = 0;
  for (const c of contracts) {
    const { cents } = contractCommitment(c, today);
    if (!cents) continue;
    byType.set(c.type, (byType.get(c.type) || 0) + cents);
    total += cents;
  }
  return { byType: [...byType.entries()].sort((a, b) => b[1] - a[1]), total, window: windowOf(today) };
}
module.exports = { contractCommitment, committedByType, windowOf };
