// Admin actions on people, teams and collections (section 10 screens 7 and 8; R3 and R15).
// Every function checks its own rules and throws UserError with the message to show.
// Callers must already have checked that the actor is an admin (see requireAdmin in app.js).
import { randomUUID } from 'node:crypto';
import { tx } from './db.js';

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const trim = (v) => (v == null ? '' : String(v).trim());
const bool = (v) => v === true || v === 1 || v === '1' || v === 'on' || v === 'true' || v === 'yes';

// ---------- Lookups ----------

export function getPerson(db, id) {
  return db.prepare('SELECT * FROM person WHERE id = ?').get(id) || null;
}

export function getTeam(db, id) {
  return db.prepare('SELECT * FROM team WHERE id = ?').get(id) || null;
}

export function getCollection(db, id) {
  return db.prepare('SELECT * FROM collection WHERE id = ?').get(id) || null;
}

export function collectionTeamIds(db, collectionId) {
  return db.prepare('SELECT team_id FROM collection_team WHERE collection_id = ?').all(collectionId).map((r) => r.team_id);
}

export function collectionEditors(db, collectionId) {
  // In the order they were added.
  return db.prepare(`SELECT p.* FROM collection_editor ce JOIN person p ON p.id = ce.person_id
    WHERE ce.collection_id = ? ORDER BY ce.rowid`).all(collectionId);
}

/** R2: a person can see a collection when it is for everyone, their team is one of its teams, or they are an admin. */
export function canSeeCollection({ person, visibility, teamIds }) {
  if (!person) return false;
  if (person.is_admin) return true;
  if (visibility === 'everyone') return true;
  return teamIds.includes(person.team_id);
}

function activeAdminCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM person WHERE is_admin = 1 AND active = 1').get().n;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function listNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// ---------- People ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_RE = /^[UW][A-Z0-9]{1,20}$/;

function validatePersonFields(db, input, existingId = null) {
  const name = trim(input.name);
  if (name.length < 1 || name.length > 80) throw new UserError('Enter a name of 1 to 80 characters.');
  const email = trim(input.email).toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) throw new UserError('Enter a valid email address.');
  const clash = db.prepare('SELECT name FROM person WHERE email = ? AND id IS NOT ?').get(email, existingId);
  if (clash) throw new UserError(`${email} is already used by ${clash.name}.`);
  const teamId = trim(input.team_id);
  if (!teamId || !getTeam(db, teamId)) throw new UserError('Pick a team.');
  const slackRaw = trim(input.slack_user_id).toUpperCase();
  const slackUserId = slackRaw === '' ? null : slackRaw;
  if (slackUserId && !SLACK_RE.test(slackUserId)) throw new UserError('Slack user IDs look like U0ABC123.');
  if (slackUserId) {
    const s = db.prepare('SELECT name FROM person WHERE slack_user_id = ? AND id IS NOT ?').get(slackUserId, existingId);
    if (s) throw new UserError(`${slackUserId} is already linked to ${s.name}.`);
  }
  return { name, email, team_id: teamId, is_admin: bool(input.is_admin) ? 1 : 0, slack_user_id: slackUserId };
}

/**
 * R3: every editor must be able to see the collections they edit. Used when a person's team or admin flag changes.
 */
function assertStillSeesEditedCollections(db, before, after) {
  const edited = db.prepare(`SELECT c.* FROM collection_editor ce JOIN collection c ON c.id = ce.collection_id
    WHERE ce.person_id = ? ORDER BY c.name`).all(before.id);
  const lost = edited.filter((c) => !canSeeCollection({ person: after, visibility: c.visibility, teamIds: collectionTeamIds(db, c.id) }));
  if (lost.length) {
    const names = listNames(lost.map((c) => c.name));
    const it = lost.length === 1 ? 'it' : 'them';
    throw new UserError(`${before.name} edits ${names} and couldn't see ${it} any more. Remove them as an editor first.`);
  }
}

export function addPerson(db, input) {
  return tx(db, () => {
    const f = validatePersonFields(db, input);
    const id = randomUUID();
    db.prepare(`INSERT INTO person (id, name, email, team_id, is_admin, active, slack_user_id, slack_lookup_error)
      VALUES (?, ?, ?, ?, ?, 1, ?, NULL)`).run(id, f.name, f.email, f.team_id, f.is_admin, f.slack_user_id);
    return getPerson(db, id);
  });
}

