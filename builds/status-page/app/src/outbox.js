// Outbox (section 10): every email is written to the outbox first (status queued), then sent.
// With no email provider configured, emails are marked "logged" instead of sent.
// Failed sends are retried by the every-minute job; a failed email never blocks the action that caused it.
// Section 13: three failed send attempts in a row to the same address unsubscribe that address.
import { transaction } from './db.js';
import { newId, parseJson, getSettings, writeEvent } from './model.js';
import { toIso } from './time.js';

export const MAX_ATTEMPTS = 3; // per email: the first send plus two retries by the every-minute job
export const BOUNCE_LIMIT = 3; // failures in a row that unsubscribe an address
export const RETRY_AFTER_MS = 60000;
const CLAIM_MS = 5 * 60000; // a sender holds an email for at most 5 minutes (real time)

// Writes one email to the outbox with status "queued". With a ref (e.g. "update:<id>"), the same
// ref is never written twice to the same address, so every update is emailed once per subscriber.
// Returns the notification id, or null when it was already written.
export function enqueueEmail(db, { kind, to, subject, body, headers = {}, ref = null, at = Date.now() }) {
  const email = String(to).trim().toLowerCase();
  if (ref && db.prepare('SELECT 1 FROM notification_meta WHERE ref = ? AND to_email = ?').get(ref, email)) return null;
  const id = newId('nt');
  db.prepare("INSERT INTO notifications (id, kind, to_email, subject, body, status, error) VALUES (?, ?, ?, ?, ?, 'queued', NULL)").run(
    id,
    kind,
    email,
    subject,
    body,
  );
  db.prepare(
    'INSERT INTO notification_meta (notification_id, created_at, ref, to_email, headers, attempts, last_attempt_at, claimed_until) VALUES (?, ?, ?, ?, ?, 0, NULL, NULL)',
  ).run(id, toIso(at), ref, email, JSON.stringify(headers));
  return id;
}

// ---------- Providers ----------
// A provider is an async function ({from, to, subject, text, headers}) that resolves when the email is
// accepted and throws when it is refused. EMAIL_WEBHOOK_URL configures a generic HTTP provider that
// receives that JSON (with "Authorization: Bearer EMAIL_WEBHOOK_TOKEN" when set). Without it, emails are logged.
export function providerFromEnv(env = process.env) {
  if (!env.EMAIL_WEBHOOK_URL) return null;
  const url = env.EMAIL_WEBHOOK_URL;
  const token = env.EMAIL_WEBHOOK_TOKEN;
  const provider = async (msg) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Email provider answered HTTP ${res.status}`);
  };
  provider.label = `HTTP provider at ${new URL(url).host}`;
  return provider;
}

export function providerLabel(provider) {
  return provider ? provider.label || 'custom provider' : 'none: emails are logged, not sent';
}

// Emails due for delivery: everything queued, plus (from the every-minute job) failed emails that
// have attempts left and whose last attempt was at least a minute ago.
function dueEmails(db, { now, retryFailed }) {
  const rows = db
    .prepare(
      `SELECT n.*, m.headers, m.attempts, m.last_attempt_at, m.claimed_until FROM notifications n
       LEFT JOIN notification_meta m ON m.notification_id = n.id
       WHERE n.status = 'queued' OR (? = 1 AND n.status = 'failed' AND COALESCE(m.attempts, 0) < ?)
       ORDER BY n.rowid`,
    )
    .all(retryFailed ? 1 : 0, MAX_ATTEMPTS);
  return rows.filter((r) => {
    if (r.claimed_until && r.claimed_until > Date.now()) return false;
    if (r.status === 'failed' && r.last_attempt_at && Date.parse(r.last_attempt_at) > now - RETRY_AFTER_MS) return false;
    return true;
  });
}

function ensureMeta(db, row, now) {
  if (row.attempts === null || row.attempts === undefined) {
    db.prepare(
      'INSERT OR IGNORE INTO notification_meta (notification_id, created_at, ref, to_email, headers, attempts) VALUES (?, ?, NULL, ?, ?, 0)',
    ).run(row.id, toIso(now), row.to_email, '{}');
  }
}

// Claims an email for this sender so two senders (a request and the job) never send it twice.
function claim(db, id) {
  const t = Date.now();
  return (
    db
      .prepare('UPDATE notification_meta SET claimed_until = ? WHERE notification_id = ? AND (claimed_until IS NULL OR claimed_until <= ?)')
      .run(t + CLAIM_MS, id, t).changes === 1
  );
}

function fromHeader(settings) {
  if (!settings.from_email) return null;
  return `"${String(settings.page_name).replace(/"/g, "'")}" <${settings.from_email}>`;
}

