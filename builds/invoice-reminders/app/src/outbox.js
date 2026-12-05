// The outbox (Notification table). Every email is written here first, then sent
// (spec section 10). No real email is sent by this app: with no email provider
// configured, queued emails are marked "logged". A transport can be injected
// (tests use a fake one) to exercise the sent and failed paths.
import { getSettings, newId, writeEvent } from './db.js';

/**
 * Write one email to the outbox. `status` is 'queued' (to be sent by dispatch)
 * or 'held' (R8: the sending switch is off, so it must never reach anyone).
 */
export function writeNotification(db, { at, kind, to, cc = '', subject, body, status = 'queued', actor = 'system', data = {} }) {
  if (!['queued', 'held'].includes(status)) throw new Error(`New outbox emails are queued or held, not ${status}.`);
  const id = newId('ntf');
  db.prepare(`INSERT INTO notification (id, at, kind, to_email, cc, subject, body, status, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`).run(id, at, kind, to, cc, subject, body, status);
  writeEvent(db, { at, actor, type: `notification.${status}`, data: { notification_id: id, kind, to, cc, ...data } });
  return id;
}

/**
 * Send every queued email. A failure is recorded on that email (status failed,
 * with the error) and never throws, so a failed email never blocks an action.
 * Returns counts. Guarded so two overlapping calls in one process don't send twice.
 */
export function createDispatcher(db, { transport = null, clock, log = console } = {}) {
  let running = null;
  async function dispatchOnce() {
    const counts = { sent: 0, logged: 0, failed: 0 };
    const queued = db.prepare("SELECT * FROM notification WHERE status = 'queued' ORDER BY at, id").all();
    if (!queued.length) return counts;
    const settings = getSettings(db);
    const mark = db.prepare('UPDATE notification SET status = ?, error = ? WHERE id = ? AND status = \'queued\'');
    for (const n of queued) {
      const at = clock.nowIso();
      if (!transport) {
        mark.run('logged', null, n.id);
        writeEvent(db, { at, actor: 'system', type: 'notification.logged', data: { notification_id: n.id, reason: 'No email provider is configured.' } });
        counts.logged += 1;
        continue;
      }
      try {
        await transport.send({
          from: `${settings.from_name} <${settings.from_email}>`, replyTo: settings.reply_to,
          to: n.to_email, cc: n.cc, subject: n.subject, body: n.body,
        });
        mark.run('sent', null, n.id);
        writeEvent(db, { at, actor: 'system', type: 'notification.sent', data: { notification_id: n.id } });
        counts.sent += 1;
      } catch (err) {
        const msg = String(err?.message || err).slice(0, 500);
        try {
          mark.run('failed', msg, n.id);
          writeEvent(db, { at, actor: 'system', type: 'notification.failed', data: { notification_id: n.id, error: msg } });
        } catch (e2) { log.error?.(e2); }
        counts.failed += 1;
      }
    }
    return counts;
  }
  return {
    hasTransport: !!transport,
    /** Never rejects. */
    async dispatch() {
      if (running) return running.then(() => ({ sent: 0, logged: 0, failed: 0 }));
      running = dispatchOnce().catch((err) => { log.error?.(err); return { sent: 0, logged: 0, failed: 0, error: String(err?.message || err) }; });
      try { return await running; } finally { running = null; }
    },
  };
}

export const NOTIFICATION_STATUSES = ['queued', 'sent', 'failed', 'logged', 'held'];

export function listOutbox(db, { status = null, limit = 200 } = {}) {
  const where = status && NOTIFICATION_STATUSES.includes(status) ? 'WHERE status = ?' : '';
  const args = where ? [status, limit] : [limit];
  return db.prepare(`SELECT * FROM notification ${where} ORDER BY at DESC, id DESC LIMIT ?`).all(...args);
}

export function outboxCounts(db) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM notification GROUP BY status').all();
  const out = Object.fromEntries(NOTIFICATION_STATUSES.map((s) => [s, 0]));
  for (const r of rows) out[r.status] = r.n;
  out.all = rows.reduce((s, r) => s + r.n, 0);
  return out;
}
