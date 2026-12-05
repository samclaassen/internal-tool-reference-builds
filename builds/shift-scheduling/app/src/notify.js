// Outbox (section 10). Every email is written to the notification table first,
// then sent. With no provider configured the status becomes "logged".
// The optional provider is a webhook: set EMAIL_WEBHOOK_URL and each email is
// POSTed to it as JSON {to, subject, body}. A failed send never blocks the
// action that caused it; failed sends are retried by the hourly job.

import { newId } from './db.js';
import { nowIso } from './clock.js';

export function enqueue(db, { kind, to_email, subject, body }) {
  const id = newId('ntf');
  db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, error, created_at, sent_at)
    VALUES (?, ?, ?, ?, ?, 'queued', NULL, ?, NULL)`).run(id, kind, to_email, subject, body, nowIso());
  return id;
}

function providerUrl() {
  return process.env.EMAIL_WEBHOOK_URL || '';
}

async function sendOne(db, n) {
  const url = providerUrl();
  if (!url) {
    db.prepare("UPDATE notification SET status = 'logged', error = NULL WHERE id = ?").run(n.id);
    return 'logged';
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: n.to_email, subject: n.subject, body: n.body }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Provider answered ${res.status}`);
    db.prepare("UPDATE notification SET status = 'sent', error = NULL, sent_at = ? WHERE id = ?").run(nowIso(), n.id);
    return 'sent';
  } catch (e) {
    db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(e.message || e).slice(0, 500), n.id);
    return 'failed';
  }
}

// Send every queued notification. Never throws.
export async function flushQueued(db) {
  try {
    const rows = db.prepare("SELECT * FROM notification WHERE status = 'queued' ORDER BY rowid").all();
    for (const n of rows) await sendOne(db, n);
  } catch (e) {
    console.error('outbox flush failed', e);
  }
}

// Hourly job: retry failed (and any stuck queued) notifications.
export async function retryFailed(db) {
  const rows = db.prepare("SELECT * FROM notification WHERE status IN ('failed', 'queued') ORDER BY rowid").all();
  const counts = { tried: rows.length, sent: 0, logged: 0, failed: 0 };
  for (const n of rows) counts[await sendOne(db, n)]++;
  return counts;
}
