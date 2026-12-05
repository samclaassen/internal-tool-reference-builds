'use strict';
// Section 10: the daily job. It sends the expiry reminders (R5: the owner is
// emailed 3 days before) and, on Mondays from 08:00 team time, the weekly
// digest. Every email goes to the outbox first, then is sent.
//
// The job is safe to run twice (or more, or at the same moment): every email
// carries a dedupe key, and a key can be queued only once (store.queueEmail).
//   - Expiry reminder: one per link, per expiry time, per recipient.
//   - Weekly digest:   one per user, per Monday-to-Sunday week.
const crypto = require('node:crypto');
const { getSettings, writeEvent, queueEmail } = require('./store');
const { tzParts, zonedToUtc, formatDateTime, DAY_MS } = require('./time');
const { dayKey, addDays, startOfDay } = require('./reports');
const { expireDueLinks } = require('./redirect');

const REMINDER_DAYS = 3;
const DIGEST_HOUR = 8; // Monday 08:00 in the Settings time zone
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const pluralize = (n, one, many) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;

// "Oct 18", or "Jan 4, 2027" when the year differs from now's year (team time).
function shortDate(date, tz, now) {
  const sameYear = tzParts(new Date(date), tz).year === tzParts(new Date(now), tz).year;
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
    .format(new Date(date));
}

// "Mon Oct 12" for a team-time day key.
function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
    .format(new Date(Date.UTC(y, m - 1, d, 12)));
}

// ---- Expiry reminders (R5, section 10) ---------------------------------------------

// Active links whose expiry is still ahead but within the next 3 days. A link
// whose expiry was set less than 3 days ahead is reminded at the next run.
function linksExpiringSoon(db, now) {
  const nowIso = new Date(now).toISOString();
  const limitIso = new Date(new Date(now).getTime() + REMINDER_DAYS * DAY_MS).toISOString();
  return db.prepare(`SELECT l.*, u.name AS owner_name, u.email AS owner_email, u.active AS owner_active
    FROM links l JOIN users u ON u.id = l.owner_id
    WHERE l.status = 'active' AND l.expires_at IS NOT NULL AND l.expires_at > ? AND l.expires_at <= ?
    ORDER BY l.expires_at, l.slug`).all(nowIso, limitIso).map((r) => ({ ...r }));
}

// The owner gets the reminder. If the owner has been deactivated (section 13),
// the active admins get it instead, since they can reassign or extend the link.
function reminderRecipients(db, link) {
  if (link.owner_active) return [{ id: link.owner_id, name: link.owner_name, email: link.owner_email, isOwner: true }];
  return db.prepare("SELECT id, name, email FROM users WHERE role = 'admin' AND active = 1 ORDER BY name").all()
    .map((u) => ({ ...u, isOwner: false }));
}

function sendExpiryReminders(app, now, actor) {
  const { db } = app;
  const s = getSettings(db);
  const tz = s.time_zone;
  const base = app.baseUrl();
  const out = { queued: 0, skipped: 0, emails: [] };
  for (const link of linksExpiringSoon(db, now)) {
    const short = `${s.short_domain}/${link.slug}`;
    for (const r of reminderRecipients(db, link)) {
      const subject = `${short} expires on ${shortDate(link.expires_at, tz, now)}`;
      const body = [
        `Hi ${r.name},`,
        '',
        r.isOwner
          ? `Your link ${short} ("${link.title}") expires on ${formatDateTime(link.expires_at, tz)} (${tz}).`
          : `${short} ("${link.title}") expires on ${formatDateTime(link.expires_at, tz)} (${tz}). Its owner, ${link.owner_name}, is no longer active, so this reminder comes to you as an admin.`,
        '',
        `After that, visitors go to ${s.expired_fallback_url} instead of ${link.destination_url}`,
        '',
        `To keep it working, set a later expiry or clear it: ${base}/admin/links/${encodeURIComponent(link.id)}/edit`,
        '',
      ].join('\n');
      const id = queueEmail(app, {
        kind: 'expiry_reminder', to: r.email, subject, body, actor,
        dedupeKey: `expiry_reminder:${link.id}:${link.expires_at}:${r.id}`,
        data: { link_id: link.id, slug: link.slug, expires_at: link.expires_at, user_id: r.id },
      });
      if (id) { out.queued++; out.emails.push({ id, to: r.email, subject }); } else out.skipped++;
    }
  }
  return out;
}

