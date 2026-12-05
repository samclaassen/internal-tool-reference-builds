'use strict';
const D = require('./dates');

// Section 6: key dates for a contract.
// Returns { kind: 'notice'|'expiry'|'evergreen', date, label, passed }.
function keyDate(c, today) {
  if (!c.end_date) {
    return { kind: 'evergreen', date: null, label: `Ends with ${c.notice_days} days' notice`, passed: false };
  }
  if (c.auto_renew) {
    const date = D.addDays(c.end_date, -Number(c.notice_days || 0));
    const passed = today > date;
    return { kind: 'notice', date, passed, label: passed ? `Notice deadline already passed (${D.fmt(date)})` : `Notice deadline ${D.fmt(date)}` };
  }
  const days = D.daysBetween(today, c.end_date);
  let label;
  if (days < 0) label = `Ended ${D.fmt(c.end_date)}`;
  else if (days <= 31) label = `Expires in ${days} day${days === 1 ? '' : 's'} (${D.fmt(c.end_date)})`;
  else label = `Expires ${D.fmt(c.end_date)}`;
  return { kind: 'expiry', date: c.end_date, passed: days < 0, label };
}

function noticeDeadline(c) {
  if (!c.end_date || !c.auto_renew) return null;
  return D.addDays(c.end_date, -Number(c.notice_days || 0));
}

// Reminder schedule for the contract's current dates.
function reminderSchedule(c, settings) {
  const kd = noticeDeadline(c);
  if (kd) {
    const days = settings.notice_reminder_days;
    const last = Math.min(...days);
    return days.map((n) => ({ kind: 'notice', days_before: n, for_date: kd, on: D.addDays(kd, -n), cc_admins: n === last }));
  }
  if (c.end_date && !c.auto_renew) {
    return settings.expiry_reminder_days.map((n) => ({ kind: 'expiry', days_before: n, for_date: c.end_date, on: D.addDays(c.end_date, -n), cc_admins: false }));
  }
  return [];
}

module.exports = { keyDate, noticeDeadline, reminderSchedule };
