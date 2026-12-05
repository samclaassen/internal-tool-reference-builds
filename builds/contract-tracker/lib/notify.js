'use strict';
// Outbox (section 10): every email is written to the outbox first, then sent.
// With no provider configured (EMAIL_PROVIDER unset) the status becomes "logged".
// A failed send never throws to the caller.
function queue(db, nowIso, kind, to, subject, body) {
  const r = db.prepare("INSERT INTO notification (created_at, kind, to_email, subject, body, status) VALUES (?, ?, ?, ?, ?, 'queued')")
    .run(nowIso, kind, to, subject, body);
  return Number(r.lastInsertRowid);
}
function deliver(db, id, provider = process.env.EMAIL_PROVIDER) {
  try {
    if (!provider) { db.prepare("UPDATE notification SET status = 'logged' WHERE id = ?").run(id); return 'logged'; }
    if (provider === 'fail') throw new Error('Provider refused the message (test provider)');
    db.prepare("UPDATE notification SET status = 'sent' WHERE id = ?").run(id);
    return 'sent';
  } catch (err) {
    try { db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(err.message || err), id); } catch { /* never block */ }
    return 'failed';
  }
}
// Queue one email per distinct recipient, then deliver each.
function email(db, nowIso, kind, recipients, subject, body) {
  const seen = new Set();
  const ids = [];
  for (const to of recipients) {
    const addr = String(to || '').toLowerCase();
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    ids.push(queue(db, nowIso, kind, addr, subject, body));
  }
  for (const id of ids) deliver(db, id);
  return ids;
}
module.exports = { email, queue, deliver };
