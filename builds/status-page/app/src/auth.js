// Team sign-in: built-in email sign-in links limited to the company email domain, plus sessions.
// Sessions and sign-in links use real time (not the dev clock) so moving the clock never signs people out.
import crypto from 'node:crypto';
import { getMember, getMemberByEmail, randomToken } from './model.js';

export const SESSION_COOKIE = 'sp_session';
const SESSION_DAYS = 30;
const SIGN_IN_LINK_MINUTES = 15;

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function allowedEmailDomain(env = process.env) {
  return (env.ALLOWED_EMAIL_DOMAIN || 'larkspur.example').toLowerCase().replace(/^@/, '');
}

export function emailInCompanyDomain(email, env = process.env) {
  const domain = allowedEmailDomain(env);
  return typeof email === 'string' && email.toLowerCase().endsWith('@' + domain);
}

export function createSession(db, memberId) {
  const token = randomToken(32);
  const nowMs = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, member_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    hash(token),
    memberId,
    new Date(nowMs).toISOString(),
    new Date(nowMs + SESSION_DAYS * 86400000).toISOString(),
  );
  return token;
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
}

// Returns the signed-in team member, or null. Inactive members are treated as signed out.
export function memberForSession(db, token) {
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hash(token));
  if (!s || Date.parse(s.expires_at) < Date.now()) return null;
  const m = getMember(db, s.member_id);
  if (!m || !m.active) return null;
  return m;
}

export function sessionCookie(token, { secure = false } = {}) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// Creates a one-time sign-in link token for an active member at the company domain, or returns null.
export function createSignInToken(db, email, env = process.env) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!emailInCompanyDomain(normalized, env)) return null;
  const m = getMemberByEmail(db, normalized);
  if (!m || !m.active) return null;
  const token = randomToken(24);
  db.prepare('INSERT INTO sign_in_tokens (token_hash, member_id, expires_at, used_at) VALUES (?, ?, ?, NULL)').run(
    hash(token),
    m.id,
    new Date(Date.now() + SIGN_IN_LINK_MINUTES * 60000).toISOString(),
  );
  return { token, member: m };
}

// Consumes a sign-in link token; returns the member or null.
export function consumeSignInToken(db, token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM sign_in_tokens WHERE token_hash = ?').get(hash(token));
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) return null;
  db.prepare('UPDATE sign_in_tokens SET used_at = ? WHERE token_hash = ?').run(new Date().toISOString(), hash(token));
  const m = getMember(db, row.member_id);
  if (!m || !m.active) return null;
  return m;
}

// Role permissions (section 4).
const PERMISSIONS = {
  'admin.open': ['admin', 'responder'],
  'components.view': ['admin', 'responder'],
  'components.manage': ['admin'],
  'components.status': ['admin', 'responder'],
  'team.manage': ['admin'],
  'settings.manage': ['admin'],
  'incidents.manage': ['admin', 'responder'],
  'incidents.correct': ['admin'],
  'maintenance.manage': ['admin', 'responder'],
  'templates.manage': ['admin'],
  'activity.view': ['admin', 'responder'],
  'subscribers.manage': ['admin'],
  'outbox.view': ['admin', 'responder'],
  'automation.manage': ['admin'],
};

export function can(member, action) {
  if (!member || !member.active) return false;
  const roles = PERMISSIONS[action];
  if (!roles) throw new Error(`Unknown permission ${action}`);
  return roles.includes(member.role);
}
