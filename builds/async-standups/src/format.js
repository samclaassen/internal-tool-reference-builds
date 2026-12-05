'use strict';
// R16 display formats.

const { zonedParts, dateInZone, timeInZone, isoWeekday } = require('./tz');

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Wed 14 Oct", with the year added when it isn't currentYear.
function fmtDate(dateStr, currentYear) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const base = `${WEEKDAYS[isoWeekday(dateStr) - 1]} ${d} ${MONTHS[m - 1]}`;
  return currentYear != null && y !== Number(currentYear) ? `${base} ${y}` : base;
}

// Date of an instant in a zone, formatted.
function fmtDateOfInstant(ms, zone, currentYear) {
  return fmtDate(dateInZone(ms, zone), currentYear);
}

// "09:30" (24-hour) of an instant in a zone.
function fmtTime(ms, zone) { return timeInZone(ms, zone); }

// "Mon–Fri" for consecutive runs of three or more, otherwise "Mon, Wed, Fri".
function fmtDays(days) {
  const sorted = [...new Set(days.map(Number))].sort((a, b) => a - b);
  const parts = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    if (j - i >= 2) parts.push(`${WEEKDAYS[sorted[i] - 1]}–${WEEKDAYS[sorted[j] - 1]}`);
    else for (let k = i; k <= j; k++) parts.push(WEEKDAYS[sorted[k] - 1]);
    i = j + 1;
  }
  return parts.join(', ');
}

// Development clock: "Wed 14 Oct 2026, 14:00 UTC".
function fmtClock(ms) {
  const p = zonedParts(ms, 'UTC');
  const date = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  return `${fmtDate(date)} ${p.year}, ${timeInZone(ms, 'UTC')} UTC`;
}

// "Mon–Fri at 09:30, each person's time" / "Mon at 08:00 America/New_York".
function fmtSchedule(standup) {
  const days = fmtDays(standup.days);
  return standup.timing === 'local'
    ? `${days} at ${standup.prompt_time}, each person's time`
    : `${days} at ${standup.prompt_time} ${standup.time_zone}`;
}

// R16 ranges with an en dash: "Mon 12 – Fri 16 Oct", "Fri 30 Oct – Mon 2 Nov".
// One date when start = end. The year follows fmtDate's rule.
function fmtRange(start, end, currentYear) {
  if (start === end) return fmtDate(start, currentYear);
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  const wd = (d) => WEEKDAYS[isoWeekday(d) - 1];
  if (ys !== ye) return `${fmtDate(start, currentYear)} – ${fmtDate(end, currentYear)}`;
  const year = currentYear != null && ys !== Number(currentYear) ? ` ${ys}` : '';
  if (ms === me) return `${wd(start)} ${ds} – ${wd(end)} ${de} ${MONTHS[me - 1]}${year}`;
  return `${wd(start)} ${ds} ${MONTHS[ms - 1]} – ${wd(end)} ${de} ${MONTHS[me - 1]}${year}`;
}

module.exports = { WEEKDAYS, fmtDate, fmtRange, fmtDateOfInstant, fmtTime, fmtDays, fmtClock, fmtSchedule };
