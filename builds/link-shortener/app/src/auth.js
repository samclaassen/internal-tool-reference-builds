'use strict';
// Sign-in under /admin: a one-time sign-in link emailed to a company-domain
// address that matches an active User. Anyone else sees "Ask an admin to add you."
// Sessions and tokens use real time (not the development clock) so moving the
// clock does not sign people out.
const crypto = require('node:crypto');
const { getSettings, companyDomain, queueEmail, writeEvent } = require('./store');

const NOT_A_USER = 'Ask an admin to add you.';
const TOKEN_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const realNowIso = () => new Date().toISOString();

function findActiveUserByEmail(app, email) {
  const settings = getSettings(app.db);
  const domain = companyDomain(settings);
  const e = String(email ?? '').trim().toLowerCase();
  if (!e || !domain || !e.endsWith('@' + domain)) return null;
  const user = app.db.prepare('SELECT * FROM users WHERE email = ?').get(e);
  return user && user.active === 1 ? user : null;
}

// Returns { ok: true } after writing the email, or { ok: false, message }.
function requestSignIn(app, email) {
  const user = findActiveUserByEmail(app, email);
  if (!user) return { ok: false, message: NOT_A_USER };
  const token = crypto.randomBytes(32).toString('base64url');
  const created = Date.now();
  app.db.prepare('INSERT INTO sign_in_tokens (token_hash, user_id, email, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)')
    .run(sha256(token), user.id, user.email, new Date(created).toISOString(), new Date(created + TOKEN_TTL_MS).toISOString());
  const link = `${app.baseUrl()}/admin/sign-in/verify?token=${token}`;
  queueEmail(app, {
    kind: 'sign_in', to: user.email, actor: 'system',
    subject: `Your sign-in link for ${app.appName}`,
    body: `Hi ${user.name},\n\nUse this link to sign in to ${app.appName}. It works once and expires in 15 minutes:\n\n${link}\n\nIf you didn't ask for it, ignore this email.\n`,
  });
  return { ok: true, token }; // token returned for tests only; never shown in the UI
}

function peekToken(app, token) {
  if (!token) return null;
  const row = app.db.prepare('SELECT * FROM sign_in_tokens WHERE token_hash = ?').get(sha256(String(token)));
  if (!row || row.used_at || row.expires_at <= realNowIso()) return null;
  return row;
}

// Consume a one-time token. Returns { user } or { error }.
function consumeToken(app, token) {
  const row = peekToken(app, token);
  if (!row) return { error: 'This sign-in link has expired or was already used. Request a new one.' };
  const res = app.db.prepare('UPDATE sign_in_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(realNowIso(), row.token_hash);
  if (res.changes !== 1) return { error: 'This sign-in link has expired or was already used. Request a new one.' };
  const user = app.db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user || !user.active || user.email !== row.email) return { error: NOT_A_USER };
  return { user };
}

function createSession(app, userId) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(18).toString('base64url');
  const now = Date.now();
  app.db.prepare('INSERT INTO sessions (id_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId, csrf, new Date(now).toISOString(), new Date(now + SESSION_TTL_MS).toISOString());
  writeEvent(app.db, app.clock.nowIso(), userId, 'signed_in', {});
  return raw;
}

// Returns { session, user } (user may be null or inactive) or null.
function loadSession(app, raw) {
  if (!raw) return null;
  const session = app.db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(sha256(String(raw)));
  if (!session || session.expires_at <= realNowIso()) return null;
  const user = app.db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) || null;
  return { session, user };
}

function destroySession(app, raw) {
  if (raw) app.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(String(raw)));
}

module.exports = { NOT_A_USER, SESSION_TTL_MS, requestSignIn, peekToken, consumeToken, createSession, loadSession, destroySession, findActiveUserByEmail };
