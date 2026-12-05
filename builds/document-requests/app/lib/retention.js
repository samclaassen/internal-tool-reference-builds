'use strict';
// R7 dates as pure functions.
const { addDays } = require('./engine');
function retentionDates(r, s) {
  const base = r.status === 'completed' ? r.completed_at : r.status === 'cancelled' ? r.cancelled_at : null;
  if (!base) return null;
  const deleteOn = addDays(base.slice(0, 10), s.retention_days);
  return { deleteOn, warnOn: addDays(deleteOn, -7) };
}
function csvCell(v) { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function toCsv(rows) { return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }
module.exports = { retentionDates, toCsv, csvCell };
