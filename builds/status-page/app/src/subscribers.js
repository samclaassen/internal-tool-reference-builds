// Subscribers: R8 (double opt-in, 7-day confirmation links, one-click unsubscribe, no duplicates,
// honeypot and 5 attempts per IP per hour) and R9 (who gets emailed).
import { transaction } from './db.js';
import { newId, randomToken, parseJson, listComponents, getComponent, getSettings, getBaseUrl, writeEvent } from './model.js';
import { toIso } from './time.js';
import { invalid, notFound } from './rules.js';
import { enqueueEmail } from './outbox.js';
import { confirmationEmail } from './emails.js';

export const CONFIRM_DAYS = 7;
export const CONFIRM_MS = CONFIRM_DAYS * 86400000;
export const RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 3600000;
export const VISITOR = 'visitor';

const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

// The confirmation token carries its issue time ("<random>.<base36 ms>"), so the 7-day expiry can be
// checked without adding a column to the section 5 Subscriber table.
export function makeConfirmToken(issuedAtMs) {
  return `${randomToken(16)}.${Math.round(issuedAtMs).toString(36)}`;
}

export function confirmTokenIssuedAt(token) {
  const m = String(token || '').match(/^[0-9a-f]+\.([0-9a-z]+)$/);
  if (!m) return null;
  const ms = parseInt(m[1], 36);
  return Number.isFinite(ms) ? ms : null;
}

export function normalizeEmail(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  if (!email) throw invalid('Enter your email address.');
  if (email.length > 254 || !EMAIL_RE.test(email)) throw invalid('Enter a valid email address, like name@example.com.');
  return email;
}

export function subscriberState(s) {
  if (s.unsubscribed_at) return 'unsubscribed';
  if (s.confirmed_at) return 'confirmed';
  return 'pending';
}

export const STATE_LABELS = { confirmed: 'Confirmed', pending: 'Not confirmed yet', unsubscribed: 'Unsubscribed' };

export function getSubscriber(db, id) {
  const s = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(id);
  return s ? { ...s, component_ids: parseJson(s.component_ids, []) } : null;
}

export function getSubscriberByManageToken(db, token) {
  if (!token) return null;
  const s = db.prepare('SELECT * FROM subscribers WHERE manage_token = ?').get(String(token));
  return s ? { ...s, component_ids: parseJson(s.component_ids, []) } : null;
}

function getSubscriberByEmail(db, email) {
  const s = db.prepare('SELECT * FROM subscribers WHERE email = ?').get(email);
  return s ? { ...s, component_ids: parseJson(s.component_ids, []) } : null;
}

// The visible components a visitor can choose. "All components" also covers components added later.
export function cleanChoice(db, { allComponents, componentIds }) {
  if (allComponents) return { all: true, ids: [] };
  const visible = new Map(listComponents(db, { includeHidden: false }).map((c) => [c.id, c]));
  const ids = [];
  for (const id of componentIds || []) if (visible.has(id) && !ids.includes(id)) ids.push(id);
  if (!ids.length) throw invalid('Choose at least one component, or All components.');
  return { all: false, ids };
}

export function choiceNames(db, s) {
  if (s.all_components) return ['All components'];
  return (s.component_ids || []).map((id) => getComponent(db, id)).filter((c) => c && !c.hidden).map((c) => c.name);
}

