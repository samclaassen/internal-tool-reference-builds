'use strict';
// The hourly scheduled job (section 11): reminders (R11), budget checks (R10) and
// retrying failed notifications. Every time read goes through clock.now().
const crypto = require('node:crypto');
const { tx } = require('./db');
const A = require('./admin');
const T = require('./timesheet');
const { queueEmail } = require('./outbox');
const { checkBudgets } = require('./projects');
const { WEEKDAYS, addDays, mondayOf, dateInZone, timeInZone, weekdayIndex, fmtDateShort } = require('./time');
const { fmtHours } = require('./format');

/** R11: the Monday reminder for last week's timesheet goes out from this time (team time). */
const OVERDUE_REMINDER_TIME = '10:00';

function ensureWeekRow(db, personId, monday) {
  const existing = T.getWeek(db, personId, monday);
  if (existing) return existing;
  const id = A.newId('week');
  db.prepare("INSERT INTO week (id, person_id, week_start, status, version) VALUES (?, ?, ?, 'draft', 1)").run(id, personId, monday);
  return T.getWeekById(db, id);
}

function reminderBody(db, person, { kind, monday, entered }) {
  const company = A.getSettings(db).company_name;
  const capacity = person.weekly_capacity_minutes;
  const below = entered < capacity;
  const friday = addDays(monday, 4);
  const lines = [`Hi ${person.name.split(/\s+/)[0]},`, ''];
  if (kind === 'weekly') {
    lines.push(`Please submit your timesheet for the week of ${T.fmtWeekRange(monday)}. It is still a draft.`);
    lines.push(`You can submit it from Friday, ${fmtDateShort(friday)}.`);
  } else {
    lines.push(`Your timesheet for last week (${T.fmtWeekRange(monday)}) is still a draft. Please add any missing time and submit it so your manager can approve it.`);
  }
  lines.push('');
  if (below) {
    lines.push(`So far you have entered ${fmtHours(entered)}, which is below your weekly capacity of ${fmtHours(capacity)}.`);
  } else {
    lines.push(`You have entered ${fmtHours(entered)} (your weekly capacity is ${fmtHours(capacity)}).`);
  }
  lines.push('If you had no hours that week (for example, you were on leave), submit it with a short note instead.');
  lines.push('', `${company} Timesheets`);
  return { body: lines.join('\n'), below };
}

/**
 * R11 reminders. Returns the list of reminders sent.
 * - On reminder_weekday from reminder_time (team time): each active person whose current week is a draft.
 * - On Monday from 10:00: each active person whose previous week is still a draft.
 * week.reminded_on records the day a week was reminded, so nobody gets two reminders for the same week on the same day.
 */
function sendReminders(db, clock) {
  const settings = A.getSettings(db);
  const tz = settings.time_zone;
  const ms = clock.nowMs();
  const today = dateInZone(ms, tz);
  const time = timeInZone(ms, tz);
  const weekday = WEEKDAYS[weekdayIndex(today)];
  const thisMonday = mondayOf(today);
  const due = [];
  if (weekday === settings.reminder_weekday && time >= settings.reminder_time) due.push({ kind: 'weekly', monday: thisMonday });
  if (weekday === 'Monday' && time >= OVERDUE_REMINDER_TIME) due.push({ kind: 'overdue', monday: addDays(thisMonday, -7) });
  const sent = [];
  if (!due.length) return sent;
  const people = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name COLLATE NOCASE, email').all();
  for (const { kind, monday } of due) {
    for (const person of people) {
      const existing = T.getWeek(db, person.id, monday);
      if (existing && existing.status !== 'draft') continue;
      if (existing && existing.reminded_on === today) continue; // one reminder per week per day
      const week = ensureWeekRow(db, person.id, monday);
      const entered = T.weekTotal(db, week.id).m;
      const { body, below } = reminderBody(db, person, { kind, monday, entered });
      db.prepare('UPDATE week SET reminded_on = ? WHERE id = ?').run(today, week.id);
      const notificationId = queueEmail(db, clock, {
        kind: 'reminder',
        person,
        subject: `Please submit your timesheet for the week of ${fmtDateShort(monday)}`,
        body,
      });
      A.logEvent(db, clock, { weekId: week.id, type: 'reminded', data: {
        reminder: kind, person_id: person.id, week_start: monday, entered_minutes: entered,
        capacity_minutes: person.weekly_capacity_minutes, below_capacity: below, notification_id: notificationId,
      } });
      sent.push({ kind, person_id: person.id, name: person.name, week_id: week.id, week_start: monday, entered_minutes: entered, below_capacity: below });
    }
  }
  return sent;
}

/**
 * Run the hourly job once: reminders (R11), budget checks for every budgeted project (R10),
 * then retry failed notifications and deliver everything pending.
 */
async function runJob(db, clock, mailer) {
  const ranAt = clock.nowIso();
  const { reminders, warnings } = tx(db, () => {
    const reminders = sendReminders(db, clock);
    const ids = db.prepare('SELECT id FROM project WHERE budget_minutes IS NOT NULL ORDER BY id').all().map((r) => r.id);
    const warnings = checkBudgets(db, clock, ids);
    return { reminders, warnings };
  });
  // Failed sends are retried by the job.
  const retried = db.prepare("UPDATE notification SET status = 'pending', error = NULL WHERE status = 'failed'").run().changes;
  await mailer.flush();
  const stillFailed = db.prepare("SELECT count(*) AS n FROM notification WHERE status = 'failed'").get().n;
  return { ran_at: ranAt, reminders, budget_warnings: warnings, retried: Number(retried), failed_after_retry: stillFailed };
}

/** The job endpoint's secret check: `X-Cron-Secret: <secret>` or `Authorization: Bearer <secret>`. */
function cronAuthorized(req, secret) {
  if (!secret) return false;
  const auth = String(req.headers.authorization || '');
  const given = String(req.headers['x-cron-secret'] || (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''));
  if (!given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { runJob, sendReminders, cronAuthorized, OVERDUE_REMINDER_TIME };