// ---- Weekly digest (section 10) -----------------------------------------------------

// The digest is due from Monday 08:00 team time until Tuesday 08:00, so a job
// that runs once a day at any fixed time sends it exactly once a week. It covers
// the previous Monday 00:00 to Sunday 24:00 (team time). Returns null when no
// digest is due at `now`.
function digestWindow(now, tz) {
  const today = dayKey(now, tz);
  const p = tzParts(new Date(now), tz);
  const monday = addDays(today, -WEEKDAYS.indexOf(p.weekday));
  const [y, m, d] = monday.split('-').map(Number);
  const dueAt = zonedToUtc(y, m, d, DIGEST_HOUR, 0, tz);
  const [ty, tm, td] = addDays(monday, 1).split('-').map(Number);
  const closesAt = zonedToUtc(ty, tm, td, DIGEST_HOUR, 0, tz);
  const t = new Date(now).getTime();
  if (t < dueAt.getTime() || t >= closesAt.getTime()) return null;
  const from = addDays(monday, -7);
  const to = addDays(monday, -1);
  return {
    from, to, // inclusive team-time days (Monday to Sunday)
    since: startOfDay(from, tz).toISOString(), // inclusive
    until: startOfDay(monday, tz).toISOString(), // exclusive
    dueAt: dueAt.toISOString(),
  };
}

// Each user's links with counted clicks or scans in the window (current owner).
function digestRows(db, w) {
  return db.prepare(`SELECT l.id, l.slug, l.title, l.owner_id, l.status,
      sum(k.kind = 'click') AS clicks, sum(k.kind = 'scan') AS scans
    FROM clicks k JOIN links l ON l.id = k.link_id
    WHERE k.counted = 1 AND k.kind IN ('click', 'scan') AND k.at >= ? AND k.at < ?
    GROUP BY l.id
    ORDER BY (sum(k.kind = 'click') + sum(k.kind = 'scan')) DESC, l.slug`).all(w.since, w.until).map((r) => ({ ...r }));
}

// "Your links last week: 2 links, 34 clicks" (scans are named when there are any).
function digestSubject(links) {
  const clicks = links.reduce((n, l) => n + l.clicks, 0);
  const scans = links.reduce((n, l) => n + l.scans, 0);
  const parts = [pluralize(links.length, 'link', 'links'), pluralize(clicks, 'click', 'clicks')];
  if (scans) parts.push(pluralize(scans, 'scan', 'scans'));
  return `Your links last week: ${parts.join(', ')}`;
}

function digestBody(app, user, links, w, s) {
  const lines = links.map((l) => {
    const counts = [pluralize(l.clicks, 'click', 'clicks')];
    if (l.scans) counts.push(pluralize(l.scans, 'scan', 'scans'));
    return `- ${s.short_domain}/${l.slug} (${l.title}): ${counts.join(', ')}${l.status === 'active' ? '' : ` [${l.status}]`}`;
  });
  return [
    `Hi ${user.name},`,
    '',
    `Counted clicks and scans on your links last week, ${dayLabel(w.from)} to ${dayLabel(w.to)} (${s.time_zone}):`,
    '',
    ...lines,
    '',
    'Counts leave out link previews, bots, repeat clicks and visits to expired links.',
    `See your links: ${app.baseUrl()}/admin/links?owner=${encodeURIComponent(user.id)}`,
    '',
  ].join('\n');
}

