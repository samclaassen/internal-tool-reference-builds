// Sending the outbox (section 11, R17). Notifications are written as "queued" inside their action's
// transaction; after the commit, flush() sends the new ones and the scheduled job's retry() sends queued or
// failed ones with fewer than 5 attempts.
//
// - No email provider configured: the row is marked "logged" instead of being sent (no send attempt, so
//   attempts stays as it is).
// - Provider configured: each send attempt adds 1 to attempts; success sets "sent" and sent_at, failure sets
//   "failed" and last_error. A failed send never blocks or undoes the action, which has already committed.

export const MAX_ATTEMPTS = 5;

/** The email provider, or null when none is configured. send() resolves on success and throws on failure. */
export function createMailer(emailConfig) {
  if (!emailConfig) return null;
  if (emailConfig.provider === 'resend') {
    return {
      name: 'Resend',
      async send({ to, subject, text }) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: `Bearer ${emailConfig.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: emailConfig.from, to: [to], subject, text }),
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 300);
          throw new Error(`Resend replied ${res.status}${detail ? `: ${detail}` : ''}`);
        }
      },
    };
  }
  return null;
}

export function createOutbox({ db, clock, mailer }) {
  const inFlight = new Set();
  const pending = new Set();

  function markLogged(rows) {
    const upd = db.prepare("UPDATE notification SET status = 'logged' WHERE id = ? AND status IN ('queued', 'failed')");
    let n = 0;
    for (const r of rows) n += upd.run(r.id).changes;
    return n;
  }

  async function sendOne(row) {
    // Claim the row: count the attempt before sending, so a second sender never picks it up.
    const claimed = db.prepare(`UPDATE notification SET attempts = attempts + 1
      WHERE id = ? AND attempts = ? AND status IN ('queued', 'failed')`).run(row.id, row.attempts).changes;
    if (!claimed) return 'skipped';
    try {
      await mailer.send({ to: row.to_email, subject: row.subject, text: row.body });
      db.prepare("UPDATE notification SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?").run(clock.nowIso(), row.id);
      return 'sent';
    } catch (err) {
      const msg = String((err && err.message) || err || 'Send failed').slice(0, 500);
      db.prepare("UPDATE notification SET status = 'failed', last_error = ? WHERE id = ?").run(msg, row.id);
      return 'failed';
    }
  }

  /**
   * Deliver these rows. Without a provider everything happens synchronously (the rows are "logged" before
   * this returns its promise); with a provider the sends run concurrently and the promise resolves when done.
   */
  function deliver(rows) {
    const summary = { logged: 0, sent: 0, failed: 0 };
    const todo = rows.filter((r) => !inFlight.has(r.id));
    if (!mailer) {
      summary.logged = markLogged(todo);
      return Promise.resolve(summary);
    }
    const work = todo.map(async (r) => {
      inFlight.add(r.id);
      try {
        const result = await sendOne(r);
        if (result in summary) summary[result] += 1;
      } finally {
        inFlight.delete(r.id);
      }
    });
    const p = Promise.all(work).then(() => summary);
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  }

  return {
    providerName: mailer ? mailer.name : null,
    /** After an action commits: deliver the notifications nobody has tried yet. */
    flush() {
      const rows = db.prepare("SELECT * FROM notification WHERE status = 'queued' AND attempts = 0 ORDER BY created_at, rowid").all();
      return deliver(rows);
    },
    /** The scheduled job's step 2: queued or failed rows with fewer than 5 attempts. */
    retry() {
      const rows = db.prepare(`SELECT * FROM notification WHERE status IN ('queued', 'failed') AND attempts < ?
        ORDER BY created_at, rowid`).all(MAX_ATTEMPTS);
      return deliver(rows);
    },
    /** Wait for sends that are still running (tests, shutdown). */
    async idle() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}
