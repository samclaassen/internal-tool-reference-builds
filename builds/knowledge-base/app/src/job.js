// The scheduled job (section 13). /api/cron/tick and the development toolbar's "Run scheduled job now" both
// call runScheduledJob, which reads the time only through the clock (the development clock in development).
import { timingSafeEqual, createHash } from 'node:crypto';
import { tx, getSettings } from './db.js';
import { getPerson } from './admin-ops.js';
import { trustOf } from './card-ops.js';
import { notifyReviewDue, notifyReviewOverdue } from './notifications.js';
import { formatDate, localDate, localTime, isoZ } from './time.js';

export const DAILY_FROM = '08:00';
export const SEARCH_LOG_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `Authorization: Bearer <CRON_SECRET>`, compared in constant time. No CRON_SECRET means nobody gets in. */
export function cronAuthorized(header, secret) {
  if (!secret || typeof header !== 'string') return false;
  const digest = (s) => createHash('sha256').update(s, 'utf8').digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/** Is the daily work due? 08:00 or later in the team zone, and not yet run on today's date there. */
export function dailyWorkDue({ nowMs, timeZone, lastDailyRunAt }) {
  if (localTime(nowMs, timeZone) < DAILY_FROM) return false;
  if (!lastDailyRunAt) return true;
  return localDate(Date.parse(lastDailyRunAt), timeZone) < localDate(nowMs, timeZone);
}

/** Step 1, in one transaction: due-soon reminders, overdue notices, the SearchLog clean-up, last_daily_run_at. */
function dailyWork(db, clock) {
  return tx(db, () => {
    const timeZone = clock.timeZone();
    const nowMs = clock.nowMs();
    const today = localDate(nowMs, timeZone);
    const out = { review_due: 0, review_overdue: 0, search_logs_deleted: 0 };
    const cards = db.prepare("SELECT * FROM card WHERE status = 'published' ORDER BY number").all();
    const setReminder = db.prepare('UPDATE card SET reminder_sent_for = ? WHERE id = ?');
    const setOverdue = db.prepare('UPDATE card SET overdue_sent_for = ? WHERE id = ?');

    for (const card of cards) {
      const owner = card.owner_id ? getPerson(db, card.owner_id) : null;
      const due = card.verified_until;
      const dueText = due ? formatDate(due, today) : '';

      // Due soon: published, Verified and due soon (section 6), and not yet reminded for this verified_until.
      const t = trustOf(db, card, { today, timeZone });
      if (t.trust === 'verified' && t.dueSoon && due && card.reminder_sent_for !== due) {
        if (notifyReviewDue(db, clock, { owner, card, dueText })) {
          setReminder.run(due, card.id);
          out.review_due += 1;
        }
      }

      // Overdue: an interval, an active owner, today after verified_until, not yet told for this verified_until.
      if (card.review_interval_days && due && owner && owner.active && today > due && card.overdue_sent_for !== due) {
        if (notifyReviewOverdue(db, clock, { owner, card, dueText })) {
          setOverdue.run(due, card.id);
          out.review_overdue += 1;
        }
      }
    }

    out.search_logs_deleted = db.prepare('DELETE FROM search_log WHERE created_at < ?')
      .run(isoZ(nowMs - SEARCH_LOG_DAYS * DAY_MS)).changes;
    db.prepare('UPDATE settings SET last_daily_run_at = ? WHERE id = 1').run(isoZ(nowMs));
    return out;
  });
}

/**
 * Run the job once: the daily work when it is due, then the retries (step 2). Resolves with a summary once
 * every send has finished.
 */
export async function runScheduledJob({ db, clock, outbox }) {
  const settings = getSettings(db);
  const nowMs = clock.nowMs();
  const timeZone = clock.timeZone();
  const summary = {
    ran_at: isoZ(nowMs),
    daily_work: false,
    review_due: 0,
    review_overdue: 0,
    search_logs_deleted: 0,
  };
  if (dailyWorkDue({ nowMs, timeZone, lastDailyRunAt: settings.last_daily_run_at })) {
    Object.assign(summary, dailyWork(db, clock), { daily_work: true });
  }
  const sent = await outbox.retry();
  summary.emails = sent;
  return summary;
}

/** One line for the development toolbar. */
export function describeJobRun(summary, timeZone) {
  const ms = Date.parse(summary.ran_at);
  const when = `${formatDate(localDate(ms, timeZone), localDate(ms, timeZone), { alwaysYear: true })}, ${localTime(ms, timeZone)}`;
  const parts = [];
  if (summary.daily_work) {
    parts.push(`daily work done: ${summary.review_due} due-soon ${summary.review_due === 1 ? 'reminder' : 'reminders'}, ${summary.review_overdue} overdue ${summary.review_overdue === 1 ? 'notice' : 'notices'}, ${summary.search_logs_deleted} old ${summary.search_logs_deleted === 1 ? 'search' : 'searches'} deleted`);
  } else {
    parts.push(`no daily work (it runs once per date, from ${DAILY_FROM})`);
  }
  const e = summary.emails || {};
  parts.push(`emails: ${e.logged || 0} logged, ${e.sent || 0} sent, ${e.failed || 0} failed`);
  return `Scheduled job ran at ${when}: ${parts.join('; ')}.`;
}
