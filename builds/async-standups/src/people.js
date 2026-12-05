'use strict';
// Admin -> People (R13) and the shared "remove from standups" step of R4.

const { tx, newId } = require('./db');
const { toIso, isValidTimeZone } = require('./tz');
const { AppError, getPerson, findPerson, requireAdmin } = require('./access');

const AT_LEAST_ONE_ADMIN = 'At least one active admin is needed.';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function bool(v) {
  if (Array.isArray(v)) v = v[v.length - 1];
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
}
function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined; }

function listPeople(db) {
  return db.prepare('SELECT * FROM person ORDER BY name COLLATE NOCASE, email').all()
    .map((p) => ({ ...p, is_admin: !!p.is_admin, active: !!p.active }));
}

function validateName(name) {
  const n = String(name ?? '').trim();
  if (n.length < 1 || n.length > 80) throw new AppError(400, 'Name must be 1 to 80 characters.');
  return n;
}
function validateEmail(email) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(e)) throw new AppError(400, 'Enter a valid email address.');
  return e;
}
function validateZone(z) {
  const zone = String(z ?? '').trim();
  if (!isValidTimeZone(zone)) throw new AppError(400, 'Pick a time zone from the list.');
  return zone;
}

function activeAdminCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM person WHERE is_admin = 1 AND active = 1').get().n;
}

// R4 removal: sets removed_at and deletes open check-ins with no submission.
// Submitted reports and blockers stay. standupId null = every standup.
function removeMemberships(db, personId, nowIso, standupId = null) {
  const members = standupId
    ? db.prepare('SELECT * FROM member WHERE person_id = ? AND standup_id = ? AND removed_at IS NULL').all(personId, standupId)
    : db.prepare('SELECT * FROM member WHERE person_id = ? AND removed_at IS NULL').all(personId);
  for (const m of members) {
    db.prepare('UPDATE member SET removed_at = ? WHERE id = ?').run(nowIso, m.id);
    deleteOpenUnsubmitted(db, m.standup_id, personId);
  }
  return members.length;
}
function deleteOpenUnsubmitted(db, standupId, personId) {
  // Outbox rows stay as a record of what was sent; they just lose the link
  // to the deleted check-in.
  db.prepare(`UPDATE notification SET check_in_id = NULL WHERE check_in_id IN (SELECT id FROM check_in
    WHERE standup_id = ? AND person_id = ? AND status = 'open' AND submitted_at IS NULL)`).run(standupId, personId);
  db.prepare("DELETE FROM check_in WHERE standup_id = ? AND person_id = ? AND status = 'open' AND submitted_at IS NULL").run(standupId, personId);
}

function addPerson(db, clock, actor, input) {
  requireAdmin(actor);
  const name = validateName(input.name);
  const email = validateEmail(input.email);
  const zone = has(input, 'time_zone') && String(input.time_zone).trim() !== '' ? validateZone(input.time_zone) : 'America/New_York';
  const isAdmin = bool(input.is_admin) ? 1 : 0;
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM person WHERE email = ?').get(email)) throw new AppError(409, 'A person with this email already exists.');
    const id = newId();
    db.prepare('INSERT INTO person (id, name, email, time_zone, is_admin, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
      .run(id, name, email, zone, isAdmin, toIso(clock.now()));
    return getPerson(db, id);
  });
}

// Partial update: only fields present in input change.
function updatePerson(db, clock, actor, idOrEmail, input) {
  requireAdmin(actor);
  return tx(db, () => {
    const p = findPerson(db, idOrEmail);
    if (!p) throw new AppError(404, 'Not found');
    const name = has(input, 'name') ? validateName(input.name) : p.name;
    const email = has(input, 'email') ? validateEmail(input.email) : p.email;
    const zone = has(input, 'time_zone') ? validateZone(input.time_zone) : p.time_zone;
    const isAdmin = has(input, 'is_admin') ? bool(input.is_admin) : p.is_admin;
    if (email !== p.email && db.prepare('SELECT 1 FROM person WHERE email = ? AND id <> ?').get(email, p.id)) {
      throw new AppError(409, 'A person with this email already exists.');
    }
    if (p.is_admin && !isAdmin && p.active && activeAdminCount(db) <= 1) throw new AppError(409, AT_LEAST_ONE_ADMIN);
    db.prepare('UPDATE person SET name = ?, email = ?, time_zone = ?, is_admin = ? WHERE id = ?')
      .run(name, email, zone, isAdmin ? 1 : 0, p.id);
    return getPerson(db, p.id);
  });
}

function deactivatePerson(db, clock, actor, idOrEmail) {
  requireAdmin(actor);
  return tx(db, () => {
    const p = findPerson(db, idOrEmail);
    if (!p) throw new AppError(404, 'Not found');
    if (!p.active) return p;
    if (p.is_admin && activeAdminCount(db) <= 1) throw new AppError(409, AT_LEAST_ONE_ADMIN);
    db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(p.id);
    removeMemberships(db, p.id, toIso(clock.now()));
    return getPerson(db, p.id);
  });
}

// Reactivating does not add the person back to any standup.
function reactivatePerson(db, clock, actor, idOrEmail) {
  requireAdmin(actor);
  return tx(db, () => {
    const p = findPerson(db, idOrEmail);
    if (!p) throw new AppError(404, 'Not found');
    db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(p.id);
    return getPerson(db, p.id);
  });
}

module.exports = {
  listPeople, addPerson, updatePerson, deactivatePerson, reactivatePerson,
  removeMemberships, deleteOpenUnsubmitted, bool, has, AT_LEAST_ONE_ADMIN,
};
