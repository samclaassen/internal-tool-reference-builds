'use strict';
// Sign-in and sessions. A session cookie holds a random token; the session row
// holds the signed-in email. On every request the email must match an active
// Person, otherwise the user sees "Ask an admin to add you."

const { randomBytes } = require('node:crypto');
const { AppError } = require('./context');

const NOT_ALLOWED = 'Ask an admin to add you.';
const COOKIE = 'cp_session';

function findActivePersonByEmail(ctx, email) {
  if (typeof email !== 'string') return null;
  return ctx.db.prepare('SELECT * FROM person WHERE email = ? AND active = 1').get(email.trim().toLowerCase()) || null;
}

function createSession(ctx, email) {
  const token = randomBytes(24).toString('hex');
  ctx.db.prepare('INSERT INTO session (token, email, created_at) VALUES (?, ?, ?)').run(token, email.toLowerCase(), ctx.nowIso());
  return token;
}

function endSession(ctx, token) {
  if (token) ctx.db.prepare('DELETE FROM session WHERE token = ?').run(token);
}

/**
 * Resolve the cookie token. Returns
 *   { state: 'signed_out' }                    no or unknown session
 *   { state: 'not_allowed', email }            email matches no active Person
 *   { state: 'ok', person }                    signed in
 */
function resolveSession(ctx, token) {
  if (!token) return { state: 'signed_out' };
  const row = ctx.db.prepare('SELECT email FROM session WHERE token = ?').get(token);
  if (!row) return { state: 'signed_out' };
  const person = findActivePersonByEmail(ctx, row.email);
  if (!person) return { state: 'not_allowed', email: row.email };
  return { state: 'ok', person };
}

/**
 * Production sign-in entry point, called after the identity provider (Google)
 * has verified the email. Limited to the company email domain, and the email
 * must match an active Person.
 */
function signInWithVerifiedEmail(ctx, email) {
  const lower = String(email || '').trim().toLowerCase();
  if (!lower.endsWith(`@${ctx.emailDomain}`)) throw new AppError(403, NOT_ALLOWED);
  const person = findActivePersonByEmail(ctx, lower);
  if (!person) throw new AppError(403, NOT_ALLOWED);
  return { person, token: createSession(ctx, lower) };
}

/** Development "sign in as": any person by id or email; inactive or unknown people are refused. */
function devSignInAs(ctx, { person_id, email } = {}) {
  let person = null;
  if (person_id) person = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(person_id));
  else if (email) person = ctx.db.prepare('SELECT * FROM person WHERE email = ?').get(String(email).trim().toLowerCase());
  if (!person || !person.active) throw new AppError(403, NOT_ALLOWED);
  return { person, token: createSession(ctx, person.email) };
}

function requireSignedIn(session) {
  if (session.state === 'signed_out') throw new AppError(401, 'Sign in first.');
  if (session.state === 'not_allowed') throw new AppError(403, NOT_ALLOWED);
  return session.person;
}

function requireAdmin(session) {
  const person = requireSignedIn(session);
  if (person.role !== 'admin') throw new AppError(403, 'Admins only.');
  return person;
}

function requirePlanner(session) {
  const person = requireSignedIn(session);
  if (person.role !== 'admin' && person.role !== 'planner') throw new AppError(403, 'Planners only.');
  return person;
}

module.exports = {
  COOKIE,
  NOT_ALLOWED,
  createSession,
  endSession,
  resolveSession,
  signInWithVerifiedEmail,
  devSignInAs,
  requireSignedIn,
  requireAdmin,
  requirePlanner,
};
