'use strict';
// Section 11: the scheduled job. It is meant to be called every hour (POST/GET /cron/hourly with the CRON_SECRET
// header); in development the "Run job now" control calls it with the development clock. Each run:
//   1. warranty reminders (R8): once per item and warranty_end, when the item is Ending soon;
//   2. asset check reminders (R10): one per person, seven days after the open check started;
//   3. retries failed notifications (section 10).
// Steps 1 and 2 are idempotent, so the hourly calls amount to a daily run: the first run on the day something
// becomes due does it, later runs find nothing new.
const crypto = require('node:crypto');
const { transaction, getMeta, setMeta } = require('./db');
const repo = require('./repo');
const { warrantyState } = require('./warranty');
const { itemLabel } = require('./names');
const { queueEmail, deliver, retryFailed } = require('./outbox');
const { sendCheckReminders } = require('./checks');
const { formatDate } = require('./dates');
const { STATUS_TEXT } = require('./lifecycle');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthDay = (date) => { const [, m, d] = date.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

const LAST_RUN_KEY = 'last_job_run';

// "Warranty ending Nov 2: NW-0001 MacBook Pro 14 (Lee Park)"; an item nobody holds shows its status instead.
function warrantySubject(item) {
  const who = item.status === 'assigned' && item.holder_name ? item.holder_name : STATUS_TEXT[item.status];
  return `Warranty ending ${monthDay(item.warranty_end)}: ${itemLabel(item)} (${who})`;
}

function warrantyBody(item, { daysLeft, settings, origin }) {
  const left = daysLeft === 0 ? 'today' : `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
  return [
    `The warranty on ${item.tag} ${item.make} ${item.model} ends on ${formatDate(item.warranty_end)} (${left}).`,
    '',
    `Holder: ${item.status === 'assigned' ? `${item.holder_name} (${item.holder_email})` : `nobody, the item is ${STATUS_TEXT[item.status]}`}`,
    `Serial number: ${item.serial_number || 'none'}`,
    `Purchased: ${item.purchase_date ? formatDate(item.purchase_date) : 'unknown'}${item.supplier ? ` from ${item.supplier}` : ''}`,
    `Location: ${item.location || 'not recorded'}`,
    `Open the item: ${origin}/items/${encodeURIComponent(item.tag)}`,
    '',
    `You get this reminder once, ${settings.warranty_notice_days} days or less before the warranty ends.`,
  ].join('\n');
}

/**
 * R8: emails the active IT admins once per item when it is Ending soon (never twice for the same warranty_end).
 * Retired and lost items are skipped; an item already Expired when first seen gets nothing.
 * Call inside the job's transaction. Returns [{ tag, warranty_end, holder_name, notificationIds }].
 */
function sendWarrantyReminders(db, { at, today, settings, origin }) {
  const items = repo.listItems(db).filter((i) => i.warranty_end && i.status !== 'retired' && i.status !== 'lost');
  const admins = repo.listPeople(db).filter((p) => p.is_it_admin && p.active);
  const already = db.prepare(`SELECT 1 FROM event WHERE item_id = ? AND type = 'warranty_reminded'
    AND json_extract(data, '$.warranty_end') = ? LIMIT 1`);
  const insEvent = db.prepare('INSERT INTO event (id, item_id, actor_id, type, data, created_at) VALUES (?, ?, NULL, ?, ?, ?)');
  const out = [];
  for (const item of items) {
    const w = warrantyState(item.warranty_end, today, settings.warranty_notice_days);
    if (w.state !== 'ending_soon') continue;
    if (already.get(item.id, item.warranty_end)) continue;
    const subject = warrantySubject(item);
    const body = warrantyBody(item, { daysLeft: w.daysLeft, settings, origin });
    const notificationIds = admins.map((a) => queueEmail(db, { kind: 'warranty_reminder', to: a.email, personId: a.id, itemId: item.id, subject, body, at }));
    insEvent.run(newId('evt'), item.id, 'warranty_reminded', JSON.stringify({
      warranty_end: item.warranty_end, days_left: w.daysLeft, status: item.status,
      holder_id: item.holder_id || null, holder_name: item.holder_name || null, recipients: admins.map((a) => a.email),
    }), at);
    out.push({ tag: item.tag, warranty_end: item.warranty_end, holder_name: item.holder_name || null, notificationIds });
  }
  return out;
}

function summaryText(s) {
  const parts = [];
  parts.push(s.warranty.length
    ? `warranty reminders for ${s.warranty.map((w) => w.tag).join(', ')} (${s.warranty.reduce((n, w) => n + w.emails, 0)} emails to IT)`
    : 'no warranty reminders');
  parts.push(s.checkReminders.length
    ? `asset check reminders to ${s.checkReminders.map((r) => r.person_name).join(', ')}`
    : 'no asset check reminders');
  parts.push(s.retried.count ? `${s.retried.count} failed email${s.retried.count === 1 ? '' : 's'} retried (${s.retried.failed} still failing)` : 'no failed emails to retry');
  return `Job ran for ${formatDate(s.today)}: ${parts.join('; ')}.`;
}

/**
 * Runs the job once. clock: the app clock (all time reads go through it). origin: absolute base URL for links.
 * sender/log: as for outbox.deliver. Returns the summary, which is also stored as the last run.
 */
async function runJob(db, { clock, origin, sender = null, log = null, trigger = 'cron' }) {
  const at = clock.nowIso();
  const settings = repo.getSettings(db);
  const today = clock.today(settings.time_zone);
  const work = transaction(db, () => ({
    warranty: sendWarrantyReminders(db, { at, today, settings, origin }),
    checkReminders: sendCheckReminders(db, { at, today, settings, origin }),
  }));
  const newIds = [...work.warranty.flatMap((w) => w.notificationIds), ...work.checkReminders.map((r) => r.notificationId)];
  const now = () => clock.nowIso();
  try { await deliver(db, newIds, { sender, now, log }); } catch (err) { if (log) log(`[job] ${err.message}`); }
  let retried = { count: 0, sent: 0, logged: 0, failed: 0 };
  try { retried = await retryFailed(db, { sender, now, log, exclude: newIds }); } catch (err) { if (log) log(`[job] ${err.message}`); }
  const summary = {
    trigger, ran_at: at, today,
    warranty: work.warranty.map((w) => ({ tag: w.tag, warranty_end: w.warranty_end, holder_name: w.holder_name, emails: w.notificationIds.length })),
    checkReminders: work.checkReminders.map((r) => ({ person_id: r.person_id, person_name: r.person_name, tags: r.tags })),
    retried,
    emails_queued: newIds.length,
  };
  summary.text = summaryText(summary);
  setMeta(db, LAST_RUN_KEY, JSON.stringify(summary));
  if (log) log(`[job] ${summary.text}`);
  return summary;
}

function lastJobRun(db) {
  const v = getMeta(db, LAST_RUN_KEY);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

function clearLastJobRun(db) {
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(LAST_RUN_KEY);
}

module.exports = { runJob, sendWarrantyReminders, warrantySubject, summaryText, lastJobRun, clearLastJobRun };
