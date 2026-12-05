// Sign-in. Sessions are HMAC-signed cookies holding the signed-in email. On every request
// the email must match an active Person (case-insensitive); anyone else sees
// "Ask an admin to add you." Deactivating a person therefore signs them out at once.
//
// Production sign-in: Google (OpenID Connect) limited to ALLOWED_EMAIL_DOMAIN.
// Development: the "sign in as" switcher, plus a "sign in with any email" form that
// simulates what an identity provider would return.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SESSION_COOKIE = 'cot_session';
export const STATE_COOKIE = 'cot_oauth_state';
const SESSION_DAYS = 30;

export function loadSecret(file) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!file) return randomBytes(32).toString('hex');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const s = randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function sign(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Session timestamps use real time (not the dev clock), so moving the clock never signs anyone out. */
export function makeSessionValue(secret, email, nowMs = Date.now()) {
  const payload = b64url(JSON.stringify({ e: email, iat: nowMs }));
  return `${payload}.${sign(secret, payload)}`;
}

export function readSessionValue(secret, value, nowMs = Date.now()) {
  if (!value || typeof value !== 'string') return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const expected = sign(secret, payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof data.e !== 'string' || !Number.isFinite(data.iat)) return null;
    if (nowMs - data.iat > SESSION_DAYS * 86400000) return null;
    return { email: data.e, issuedAt: data.iat };
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function cookieHeader(name, value, { maxAge = null, secure = false, path: p = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${p}`, 'HttpOnly', 'SameSite=Lax'];
  if (maxAge !== null) parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function sessionCookie(secret, email, secure) {
  return cookieHeader(SESSION_COOKIE, makeSessionValue(secret, email), { maxAge: SESSION_DAYS * 86400, secure });
}

export function clearSessionCookie(secure) {
  return cookieHeader(SESSION_COOKIE, '', { maxAge: 0, secure });
}

// ------------------------------------------------------------------ Google sign-in

export function googleConfig(env = process.env) {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  const domain = (env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase();
  if (!clientId || !clientSecret || !domain) return null;
  return { clientId, clientSecret, domain, baseUrl: (env.APP_BASE_URL || '').replace(/\/$/, '') };
}

/** True when the email belongs to the company domain (exact domain match, case-insensitive). */
export function emailInDomain(email, domain) {
  const e = String(email || '').trim().toLowerCase();
  const d = String(domain || '').trim().toLowerCase().replace(/^@/, '');
  if (!d) return false;
  const at = e.lastIndexOf('@');
  return at > 0 && e.slice(at + 1) === d;
}

export function googleAuthUrl(cfg, redirectUri, state) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email');
  u.searchParams.set('hd', cfg.domain);
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

/**
 * Exchange the authorization code directly with Google over TLS, then check the ID token
 * claims (audience, issuer, expiry, verified email, company domain). Returns the email.
 */
export async function googleExchange(cfg, redirectUri, code, nowMs = Date.now()) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) throw new Error('Google sign-in failed.');
  const body = await res.json();
  const claims = decodeJwtPayload(body.id_token);
  return checkGoogleClaims(cfg, claims, nowMs);
}

export function decodeJwtPayload(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) throw new Error('Google sign-in failed.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

export function checkGoogleClaims(cfg, claims, nowMs = Date.now()) {
  if (!claims || claims.aud !== cfg.clientId) throw new Error('Google sign-in failed.');
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
    throw new Error('Google sign-in failed.');
  }
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 < nowMs) throw new Error('Google sign-in expired. Try again.');
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new Error('Your Google email is not verified.');
  if (!emailInDomain(claims.email, cfg.domain)) {
    throw new Error(`Sign in with your @${cfg.domain} account.`);
  }
  return String(claims.email);
}

export function newState() {
  return randomBytes(16).toString('base64url');
}
