import crypto from 'node:crypto';
import { formatDate } from './dates.js';

export const NOT_ADDED = 'Ask the people team to add you.';

/**
 * Person checks shared by every sign-in path: the email must match an active Person
 * whose start date (if any) is today or earlier (R10).
 * Returns { person } or { refusal: { status, message } }.
 */
export function checkPerson(person, today) {
  if (!person || !person.active) return { refusal: { status: 403, message: NOT_ADDED } };
  if (person.start_date && person.start_date > today) {
    return { refusal: { status: 403, message: `Your account opens on ${formatDate(person.start_date, today.slice(0, 4))}.` } };
  }
  return { person };
}

export function checkEmail(db, email, today, allowedDomain) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!e) return { refusal: { status: 403, message: NOT_ADDED } };
  if (allowedDomain && !e.endsWith('@' + allowedDomain)) return { refusal: { status: 403, message: NOT_ADDED } };
  const person = db.prepare('SELECT * FROM person WHERE email = ?').get(e);
  return checkPerson(person, today);
}

const SESSION_DAYS = 90;

export function createSession(db, personId, nowMs) {
  const id = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO session (id, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hash(id), personId, new Date(nowMs).toISOString(), new Date(nowMs + SESSION_DAYS * 86400000).toISOString());
  return id;
}

export function sessionPersonId(db, token, nowMs) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM session WHERE id = ?').get(hash(token));
  if (!row || row.expires_at < new Date(nowMs).toISOString()) return null;
  return row.person_id;
}

export function deleteSession(db, token) {
  if (token) db.prepare('DELETE FROM session WHERE id = ?').run(hash(token));
}

function hash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
