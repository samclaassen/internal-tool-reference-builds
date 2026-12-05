// Sign-in: a signed session cookie that carries a Person id. Every request
// re-reads the Person so deactivation takes effect at once.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

export const COOKIE = 'ir_session';
export const DENIED_MESSAGE = 'Ask the finance lead to add you.';

export function createSessions(secret = randomBytes(32).toString('hex')) {
  const sign = (v) => createHmac('sha256', secret).update(v).digest('base64url');
  return {
    issue(personId) {
      const v = `${personId}.${Date.now()}`;
      return `${v}.${sign(v)}`;
    },
    verify(token) {
      if (!token || typeof token !== 'string') return null;
      const i = token.lastIndexOf('.');
      if (i < 0) return null;
      const v = token.slice(0, i);
      const sig = Buffer.from(token.slice(i + 1));
      const expected = Buffer.from(sign(v));
      if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
      return v.slice(0, v.lastIndexOf('.'));
    },
  };
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, { secure = false } = {}) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=${60 * 60 * 24 * 14}`;
}

export function clearCookie({ secure = false } = {}) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}; Max-Age=0`;
}

/** The company email domain: COMPANY_EMAIL_DOMAIN, else the domain of Settings.from_email. */
export function companyDomain(settings, envDomain) {
  if (envDomain) return envDomain.toLowerCase();
  const email = settings?.from_email || '';
  return email.includes('@') ? email.split('@')[1].toLowerCase() : '';
}

/**
 * A signed-in email must be on the company domain and match an active Person.
 * Returns { person } or { denied: DENIED_MESSAGE }.
 */
export function resolveSignIn(db, email, domain) {
  const e = String(email || '').trim().toLowerCase();
  if (!e || !e.includes('@')) return { denied: DENIED_MESSAGE };
  if (domain && e.split('@')[1] !== domain) return { denied: DENIED_MESSAGE };
  const person = db.prepare('SELECT * FROM person WHERE email = ? COLLATE NOCASE AND active = 1').get(e);
  if (!person) return { denied: DENIED_MESSAGE };
  return { person };
}
