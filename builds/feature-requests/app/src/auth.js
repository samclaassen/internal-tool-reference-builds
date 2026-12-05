import { AppError, newId, randomToken, sha256, normalizeEmail, isValidEmail, emailDomain } from './util.js';
import { now, nowIso, isoFromNow } from './clock.js';
import { getSettings, tx } from './db.js';
import { logEvent } from './events.js';
import { sendEmail } from './outbox.js';
import { signInAllowance, formatWait, SIGNIN_LINKS_PER_HOUR } from './limits.js';

export const LINK_MINUTES = 15;
export const SESSION_DAYS = 30;

export const MSG = {
  badEmail: 'Enter a valid email address.',
  notOnTeam: (domain) => `Only active team members can sign in with an @${domain} email.`,
  linkInvalid: "This sign-in link isn't valid. Request a new one.",
  linkUsed: 'This sign-in link has already been used. Request a new one.',
  linkExpired: 'This sign-in link has expired. Request a new one.',
  tooManyLinks: (email, wait) =>
    `Too many sign-in links for ${email}: we send at most ${SIGNIN_LINKS_PER_HOUR} an hour. ` +
    `Try again in ${wait}, or use a link you already have.`,
};

function safeNext(next) {
  const s = String(next ?? '');
  return s.startsWith('/') && !s.startsWith('//') ? s : null;
}

function isTeamEmail(db, email) {
  return emailDomain(email) === getSettings(db).company_domain;
}

function activeTeamMember(db, email) {
  return db.prepare('SELECT * FROM TeamMember WHERE email = ? AND active = 1').get(email);
}

// Finds or creates the customer for an email, keeping account_id matched to the
// current email domain (section 13: revenue follows the current account).
export function findOrCreateCustomer(db, email, name = null) {
  const account = db.prepare('SELECT id FROM Account WHERE domain = ?').get(emailDomain(email));
  const accountId = account ? account.id : null;
  let c = db.prepare('SELECT * FROM Customer WHERE email = ?').get(email);
  if (!c) {
    const id = newId('cus');
    db.prepare(
      'INSERT INTO Customer (id, email, name, account_id, created_at, unsubscribed_at) VALUES (?, ?, ?, ?, ?, NULL)'
    ).run(id, email, name, accountId, nowIso());
    logEvent(db, 'system', 'customer_created', { customer_id: id, email });
    c = db.prepare('SELECT * FROM Customer WHERE id = ?').get(id);
  } else if (c.account_id !== accountId) {
    db.prepare('UPDATE Customer SET account_id = ? WHERE id = ?').run(accountId, c.id);
    c = { ...c, account_id: accountId };
  }
  return c;
}

// Resolves who an email signs in as. R1: team emails on company_domain go to the
// admin area (TeamMember), never to a board (Customer) account.
function resolveSubject(db, email) {
  if (isTeamEmail(db, email)) {
    const m = activeTeamMember(db, email);
    if (!m) throw new AppError(403, MSG.notOnTeam(emailDomain(email)));
    return { type: 'team', member: m };
  }
  return { type: 'customer', customer: findOrCreateCustomer(db, email) };
}

export function requestSignIn(db, rawEmail, { baseUrl, next } = {}) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new AppError(400, MSG.badEmail);
  const team = isTeamEmail(db, email);
  if (team && !activeTeamMember(db, email)) throw new AppError(403, MSG.notOnTeam(emailDomain(email)));
  const settings = getSettings(db);
  const raw = randomToken();
  const link = `${baseUrl}/signin/verify?token=${raw}`;
  return tx(db, () => {
    // Section 13: at most 5 links per email per hour, checked inside the write transaction.
    const allowance = signInAllowance(db, email);
    if (!allowance.allowed) {
      const err = new AppError(429, MSG.tooManyLinks(email, formatWait(allowance.retryAfterMs)));
      err.retryAfterSeconds = Math.ceil(allowance.retryAfterMs / 1000);
      throw err;
    }
    db.prepare(
      `INSERT INTO SignInToken (id, token_hash, email, next_path, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`
    ).run(newId('tok'), sha256(raw), email, safeNext(next), nowIso(), isoFromNow(LINK_MINUTES));
    logEvent(db, 'visitor', 'sign_in_requested', { email, team });
    const where = team ? `the ${settings.company_name} admin area` : settings.board_title;
    const notificationId = sendEmail(db, {
      kind: 'sign_in',
      to: email,
      subject: `Your sign-in link for ${settings.board_title}`,
      body:
        `Hi,\n\nUse this link to sign in to ${where}:\n\n${link}\n\n` +
        `It works once and expires in ${LINK_MINUTES} minutes. ` +
        `If you didn't ask for it, you can ignore this email.`,
      baseUrl,
    });
    return { email, team, notificationId, link };
  });
}

