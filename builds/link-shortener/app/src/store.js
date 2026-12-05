'use strict';
// Shared data helpers: settings, events (R9) and the email outbox (section 10).
const { newId, tx, isUniqueViolation } = require('./db');

function getSettings(db) {
  const row = db.prepare("SELECT * FROM settings WHERE id = 'settings'").get();
  if (!row) return null;
  let domains = [];
  try { domains = JSON.parse(row.allowed_destination_domains || '[]'); } catch { domains = []; }
  return { ...row, allowed_destination_domains: Array.isArray(domains) ? domains : [] };
}

// R9: every change writes an event. actor is a user id or 'system'.
function writeEvent(db, at, actor, type, data = {}) {
  const id = newId('evt');
  db.prepare('INSERT INTO events (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
    .run(id, at, actor || 'system', type, JSON.stringify(data));
  return id;
}

function shortLink(settings, slug) {
  return `${settings.short_domain}/${slug}`;
}

// Section 12: QR codes encode the short link with ?qr=1 (HTTPS, as in Copy).
function qrTarget(settings, slug) {
  return `https://${settings.short_domain}/${slug}?qr=1`;
}

function companyDomain(settings) {
  if (process.env.COMPANY_EMAIL_DOMAIN) return process.env.COMPANY_EMAIL_DOMAIN.toLowerCase();
  try {
    return new URL(settings.main_site_url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

// Section 10: write every email to the outbox first, then send it. With no
// provider configured the status becomes "logged" and the email is printed.
//
// dedupeKey (optional) makes the email one-off: if an email with the same key
// was ever queued, nothing is written and null is returned. The key is kept in
// the email_queued event, which has a unique index on it (db.js), so two runs
// at the same moment can't both queue it.
function queueEmail(app, { kind, to, subject, body, actor, dedupeKey = null, data = {} }) {
  const { db, clock } = app;
  const id = newId('ntf');
  let queued = false;
  try {
    tx(db, () => {
      if (dedupeKey && emailKeyUsed(db, dedupeKey)) return;
      db.prepare("INSERT INTO notifications (id, kind, to_email, subject, body, status, error) VALUES (?, ?, ?, ?, ?, 'queued', NULL)")
        .run(id, kind, to, subject, body);
      const eventData = { ...data, notification_id: id, kind, to_email: to };
      if (dedupeKey) eventData.dedupe_key = dedupeKey;
      writeEvent(db, clock.nowIso(), actor || 'system', 'email_queued', eventData);
      queued = true;
    });
  } catch (err) {
    if (dedupeKey && isUniqueViolation(err)) return null; // queued by a concurrent run
    throw err;
  }
  if (!queued) return null;
  deliver(app, id);
  return id;
}

function emailKeyUsed(db, key) {
  return !!db.prepare("SELECT 1 FROM events WHERE type = 'email_queued' AND json_extract(data, '$.dedupe_key') = ?").get(key);
}

// Send one queued email. No email provider is configured in this build, so the
// email is printed to the server log and marked "logged". A provider would go
// here: "sent" on success, "failed" with the error otherwise.
function deliver(app, id) {
  const { db } = app;
  const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
  if (!n || n.status !== 'queued') return;
  try {
    if (!app.quiet) console.log(`[outbox] ${n.kind} to ${n.to_email}: ${n.subject}\n${n.body}\n`);
    db.prepare("UPDATE notifications SET status = 'logged', error = NULL WHERE id = ?").run(id);
  } catch (err) {
    db.prepare("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?").run(String(err.message || err).slice(0, 500), id);
  }
}

module.exports = { getSettings, writeEvent, shortLink, qrTarget, companyDomain, queueEmail, emailKeyUsed, deliver };