// ---------- Links (every subscriber email has manage and one-click unsubscribe links) ----------
export const manageUrl = (base, s) => `${base}/subscription/${s.manage_token}`;
export const unsubscribeUrl = (base, s) => `${base}/unsubscribe/${s.manage_token}`;
export const confirmUrl = (base, s) => `${base}/subscribe/confirm/${s.confirm_token}`;
export function subscriberHeaders(base, s) {
  return {
    'List-Unsubscribe': `<${unsubscribeUrl(base, s)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

// ---------- R8 rate limit: 5 attempts per IP address per hour ----------
// Every POST to the subscribe form counts, including invalid ones and honeypot hits. Refused attempts
// are not recorded, so the hour runs from the earliest of the last five attempts.
export function takeSubscribeAttempt(db, ip, now) {
  const since = toIso(now - RATE_WINDOW_MS);
  const rows = db.prepare('SELECT at FROM subscribe_attempts WHERE ip = ? AND at > ? AND at <= ? ORDER BY at').all(ip, since, toIso(now));
  if (rows.length >= RATE_LIMIT) {
    const retryAt = Date.parse(rows[rows.length - RATE_LIMIT].at) + RATE_WINDOW_MS;
    return { allowed: false, retryAfterMs: Math.max(0, retryAt - now) };
  }
  db.prepare('INSERT INTO subscribe_attempts (ip, at) VALUES (?, ?)').run(ip, toIso(now));
  return { allowed: true, remaining: RATE_LIMIT - rows.length - 1 };
}

function sendConfirmation(db, s, { now, alreadyConfirmed = false }) {
  const settings = getSettings(db);
  const base = getBaseUrl(db);
  const email = confirmationEmail({
    settings,
    choice: choiceNames(db, s),
    confirmLink: confirmUrl(base, s),
    manageLink: manageUrl(base, s),
    unsubscribeLink: unsubscribeUrl(base, s),
    expiresAt: confirmTokenIssuedAt(s.confirm_token) + CONFIRM_MS,
    alreadyConfirmed,
  });
  return enqueueEmail(db, {
    kind: 'subscribe_confirm',
    to: s.email,
    subject: email.subject,
    body: email.body,
    headers: subscriberHeaders(base, s),
    at: now,
  });
}

// Subscribe form. Never creates a duplicate: the same email again resends the confirmation.
// Returns { subscriber, outcome: 'new' | 'resent' | 'already_confirmed' | 'resubscribed' }.
export function requestSubscription(db, { email: rawEmail, allComponents, componentIds, ip = null, now }) {
  return transaction(db, () => {
    const email = normalizeEmail(rawEmail);
    const choice = cleanChoice(db, { allComponents, componentIds });
    const token = makeConfirmToken(now);
    const existing = getSubscriberByEmail(db, email);
    let outcome;
    let id;
    if (!existing) {
      id = newId('sub');
      db.prepare(
        `INSERT INTO subscribers (id, email, all_components, component_ids, confirm_token, confirmed_at, manage_token, unsubscribed_at, created_ip)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?)`,
      ).run(id, email, choice.all ? 1 : 0, JSON.stringify(choice.ids), token, randomToken(24), ip);
      outcome = 'new';
    } else {
      id = existing.id;
      const state = subscriberState(existing);
      if (state === 'confirmed') {
        // Already confirmed: the choice is not changed by someone who only knows the address.
        // The confirmation is resent with the manage link, where the owner can change it.
        db.prepare('UPDATE subscribers SET confirm_token = ? WHERE id = ?').run(token, id);
        outcome = 'already_confirmed';
      } else {
        // Pending, or unsubscribed earlier: becomes pending again with the new choice and a new 7-day link.
        db.prepare('UPDATE subscribers SET all_components = ?, component_ids = ?, confirm_token = ?, confirmed_at = NULL, unsubscribed_at = NULL WHERE id = ?').run(
          choice.all ? 1 : 0,
          JSON.stringify(choice.ids),
          token,
          id,
        );
        outcome = state === 'pending' ? 'resent' : 'resubscribed';
      }
    }
    const s = getSubscriber(db, id);
    sendConfirmation(db, s, { now, alreadyConfirmed: outcome === 'already_confirmed' });
    writeEvent(db, {
      at: now,
      actor: VISITOR,
      type: 'subscriber.requested',
      data: { subscriber_id: id, email, outcome, components: choiceNames(db, s), ip },
    });
    return { subscriber: s, outcome };
  });
}

// Confirmation link. Returns { result: 'confirmed' | 'already' | 'expired' | 'invalid', subscriber }.
export function confirmSubscription(db, token, { now }) {
  return transaction(db, () => {
    const s = token ? db.prepare('SELECT * FROM subscribers WHERE confirm_token = ?').get(String(token)) : null;
    if (!s) return { result: 'invalid', subscriber: null };
    const issued = confirmTokenIssuedAt(s.confirm_token);
    if (issued === null || now - issued > CONFIRM_MS) return { result: 'expired', subscriber: getSubscriber(db, s.id) };
    if (s.confirmed_at && !s.unsubscribed_at) {
      db.prepare('UPDATE subscribers SET confirm_token = NULL WHERE id = ?').run(s.id);
      return { result: 'already', subscriber: getSubscriber(db, s.id) };
    }
    db.prepare('UPDATE subscribers SET confirmed_at = ?, confirm_token = NULL, unsubscribed_at = NULL WHERE id = ?').run(toIso(now), s.id);
    writeEvent(db, { at: now, actor: VISITOR, type: 'subscriber.confirmed', data: { subscriber_id: s.id, email: s.email } });
    return { result: 'confirmed', subscriber: getSubscriber(db, s.id) };
  });
}

function loadByToken(db, token) {
  const s = getSubscriberByManageToken(db, token);
  if (!s) throw notFound('That subscription link is not valid. It may have been removed.');
  return s;
}

// Manage subscription: change the components.
export function updateChoice(db, manageToken, { allComponents, componentIds, now }) {
  return transaction(db, () => {
    const s = loadByToken(db, manageToken);
    if (s.unsubscribed_at) throw invalid('This address is unsubscribed. Subscribe again first.');
    const choice = cleanChoice(db, { allComponents, componentIds });
    const before = choiceNames(db, s);
    db.prepare('UPDATE subscribers SET all_components = ?, component_ids = ? WHERE id = ?').run(choice.all ? 1 : 0, JSON.stringify(choice.ids), s.id);
    const after = getSubscriber(db, s.id);
    writeEvent(db, {
      at: now,
      actor: VISITOR,
      type: 'subscriber.updated',
      data: { subscriber_id: s.id, email: s.email, from: before, to: choiceNames(db, after) },
    });
    return after;
  });
}

// One-click unsubscribe. Safe to repeat. Returns the subscriber.
export function unsubscribe(db, manageToken, { now, method = 'link' }) {
  return transaction(db, () => {
    const s = loadByToken(db, manageToken);
    if (s.unsubscribed_at) return s;
    db.prepare('UPDATE subscribers SET unsubscribed_at = ?, confirm_token = NULL WHERE id = ?').run(toIso(now), s.id);
    writeEvent(db, { at: now, actor: VISITOR, type: 'subscriber.unsubscribed', data: { subscriber_id: s.id, email: s.email, method } });
    return getSubscriber(db, s.id);
  });
}

// "Subscribe again" from the manage link. An address that was confirmed before is active again at once
// (the link proves the visitor owns it); one that never confirmed gets a new confirmation email.
export function resubscribe(db, manageToken, { now }) {
  return transaction(db, () => {
    const s = loadByToken(db, manageToken);
    if (!s.unsubscribed_at && s.confirmed_at) return { subscriber: s, outcome: 'active' };
    if (s.confirmed_at) {
      db.prepare('UPDATE subscribers SET unsubscribed_at = NULL WHERE id = ?').run(s.id);
      writeEvent(db, { at: now, actor: VISITOR, type: 'subscriber.resubscribed', data: { subscriber_id: s.id, email: s.email } });
      return { subscriber: getSubscriber(db, s.id), outcome: 'active' };
    }
    db.prepare('UPDATE subscribers SET unsubscribed_at = NULL, confirm_token = ? WHERE id = ?').run(makeConfirmToken(now), s.id);
    const after = getSubscriber(db, s.id);
    sendConfirmation(db, after, { now });
    writeEvent(db, { at: now, actor: VISITOR, type: 'subscriber.requested', data: { subscriber_id: s.id, email: s.email, outcome: 'resent' } });
    return { subscriber: after, outcome: 'confirmation_sent' };
  });
}

// Admin "remove": deletes the subscriber. Emails already in the outbox stay there.
export function removeSubscriber(db, id, { member, now }) {
  return transaction(db, () => {
    const s = getSubscriber(db, id);
    if (!s) throw notFound('That subscriber does not exist.');
    db.prepare('DELETE FROM subscribers WHERE id = ?').run(id);
    writeEvent(db, { at: now, actor: member.id, type: 'subscriber.removed', data: { subscriber_id: id, email: s.email, state: subscriberState(s) } });
    return s;
  });
}

// ---------- R9: who gets emailed ----------
// Confirmed, not unsubscribed, and following all components or at least one of the given components.
export function recipientsFor(db, componentIds) {
  const ids = componentIds instanceof Set ? componentIds : new Set(componentIds || []);
  return db
    .prepare('SELECT * FROM subscribers WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL ORDER BY email')
    .all()
    .map((s) => ({ ...s, component_ids: parseJson(s.component_ids, []) }))
    .filter((s) => s.all_components || s.component_ids.some((id) => ids.has(id)));
}

export function listSubscribers(db, { q = '', state = '' } = {}) {
  const where = [];
  const args = [];
  if (q) {
    where.push('email LIKE ?');
    args.push(`%${String(q).toLowerCase()}%`);
  }
  if (state === 'confirmed') where.push('confirmed_at IS NOT NULL AND unsubscribed_at IS NULL');
  if (state === 'pending') where.push('confirmed_at IS NULL AND unsubscribed_at IS NULL');
  if (state === 'unsubscribed') where.push('unsubscribed_at IS NOT NULL');
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM subscribers ${w} ORDER BY email`)
    .all(...args)
    .map((s) => ({ ...s, component_ids: parseJson(s.component_ids, []) }));
}
