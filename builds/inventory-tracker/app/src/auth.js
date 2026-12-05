// Sign-in: Google sign-in limited to the company email domain, plus sessions.
// Every sign-in path (Google, and the development switcher) ends in completeSignIn(),
// which only lets in an email that matches an active Person.
import crypto from 'node:crypto';

export const SESSION_COOKIE = 'inv_session';
export const STATE_COOKIE = 'inv_oauth_state';
const SESSION_DAYS = 30;
export const NOT_ALLOWED_MESSAGE = 'Ask an admin to add you.';

export function createAuth({ db, clock, config }) {
  const q = (sql) => db.prepare(sql);

  /** Returns { ok: true, person, sessionId } or { ok: false, reason }. */
  function completeSignIn(rawEmail) {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!email) return { ok: false, reason: 'no-email' };
    if (config.allowedDomain && !email.endsWith('@' + config.allowedDomain)) {
      return { ok: false, reason: 'domain', email };
    }
    const person = q('SELECT * FROM person WHERE email = ? AND active = 1').get(email);
    if (!person) return { ok: false, reason: 'no-person', email };
    const id = crypto.randomBytes(32).toString('hex');
    // Session expiry uses real time: the development clock must not sign people out.
    const created = new Date();
    const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    q('INSERT INTO session (id, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(id, person.id, created.toISOString(), expires.toISOString());
    q('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
      .run('evt_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), clock.nowIso(), person.id, 'person.signed_in', JSON.stringify({ email }));
    return { ok: true, person, sessionId: id };
  }

  /**
   * Resolve the session cookie. Returns { person } for an active Person,
   * { denied: true } when the session belongs to someone no longer active, or {} when signed out.
   */
  function sessionPerson(sessionId) {
    if (!sessionId) return {};
    const s = q('SELECT * FROM session WHERE id = ?').get(sessionId);
    if (!s) return {};
    if (s.expires_at < new Date().toISOString()) {
      q('DELETE FROM session WHERE id = ?').run(sessionId);
      return {};
    }
    const person = q('SELECT * FROM person WHERE id = ?').get(s.person_id);
    if (!person || !person.active) {
      q('DELETE FROM session WHERE id = ?').run(sessionId);
      return { denied: true };
    }
    return { person };
  }

  function signOut(sessionId) {
    if (sessionId) q('DELETE FROM session WHERE id = ?').run(sessionId);
  }

  // ------------------------------------------------------------ Google
  const googleEnabled = () => !!(config.googleClientId && config.googleClientSecret);

  function googleRedirectUri() {
    return new URL('/auth/google/callback', config.appUrl).toString();
  }

  function googleAuthUrl(state) {
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', config.googleClientId);
    u.searchParams.set('redirect_uri', googleRedirectUri());
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email profile');
    u.searchParams.set('state', state);
    u.searchParams.set('prompt', 'select_account');
    if (config.allowedDomain) u.searchParams.set('hd', config.allowedDomain);
    return u.toString();
  }

  /** Exchange the code and return the verified email from Google's ID token. */
  async function googleEmailFromCode(code, fetchImpl = fetch) {
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: config.googleClientId, client_secret: config.googleClientSecret,
        redirect_uri: googleRedirectUri(), grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) throw new Error(`Google token exchange failed (${res.status}).`);
    const body = await res.json();
    // The ID token comes straight from Google's token endpoint over TLS, so its claims can be
    // read without a signature check (Google's documented guidance); we still check them.
    const payload = JSON.parse(Buffer.from(String(body.id_token).split('.')[1], 'base64url').toString('utf8'));
    const issOk = payload.iss === 'https://accounts.google.com' || payload.iss === 'accounts.google.com';
    if (!issOk || payload.aud !== config.googleClientId) throw new Error('Google ID token is not for this app.');
    if (payload.exp * 1000 < Date.now()) throw new Error('Google ID token has expired.');
    if (!payload.email || payload.email_verified !== true) throw new Error('Google did not return a verified email.');
    if (config.allowedDomain && payload.hd !== config.allowedDomain) return { email: payload.email, domainMismatch: true };
    return { email: payload.email };
  }

  return { completeSignIn, sessionPerson, signOut, googleEnabled, googleAuthUrl, googleEmailFromCode };
}
