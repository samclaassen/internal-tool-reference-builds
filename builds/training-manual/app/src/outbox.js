'use strict';
// Section 10: every email is written to the outbox (the notification table) first, then sent.
// With no email provider configured (the default), sending sets the status to "logged".
// A provider can be plugged in as ctx.emailTransport: an async function ({to, subject, body, kind})
// that resolves when the email is accepted and throws on failure.
const crypto = require('node:crypto');

function model() {
  return require('./model'); // lazy: model.js also requires this module
}

function newNotificationId() {
  return `n_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// Write one email to the outbox with status "queued". Call flush() afterwards to send it.
function queue(ctx, actorId, { kind, to, subject, body, data }) {
  const id = newNotificationId();
  ctx.db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, error)
    VALUES (?, ?, ?, ?, ?, 'queued', NULL)`).run(id, kind, to, subject, body);
  model().logEvent(ctx, actorId, 'notification.queued', { notification_id: id, kind, to_email: to, subject, ...(data || {}) });
  return id;
}

function providerName(ctx) {
  return ctx.emailTransport ? (ctx.emailTransport.providerName || 'custom') : null;
}

// Send every queued email. Safe to call any number of times: only "queued" rows are picked up, and
// flushes are serialized per app, so two overlapping calls (say, the daily job run twice at once)
// never send the same email twice.
function flush(ctx) {
  const run = (ctx.flushChain || Promise.resolve()).then(() => flushNow(ctx));
  ctx.flushChain = run.catch(() => {});
  return run;
}

async function flushNow(ctx) {
  const rows = ctx.db.prepare("SELECT * FROM notification WHERE status = 'queued' ORDER BY rowid").all();
  const m = model();
  for (const n of rows) {
    if (!ctx.emailTransport) {
      ctx.db.prepare("UPDATE notification SET status = 'logged', error = NULL WHERE id = ? AND status = 'queued'").run(n.id);
      m.logEvent(ctx, null, 'notification.logged', { notification_id: n.id });
      if (ctx.logEmails) console.log(`[outbox] logged (no email provider): to=${n.to_email} subject="${n.subject}"`);
      continue;
    }
    // Re-read: an earlier flush may have handled it already.
    const cur = ctx.db.prepare('SELECT status FROM notification WHERE id = ?').get(n.id);
    if (!cur || cur.status !== 'queued') continue;
    try {
      await ctx.emailTransport({ to: n.to_email, subject: n.subject, body: n.body, kind: n.kind });
      ctx.db.prepare("UPDATE notification SET status = 'sent', error = NULL WHERE id = ?").run(n.id);
      m.logEvent(ctx, null, 'notification.sent', { notification_id: n.id });
    } catch (e) {
      const error = String((e && e.message) || e).slice(0, 500);
      ctx.db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(error, n.id);
      m.logEvent(ctx, null, 'notification.failed', { notification_id: n.id, error });
    }
  }
  return rows.length;
}

// Newest first. The time an email was written comes from its notification.queued event.
function list(ctx, { to, kind, status } = {}) {
  const where = [];
  const args = [];
  if (to) { where.push('n.to_email LIKE ?'); args.push(`%${String(to).toLowerCase()}%`); }
  if (kind) { where.push('n.kind = ?'); args.push(kind); }
  if (status) { where.push('n.status = ?'); args.push(status); }
  return ctx.db.prepare(`SELECT n.*, (SELECT e.at FROM event e WHERE e.type = 'notification.queued'
      AND json_extract(e.data, '$.notification_id') = n.id) AS queued_at
    FROM notification n ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY n.rowid DESC`).all(...args);
}

module.exports = { queue, flush, list, providerName };
