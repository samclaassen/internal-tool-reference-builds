'use strict';
// Section 6 reminders, as pure functions over calendar dates (UTC days).
const { addDays, daysBetween } = require('./engine');

// The reasons a reminder is due on `today`, or [] if none. Ignores the one-a-day and max caps.
function reminderReasons(r, s, today) {
  if (!['sent', 'in_progress'].includes(r.status) || !r.sent_at) return [];
  const sentDay = r.sent_at.slice(0, 10);
  const d = daysBetween(sentDay, today);
  const out = [];
  if (d >= s.reminder_first_after_days && (d - s.reminder_first_after_days) % Math.max(1, s.reminder_every_days) === 0) out.push('schedule');
  if (r.due_on && today === addDays(r.due_on, -s.reminder_before_due_days) && today > sentDay) out.push('before_due');
  if (r.due_on && today === r.due_on && today > sentDay) out.push('due');
  return out;
}

function reminderDue(r, s, today) {
  if ((r.reminders_sent || 0) >= s.max_reminders) return false;
  if (r.last_reminded_on && r.last_reminded_on >= today) return false; // never more than one a day; safe to run twice
  return reminderReasons(r, s, today).length > 0;
}

// The dates reminders would go out on, from `from` to `to`, applying both caps. For previews and tests.
function plannedReminders(r, s, from, to) {
  const out = []; let sent = r.reminders_sent || 0; let last = r.last_reminded_on;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (reminderDue({ ...r, reminders_sent: sent, last_reminded_on: last }, s, d)) { out.push(d); sent++; last = d; }
  }
  return out;
}

function shortLabel(label) { return String(label).split(',')[0].trim(); }

module.exports = { reminderReasons, reminderDue, plannedReminders, shortLabel };
