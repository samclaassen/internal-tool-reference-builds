// Section 11: deliver notifications from the outbox (the Notification table).
//
// Actions write rows with status "queued" inside their own transaction. After the action has
// committed, the app calls outbox.kick(), which sends the queued rows; the scheduled job
// (job.js) sends anything still queued and retries failed rows, up to MAX_ATTEMPTS in total.
//
// With no email provider configured, a row is marked "logged" instead of being sent.
// A mailer is any object with `name` and `async send({ to, toName, subject, body, id })` that
// throws on failure. A notification failure never blocks or undoes the action that wrote it:
// delivery runs after commit, each row is updated on its own, and every error is caught.

export const MAX_ATTEMPTS = 5;
export const SEND_TIMEOUT_MS = 15000;

/**
 * The email provider for this environment. None is configured here, so this returns null and
 * every notification is marked "logged". To add one, return a mailer object as described above
 * (for example built on fetch() to the provider's HTTP API, keyed by an environment variable).
 */
export function mailerFromEnv() {
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${ms / 1000}s.`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createOutbox({ db, clock, mailer = null, logger = console, timeoutMs = SEND_TIMEOUT_MS }) {
  let chain = Promise.resolve();

  async function run({ includeFailed, now }) {
    const summary = { attempted: 0, sent: 0, logged: 0, failed: 0 };
    const rows = db.prepare(
      `SELECT n.id, n.status, n.attempts, n.subject, n.body, p.email, p.name
       FROM notification n JOIN person p ON p.id = n.person_id
       WHERE n.status = 'queued' ${includeFailed ? "OR (n.status = 'failed' AND n.attempts < ?)" : ''}
       ORDER BY n.created_at, n.rowid`,
    ).all(...(includeFailed ? [MAX_ATTEMPTS] : []));
    const claim = db.prepare('UPDATE notification SET attempts = attempts + 1 WHERE id = ? AND status = ? AND attempts = ?');
    const done = db.prepare('UPDATE notification SET status = ?, sent_at = ?, error = NULL WHERE id = ?');
    const fail = db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?");
    for (const r of rows) {
      // Claim the row first (attempts + 1) so two runs can never send the same row twice.
      if (Number(claim.run(r.id, r.status, r.attempts).changes) !== 1) continue;
      summary.attempted += 1;
      const at = () => (now ?? clock.now()).toISOString();
      if (!mailer) {
        done.run('logged', at(), r.id);
        summary.logged += 1;
        continue;
      }
      try {
        await withTimeout(Promise.resolve().then(() => mailer.send({ to: r.email, toName: r.name, subject: r.subject, body: r.body, id: r.id })), timeoutMs);
        done.run('sent', at(), r.id);
        summary.sent += 1;
      } catch (e) {
        const message = String(e && e.message ? e.message : e || 'Send failed.').slice(0, 500);
        fail.run(message, r.id);
        summary.failed += 1;
      }
    }
    return summary;
  }

  /** Deliver queued rows (and, with includeFailed, retry failed ones). Runs one at a time. */
  function deliver({ includeFailed = false, now = null } = {}) {
    const next = chain.then(() => run({ includeFailed, now }));
    chain = next.catch(() => {});
    return next;
  }

  /** After commit: send what the action queued. Never throws. */
  function kick() {
    return deliver().catch((e) => {
      logger.error?.('Outbox delivery failed:', e);
      return null;
    });
  }

  return {
    deliver,
    kick,
    idle: () => chain,
    provider: mailer ? mailer.name || 'custom' : null,
  };
}
