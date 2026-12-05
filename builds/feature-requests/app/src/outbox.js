import { createHmac, timingSafeEqual } from 'node:crypto';
import { newId } from './util.js';

// Email goes through the Notification table (outbox). Every email is written first,
// then delivered. With no email transport configured the row is marked "logged".
// A failed delivery is recorded on the row and never throws into the caller.

let transport = null; // async-free function (notification) => void; throws on failure

export function setTransport(fn) {
  transport = fn;
}

const SECRET = process.env.APP_SECRET || (process.env.NODE_ENV === 'production'
  ? newId('secret') + newId('secret') // per-process; set APP_SECRET to keep links valid across restarts
  : 'development-only-secret');

export function unsubscribeSig(email) {
  return createHmac('sha256', SECRET).update(`unsubscribe:${email}`).digest('base64url');
}

export function verifyUnsubscribeSig(email, sig) {
  const want = Buffer.from(unsubscribeSig(email));
  const got = Buffer.from(String(sig ?? ''));
  return want.length === got.length && timingSafeEqual(want, got);
}

export function unsubscribeUrl(baseUrl, email) {
  return `${baseUrl}/unsubscribe?email=${encodeURIComponent(email)}&sig=${unsubscribeSig(email)}`;
}

// R9: every email has an unsubscribe link.
// Section 10: every email is written to the outbox first (status "queued"), then sent.
// queueEmail only writes the row, so it can run inside the transaction of the action
// that caused it; deliverAll sends after that transaction has committed.
export function queueEmail(db, { kind, to, subject, body, baseUrl }) {
  const id = newId('ntf');
  const fullBody = `${body}\n\n--\nUnsubscribe from these emails: ${unsubscribeUrl(baseUrl, to)}`;
  db.prepare(
    `INSERT INTO Notification (id, kind, to_email, subject, body, status, error)
     VALUES (?, ?, ?, ?, ?, 'queued', NULL)`
  ).run(id, kind, to, subject, fullBody);
  return id;
}

export function deliverAll(db, ids) {
  for (const id of ids || []) deliver(db, id);
}

export function sendEmail(db, opts) {
  const id = queueEmail(db, opts);
  deliver(db, id);
  return id;
}

export function deliver(db, id) {
  const n = db.prepare('SELECT * FROM Notification WHERE id = ?').get(id);
  if (!n || n.status !== 'queued') return;
  try {
    if (!transport) {
      db.prepare(`UPDATE Notification SET status = 'logged' WHERE id = ?`).run(id);
      return;
    }
    transport(n);
    db.prepare(`UPDATE Notification SET status = 'sent' WHERE id = ?`).run(id);
  } catch (e) {
    try {
      db.prepare(`UPDATE Notification SET status = 'failed', error = ? WHERE id = ?`)
        .run(String(e?.message || e).slice(0, 500), id);
    } catch { /* never block the action that caused the email */ }
  }
}

export function listOutbox(db, { kind = '', status = '' } = {}) {
  const where = [];
  const params = [];
  if (kind) { where.push('kind = ?'); params.push(kind); }
  if (status) { where.push('status = ?'); params.push(status); }
  return db.prepare(
    `SELECT rowid AS seq, * FROM Notification ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY rowid DESC`
  ).all(...params);
}

// Admin retry of a failed email: back to "queued", then delivered again.
export function retryEmail(db, id) {
  const r = db.prepare(`UPDATE Notification SET status = 'queued', error = NULL WHERE id = ? AND status = 'failed'`).run(id);
  if (r.changes !== 1) return false;
  deliver(db, id);
  return true;
}

// Sign-in links are credentials: the admin outbox shows that an email went out
// without exposing the link itself.
export function redactBody(body) {
  return String(body).replace(/(https?:\/\/\S+\/signin\/verify\?token=)\S+/g, '$1[hidden]');
}