export function updatePerson(db, id, input) {
  return tx(db, () => {
    const before = getPerson(db, id);
    if (!before) throw new UserError('Not found', 404);
    const f = validatePersonFields(db, input, id);
    // R15: there must always be at least one active admin.
    if (before.is_admin && before.active && !f.is_admin && activeAdminCount(db) <= 1) {
      throw new UserError('At least one active admin is needed.');
    }
    assertStillSeesEditedCollections(db, before, { ...before, team_id: f.team_id, is_admin: f.is_admin });
    // Editing the Slack ID by hand clears an old lookup error (section 10, screen 7).
    const slackChanged = f.slack_user_id !== before.slack_user_id;
    db.prepare(`UPDATE person SET name = ?, email = ?, team_id = ?, is_admin = ?, slack_user_id = ?,
      slack_lookup_error = CASE WHEN ? THEN NULL ELSE slack_lookup_error END WHERE id = ?`)
      .run(f.name, f.email, f.team_id, f.is_admin, f.slack_user_id, slackChanged || f.slack_user_id ? 1 : 0, id);
    return getPerson(db, id);
  });
}

export function setPersonActive(db, id, active) {
  return tx(db, () => {
    const p = getPerson(db, id);
    if (!p) throw new UserError('Not found', 404);
    if (!active && p.active && p.is_admin && activeAdminCount(db) <= 1) {
      throw new UserError('At least one active admin is needed.');
    }
    // R15: a deactivated person's flags stay open and their cards need a new owner (computed in trust),
    // so nothing else changes here. Editor rows are kept and shown as "(inactive)".
    db.prepare('UPDATE person SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    return getPerson(db, id);
  });
}

// ---------- Teams ----------

function validateTeamName(db, raw, existingId = null) {
  const name = trim(raw);
  if (name.length < 1 || name.length > 40) throw new UserError('Enter a team name of 1 to 40 characters.');
  const clash = db.prepare('SELECT name FROM team WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(name, existingId);
  if (clash) throw new UserError(`There is already a team called ${clash.name}.`);
  return name;
}

export function addTeam(db, input) {
  return tx(db, () => {
    const name = validateTeamName(db, input.name);
    const id = randomUUID();
    db.prepare('INSERT INTO team (id, name) VALUES (?, ?)').run(id, name);
    return getTeam(db, id);
  });
}

export function renameTeam(db, id, input) {
  return tx(db, () => {
    if (!getTeam(db, id)) throw new UserError('Not found', 404);
    const name = validateTeamName(db, input.name, id);
    db.prepare('UPDATE team SET name = ? WHERE id = ?').run(name, id);
    return getTeam(db, id);
  });
}

export function teamUsage(db, id) {
  return {
    people: db.prepare('SELECT COUNT(*) AS n FROM person WHERE team_id = ?').get(id).n,
    collections: db.prepare('SELECT COUNT(*) AS n FROM collection_team WHERE team_id = ?').get(id).n,
  };
}

export function deleteTeam(db, id) {
  return tx(db, () => {
    const team = getTeam(db, id);
    if (!team) throw new UserError('Not found', 404);
    const { people, collections } = teamUsage(db, id);
    if (people || collections) {
      const parts = [];
      if (people) parts.push(`has ${plural(people, 'person', 'people')}`);
      if (collections) parts.push(`is used by ${plural(collections, 'collection', 'collections')}`);
      throw new UserError(`${team.name} ${parts.join(' and ')}, so it can't be deleted.`);
    }
    db.prepare('DELETE FROM team WHERE id = ?').run(id);
  });
}

// ---------- Collections ----------

function asList(v) {
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

function validateCollectionFields(db, input, existingId = null) {
  const name = trim(input.name);
  if (name.length < 1 || name.length > 60) throw new UserError('Enter a collection name of 1 to 60 characters.');
  const clash = db.prepare('SELECT name FROM collection WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(name, existingId);
  if (clash) throw new UserError(`There is already a collection called ${clash.name}.`);
  const descRaw = trim(input.description);
  if (descRaw.length > 300) throw new UserError('Keep the description to 300 characters or fewer.');
  const visibility = trim(input.visibility);
  if (visibility !== 'everyone' && visibility !== 'teams') throw new UserError('Pick who can see this collection.');
  let teamIds = [];
  if (visibility === 'teams') {
    teamIds = [...new Set(asList(input.team_ids).map(trim).filter(Boolean))];
    for (const t of teamIds) if (!getTeam(db, t)) throw new UserError('Pick teams from the list.');
    if (teamIds.length === 0) throw new UserError(`Pick at least one team that can see ${name}.`);
  }
  return { name, description: descRaw === '' ? null : descRaw, visibility, teamIds };
}

function writeCollectionTeams(db, collectionId, teamIds) {
  db.prepare('DELETE FROM collection_team WHERE collection_id = ?').run(collectionId);
  const ins = db.prepare('INSERT INTO collection_team (collection_id, team_id) VALUES (?, ?)');
  for (const t of teamIds) ins.run(collectionId, t);
}

export function createCollection(db, input) {
  return tx(db, () => {
    const f = validateCollectionFields(db, input);
    const id = randomUUID();
    db.prepare('INSERT INTO collection (id, name, description, visibility) VALUES (?, ?, ?, ?)').run(id, f.name, f.description, f.visibility);
    writeCollectionTeams(db, id, f.teamIds);
    return getCollection(db, id);
  });
}

export function updateCollection(db, id, input) {
  return tx(db, () => {
    const before = getCollection(db, id);
    if (!before) throw new UserError('Not found', 404);
    const f = validateCollectionFields(db, input, id);
    // R3: refuse a visibility change that would leave an editor unable to see the collection.
    const lost = collectionEditors(db, id).filter((p) => !canSeeCollection({ person: p, visibility: f.visibility, teamIds: f.teamIds }));
    if (lost.length) {
      const names = listNames(lost.map((p) => p.name));
      const verb = lost.length === 1 ? 'edits' : 'edit';
      const editor = lost.length === 1 ? 'an editor' : 'editors';
      throw new UserError(`${names} ${verb} ${before.name} and couldn't see it any more. Remove them as ${editor} first.`);
    }
    db.prepare('UPDATE collection SET name = ?, description = ?, visibility = ? WHERE id = ?').run(f.name, f.description, f.visibility, id);
    writeCollectionTeams(db, id, f.teamIds);
    return getCollection(db, id);
  });
}

export function deleteCollection(db, id) {
  return tx(db, () => {
    const c = getCollection(db, id);
    if (!c) throw new UserError('Not found', 404);
    const n = db.prepare('SELECT COUNT(*) AS n FROM card WHERE collection_id = ?').get(id).n;
    if (n) throw new UserError(`${c.name} has ${plural(n, 'card', 'cards')}, so it can't be deleted.`);
    db.prepare('DELETE FROM collection_editor WHERE collection_id = ?').run(id);
    db.prepare('DELETE FROM collection_team WHERE collection_id = ?').run(id);
    db.prepare('DELETE FROM collection WHERE id = ?').run(id);
  });
}

export function addEditor(db, collectionId, personId) {
  return tx(db, () => {
    const c = getCollection(db, collectionId);
    if (!c) throw new UserError('Not found', 404);
    const p = getPerson(db, trim(personId));
    if (!p) throw new UserError('Pick a person to add as an editor.');
    if (db.prepare('SELECT 1 FROM collection_editor WHERE collection_id = ? AND person_id = ?').get(c.id, p.id)) {
      throw new UserError(`${p.name} already edits ${c.name}.`);
    }
    if (!p.active) throw new UserError(`${p.name} is inactive, so they can't edit ${c.name}.`);
    if (!canSeeCollection({ person: p, visibility: c.visibility, teamIds: collectionTeamIds(db, c.id) })) {
      throw new UserError(`${p.name} can't see ${c.name}, so they can't edit it.`);
    }
    db.prepare('INSERT INTO collection_editor (collection_id, person_id) VALUES (?, ?)').run(c.id, p.id);
  });
}

export function removeEditor(db, collectionId, personId) {
  return tx(db, () => {
    const c = getCollection(db, collectionId);
    if (!c) throw new UserError('Not found', 404);
    // R3: their cards stay with them; trust rule 1 then says the card needs a new owner.
    db.prepare('DELETE FROM collection_editor WHERE collection_id = ? AND person_id = ?').run(collectionId, personId);
  });
}
