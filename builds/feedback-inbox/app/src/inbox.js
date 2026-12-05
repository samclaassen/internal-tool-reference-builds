// Phase 2: capture, inbound, triage (section 7 feedback lifecycle, R1 to R5, R13, R15) and the activity log.
// Every action checks the actor and the current row inside one transaction, so the server is the authority (R13).
// R1: there is deliberately no function that edits quote, from_name, from_email, source or received_at.
import { createHash, timingSafeEqual } from 'node:crypto';
import { newId, tx } from './db.js';
import { addToShippedList } from './followups.js';
import {
  AppError, SOURCES, INBOUND_SOURCES, NEEDS_CUSTOMER_TO_LINK, normalizeEmail, isValidEmail, validateQuote,
  validateThemeName, sameThemeName, validateDismissReason, emailDomain, buildInboundQuote, parseReceivedAt,
  parseInboundReceivedAt, QUOTE_MIN, SOURCE_LABELS, DELETE_ADMIN_ONLY,
} from './rules.js';

export const TABS = ['inbox', 'needs_customer', 'linked', 'dismissed'];
export const TAB_LABELS = { inbox: 'Inbox', needs_customer: 'Needs customer', linked: 'Linked', dismissed: 'Dismissed' };
const TAB_WHERE = {
  inbox: "f.state = 'inbox' AND f.customer_id IS NOT NULL",
  needs_customer: "f.state = 'inbox' AND f.customer_id IS NULL",
  linked: "f.state = 'linked'",
  dismissed: "f.state = 'dismissed'",
};

const FEEDBACK_SELECT = `SELECT f.*, c.name AS customer_name, c.mrr_cents AS customer_mrr_cents, c.archived AS customer_archived,
  t.name AS theme_name, p.name AS captured_by_name
  FROM feedback f LEFT JOIN customer c ON c.id = f.customer_id LEFT JOIN theme t ON t.id = f.theme_id
  LEFT JOIN person p ON p.id = f.captured_by`;

const sha256 = (s) => createHash('sha256').update(String(s)).digest();

