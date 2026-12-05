'use strict';
// Section 10 daily job (R6, R8): due-soon, overdue and verification emails, and the Monday digest.
// Every email goes to the outbox first, then is sent. The job is safe to run any number of times:
// each email is keyed (see below) and skipped when an email with the same key was already written.
// The keys live in the append-only event log (notification.queued events), so they can't be lost.
//
//   due_soon      person + subject + due date   once, on the first run on or after due_on - due_soon_days
//   overdue       person + subject + due date   once, on the first run after due_on
//   verification  subject + verified_at          on the first run on or after the review date, then
//                                                again on the first run 7 or more days after the last one
//   digest        manager + date                 on runs on a Monday, to managers whose team has overdue items
const clock = require('./clock');
const m = require('./model');
const outbox = require('./outbox');
const emails = require('./emails');
const { tx } = require('./db');
const { addDays, daysBetween, localDate } = require('./dates');
const { STATUS } = require('./progress');

const KINDS = ['due_soon', 'overdue', 'verification', 'digest'];

function sentBefore(ctx, kind, fields) {
  const where = Object.keys(fields).map((k) => `AND json_extract(data, '$.${k}') = ?`).join(' ');
  return !!ctx.db.prepare(`SELECT 1 FROM event WHERE type = 'notification.queued'
    AND json_extract(data, '$.kind') = ? ${where} LIMIT 1`).get(kind, ...Object.values(fields));
}

// Latest job date on which a verification email was written for this subject and verified_at.
function lastVerificationEmail(ctx, subjectId, verifiedAt) {
  const row = ctx.db.prepare(`SELECT MAX(json_extract(data, '$.job_date')) AS d FROM event WHERE type = 'notification.queued'
    AND json_extract(data, '$.kind') = 'verification' AND json_extract(data, '$.subject_id') = ?
    AND json_extract(data, '$.verified_at') = ?`).get(subjectId, verifiedAt);
  return row ? row.d : null;
}

// Every current assignment that counts for reminders and reports: active people, published subjects.
function currentAssignments(ctx, today) {
  const cache = { today };
  const subjects = new Map();
  const people = new Map();
  const rows = ctx.db.prepare(`SELECT pa.subject_id, pa.person_id, pa.due_on FROM person_assignment pa
    JOIN person p ON p.id = pa.person_id JOIN subject s ON s.id = pa.subject_id
    WHERE p.active = 1 AND s.status = 'published' ORDER BY p.name COLLATE NOCASE, s.title COLLATE NOCASE`).all();
  return rows.map((r) => {
    if (!subjects.has(r.subject_id)) subjects.set(r.subject_id, m.getSubject(ctx, r.subject_id));
    if (!people.has(r.person_id)) people.set(r.person_id, m.getPerson(ctx, r.person_id));
    const subject = subjects.get(r.subject_id);
    return {
      person: people.get(r.person_id), subject, dueOn: r.due_on,
      progress: m.progressFor(ctx, r.person_id, subject, r.due_on, cache),
    };
  });
}

function isMonday(ymd) {
  return new Date(ymd + 'T00:00:00Z').getUTCDay() === 1;
}