// Consumes a one-time link: valid for 15 minutes, used once (R1).
export function consumeSignIn(db, rawToken) {
  return tx(db, () => {
    const t = db.prepare('SELECT * FROM SignInToken WHERE token_hash = ?').get(sha256(rawToken ?? ''));
    if (!t) throw new AppError(400, MSG.linkInvalid);
    if (t.used_at) throw new AppError(410, MSG.linkUsed);
    if (now().getTime() >= Date.parse(t.expires_at)) throw new AppError(410, MSG.linkExpired);
    const r = db.prepare('UPDATE SignInToken SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso(), t.id);
    if (r.changes !== 1) throw new AppError(410, MSG.linkUsed);
    const subject = resolveSubject(db, t.email);
    const sessionToken = createSession(db, subject);
    const viewer = toViewer(subject);
    logEvent(db, `${viewer.type}:${viewer.id}`, 'signed_in', { email: t.email, via: 'email_link' });
    return { sessionToken, viewer, next: t.next_path };
  });
}

// Development only: sign in as any email without a link.
export function signInAs(db, rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new AppError(400, MSG.badEmail);
  return tx(db, () => {
    const subject = resolveSubject(db, email);
    const sessionToken = createSession(db, subject);
    const viewer = toViewer(subject);
    logEvent(db, `${viewer.type}:${viewer.id}`, 'signed_in', { email, via: 'dev_switcher' });
    return { sessionToken, viewer };
  });
}

function createSession(db, subject) {
  const raw = randomToken();
  db.prepare(
    `INSERT INTO Session (id, token_hash, customer_id, team_member_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    newId('ses'), sha256(raw),
    subject.type === 'customer' ? subject.customer.id : null,
    subject.type === 'team' ? subject.member.id : null,
    nowIso(), isoFromNow(SESSION_DAYS * 24 * 60)
  );
  return raw;
}

function toViewer(subject) {
  if (subject.type === 'team') {
    const m = subject.member;
    return { type: 'team', id: m.id, name: m.name, email: m.email, role: m.role };
  }
  const c = subject.customer;
  return { type: 'customer', id: c.id, name: c.name, email: c.email };
}

export const VISITOR = Object.freeze({ type: 'visitor' });

export function viewerFromSession(db, rawToken) {
  if (!rawToken) return VISITOR;
  const s = db.prepare('SELECT * FROM Session WHERE token_hash = ?').get(sha256(rawToken));
  if (!s || now().getTime() >= Date.parse(s.expires_at)) return VISITOR;
  if (s.team_member_id) {
    const m = db.prepare('SELECT * FROM TeamMember WHERE id = ? AND active = 1').get(s.team_member_id);
    return m ? toViewer({ type: 'team', member: m }) : VISITOR;
  }
  const c = db.prepare('SELECT * FROM Customer WHERE id = ?').get(s.customer_id);
  return c ? toViewer({ type: 'customer', customer: c }) : VISITOR;
}

export function signOut(db, rawToken) {
  if (!rawToken) return;
  const s = db.prepare('SELECT * FROM Session WHERE token_hash = ?').get(sha256(rawToken));
  if (!s) return;
  db.prepare('DELETE FROM Session WHERE id = ?').run(s.id);
  logEvent(db, s.team_member_id ? `team:${s.team_member_id}` : `customer:${s.customer_id}`, 'signed_out', {});
}

export function unsubscribe(db, rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new AppError(400, MSG.badEmail);
  if (isTeamEmail(db, email)) return { email, team: true };
  return tx(db, () => {
    const c = findOrCreateCustomer(db, email);
    if (!c.unsubscribed_at) {
      db.prepare('UPDATE Customer SET unsubscribed_at = ? WHERE id = ?').run(nowIso(), c.id);
      logEvent(db, `customer:${c.id}`, 'unsubscribed', { email });
    }
    return { email, team: false };
  });
}
