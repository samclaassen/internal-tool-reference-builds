'use strict';
// Section 12 "Sending": delivers outbox rows after the transaction that wrote
// them has committed (R17). A failed send only updates the notification row;
// it never touches the action that queued it.
//
// Email: an injected emailSender({ to, subject, body }) is the provider. With
// none configured (the default), emails are marked "logged" instead of sent.
// Slack: HTTP POST of {"text": "<the post>"} to the standup's saved incoming
// webhook URL, Content-Type application/json, 10-second timeout. HTTP 200 is
// sent; anything else is failed, with last_error set.

const { toIso } = require('./tz');

const MAX_ATTEMPTS = 5;
const SLACK_TIMEOUT_MS = 10000;

// Slack treats &, < and > as control characters in message text.
function slackEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// The webhook URL is a secret: never let it reach last_error or logs.
function scrub(message, url) {
  let m = String(message || '');
  if (url) {
    m = m.split(url).join('[webhook URL]');
    try { const p = new URL(url).pathname; if (p.length > 1) m = m.split(p).join('[webhook path]'); } catch { /* ignore */ }
  }
  return m;
}

function errorText(err, url) {
  if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) return 'Timed out after 10 seconds';
  let m = err && err.message ? err.message : String(err);
  const cause = err && err.cause;
  if (cause) m += `: ${cause.code || cause.message || cause}`;
  return scrub(m, url).slice(0, 200);
}

function createOutbox({ db, clock, fetchImpl = (...a) => globalThis.fetch(...a), emailSender = null, log = null }) {
  const inFlight = new Set();

  const getRow = (id) => db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
  function finish(id, status, error) {
    const nowIso = toIso(clock.now());
    db.prepare(`UPDATE notification SET status = ?, attempts = attempts + 1, last_error = ?, sent_at = ?
      WHERE id = ? AND status IN ('queued','failed')`).run(status, error, status === 'sent' ? nowIso : null, id);
  }

  async function sendSlack(n) {
    const standup = n.standup_id ? db.prepare('SELECT slack_webhook_url FROM standup WHERE id = ?').get(n.standup_id) : null;
    const url = standup && standup.slack_webhook_url;
    if (!url) return finish(n.id, 'failed', 'No Slack webhook is saved for this standup.');
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: slackEscape(n.body) }),
        signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
      });
      let text = '';
      try { text = await res.text(); } catch { /* no body */ }
      if (res.status === 200) return finish(n.id, 'sent', null);
      return finish(n.id, 'failed', scrub(`HTTP ${res.status}: ${String(text).slice(0, 200)}`, url));
    } catch (err) {
      return finish(n.id, 'failed', errorText(err, url));
    }
  }

  async function sendEmail(n) {
    if (!emailSender) {
      // No provider configured: record it as logged instead of sending.
      db.prepare("UPDATE notification SET status = 'logged', last_error = NULL WHERE id = ? AND status IN ('queued','failed')").run(n.id);
      if (log) log(`[outbox] email logged to ${n.to}: ${n.subject}`);
      return;
    }
    try {
      await emailSender({ to: n.to, subject: n.subject, body: n.body });
      finish(n.id, 'sent', null);
    } catch (err) {
      finish(n.id, 'failed', errorText(err).slice(0, 200));
    }
  }

  // Sends one row if it is queued or failed with fewer than 5 attempts and
  // no other send of it is in flight.
  async function sendOne(id) {
    if (inFlight.has(id)) return;
    const n = getRow(id);
    if (!n || !(n.status === 'queued' || n.status === 'failed') || n.attempts >= MAX_ATTEMPTS) return;
    inFlight.add(id);
    try {
      if (n.channel === 'slack') await sendSlack(n);
      else await sendEmail(n);
    } catch (err) {
      if (log) log(`[outbox] send error: ${errorText(err)}`);
    } finally {
      inFlight.delete(id);
    }
  }

  async function deliver(ids) {
    for (const id of ids || []) await sendOne(id);
  }

  // After an action commits: send its notifications, waiting at most waitMs
  // before the response goes out; slower sends finish in the background.
  async function deliverAfterCommit(ids, waitMs = 3000) {
    if (!ids || ids.length === 0) return;
    const p = deliver(ids).catch(() => {});
    let timer;
    await Promise.race([p, new Promise((r) => { timer = setTimeout(r, waitMs); if (timer.unref) timer.unref(); })]);
    clearTimeout(timer);
  }

  // Job step 5: rows that are queued or failed with fewer than 5 attempts.
  async function retryAll() {
    const ids = db.prepare(`SELECT id FROM notification WHERE status IN ('queued','failed') AND attempts < ?
      ORDER BY created_at, rowid`).all(MAX_ATTEMPTS).map((r) => r.id);
    const before = new Map(ids.map((id) => [id, getRow(id).status]));
    await deliver(ids);
    const counts = { attempted: ids.length, sent: 0, logged: 0, failed: 0 };
    for (const id of before.keys()) {
      const r = getRow(id);
      if (r && counts[r.status] !== undefined) counts[r.status]++;
    }
    return counts;
  }

  return { deliver, deliverAfterCommit, retryAll, sendOne, MAX_ATTEMPTS };
}

module.exports = { createOutbox, slackEscape, MAX_ATTEMPTS };
