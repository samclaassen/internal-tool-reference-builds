'use strict';
// Sign-in. Production: the platform's built-in auth (or a Google sign-in proxy)
// passes a verified email; we map it to an active Person limited to the company
// domain. Development: a signed session cookie set by the "sign in as" switcher.
const crypto = require('node:crypto');

const NOT_ADDED = 'Ask an admin to add you.';
const COOKIE = 'ts_session';

function sign(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

function makeSessionCookie(personId, secret, { secure = false } = {}) {
  const value = `${personId}.${sign(personId, secret)}`;
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`;
}

function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
  }
  return out;
}

function readSessionPersonId(req, secret) {
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  if (!raw) return null;
  const i = raw.lastIndexOf('.');
  if (i <= 0) return null;
  const id = raw.slice(0, i);
  const sig = raw.slice(i + 1);
  const expected = sign(id, secret);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return id;
}

/** Map a verified email to an active Person in the company domain. */
function resolveVerifiedEmail(db, email, companyDomain) {
  const e = String(email || '').trim().toLowerCase();
  if (!e || !e.includes('@')) return { error: NOT_ADDED };
  if (companyDomain && !e.endsWith('@' + companyDomain.toLowerCase())) return { error: NOT_ADDED };
  const person = db.prepare('SELECT * FROM person WHERE email = ?').get(e);
  if (!person || !person.active) return { error: NOT_ADDED };
  return { person };
}

/**
 * Who is making this request?
 * Returns { user } for an active person, { denied: true } when someone is signed
 * in but is not an active Person, or {} when nobody is signed in.
 */
function identify(req, db, cfg) {
  if (cfg.trustedEmailHeader) {
    const email = req.headers[cfg.trustedEmailHeader.toLowerCase()];
    if (email) {
      const r = resolveVerifiedEmail(db, Array.isArray(email) ? email[0] : email, cfg.companyDomain);
      return r.person ? { user: r.person } : { denied: true };
    }
  }
  const id = readSessionPersonId(req, cfg.sessionSecret);
  if (!id) return {};
  const person = db.prepare('SELECT * FROM person WHERE id = ?').get(id);
  if (!person || !person.active) return { denied: true };
  return { user: person };
}

module.exports = { NOT_ADDED, makeSessionCookie, clearSessionCookie, parseCookies, readSessionPersonId, resolveVerifiedEmail, identify };
