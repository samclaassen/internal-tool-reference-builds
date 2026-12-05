'use strict';
// Sign-in rule and signed session cookies.
const crypto = require('node:crypto');
const { normalizeEmail, isValidEmail } = require('./validate');

const ASK_IT = 'Ask IT to add you.';

/**
 * A signed-in email must be in the company domain and match an active Person.
 * findPersonByEmail(email) -> person | undefined
 */
function resolveSignIn(email, findPersonByEmail, allowedDomain) {
  const e = normalizeEmail(email);
  if (!isValidEmail(e)) return { ok: false, message: ASK_IT };
  if (allowedDomain && !e.endsWith('@' + String(allowedDomain).toLowerCase())) return { ok: false, message: ASK_IT };
  const person = findPersonByEmail(e);
  if (!person || !person.active) return { ok: false, message: ASK_IT };
  return { ok: true, person };
}

function hmac(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

function signValue(value, secret) {
  return `${value}.${hmac(value, secret)}`;
}

function verifySigned(signed, secret) {
  if (typeof signed !== 'string') return null;
  const i = signed.lastIndexOf('.');
  if (i <= 0) return null;
  const value = signed.slice(0, i);
  const sig = Buffer.from(signed.slice(i + 1));
  const expected = Buffer.from(hmac(value, secret));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  return value;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

module.exports = { ASK_IT, resolveSignIn, signValue, verifySigned, parseCookies };