export function createInboxServices(db, clock, core) {
  const { logEvent, requireSignedIn, getSettings, getCustomer } = core;
  const now = () => clock.nowIso();

  // ---------- reads ----------
  function getFeedback(id) {
    const row = db.prepare(`${FEEDBACK_SELECT} WHERE f.id = ?`).get(String(id ?? ''));
    return row ? { ...row, customer_archived: !!row.customer_archived } : null;
  }
  function mustGetFeedback(id) {
    const f = getFeedback(id);
    if (!f) throw new AppError(404, 'That feedback does not exist.');
    return f;
  }

  function filterSql({ source, customer_id, q } = {}) {
    const where = [];
    const args = [];
    if (source) {
      if (!SOURCES.includes(source)) throw new AppError(422, 'That is not a source.');
      where.push('f.source = ?');
      args.push(source);
    }
    if (customer_id) {
      where.push('f.customer_id = ?');
      args.push(String(customer_id));
    }
    const text = String(q ?? '').trim();
    if (text) {
      const like = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push(`(f.quote LIKE ? ESCAPE '\\' OR COALESCE(f.from_name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(f.from_email, '') LIKE ? ESCAPE '\\' OR COALESCE(c.name, '') LIKE ? ESCAPE '\\')`);
      args.push(like, like, like, like);
    }
    return { where, args };
  }

  // Section 9 screen 1: one tab at a time, filters combine (AND), and every tab's count uses the same filters.
  function listFeedback({ tab = 'inbox', source = '', customer_id = '', q = '' } = {}) {
    if (!TABS.includes(tab)) tab = 'inbox';
    const filters = filterSql({ source, customer_id, q });
    const whereFor = (t) => [TAB_WHERE[t], ...filters.where].map((w) => `(${w})`).join(' AND ');
    const counts = {};
    for (const t of TABS) {
      counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM feedback f LEFT JOIN customer c ON c.id = f.customer_id WHERE ${whereFor(t)}`)
        .get(...filters.args).n;
    }
    const items = db.prepare(`${FEEDBACK_SELECT} WHERE ${whereFor(tab)} ORDER BY f.received_at DESC, f.created_at DESC, f.id`)
      .all(...filters.args).map((r) => ({ ...r, customer_archived: !!r.customer_archived }));
    return { tab, counts, items };
  }

  function listThemes() {
    return db.prepare('SELECT id, name, status FROM theme ORDER BY name COLLATE NOCASE').all();
  }
  function getTheme(id) {
    return db.prepare('SELECT * FROM theme WHERE id = ?').get(String(id ?? '')) ?? null;
  }

  // Who last linked this feedback (for "Already linked to CSV export by Jo Park.").
  function lastActorName(feedbackId, type) {
    const row = db.prepare(`SELECT p.name FROM event e LEFT JOIN person p ON p.id = e.actor_id
      WHERE e.feedback_id = ? ${type ? 'AND e.type = ?' : ''} ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`)
      .get(...(type ? [feedbackId, type] : [feedbackId]));
    return row ? row.name : null;
  }

  function alreadyLinked(f) {
    const by = lastActorName(f.id, 'linked');
    return new AppError(409, `Already linked to ${f.theme_name}${by ? ` by ${by}` : ''}.`);
  }

  // When the form says what the person saw (expected_theme_id) and the row has changed since, refuse.
  function checkExpected(f, expected) {
    if (expected === undefined || expected === null) return;
    if ((f.theme_id ?? '') === String(expected)) return;
    if (f.state === 'linked') throw alreadyLinked(f);
    const by = lastActorName(f.id);
    if (f.state === 'dismissed') throw new AppError(409, `This feedback was dismissed${by ? ` by ${by}` : ''}.`);
    throw new AppError(409, `This feedback was unlinked${by ? ` by ${by}` : ''} while you were looking at it. Check it and try again.`);
  }

  // ---------- capture (Member) ----------
  function captureFeedback(actor, input = {}) {
    requireSignedIn(actor);
    const customerId = String(input.customer_id ?? '').trim();
    if (!customerId) throw new AppError(422, 'Choose the customer this feedback came from.');
    const source = String(input.source ?? '').trim();
    if (!SOURCES.includes(source)) throw new AppError(422, 'Choose a source: Email, Call, Ticket, Chat, In-app or Other.');
    const quote = validateQuote(input.quote);
    const fromName = String(input.from_name ?? '').trim().replace(/\s+/g, ' ');
    if (fromName.length > 100) throw new AppError(422, 'The sender name can be at most 100 characters.');
    const fromEmail = normalizeEmail(input.from_email);
    if (fromEmail && !isValidEmail(fromEmail)) throw new AppError(422, `${fromEmail} is not a valid email address.`);
    const receivedAt = parseReceivedAt(input.received_at, { now: clock.now(), timeZone: getSettings().time_zone });
    return tx(db, () => {
      const customer = getCustomer(customerId);
      if (!customer) throw new AppError(422, 'That customer does not exist.');
      if (customer.archived) throw new AppError(422, `${customer.name} is archived and can't receive new feedback.`);
      const id = newId('fb');
      db.prepare(`INSERT INTO feedback (id, customer_id, source, from_name, from_email, quote, received_at, captured_by,
        external_id, state, theme_id, dismiss_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'inbox', NULL, NULL, ?)`)
        .run(id, customer.id, source, fromName || null, fromEmail || null, quote, receivedAt, actor.id, now());
      logEvent(actor.id, 'captured', { feedback_id: id, data: { source, customer_id: customer.id } });
      return getFeedback(id);
    });
  }

  // ---------- inbound endpoint (section 11) ----------
  // Constant-time comparison: both sides are hashed to equal-length digests first.
  function inboundAuthorized(authorization, secret) {
    const m = /^Bearer\s+(\S.*)$/i.exec(String(authorization ?? '').trim());
    const given = m ? m[1].trim() : '';
    const ok = timingSafeEqual(sha256(given), sha256(secret ?? ''));
    return ok && !!secret && !!given;
  }

  const asText = (v, field) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' && field === 'external_id') return String(v);
    throw new AppError(422, `${field} must be a string.`);
  };

  // Returns { created: true|false, feedback }. Assumes the secret was already checked.
  function receiveInbound(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'Send a JSON object.');
    const externalId = asText(body.external_id, 'external_id').trim();
    if (!externalId) throw new AppError(422, 'external_id is required.');
    if (externalId.length > 200) throw new AppError(422, 'external_id can be at most 200 characters.');
    return tx(db, () => {
      // A repeated external_id returns the existing feedback and saves nothing new, so retries are safe.
      const existing = db.prepare('SELECT id FROM feedback WHERE external_id = ?').get(externalId);
      if (existing) return { created: false, feedback: getFeedback(existing.id) };

      const fromEmail = normalizeEmail(asText(body.from_email, 'from_email'));
      if (!fromEmail) throw new AppError(422, 'from_email is required.');
      if (!isValidEmail(fromEmail)) throw new AppError(422, `from_email ${fromEmail} is not a valid email address.`);
      const fromName = asText(body.from_name, 'from_name').trim().replace(/\s+/g, ' ').slice(0, 100).trim();
      const subject = asText(body.subject, 'subject');
      const text = asText(body.text, 'text');
      if (!text.trim()) throw new AppError(422, 'text is required.');
      const source = body.source === undefined || body.source === null || body.source === '' ? 'email' : String(body.source).trim().toLowerCase();
      if (!INBOUND_SOURCES.includes(source)) throw new AppError(422, 'source must be email or ticket.');
      const receivedAt = parseInboundReceivedAt(body.received_at, clock.now());
      const quote = buildInboundQuote(subject, text);
      if (quote.length < QUOTE_MIN) throw new AppError(422, `The quote (subject and text) must be at least ${QUOTE_MIN} characters.`);

      // The customer whose domains include the domain of from_email; no match (or an archived match) means Needs customer.
      const domain = emailDomain(fromEmail);
      const match = db.prepare(`SELECT c.id, c.name, c.archived FROM customer_domain d JOIN customer c ON c.id = d.customer_id
        WHERE d.domain = ?`).get(domain);
      const customerId = match && !match.archived ? match.id : null;

      const id = newId('fb');
      db.prepare(`INSERT INTO feedback (id, customer_id, source, from_name, from_email, quote, received_at, captured_by,
        external_id, state, theme_id, dismiss_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'inbox', NULL, NULL, ?)`)
        .run(id, customerId, source, fromName || null, fromEmail, quote, receivedAt, externalId, now());
      logEvent(null, 'inbound_received', {
        feedback_id: id,
        data: { source, customer_id: customerId, external_id: externalId, ...(match && match.archived ? { archived_match: match.id } : {}) },
      });
      return { created: true, feedback: getFeedback(id) };
    });
  }

  // ---------- triage (Member) ----------
  function assignCustomer(actor, feedbackId, customerId) {
    requireSignedIn(actor);
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      if (f.state !== 'inbox') throw new AppError(409, 'A customer can only be assigned while the feedback is in the inbox.');
      const cid = String(customerId ?? '').trim();
      if (!cid) throw new AppError(422, 'Choose a customer.');
      const customer = getCustomer(cid);
      if (!customer) throw new AppError(422, 'That customer does not exist.');
      if (customer.archived) throw new AppError(422, `${customer.name} is archived and can't receive new feedback.`);
      if (f.customer_id === customer.id) throw new AppError(409, `This feedback is already assigned to ${customer.name}.`);
      db.prepare('UPDATE feedback SET customer_id = ? WHERE id = ?').run(customer.id, f.id);
      logEvent(actor.id, 'customer_assigned', { feedback_id: f.id, data: { customer_id: customer.id, from_customer_id: f.customer_id } });
      return getFeedback(f.id);
    });
  }

  // R5: create a theme. Names are unique ignoring case and surrounding spaces.
  function createThemeInTx(actor, rawName, description = null) {
    const name = validateThemeName(rawName);
    const clash = db.prepare('SELECT name FROM theme').all().find((t) => sameThemeName(t.name, name));
    if (clash) throw new AppError(409, `A theme called ${clash.name} already exists.`);
    const id = newId('thm');
    db.prepare('INSERT INTO theme (id, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, description, actor.id, now());
    logEvent(actor.id, 'theme_created', { theme_id: id, data: { name } });
    return getTheme(id);
  }

  function createTheme(actor, { name, description } = {}) {
    requireSignedIn(actor);
    const desc = String(description ?? '').trim();
    if (desc.length > 1000) throw new AppError(422, 'The description can be at most 1,000 characters.');
    return tx(db, () => createThemeInTx(actor, name, desc || null));
  }

  // Link to an existing theme (theme_id) or to a new one typed by name (new_theme_name). R2, R3, R5.
  function linkFeedback(actor, feedbackId, { theme_id, new_theme_name, expected_theme_id } = {}) {
    requireSignedIn(actor);
    const newName = String(new_theme_name ?? '').trim();
    const themeId = String(theme_id ?? '').trim();
    if (newName && themeId) throw new AppError(422, 'Choose an existing theme or type a new name, not both.');
    if (!newName && !themeId) throw new AppError(422, 'Choose a theme or type a new theme name.');
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      if (f.state === 'dismissed') {
        if (expected_theme_id !== undefined && expected_theme_id !== null) checkExpected(f, expected_theme_id);
        throw new AppError(409, 'Dismissed feedback cannot be linked. Restore it first.');
      }
      checkExpected(f, expected_theme_id);
      if (!f.customer_id) throw new AppError(422, NEEDS_CUSTOMER_TO_LINK);
      let theme;
      if (newName) {
        theme = createThemeInTx(actor, newName);
      } else {
        theme = getTheme(themeId);
        if (!theme) throw new AppError(422, 'That theme does not exist.');
        if (f.theme_id === theme.id) throw alreadyLinked(f);
      }
      db.prepare("UPDATE feedback SET state = 'linked', theme_id = ? WHERE id = ?").run(theme.id, f.id);
      logEvent(actor.id, 'linked', { feedback_id: f.id, theme_id: theme.id, data: { from_theme_id: f.theme_id ?? null, new_theme: !!newName } });
      // R9 / section 12: feedback linked to a theme that is Shipped adds its account to the current follow-up list.
      const addedToFollowUps = addToShippedList(db, theme.id, f.customer_id);
      return { feedback: getFeedback(f.id), theme, createdTheme: !!newName, fromThemeName: f.theme_name ?? null, addedToFollowUps };
    });
  }

  function unlinkFeedback(actor, feedbackId, { expected_theme_id } = {}) {
    requireSignedIn(actor);
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      checkExpected(f, expected_theme_id);
      if (f.state !== 'linked') throw new AppError(409, 'This feedback is not linked to a theme.');
      db.prepare("UPDATE feedback SET state = 'inbox', theme_id = NULL WHERE id = ?").run(f.id);
      logEvent(actor.id, 'unlinked', { feedback_id: f.id, theme_id: f.theme_id });
      return { feedback: getFeedback(f.id), fromThemeName: f.theme_name };
    });
  }

  function dismissFeedback(actor, feedbackId, { reason } = {}) {
    requireSignedIn(actor);
    const clean = validateDismissReason(reason);
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      if (f.state === 'dismissed') throw new AppError(409, 'This feedback is already dismissed.');
      db.prepare("UPDATE feedback SET state = 'dismissed', theme_id = NULL, dismiss_reason = ? WHERE id = ?").run(clean, f.id);
      logEvent(actor.id, 'dismissed', { feedback_id: f.id, theme_id: f.theme_id ?? null, data: { reason: clean, from_theme_id: f.theme_id ?? null } });
      return getFeedback(f.id);
    });
  }

  function restoreFeedback(actor, feedbackId) {
    requireSignedIn(actor);
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      if (f.state !== 'dismissed') throw new AppError(409, 'Only dismissed feedback can be restored.');
      db.prepare("UPDATE feedback SET state = 'inbox', dismiss_reason = NULL WHERE id = ?").run(f.id);
      logEvent(actor.id, 'restored', { feedback_id: f.id, data: { reason: f.dismiss_reason } });
      return getFeedback(f.id);
    });
  }

  // ---------- delete (Admin, R14) ----------
  // Removes the row, so its words and its sender's address leave every list, search, export and future follow-up email.
  // The feedback_deleted event keeps only the id (event.feedback_id), the account and the theme: never the quote or sender.
  function deleteFeedback(actor, feedbackId) {
    requireSignedIn(actor);
    if (!actor.is_admin) throw new AppError(403, DELETE_ADMIN_ONLY);
    return tx(db, () => {
      const f = mustGetFeedback(feedbackId);
      db.prepare('DELETE FROM feedback WHERE id = ?').run(f.id);
      logEvent(actor.id, 'feedback_deleted', {
        feedback_id: f.id, theme_id: f.theme_id ?? null,
        data: { customer_id: f.customer_id ?? null, theme_id: f.theme_id ?? null },
      });
      return { id: f.id, customer_id: f.customer_id, customer_name: f.customer_name ?? null, theme_id: f.theme_id ?? null, theme_name: f.theme_name ?? null };
    });
  }

  // ---------- activity (screen 9) ----------
  const ACTIVITY_PAGE = 100;
  // Newest first. Filtering by a theme also shows feedback moved away from it (data.from_theme_id).
  function listActivity({ theme_id = '', page = 1 } = {}) {
    const p = Math.max(1, Math.floor(Number(page) || 1));
    const where = theme_id ? "WHERE e.theme_id = ?1 OR json_extract(e.data, '$.from_theme_id') = ?1" : '';
    const args = theme_id ? [String(theme_id)] : [];
    const total = db.prepare(`SELECT COUNT(*) AS n FROM event e ${where}`).get(...args).n;
    const rows = db.prepare(`SELECT e.*, p.name AS actor_name, t.name AS theme_name,
        f.quote AS feedback_quote, fc.name AS feedback_customer_name
      FROM event e LEFT JOIN person p ON p.id = e.actor_id LEFT JOIN theme t ON t.id = e.theme_id
      LEFT JOIN feedback f ON f.id = e.feedback_id LEFT JOIN customer fc ON fc.id = f.customer_id
      ${where} ORDER BY e.created_at DESC, e.rowid DESC LIMIT ${ACTIVITY_PAGE + 1} OFFSET ${(p - 1) * ACTIVITY_PAGE}`).all(...args);
    const events = rows.slice(0, ACTIVITY_PAGE).map((r) => ({ ...r, data: r.data ? JSON.parse(r.data) : null }));
    return { events, page: p, hasMore: rows.length > ACTIVITY_PAGE, total };
  }

  // Name lookups the activity screen uses to describe events.
  function activityLookups() {
    return {
      customers: new Map(db.prepare('SELECT id, name FROM customer').all().map((r) => [r.id, r.name])),
      themes: new Map(db.prepare('SELECT id, name FROM theme').all().map((r) => [r.id, r.name])),
      people: new Map(db.prepare('SELECT id, name FROM person').all().map((r) => [r.id, r.name])),
    };
  }

  return {
    TABS, getFeedback, listFeedback, listThemes, getTheme,
    captureFeedback, inboundAuthorized, receiveInbound,
    assignCustomer, createTheme, linkFeedback, unlinkFeedback, dismissFeedback, restoreFeedback, deleteFeedback,
    listActivity, activityLookups, sourceLabel: (s) => SOURCE_LABELS[s] ?? s,
  };
}
