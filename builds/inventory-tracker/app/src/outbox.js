// Email outbox (section 10). Every email is written to the notification table first, inside the
// same transaction as the action that caused it, and delivered after that transaction commits.
// With no email provider configured, emails are logged (status "logged"), not sent.
// A failed email never blocks the action that caused it: delivery errors only mark the row "failed".
import crypto from 'node:crypto';

export const newNotificationId = () => `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

/**
 * Optional provider: Resend's HTTP API, enabled by RESEND_API_KEY and EMAIL_FROM.
 * Returns null when not configured.
 */
export function transportFromEnv(env = process.env, fetchImpl = globalThis.fetch) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return null;
  return {
    name: 'resend',
    async send({ to, subject, body }) {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text: body }),
      });
      if (!res.ok) throw new Error(`Email provider answered ${res.status}.`);
    },
  };
}

export function createOutbox({ db, clock, transport = null, log = (line) => console.log(line) }) {
  const q = (sql) => db.prepare(sql);

  function logEvent(type, data) {
    q('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, NULL, ?, ?)')
      .run(`evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`, clock.nowIso(), type, JSON.stringify(data));
  }

  /** Write one email to the outbox (status queued). Call inside the action's transaction. */
  function enqueue({ kind, to, subject, body, data = {} }) {
    const id = newNotificationId();
    q(`INSERT INTO notification (id, kind, to_email, subject, body, status, error) VALUES (?, ?, ?, ?, ?, 'queued', NULL)`)
      .run(id, kind, String(to).toLowerCase(), subject, body);
    // The notification table has exactly the spec's fields; the time it was written is kept as an event.
    logEvent('email.queued', { notification_id: id, kind, to: String(to).toLowerCase(), ...data });
    return id;
  }

  let delivering = null;

  /**
   * Deliver every queued email. Safe to call any time (after an action commits); never throws.
   * Returns a promise that settles when this round of delivery is done.
   */
  function deliverQueued() {
    const run = async () => {
      const rows = q(`SELECT * FROM notification WHERE status = 'queued' ORDER BY rowid`).all();
      // Rounds are chained (see below), so one process never sends the same row twice.
      for (const n of rows) {
        if (!transport) {
          q(`UPDATE notification SET status = 'logged', error = NULL WHERE id = ?`).run(n.id);
          log(`[email logged, no provider configured] to=${n.to_email} subject="${n.subject}"`);
          continue;
        }
        try {
          await transport.send({ to: n.to_email, subject: n.subject, body: n.body });
          q(`UPDATE notification SET status = 'sent', error = NULL WHERE id = ?`).run(n.id);
        } catch (err) {
          q(`UPDATE notification SET status = 'failed', error = ? WHERE id = ?`).run(String(err && err.message || err).slice(0, 500), n.id);
          try { logEvent('email.failed', { notification_id: n.id, error: String(err && err.message || err).slice(0, 200) }); } catch { /* ignore */ }
        }
      }
    };
    const p = (delivering || Promise.resolve()).then(run).catch((err) => { log(`[email delivery error] ${err && err.message}`); });
    delivering = p;
    return p;
  }

  function list({ limit = 200 } = {}) {
    return q(`SELECT n.*, (SELECT e.at FROM event e WHERE e.type = 'email.queued' AND json_extract(e.data, '$.notification_id') = n.id) AS queued_at
              FROM notification n ORDER BY n.rowid DESC LIMIT ?`).all(limit);
  }

  function get(id) {
    return q(`SELECT n.*, (SELECT e.at FROM event e WHERE e.type = 'email.queued' AND json_extract(e.data, '$.notification_id') = n.id) AS queued_at
              FROM notification n WHERE n.id = ?`).get(id) || null;
  }

  function counts() {
    return Object.fromEntries(q('SELECT status, COUNT(*) AS n FROM notification GROUP BY status').all().map((r) => [r.status, r.n]));
  }

  return { enqueue, deliverQueued, list, get, counts, providerName: transport ? (transport.name || 'custom') : null };
}