// Delivers queued emails (and, with retryFailed, retries failed ones).
// With no provider this runs synchronously: every due email is marked "logged" before it returns.
export async function deliverPending(db, { provider = null, now = Date.now(), retryFailed = false, log = null } = {}) {
  const result = { logged: 0, sent: 0, failed: 0, unsubscribed: [] };
  const due = dueEmails(db, { now, retryFailed });
  if (!due.length) return result;

  if (!provider) {
    transaction(db, () => {
      for (const r of due) {
        ensureMeta(db, r, now);
        const changed = db.prepare("UPDATE notifications SET status = 'logged', error = NULL WHERE id = ? AND status IN ('queued', 'failed')").run(r.id).changes;
        if (changed) result.logged++;
      }
    });
    if (log && result.logged) log.log(`[outbox] ${result.logged} email${result.logged === 1 ? '' : 's'} logged (no email provider configured)`);
    return result;
  }

  const from = fromHeader(getSettings(db));
  for (const r of due) {
    ensureMeta(db, r, now);
    if (!claim(db, r.id)) continue;
    const headers = parseJson(r.headers, {});
    let error = null;
    try {
      await provider({ from, to: r.to_email, subject: r.subject, text: r.body, headers });
    } catch (err) {
      error = String(err && err.message ? err.message : err).slice(0, 500) || 'Send failed';
    }
    const unsubscribed = transaction(db, () => {
      db.prepare('UPDATE notification_meta SET attempts = attempts + 1, last_attempt_at = ?, claimed_until = NULL WHERE notification_id = ?').run(
        toIso(now),
        r.id,
      );
      db.prepare('INSERT INTO email_attempts (notification_id, to_email, at, ok, error) VALUES (?, ?, ?, ?, ?)').run(r.id, r.to_email, toIso(now), error ? 0 : 1, error);
      db.prepare('UPDATE notifications SET status = ?, error = ? WHERE id = ?').run(error ? 'failed' : 'sent', error, r.id);
      return error ? unsubscribeAfterBounces(db, r.to_email, now) : false;
    });
    if (error) result.failed++;
    else result.sent++;
    if (unsubscribed) result.unsubscribed.push(r.to_email);
  }
  if (log && (result.sent || result.failed)) log.log(`[outbox] sent ${result.sent}, failed ${result.failed}`);
  return result;
}

// Section 13: three failures in a row unsubscribe the address. Returns true when it did.
export function unsubscribeAfterBounces(db, email, now) {
  const recent = db.prepare('SELECT ok FROM email_attempts WHERE to_email = ? ORDER BY id DESC LIMIT ?').all(email, BOUNCE_LIMIT);
  if (recent.length < BOUNCE_LIMIT || recent.some((a) => a.ok)) return false;
  const sub = db.prepare('SELECT * FROM subscribers WHERE email = ? AND unsubscribed_at IS NULL').get(email);
  if (!sub) return false;
  db.prepare('UPDATE subscribers SET unsubscribed_at = ?, confirm_token = NULL WHERE id = ?').run(toIso(now), sub.id);
  writeEvent(db, {
    at: now,
    actor: 'outbox',
    type: 'subscriber.unsubscribed',
    data: { subscriber_id: sub.id, email, reason: `${BOUNCE_LIMIT} failed emails in a row` },
  });
  return true;
}

// ---------- Reading the outbox ----------
export function listOutbox(db, { q = '', status = '', kind = '', limit = 50, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (q) {
    where.push('(n.to_email LIKE ? OR n.subject LIKE ?)');
    args.push(`%${q}%`, `%${q}%`);
  }
  if (status) {
    where.push('n.status = ?');
    args.push(status);
  }
  if (kind) {
    where.push('n.kind = ?');
    args.push(kind);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM notifications n ${w}`).get(...args).n;
  const rows = db
    .prepare(
      `SELECT n.*, m.created_at, m.headers, m.attempts, m.last_attempt_at FROM notifications n
       LEFT JOIN notification_meta m ON m.notification_id = n.id ${w}
       ORDER BY n.rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map((r) => ({ ...r, headers: parseJson(r.headers, {}) }));
  return { total, rows };
}

export const OUTBOX_KINDS = {
  subscribe_confirm: 'Subscription confirmation',
  incident_update: 'Incident published or updated',
  incident_resolved: 'Incident resolved',
  maintenance_scheduled: 'Maintenance scheduled',
  maintenance_reminder: 'Maintenance reminder',
  maintenance_started: 'Maintenance started',
  maintenance_completed: 'Maintenance completed',
  maintenance_cancelled: 'Maintenance cancelled',
  automation_alert: 'Monitor report to the team',
  team_sign_in: 'Team sign-in link',
};
