'use strict';
// Email outbox (section 10). Every email is written to the notification table
// first (status pending), then delivered. With no provider configured the row is
// marked "logged". A delivery failure marks the row "failed" (the hourly job
// retries it in a later phase) and never blocks the action that caused it.
const { newId } = require('./admin');

/** Write one email to the outbox as pending. Returns the notification id, or null if it could not be written. */
function queueEmail(db, clock, { kind, person, subject, body }) {
  try {
    const id = newId('notification');
    db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, subject, body, status, error, created_at, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`).run(id, kind, person.email, person.id, subject, body, clock.nowIso());
    return id;
  } catch (err) {
    // A notification failure never blocks the action that caused it.
    console.error('Could not write email to the outbox:', err.message);
    return null;
  }
}

/** A sender that POSTs JSON to a webhook (EMAIL_WEBHOOK_URL), e.g. an email provider's HTTP API relay. */
function webhookSender(url) {
  return async (msg) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: msg.to_email, subject: msg.subject, text: msg.body }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Email provider answered ${res.status}`);
  };
}

/**
 * Create the mailer. `send(msg)` delivers one email (may be async; throw to fail).
 * With no sender, emails are logged (status "logged").
 */
function createMailer(db, clock, { send = null, log = true } = {}) {
  const inFlight = new Set();
  /** Deliver every pending email. Never throws. */
  async function flush() {
    let rows;
    try {
      rows = db.prepare("SELECT * FROM notification WHERE status = 'pending' ORDER BY created_at, rowid").all();
    } catch (err) {
      console.error('Outbox read failed:', err.message);
      return;
    }
    for (const msg of rows) {
      if (inFlight.has(msg.id)) continue;
      inFlight.add(msg.id);
      try {
        if (!send) {
          db.prepare("UPDATE notification SET status = 'logged', error = NULL WHERE id = ? AND status = 'pending'").run(msg.id);
          if (log) console.log(`[email logged] to ${msg.to_email}: ${msg.subject}`);
        } else {
          try {
            await send(msg);
            db.prepare("UPDATE notification SET status = 'sent', error = NULL, sent_at = ? WHERE id = ?").run(clock.nowIso(), msg.id);
          } catch (err) {
            db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?")
              .run(String(err && err.message ? err.message : err).slice(0, 500), msg.id);
          }
        }
      } catch (err) {
        console.error('Outbox delivery failed:', err.message);
      } finally {
        inFlight.delete(msg.id);
      }
    }
  }
  return { flush, configured: !!send };
}

const listNotifications = (db, { status } = {}) => (status
  ? db.prepare('SELECT * FROM notification WHERE status = ? ORDER BY created_at DESC, rowid DESC').all(status)
  : db.prepare('SELECT * FROM notification ORDER BY created_at DESC, rowid DESC').all());
const getNotification = (db, id) => db.prepare('SELECT * FROM notification WHERE id = ?').get(String(id));

module.exports = { queueEmail, createMailer, webhookSender, listNotifications, getNotification };
