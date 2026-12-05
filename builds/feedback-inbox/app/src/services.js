// Server-side actions. Every permission and rule is enforced here (R13), so the HTML routes,
// the JSON responses and the tests all go through the same checks.
import { createHash, randomBytes } from 'node:crypto';
import { newId, tx } from './db.js';
import { createInboxServices } from './inbox.js';
import { createThemeServices } from './themes.js';
import { createFollowUpServices } from './followups.js';
import { createExportServices } from './exports.js';
import {
  AppError, ADMIN_ONLY_ACTION, NOT_ON_TEAM, normalizeEmail, isValidEmail, validateCustomerFields,
  previewCustomerImport, validatePersonFields, validateSettingsFields,
} from './rules.js';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const SESSION_DAYS = 30;
const LOGIN_TOKEN_MINUTES = 15;

export function createServices(db, clock, config = {}) {
  const now = () => clock.nowIso();

  // ---------- helpers ----------
  function requireSignedIn(actor) {
    if (!actor) throw new AppError(401, 'Sign in first.');
    if (!actor.active) throw new AppError(403, NOT_ON_TEAM);
  }
  function requireAdmin(actor) {
    requireSignedIn(actor);
    if (!actor.is_admin) throw new AppError(403, ADMIN_ONLY_ACTION);
  }

  function logEvent(actorId, type, { feedback_id = null, theme_id = null, data = null, at } = {}) {
    db.prepare('INSERT INTO event (id, actor_id, feedback_id, theme_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId('evt'), actorId ?? null, feedback_id, theme_id, type, data == null ? null : JSON.stringify(data), at ?? now());
  }

  // Section 10: write to the outbox first, then send. The mailer is the email provider. v1 has none, so the
  // default mailer logs the email and the notification is marked logged. A mailer signals failure by throwing.
  const mailer = config.mailer ?? ((n) => {
    if (!config.quiet) console.log(`[outbox] ${n.kind} to ${n.to_email}: ${n.subject}\n${n.body}\n`);
    return 'logged';
  });

  // Try to send one notification now. Returns the new status. Never throws: a failure is recorded on the row.
  function deliver(id) {
    const n = db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
    if (!n) return null;
    try {
      const result = mailer(n);
      const status = result === 'sent' ? 'sent' : 'logged';
      db.prepare('UPDATE notification SET status = ?, error = NULL, sent_at = ? WHERE id = ?')
        .run(status, status === 'sent' ? now() : null, id);
      return status;
    } catch (err) {
      db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(err?.message || err).slice(0, 500), id);
      return 'failed';
    }
  }

  function queueNotification({ kind, to_email, person_id = null, theme_id = null, subject, body }) {
    const id = newId('ntf');
    db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, theme_id, subject, body, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(id, kind, to_email, person_id, theme_id, subject, body, now());
    deliver(id);
    return id;
  }

  // Section 10: the hourly job retries failed sends, up to MAX_RETRIES times each. It also picks up a notification
  // left pending for more than STALE_PENDING_MINUTES (written, but the process stopped before it was sent).
  // Run by POST /api/cron/retry-notifications (CRON_SECRET) or the development "Run job now" control.
  const MAX_RETRIES = 5;
  const STALE_PENDING_MINUTES = 15;
  function runRetryJob() {
    const started = now();
    const staleBefore = new Date(clock.now().getTime() - STALE_PENDING_MINUTES * 60_000).toISOString();
    const rows = db.prepare(`SELECT n.id, n.status, COALESCE(a.retries, 0) AS retries FROM notification n
      LEFT JOIN notification_attempt a ON a.notification_id = n.id
      WHERE n.status = 'failed' OR (n.status = 'pending' AND n.created_at <= ?)
      ORDER BY n.created_at, n.rowid`).all(staleBefore);
    const summary = { ran_at: started, found: rows.length, retried: 0, sent: 0, logged: 0, failed: 0, gave_up: 0 };
    for (const r of rows) {
      if (r.retries >= MAX_RETRIES) { summary.gave_up += 1; continue; }
      tx(db, () => {
        db.prepare(`INSERT INTO notification_attempt (notification_id, retries, last_attempt_at) VALUES (?, 1, ?)
          ON CONFLICT(notification_id) DO UPDATE SET retries = retries + 1, last_attempt_at = excluded.last_attempt_at`).run(r.id, now());
        summary.retried += 1;
        summary[deliver(r.id)] += 1;
      });
    }
    return summary;
  }
  function retriesFor(id) {
    return db.prepare('SELECT retries FROM notification_attempt WHERE notification_id = ?').get(String(id ?? ''))?.retries ?? 0;
  }

  // Admin: Outbox (section 9, screen 8). Admins only (section 4 "Read the outbox"), checked here as well as in the router.
  const OUTBOX_SELECT = `SELECT n.*, p.name AS person_name, t.name AS theme_name FROM notification n
    LEFT JOIN person p ON p.id = n.person_id LEFT JOIN theme t ON t.id = n.theme_id`;
  // Section 9, screen 8: sign-in emails are shown with the link replaced by "(sign-in link hidden)", so an admin can
  // never use someone else's link. The stored row keeps the real body, because the mailer (and the retry job) must
  // send the real link to the person; only what the Outbox returns (list, detail page and their JSON) is hidden.
  const SIGN_IN_LINK = /\S*\/auth\/verify\?\S*/g;
  const SIGN_IN_LINK_HIDDEN = '(sign-in link hidden)';
  const hideSignInLink = (text) => (text == null ? text : String(text).replace(SIGN_IN_LINK, SIGN_IN_LINK_HIDDEN));
  const forOutbox = (row) => ({ ...row, body: hideSignInLink(row.body), error: hideSignInLink(row.error) });
  function listOutbox(actor) {
    requireAdmin(actor);
    // Newest first; rowid breaks ties between notifications written in the same millisecond.
    return db.prepare(`${OUTBOX_SELECT} ORDER BY n.created_at DESC, n.rowid DESC`).all().map(forOutbox);
  }
  function getNotification(actor, id) {
    requireAdmin(actor);
    const row = db.prepare(`${OUTBOX_SELECT} WHERE n.id = ?`).get(String(id ?? ''));
    if (!row) throw new AppError(404, 'That notification does not exist.');
    return { ...forOutbox(row), retries: retriesFor(row.id) };
  }

  // ---------- people ----------
  const toPerson = (r) => (r ? { ...r, is_admin: !!r.is_admin, active: !!r.active } : null);

  function listPeople() {
    return db.prepare('SELECT * FROM person ORDER BY active DESC, name COLLATE NOCASE').all().map(toPerson);
  }
  function getPerson(id) {
    return toPerson(db.prepare('SELECT * FROM person WHERE id = ?').get(String(id ?? '')));
  }
  function findPersonByEmail(email) {
    return toPerson(db.prepare('SELECT * FROM person WHERE email = ?').get(normalizeEmail(email)));
  }
  function countActiveAdmins(excludeId = null) {
    return db.prepare('SELECT COUNT(*) AS n FROM person WHERE is_admin = 1 AND active = 1 AND id IS NOT ?').get(excludeId).n;
  }

  function createPerson(actor, input) {
    requireAdmin(actor);
    const { name, email } = validatePersonFields(input);
    const is_admin = truthy(input.is_admin);
    return tx(db, () => {
      const clash = findPersonByEmail(email);
      if (clash) throw new AppError(409, `${email} is already on the team as ${clash.name}.`);
      const id = newId('per');
      db.prepare('INSERT INTO person (id, name, email, is_admin, active) VALUES (?, ?, ?, ?, 1)').run(id, name, email, is_admin ? 1 : 0);
      return getPerson(id);
    });
  }

  function updatePerson(actor, id, input) {
    requireAdmin(actor);
    return tx(db, () => {
      const current = getPerson(id);
      if (!current) throw new AppError(404, 'That person does not exist.');
      const merged = {
        name: input.name ?? current.name,
        email: input.email ?? current.email,
      };
      const { name, email } = validatePersonFields(merged);
      const is_admin = input.is_admin === undefined ? current.is_admin : truthy(input.is_admin);
      const active = input.active === undefined ? current.active : truthy(input.active);
      if (email !== current.email) {
        const clash = findPersonByEmail(email);
        if (clash && clash.id !== current.id) throw new AppError(409, `${email} is already on the team as ${clash.name}.`);
      }
      if (current.is_admin && current.active && (!is_admin || !active) && countActiveAdmins(current.id) === 0) {
        throw new AppError(409, `${current.name} is the only active admin. Make someone else an admin first.`);
      }
      db.prepare('UPDATE person SET name = ?, email = ?, is_admin = ?, active = ? WHERE id = ?')
        .run(name, email, is_admin ? 1 : 0, active ? 1 : 0, current.id);
      if (!active) db.prepare('DELETE FROM session WHERE person_id = ?').run(current.id);
      return getPerson(current.id);
    });
  }

  // ---------- customers ----------
  function domainsFor(customerId) {
    return db.prepare('SELECT domain FROM customer_domain WHERE customer_id = ? ORDER BY position, domain').all(customerId).map((r) => r.domain);
  }
  const toCustomer = (r) => (r ? { ...r, archived: !!r.archived, domains: domainsFor(r.id) } : null);

  function listCustomers({ includeArchived = true } = {}) {
    const rows = db.prepare(`SELECT * FROM customer ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY archived, name COLLATE NOCASE`).all();
    return rows.map(toCustomer);
  }
  function getCustomer(id) {
    return toCustomer(db.prepare('SELECT * FROM customer WHERE id = ?').get(String(id ?? '')));
  }
  function getCustomerByName(name) {
    return toCustomer(db.prepare('SELECT * FROM customer WHERE lower(name) = lower(?)').get(String(name ?? '').trim()));
  }
  // Company total MRR: the sum over active (non-archived) customers.
  function totalMrrCents() {
    return db.prepare('SELECT COALESCE(SUM(mrr_cents), 0) AS total FROM customer WHERE archived = 0').get().total;
  }
  function domainOwnerMap(excludeCustomerId = null) {
    const rows = db.prepare(`SELECT d.domain, c.name FROM customer_domain d JOIN customer c ON c.id = d.customer_id
      WHERE c.id IS NOT ?`).all(excludeCustomerId);
    return new Map(rows.map((r) => [r.domain, r.name]));
  }

  function assertCustomerUnique(name, domains, excludeId = null) {
    const clash = db.prepare('SELECT name FROM customer WHERE lower(name) = lower(?) AND id IS NOT ?').get(name, excludeId);
    if (clash) throw new AppError(409, `A customer called ${clash.name} already exists.`);
    const owners = domainOwnerMap(excludeId);
    for (const d of domains) {
      if (owners.has(d)) throw new AppError(409, `${d} already belongs to ${owners.get(d)}.`);
    }
  }

  function writeDomains(customerId, domains) {
    db.prepare('DELETE FROM customer_domain WHERE customer_id = ?').run(customerId);
    const ins = db.prepare('INSERT INTO customer_domain (domain, customer_id, position) VALUES (?, ?, ?)');
    domains.forEach((d, i) => ins.run(d, customerId, i));
  }

  function insertCustomer(actor, { name, domains, mrr_cents }, action) {
    const id = newId('cus');
    db.prepare('INSERT INTO customer (id, name, mrr_cents, archived) VALUES (?, ?, ?, 0)').run(id, name, mrr_cents);
    writeDomains(id, domains);
    logEvent(actor.id, 'customer_changed', { data: { action, customer_id: id, name, domains, mrr_cents } });
    return id;
  }

  function createCustomer(actor, input) {
    requireAdmin(actor);
    const fields = validateCustomerFields(input);
    return tx(db, () => {
      assertCustomerUnique(fields.name, fields.domains);
      return getCustomer(insertCustomer(actor, fields, 'created'));
    });
  }

  // Partial update: fields left undefined keep their current value.
  function updateCustomer(actor, id, input) {
    requireAdmin(actor);
    return tx(db, () => {
      const current = getCustomer(id);
      if (!current) throw new AppError(404, 'That customer does not exist.');
      const fields = validateCustomerFields({
        name: input.name ?? current.name,
        domains: input.domains ?? current.domains,
        mrr: input.mrr ?? (input.mrr_cents !== undefined ? String(Number(input.mrr_cents) / 100) : String(current.mrr_cents / 100)),
      });
      assertCustomerUnique(fields.name, fields.domains, current.id);
      const changes = {};
      if (fields.name !== current.name) changes.name = { from: current.name, to: fields.name };
      if (fields.domains.join(';') !== current.domains.join(';')) changes.domains = { from: current.domains, to: fields.domains };
      if (fields.mrr_cents !== current.mrr_cents) changes.mrr_cents = { from: current.mrr_cents, to: fields.mrr_cents };
      if (Object.keys(changes).length === 0) return current;
      db.prepare('UPDATE customer SET name = ?, mrr_cents = ? WHERE id = ?').run(fields.name, fields.mrr_cents, current.id);
      writeDomains(current.id, fields.domains);
      logEvent(actor.id, 'customer_changed', { data: { action: 'updated', customer_id: current.id, changes } });
      return getCustomer(current.id);
    });
  }

  function setCustomerArchived(actor, id, archived) {
    requireAdmin(actor);
    return tx(db, () => {
      const current = getCustomer(id);
      if (!current) throw new AppError(404, 'That customer does not exist.');
      if (current.archived === archived) return current;
      db.prepare('UPDATE customer SET archived = ? WHERE id = ?').run(archived ? 1 : 0, current.id);
      logEvent(actor.id, 'customer_changed', { data: { action: archived ? 'archived' : 'unarchived', customer_id: current.id, name: current.name } });
      return getCustomer(current.id);
    });
  }

  function previewImport(actor, csvText) {
    requireAdmin(actor);
    return previewCustomerImport(csvText, {
      customers: db.prepare('SELECT id, name FROM customer').all(),
      domainOwner: domainOwnerMap(),
    });
  }

  // Imports the rows that are ready (re-checked inside the transaction); rows with problems are skipped.
  function commitImport(actor, csvText) {
    requireAdmin(actor);
    return tx(db, () => {
      const preview = previewImport(actor, csvText);
      const ready = preview.rows.filter((r) => r.status === 'ready');
      if (ready.length === 0) throw new AppError(422, 'No rows are ready to import. Fix the problems shown in the preview and try again.');
      const created = ready.map((r) => getCustomer(insertCustomer(actor, r, 'imported')));
      return { created, skipped: preview.rows.filter((r) => r.status === 'error') };
    });
  }

  // ---------- settings ----------
  function getSettings() {
    const row = db.prepare('SELECT company_name, time_zone, follow_up_template FROM settings WHERE id = 1').get();
    return row ? { ...row } : { company_name: 'Company', time_zone: 'America/New_York', follow_up_template: '' };
  }
  function updateSettings(actor, input) {
    requireAdmin(actor);
    const current = getSettings();
    const fields = validateSettingsFields({
      company_name: input.company_name ?? current.company_name,
      time_zone: input.time_zone ?? current.time_zone,
      follow_up_template: input.follow_up_template ?? current.follow_up_template,
    });
    db.prepare(`INSERT INTO settings (id, company_name, time_zone, follow_up_template) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET company_name = excluded.company_name, time_zone = excluded.time_zone,
      follow_up_template = excluded.follow_up_template`).run(fields.company_name, fields.time_zone, fields.follow_up_template);
    return getSettings();
  }

  // ---------- sign-in (email link) and sessions ----------
  // A sign-in email must match an active Person; anyone else gets "Ask an admin to add you."
  function requestSignIn(email, baseUrl) {
    const clean = normalizeEmail(email);
    if (!clean || !isValidEmail(clean)) throw new AppError(422, 'Enter your work email address.');
    const person = findPersonByEmail(clean);
    if (!person || !person.active) throw new AppError(403, NOT_ON_TEAM);
    const token = randomBytes(24).toString('base64url');
    const expires = new Date(clock.now().getTime() + LOGIN_TOKEN_MINUTES * 60_000).toISOString();
    db.prepare('INSERT INTO login_token (token_hash, person_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), person.id, expires);
    const link = `${baseUrl}/auth/verify?token=${token}`;
    const company = getSettings().company_name;
    queueNotification({
      kind: 'sign_in_link', to_email: person.email, person_id: person.id,
      subject: `Your sign-in link for ${company} Feedback`,
      body: `Hi ${person.name.split(' ')[0]},\n\nUse this link to sign in. It works once and expires in ${LOGIN_TOKEN_MINUTES} minutes.\n\n${link}\n`,
    });
    return { person, link };
  }

  function createSession(personId) {
    const sid = randomBytes(32).toString('base64url');
    const created = clock.now();
    const expires = new Date(created.getTime() + SESSION_DAYS * 86_400_000).toISOString();
    db.prepare('INSERT INTO session (id_hash, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), personId, created.toISOString(), expires);
    return sid;
  }

  function verifySignInToken(token) {
    return tx(db, () => {
      const row = db.prepare('SELECT * FROM login_token WHERE token_hash = ?').get(sha256(String(token ?? '')));
      if (!row || row.used_at || row.expires_at < now()) throw new AppError(400, 'This sign-in link has expired or was already used. Ask for a new one.');
      db.prepare('UPDATE login_token SET used_at = ? WHERE token_hash = ?').run(now(), row.token_hash);
      const person = getPerson(row.person_id);
      if (!person || !person.active) throw new AppError(403, NOT_ON_TEAM);
      return createSession(person.id);
    });
  }

  // Returns { person } for a valid session with an active person, { notOnTeam: true } for a session whose
  // person is no longer active, or {} when there is no valid session.
  function sessionPerson(sid) {
    if (!sid) return {};
    const row = db.prepare('SELECT * FROM session WHERE id_hash = ?').get(sha256(sid));
    if (!row || row.expires_at < now()) return {};
    const person = getPerson(row.person_id);
    if (!person) return {};
    if (!person.active) return { notOnTeam: true, person };
    return { person };
  }

  function endSession(sid) {
    if (sid) db.prepare('DELETE FROM session WHERE id_hash = ?').run(sha256(sid));
  }

  const core = {
    logEvent, queueNotification, deliver, runRetryJob, MAX_RETRIES, requireAdmin, requireSignedIn, listOutbox, getNotification,
    listPeople, getPerson, findPersonByEmail, createPerson, updatePerson,
    listCustomers, getCustomer, getCustomerByName, totalMrrCents, createCustomer, updateCustomer, setCustomerArchived,
    previewImport, commitImport,
    getSettings, updateSettings,
    requestSignIn, verifySignInToken, createSession, sessionPerson, endSession,
  };
  const withInbox = { ...core, ...createInboxServices(db, clock, core) };
  const withThemes = { ...withInbox, ...createThemeServices(db, clock, { ...withInbox, appUrl: config.appUrl ?? null }) };
  const withFollowUps = { ...withThemes, ...createFollowUpServices(db, clock, withThemes) };
  return { ...withFollowUps, ...createExportServices(db, clock, withFollowUps) };
}

export function truthy(v) {
  if (Array.isArray(v)) v = v[v.length - 1];
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
}
