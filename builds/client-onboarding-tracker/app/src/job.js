// Section 13: the scheduled job (a platform cron calls /api/cron/tick every hour).
//   1. Digest: at 08:00 team time or later, once per day, one digest per active person with
//      at least one item; queue them and set last_digest_on, all in one transaction. A day the
//      job misses entirely is not sent late.
//   2. Delivery: send queued notifications and retry failed ones (up to 5 attempts in total).

import { randomUUID } from 'node:crypto';
import { tx } from './db.js';
import { zonedParts } from './dates.js';
import { buildDigests, formatDigest } from './digest.js';
import { getSettings, listPeople } from './services.js';

export const DIGEST_HOUR = 8;

/** Step 1. `now` is a Date. Returns { ran, reason, today, time, queued, recipients }. */
export function runDigest(db, now) {
  return tx(db, () => {
    const settings = getSettings(db);
    const tz = settings.time_zone;
    const p = zonedParts(now, tz);
    const today = p.date;
    const time = `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
    const base = { today, time, tz, queued: 0, recipients: [] };
    if (p.hh < DIGEST_HOUR) return { ...base, ran: false, reason: `It is ${time} in ${tz}; the digest goes out at 08:00 or later.` };
    if (settings.last_digest_on && settings.last_digest_on >= today) {
      return { ...base, ran: false, reason: `Today's digest was already sent (last_digest_on ${settings.last_digest_on}).` };
    }
    const digests = buildDigests({
      people: listPeople(db),
      projects: db.prepare('SELECT * FROM project').all().map((r) => ({ ...r })),
      tasks: db.prepare('SELECT * FROM task').all().map((r) => ({ ...r })),
      today,
    });
    const ins = db.prepare(
      `INSERT INTO notification (id, person_id, project_id, subject, body, kind, status, attempts, created_at, sent_at, error)
       VALUES (?, ?, NULL, ?, ?, 'digest', 'queued', 0, ?, NULL, NULL)`,
    );
    const createdAt = now.toISOString();
    const recipients = [];
    for (const d of digests) {
      if (!d.count) continue;
      const { subject, body } = formatDigest(d, today);
      ins.run(randomUUID(), d.person.id, subject, body, createdAt);
      recipients.push(d.person.name);
    }
    db.prepare('UPDATE settings SET last_digest_on = ? WHERE id = 1').run(today);
    return { ...base, ran: true, reason: null, queued: recipients.length, recipients };
  });
}

/** Steps 1 and 2. `now` (a Date) is optional; it defaults to the app clock. */
export async function runJob(db, clock, outbox, { now = null } = {}) {
  const at = now ?? clock.now();
  const digest = runDigest(db, at);
  const delivery = await outbox.deliver({ includeFailed: true, now: at });
  return { now: at.toISOString(), digest, delivery };
}

/** "Job ran at 08:00 on 2026-10-13: 5 digests queued. Delivery: 5 logged." */
export function describeRun(result) {
  const d = result.digest;
  const first = d.ran
    ? `${d.queued} ${d.queued === 1 ? 'digest' : 'digests'} queued${d.recipients.length ? ` (${d.recipients.join(', ')})` : ''}.`
    : `No digest: ${d.reason}`;
  const v = result.delivery;
  const parts = [];
  if (v.sent) parts.push(`${v.sent} sent`);
  if (v.logged) parts.push(`${v.logged} logged`);
  if (v.failed) parts.push(`${v.failed} failed`);
  return `Job ran at ${d.time} on ${d.today} (${d.tz}). ${first} Delivery: ${parts.length ? parts.join(', ') : 'nothing to send'}.`;
}
