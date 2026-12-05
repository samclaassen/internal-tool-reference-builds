'use strict';
// R7: warranty states.
const { daysBetween, formatDate } = require('./dates');

const WARRANTY_STATES = {
  covered: 'Covered',
  ending_soon: 'Ending soon',
  expired: 'Expired',
  none: 'No warranty date',
};

function warrantyState(warrantyEnd, today, noticeDays) {
  if (!warrantyEnd) return { state: 'none', daysLeft: null, label: 'No warranty date' };
  const days = daysBetween(today, warrantyEnd);
  if (days < 0) return { state: 'expired', daysLeft: days, label: `Expired ${formatDate(warrantyEnd)}` };
  if (days <= noticeDays) {
    const left = days === 0 ? 'ends today' : days === 1 ? '1 day' : `${days} days`;
    return { state: 'ending_soon', daysLeft: days, label: `Ending soon (${left})` };
  }
  return { state: 'covered', daysLeft: days, label: `Covered until ${formatDate(warrantyEnd)}` };
}

module.exports = { warrantyState, WARRANTY_STATES };