function sendWeeklyDigests(app, now, actor) {
  const { db } = app;
  const s = getSettings(db);
  const w = digestWindow(now, s.time_zone);
  const out = { due: !!w, week: w ? { from: w.from, to: w.to } : null, queued: 0, skipped: 0, emails: [] };
  if (!w) return out;
  const rows = digestRows(db, w);
  const users = db.prepare('SELECT * FROM users WHERE active = 1 ORDER BY name').all();
  for (const u of users) {
    const links = rows.filter((r) => r.owner_id === u.id);
    if (!links.length) continue; // only users whose links had counted clicks or scans
    const subject = digestSubject(links);
    const id = queueEmail(app, {
      kind: 'weekly_digest', to: u.email, subject, body: digestBody(app, u, links, w, s), actor,
      dedupeKey: `weekly_digest:${u.id}:${w.from}`,
      data: { user_id: u.id, week_from: w.from, week_to: w.to, links: links.map((l) => ({ link_id: l.id, clicks: l.clicks, scans: l.scans })) },
    });
    if (id) { out.queued++; out.emails.push({ id, to: u.email, subject }); } else out.skipped++;
  }
  return out;
}

// ---- The job --------------------------------------------------------------------

// trigger: 'cron' (the HTTP endpoint) or 'dev' (the development button).
function runDailyJob(app, { trigger = 'cron', actor = 'system' } = {}) {
  const now = app.clock.now();
  const expired = expireDueLinks(app); // R5: catch up on links whose expiry has passed
  const reminders = sendExpiryReminders(app, now, actor);
  const digests = sendWeeklyDigests(app, now, actor);
  const summary = {
    ran_at: now.toISOString(),
    trigger,
    expired_links: expired,
    reminders: { queued: reminders.queued, already_sent: reminders.skipped, emails: reminders.emails },
    digests: { due: digests.due, week: digests.week, queued: digests.queued, already_sent: digests.skipped, emails: digests.emails },
  };
  writeEvent(app.db, now.toISOString(), actor, 'daily_job_ran', {
    trigger, expired_links: expired,
    reminders_queued: reminders.queued, reminders_already_sent: reminders.skipped,
    digest_due: digests.due, digest_week: digests.week, digests_queued: digests.queued, digests_already_sent: digests.skipped,
  });
  return summary;
}

function summaryText(sum) {
  const parts = [
    `${pluralize(sum.reminders.queued, 'expiry reminder', 'expiry reminders')} sent`,
    sum.digests.due
      ? `${pluralize(sum.digests.queued, 'weekly digest', 'weekly digests')} sent (week of ${dayLabel(sum.digests.week.from)})`
      : 'no digest due (digests go out Mondays from 08:00 team time)',
  ];
  const again = sum.reminders.already_sent + sum.digests.already_sent;
  if (again) parts.push(`${pluralize(again, 'email', 'emails')} skipped because they were already sent`);
  if (sum.expired_links) parts.push(`${pluralize(sum.expired_links, 'link', 'links')} marked expired`);
  return `Daily job ran: ${parts.join('; ')}.`;
}

// ---- The CRON_SECRET check ---------------------------------------------------------

// The secret can arrive as "Authorization: Bearer <secret>" (what Vercel Cron
// sends), "X-Cron-Secret: <secret>" or a header named "CRON_SECRET" /
// "Cron-Secret". Comparison is constant-time.
function presentedSecret(headers) {
  const auth = String(headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m) return m[1].trim();
  for (const h of ['x-cron-secret', 'cron-secret', 'cron_secret']) {
    if (headers[h]) return String(headers[h]).trim();
  }
  return '';
}

function checkCronSecret(expected, headers) {
  if (!expected) return { ok: false, status: 503, error: 'CRON_SECRET is not set on the server, so the daily job endpoint is turned off.' };
  const got = presentedSecret(headers);
  const a = crypto.createHash('sha256').update(String(expected)).digest();
  const b = crypto.createHash('sha256').update(got).digest();
  if (!got || !crypto.timingSafeEqual(a, b)) return { ok: false, status: 401, error: 'Missing or wrong CRON_SECRET header.' };
  return { ok: true };
}

module.exports = {
  REMINDER_DAYS, DIGEST_HOUR, runDailyJob, sendExpiryReminders, sendWeeklyDigests, digestWindow, digestRows,
  digestSubject, linksExpiringSoon, shortDate, summaryText, checkCronSecret, presentedSecret,
};
