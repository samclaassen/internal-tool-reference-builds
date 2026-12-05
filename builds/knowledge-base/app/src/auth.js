// Sign-in.
// Development: the "Sign in as" switcher in the development toolbar sets a signed cookie holding an email.
// Production (placeholder): a trusted reverse proxy (for example oauth2-proxy doing Google sign-in limited to
// the company domain) authenticates the user and passes the email in a header (TRUSTED_EMAIL_HEADER,
// default X-Forwarded-Email). The development cookie is never read in production.
// Either way, the email must match an active Person, or the visitor sees "Ask an admin to add you."
import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEV_COOKIE = 'kb_dev_session';

function sign(value, secret) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function makeDevCookieValue(email, secret) {
  const v = Buffer.from(email, 'utf8').toString('base64url');
  return `${v}.${sign(v, secret)}`;
}

export function readDevCookieValue(cookieValue, secret) {
  if (!cookieValue) return null;
  const [v, mac] = String(cookieValue).split('.');
  if (!v || !mac) return null;
  const expected = Buffer.from(sign(v, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return Buffer.from(v, 'base64url').toString('utf8');
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** The email the request is signed in with (not yet checked against People), or null. */
export function signedInEmail(req, config) {
  if (config.production) {
    const raw = req.headers[config.trustedEmailHeader];
    const email = Array.isArray(raw) ? raw[0] : raw;
    return email ? String(email).trim().toLowerCase() : null;
  }
  const cookies = parseCookies(req.headers.cookie);
  const email = readDevCookieValue(cookies[DEV_COOKIE], config.sessionSecret);
  return email ? email.toLowerCase() : null;
}

/** The active Person for an email, or null ("Ask an admin to add you."). */
export function resolvePerson(db, email, config) {
  if (!email) return null;
  if (config.production && config.allowedEmailDomain && !email.endsWith(`@${config.allowedEmailDomain}`)) return null;
  const person = db.prepare('SELECT * FROM person WHERE email = ?').get(email);
  if (!person || !person.active) return null;
  return person;
}
