'use strict';
// R9 totals and the Items screen header (items, company value, Ending soon count).
const { warrantyState } = require('./warranty');

function countsTowardValue(item) {
  return item.status !== 'retired' && item.status !== 'lost';
}

function computeTotals(items, today, noticeDays) {
  let companyValueCents = 0;
  let costUnknownCount = 0;
  let endingSoonCount = 0;
  for (const item of items) {
    if (!countsTowardValue(item)) continue;
    if (item.cost_cents == null) costUnknownCount += 1;
    else companyValueCents += item.cost_cents;
    if (warrantyState(item.warranty_end, today, noticeDays).state === 'ending_soon') endingSoonCount += 1;
  }
  return { itemCount: items.length, companyValueCents, costUnknownCount, endingSoonCount };
}

module.exports = { computeTotals, countsTowardValue };