// Plan and write this run's emails. Synchronous and inside one transaction, so two runs can't interleave.
function queueDailyEmails(ctx, actorId) {
  const today = clock.today(ctx);
  const settings = m.getSettings(ctx);
  const company = settings.company_name;
  const baseUrl = ctx.baseUrl;
  const soonDays = Number(settings.due_soon_days) || 0;
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const ids = [];
  const queue = (kind, to, msg, data) => {
    ids.push(outbox.queue(ctx, actorId, { kind, to, subject: msg.subject, body: msg.body, data: { ...data, job_date: today } }));
    counts[kind]++;
  };

  tx(ctx.db, () => {
    const items = currentAssignments(ctx, today);

    // R8: learner reminders. Completed training gets none.
    for (const it of items) {
      if (it.progress.completed) continue;
      const key = { subject_id: it.subject.id, person_id: it.person.id, due_on: it.dueOn };
      const args = { person: it.person, subject: it.subject, dueOn: it.dueOn, today, company, baseUrl };
      if (today > it.dueOn) {
        if (!sentBefore(ctx, 'overdue', key)) queue('overdue', it.person.email, emails.overdue(args), key);
      } else if (today >= addDays(it.dueOn, -soonDays)) {
        // (After the dev clock moves backwards, an overdue email for this due date means it's too late.)
        if (!sentBefore(ctx, 'due_soon', key) && !sentBefore(ctx, 'overdue', key)) queue('due_soon', it.person.email, emails.dueSoon(args), key);
      }
    }

    // R6: owners are emailed when a published subject falls due for verification, then weekly.
    const tz = clock.timeZone(ctx);
    for (const s of ctx.db.prepare("SELECT * FROM subject WHERE status = 'published' ORDER BY title COLLATE NOCASE").all()) {
      if (!m.needsReview(ctx, s, today)) continue;
      const owner = m.getPerson(ctx, s.owner_id);
      if (!owner || !owner.active) continue; // deactivated people drop out of reminders (section 13)
      const last = lastVerificationEmail(ctx, s.id, s.verified_at);
      if (last && daysBetween(last, today) < 7) continue;
      const msg = emails.verificationDue({
        owner, subject: s, verifiedOn: localDate(new Date(s.verified_at), tz), dueOn: m.verificationDueOn(ctx, s),
        today, baseUrl, reminder: !!last,
      });
      queue('verification', owner.email, msg, { subject_id: s.id, person_id: owner.id, verified_at: s.verified_at });
    }

    // R8: the Monday digest, to each manager with overdue items among their direct reports.
    if (isMonday(today)) {
      const managers = ctx.db.prepare(`SELECT DISTINCT mgr.* FROM person mgr JOIN person p ON p.manager_id = mgr.id
        WHERE mgr.active = 1 AND p.active = 1 ORDER BY mgr.name COLLATE NOCASE`).all();
      for (const manager of managers) {
        const team = items.filter((it) => it.person.manager_id === manager.id);
        const overdueItems = team.filter((it) => it.progress.status === STATUS.OVERDUE);
        if (!overdueItems.length) continue;
        const key = { manager_id: manager.id, digest_date: today };
        if (sentBefore(ctx, 'digest', key)) continue;
        const signatureItems = team.filter((it) => it.progress.status === STATUS.NEEDS_SIGNATURE);
        const msg = emails.digest({ manager, overdueItems, signatureItems, today, baseUrl });
        queue('digest', manager.email, msg, {
          ...key, person_id: manager.id, overdue: overdueItems.length, needs_signature: signatureItems.length,
        });
      }
    }

    m.logEvent(ctx, actorId, 'job.daily_run', { date: today, counts });
  });
  return { date: today, counts, total: ids.length, notificationIds: ids };
}

// Run the daily job: write the emails, then send everything queued.
async function runDailyJob(ctx, { actorId = null } = {}) {
  const result = queueDailyEmails(ctx, actorId);
  await outbox.flush(ctx);
  return result;
}

function summary(result) {
  const c = result.counts;
  if (!result.total) return `Daily job ran for ${result.date}: no new emails.`;
  const parts = [];
  if (c.due_soon) parts.push(`${c.due_soon} due soon`);
  if (c.overdue) parts.push(`${c.overdue} overdue`);
  if (c.verification) parts.push(`${c.verification} verification`);
  if (c.digest) parts.push(`${c.digest} digest${c.digest === 1 ? '' : 's'}`);
  return `Daily job ran for ${result.date}: ${result.total} email${result.total === 1 ? '' : 's'} (${parts.join(', ')}).`;
}

module.exports = { runDailyJob, queueDailyEmails, currentAssignments, summary, isMonday, KINDS };
