'use strict';
// Shared lookups and the R1/R2 permission checks.

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function personRow(row) {
  if (!row) return null;
  return { ...row, is_admin: !!row.is_admin, active: !!row.active };
}
function getPerson(db, id) {
  return personRow(db.prepare('SELECT * FROM person WHERE id = ?').get(id));
}
function getPersonByEmail(db, email) {
  return personRow(db.prepare('SELECT * FROM person WHERE email = ?').get(String(email || '').trim().toLowerCase()));
}
// Path parameters for people accept the id or the email address.
function findPerson(db, idOrEmail) {
  return getPerson(db, idOrEmail) || getPersonByEmail(db, idOrEmail);
}

function standupRow(row) {
  if (!row) return null;
  return { ...row, days: JSON.parse(row.days) };
}
function slugify(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, '-');
}
function getStandup(db, id) {
  return standupRow(db.prepare('SELECT * FROM standup WHERE id = ?').get(id));
}
// Path parameters for standups accept the id or the name as a slug
// ("product-daily").
function findStandup(db, idOrSlug) {
  const byId = getStandup(db, idOrSlug);
  if (byId) return byId;
  const slug = slugify(decodeURIComponent(idOrSlug || ''));
  for (const row of db.prepare('SELECT * FROM standup ORDER BY created_at').all()) {
    if (slugify(row.name) === slug) return standupRow(row);
  }
  return null;
}

function activeMembership(db, standupId, personId) {
  return db.prepare('SELECT * FROM member WHERE standup_id = ? AND person_id = ? AND removed_at IS NULL').get(standupId, personId) || null;
}

// R2: team standups are readable by every active person; members-only ones
// by their members (any flags, not removed) and admins.
function canSee(db, user, standup) {
  if (!user || !user.active) return false;
  if (standup.visibility === 'team') return true;
  if (user.is_admin) return true;
  return !!activeMembership(db, standup.id, user.id);
}

// Managers of the standup (active, not removed) and admins.
function canManage(db, user, standup) {
  if (!user || !user.active) return false;
  if (user.is_admin) return true;
  const m = activeMembership(db, standup.id, user.id);
  return !!(m && m.is_manager);
}

function requireVisibleStandup(db, user, idOrSlug) {
  const s = findStandup(db, idOrSlug);
  if (!s || !canSee(db, user, s)) throw new AppError(404, 'Not found');
  return s;
}

function changeRefusal(standup) {
  return `Only managers of ${standup.name} and admins can change this standup.`;
}
function requireManage(db, user, standup) {
  if (!canManage(db, user, standup)) throw new AppError(403, changeRefusal(standup));
}

function requireAdmin(user) {
  if (!user || !user.is_admin) throw new AppError(403, 'Admins only');
}

module.exports = {
  AppError, getPerson, getPersonByEmail, findPerson, getStandup, findStandup, slugify,
  activeMembership, canSee, canManage, requireVisibleStandup, requireManage, requireAdmin, changeRefusal,
};
