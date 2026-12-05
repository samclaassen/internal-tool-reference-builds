'use strict';
// Section 10: every email is written to the outbox (Notification) first, then sent.
// With no email provider configured, the notification is marked "logged" (written to the server log, not sent).
// A notification failure never blocks the action that caused it: delivery runs after the action has committed
// and every error is caught and stored on the notification (status "failed").
const crypto = require('node:crypto');

const newId = () => `ntf-${crypto.randomUUID()}`;

/** Inserts a pending notification. Call inside the action's transaction. Returns the id. */
function queueEmail(db, { kind, to, personId = null, itemId = null, subject, body, at }) {
  const id = newId();
  db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, item_id, subject, body, status, error, created_at, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`).run(id, kind, String(to).toLowerCase(), personId, itemId, subject, body, at);
  return id;
}

/**
 * Delivers pending notifications by id.
 * sender: null (no provider: status "logged") or async ({ to, subject, body }) => void (throws on failure).
 */
async function deliver(db, ids, { sender = null, now = () => new Date().toISOString(), log = null } = {}) {
  for (const id of ids) {
    try {
      const n = db.prepare("SELECT * FROM notification WHERE id = ? AND status = 'pending'").get(id);
      if (!n) continue;
      if (!sender) {
        db.prepare("UPDATE notification SET status = 'logged', error = NULL WHERE id = ?").run(id);
        if (log) log(`[outbox] logged (no email provider): to=${n.to_email} subject=${JSON.stringify(n.subject)}`);
        continue;
      }
      try {
        await sender({ to: n.to_email, subject: n.subject, body: n.body });
        db.prepare("UPDATE notification SET status = 'sent', error = NULL, sent_at = ? WHERE id = ?").run(now(), id);
      } catch (err) {
        db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(err && err.message || err).slice(0, 500), id);
      }
    } catch (err) {
      if (log) log(`[outbox] could not deliver ${id}: ${err && err.message}`);
    }
  }
}

// A pending notification older than this was never delivered (e.g. the server stopped right after the action),
// so the job picks it up as well.
const STUCK_PENDING_MS = 10 * 60 * 1000;

/**
 * Section 10, "Failed sends are retried": called by the scheduled job. Re-delivers failed notifications and
 * pending ones stuck for more than 10 minutes. Returns { count, sent, logged, failed } for those notifications.
 */
async function retryFailed(db, { sender = null, now = () => new Date().toISOString(), log = null, exclude = [] } = {}) {
  const skip = new Set(exclude);
  const cutoff = new Date(new Date(now()).getTime() - STUCK_PENDING_MS).toISOString();
  const ids = db.prepare(`SELECT id FROM notification WHERE status = 'failed' OR (status = 'pending' AND created_at < ?)
    ORDER BY created_at, rowid`).all(cutoff).map((r) => r.id).filter((id) => !skip.has(id));
  if (!ids.length) return { count: 0, sent: 0, logged: 0, failed: 0 };
  // Failed ones go back to pending (the last error stays until a send succeeds), then the normal delivery runs.
  const back = db.prepare("UPDATE notification SET status = 'pending' WHERE id = ? AND status = 'failed'");
  for (const id of ids) back.run(id);
  await deliver(db, ids, { sender, now, log });
  const result = { count: ids.length, sent: 0, logged: 0, failed: 0 };
  const get = db.prepare('SELECT status FROM notification WHERE id = ?');
  for (const id of ids) {
    const st = get.get(id).status;
    if (st in result) result[st] += 1;
  }
  return result;
}

function listNotifications(db, { limit = 500 } = {}) {
  return db.prepare(`SELECT n.*, i.tag AS item_tag FROM notification n LEFT JOIN item i ON i.id = n.item_id
    ORDER BY n.created_at DESC, n.rowid DESC LIMIT ?`).all(limit).map((r) => ({ ...r }));
}

module.exports = { queueEmail, deliver, retryFailed, listNotifications };
