import { newId, tx } from '../db.js';

// Outbox (section 10). Every email is written to the notification table first, then sent.
// With no email provider configured (app.mailer is null) the status becomes "logged".
// A notification failure never blocks the action that caused it.

/** Insert one pending notification. draft: { kind, person, onboardingId, subject, body } */
export function queueNotification(db, nowIso, draft) {
  const id = newId('ntf');
  db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, onboarding_id, subject, body, status, error, created_at, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`)
    .run(id, draft.kind, draft.person.email, draft.person.id, draft.onboardingId ?? null, draft.subject, draft.body, nowIso);
  return id;
}

/**
 * Send pending notifications. Without a mailer this runs synchronously (status "logged").
 * With a mailer ({ to, subject, body }) => Promise, a rejection marks the row "failed" with the error.
 */
export async function deliver(app, ids) {
  const { db, clock } = app;
  for (const id of ids) {
    const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
    if (!n || n.status !== 'pending') continue;
    if (!app.mailer) {
      db.prepare("UPDATE notification SET status = 'logged' WHERE id = ? AND status = 'pending'").run(id);
      continue;
    }
    try {
      await app.mailer({ to: n.to_email, subject: n.subject, body: n.body });
      db.prepare("UPDATE notification SET status = 'sent', sent_at = ?, error = NULL WHERE id = ?").run(clock.nowIso(), id);
    } catch (err) {
      db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(err?.message ?? err).slice(0, 500), id);
    }
  }
}

/** Queue drafts in the outbox, then send them. Never throws. Returns the notification ids. */
export function notify(app, drafts) {
  if (!drafts?.length) return [];
  let ids = [];
  try {
    const nowIso = app.clock.nowIso();
    ids = tx(app.db, () => drafts.map((d) => queueNotification(app.db, nowIso, d)));
  } catch (err) {
    console.error('Could not write notifications to the outbox:', err);
    return [];
  }
  deliver(app, ids).catch((err) => console.error('Could not send notifications:', err));
  return ids;
}

// Section 11, step 4: the scheduled job retries failed sends.
export const RETRY_WINDOW_MS = 3 * 86400000; // failed emails are retried for 3 days after they were written
export const STALE_PENDING_MS = 10 * 60000; // a pending email this old was never sent (e.g. a restart) and is retried too

/**
 * Retry failed notifications (and stale pending ones) written within the retry window,
 * except the ids just queued by this job run. Returns { ids, sent, logged, failed }.
 */
export async function retryNotifications(app, { nowMs, exclude = [] }) {
  const { db } = app;
  const windowStart = new Date(nowMs - RETRY_WINDOW_MS).toISOString();
  const staleBefore = new Date(nowMs - STALE_PENDING_MS).toISOString();
  const skip = new Set(exclude);
  const ids = tx(db, () => {
    const rows = db.prepare(`SELECT id, status FROM notification
      WHERE created_at >= ? AND (status = 'failed' OR (status = 'pending' AND created_at < ?))
      ORDER BY created_at, rowid`).all(windowStart, staleBefore).filter((r) => !skip.has(r.id));
    const reset = db.prepare("UPDATE notification SET status = 'pending' WHERE id = ? AND status = 'failed'");
    for (const r of rows) reset.run(r.id);
    return rows.map((r) => r.id);
  });
  await deliver(app, ids);
  return { ids, ...countStatuses(db, ids) };
}

/** { sent, logged, failed, pending } counts for a list of notification ids. */
export function countStatuses(db, ids) {
  const out = { sent: 0, logged: 0, failed: 0, pending: 0 };
  const get = db.prepare('SELECT status FROM notification WHERE id = ?');
  for (const id of ids) {
    const r = get.get(id);
    if (r) out[r.status] += 1;
  }
  return out;
}

export function listNotifications(db, { kind, status } = {}) {
  const where = [];
  const args = [];
  if (kind) { where.push('n.kind = ?'); args.push(kind); }
  if (status) { where.push('n.status = ?'); args.push(status); }
  return db.prepare(`SELECT n.*, p.name AS person_name, nh.name AS new_hire_name
    FROM notification n
    LEFT JOIN person p ON p.id = n.person_id
    LEFT JOIN onboarding o ON o.id = n.onboarding_id
    LEFT JOIN person nh ON nh.id = o.new_hire_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY n.created_at DESC, n.rowid DESC`).all(...args);
}
