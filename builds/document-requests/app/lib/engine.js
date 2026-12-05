'use strict';
// Pure rules: dates, progress, statuses. No database or HTTP here, so they can be unit-tested.

const DAY = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Dates are calendar dates "YYYY-MM-DD" in UTC (the firm's day is the UTC day).
function isoDate(ms) { return new Date(ms).toISOString().slice(0, 10); }
function addDays(dateStr, n) { return isoDate(Date.parse(dateStr + 'T00:00:00Z') + n * DAY); }
function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY); }
function shortDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr.length === 10 ? dateStr + 'T00:00:00Z' : dateStr);
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

function isDoneForClient(item, fileCount) {
  // Done when it has an answer or at least one file. An item sent back with "changes requested"
  // is not done again until the client changes it (answers or uploads again).
  if (item.review === 'changes_requested') return false;
  if (item.kind === 'files') return fileCount > 0;
  return item.answer_text != null && String(item.answer_text).trim() !== '';
}

// items: [{required, review, kind, answer_text, fileCount}]
function progress(items) {
  const req = items.filter((i) => i.required);
  const done = req.filter((i) => isDoneForClient(i, i.fileCount || 0)).length;
  const accepted = req.filter((i) => i.review === 'accepted').length;
  const total = req.length;
  return {
    total, done, accepted,
    clientText: `${done} of ${total} done`,
    staffText: `${accepted} of ${total} accepted (${total ? Math.round((accepted / total) * 100) : 0}%)`,
    allDone: total > 0 ? done === total : true,
    allAccepted: accepted === total,
  };
}

function isOverdue(request, today) {
  return ['sent', 'in_progress'].includes(request.status) && request.due_on && request.due_on < today;
}

const STATUS_ORDER = ['in_progress', 'submitted', 'sent', 'draft', 'completed', 'cancelled'];
const STATUS_LABEL = { draft: 'Draft', sent: 'Sent', in_progress: 'In progress', submitted: 'Submitted', completed: 'Completed', cancelled: 'Cancelled' };

function sortRequests(rows, today) {
  return rows.slice().sort((a, b) => {
    const oa = isOverdue(a, today) ? 0 : 1, ob = isOverdue(b, today) ? 0 : 1;
    if (oa !== ob) return oa - ob;
    const sa = STATUS_ORDER.indexOf(a.status), sb = STATUS_ORDER.indexOf(b.status);
    if (sa !== sb) return sa - sb;
    return String(a.due_on || '').localeCompare(String(b.due_on || '')) || a.number.localeCompare(b.number);
  });
}

function nextNumber(existing) {
  const max = existing.reduce((m, n) => Math.max(m, parseInt(String(n).replace(/\D/g, ''), 10) || 0), 0);
  return 'R-' + String(max + 1).padStart(4, '0');
}

function canSee(staff, request, watcherIds) {
  if (!staff || !staff.active) return false;
  if (staff.role === 'admin') return true;
  return request.owner_id === staff.id || (watcherIds || []).includes(staff.id);
}
function canManage(staff, request) { // send, resend, cancel
  return !!staff && staff.active && (staff.role === 'admin' || request.owner_id === staff.id);
}

module.exports = { DAY, isoDate, addDays, daysBetween, shortDate, isDoneForClient, progress, isOverdue, sortRequests, nextNumber, canSee, canManage, STATUS_LABEL };
