// Cards: visibility (R2), trust loading (section 6, R12) and every action in section 7 with R1 and R4 to R11.
// Each action runs in one transaction, checks its own permissions and states, writes exactly one CardEvent
// per action (R19) and throws UserError with the message to show. Notifications (section 11) are queued in the
// outbox inside the same transaction (R17); src/outbox.js sends them after the commit.
import { randomUUID } from 'node:crypto';
import { tx, getMeta, setMeta } from './db.js';
import * as notify from './notifications.js';
import { UserError, canSeeCollection, collectionTeamIds, getCollection, getPerson } from './admin-ops.js';
import { computeTrust, verifiedUntilFor } from './trust.js';

export const INTERVALS = [30, 90, 180, 365];
export const kb = (n) => `KB-${n}`;
const trim = (v) => (v == null ? '' : String(v).trim());
const bool = (v) => v === true || v === 1 || v === '1' || v === 'on' || v === 'true' || v === 'yes';
const chars = (s) => [...s].length;

// ---------- lookups and visibility ----------

export function parseCardNumber(s) {
  const m = /^(?:kb-)?(\d{1,9})$/i.exec(String(s ?? '').trim());
  return m ? Number(m[1]) : null;
}

export function getCardByNumber(db, number) {
  return db.prepare('SELECT * FROM card WHERE number = ?').get(number) || null;
}

export function cardLists(card) {
  return { questions: JSON.parse(card.questions || '[]'), tags: JSON.parse(card.tags || '[]') };
}

export function isEditor(db, person, collectionId) {
  if (!person) return false;
  if (person.is_admin) return true; // Admins count as editors of every collection.
  return !!db.prepare('SELECT 1 FROM collection_editor WHERE collection_id = ? AND person_id = ?').get(collectionId, person.id);
}

/** An owner must be an active editor of the collection, or an active admin (R4). */
export function canOwn(db, person, collectionId) {
  return !!person && !!person.active && isEditor(db, person, collectionId);
}

export function canSeeCollectionId(db, person, collection) {
  return canSeeCollection({ person, visibility: collection.visibility, teamIds: collectionTeamIds(db, collection.id) });
}

/** R2: cards in collections a person can't see don't exist for them; drafts are visible only to editors. */
export function canSeeCard(db, person, card, collection = getCollection(db, card.collection_id)) {
  if (!collection || !canSeeCollectionId(db, person, collection)) return false;
  if (card.status === 'draft') return isEditor(db, person, collection.id);
  return true;
}

export function visibleCollections(db, person) {
  return db.prepare('SELECT * FROM collection ORDER BY name COLLATE NOCASE').all().filter((c) => canSeeCollectionId(db, person, c));
}

/** The card as the person may see it, or UserError "Not found" (404). */
export function requireVisibleCard(db, person, number) {
  const n = typeof number === 'number' ? number : parseCardNumber(number);
  const card = n == null ? null : getCardByNumber(db, n);
  if (!card) throw new UserError('Not found', 404);
  const collection = getCollection(db, card.collection_id);
  if (!canSeeCard(db, person, card, collection)) throw new UserError('Not found', 404);
  return { card, collection };
}

export function openFlags(db, cardId) {
  return db.prepare(`SELECT f.*, p.name AS person_name FROM flag f JOIN person p ON p.id = f.person_id
    WHERE f.card_id = ? AND f.status = 'open' ORDER BY f.created_at, f.rowid`).all(cardId);
}

const nameOf = (db, id) => (id ? (getPerson(db, id) || {}).name || '' : '');

/** Gather the facts for computeTrust (section 6) from the database. Nothing is stored (R12). */
export function trustInputs(db, card, { today, timeZone, collection = null }) {
  const coll = collection || getCollection(db, card.collection_id);
  const owner = card.owner_id ? getPerson(db, card.owner_id) : null;
  return {
    status: card.status,
    owner: owner ? { name: owner.name, active: !!owner.active, canOwn: isEditor(db, owner, coll.id) } : null,
    collectionName: coll.name,
    openFlags: card.status === 'published'
      ? openFlags(db, card.id).map((f) => ({ personName: f.person_name, createdAt: f.created_at, reason: f.reason }))
      : [],
    needsVerification: card.needs_verification,
    needsVerificationByName: nameOf(db, card.needs_verification_by),
    needsVerificationAt: card.needs_verification_at,
    verifiedAt: card.verified_at,
    verifiedByName: nameOf(db, card.verified_by),
    verifiedUntil: card.verified_until,
    reviewIntervalDays: card.review_interval_days,
    today,
    timeZone,
  };
}

export function trustOf(db, card, opts) {
  return computeTrust(trustInputs(db, card, opts));
}

// ---------- field rules (R4) ----------

function asList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map(trim);
  return String(v).replace(/\r\n?/g, '\n').split('\n').map(trim);
}

function parseTags(v) {
  const raw = Array.isArray(v) ? v.map(trim) : String(v ?? '').split(/[\s,]+/);
  return [...new Set(raw.map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

function parseInterval(v) {
  const s = trim(v).toLowerCase();
  if (s === 'never' || s === 'none') return { ok: true, value: null };
  const n = Number(s);
  if (s !== '' && INTERVALS.includes(n)) return { ok: true, value: n };
  return { ok: false };
}

/**
 * The card fields after applying the input. Missing fields keep the card's current values (a new card
 * starts empty, review every 90 days). `publishing` adds the publish-only rules.
 */
function cardFields(db, input, { card, collection, publishing }) {
  const has = (k) => input[k] !== undefined;
  const cur = card ? cardLists(card) : { questions: [], tags: [] };

  const title = has('title') ? trim(input.title) : card ? card.title : '';
  if (chars(title) < 5 || chars(title) > 120) throw new UserError('Write the title as a question of 5 to 120 characters.');

  const body = has('body') ? String(input.body).replace(/\r\n?/g, '\n').replace(/\s+$/, '').replace(/^\n+/, '') : card ? card.body : '';
  if (chars(body) > 5000 || (publishing && chars(body) < 1)) throw new UserError('The answer needs 1 to 5,000 characters.');

  const questions = has('questions') ? asList(input.questions).filter(Boolean) : cur.questions;
  if (questions.length > 5) throw new UserError('Add at most 5 alternate questions.');
  if (questions.some((q) => chars(q) < 3 || chars(q) > 120)) throw new UserError('Each alternate question needs 3 to 120 characters.');

  const tags = has('tags') ? parseTags(input.tags) : cur.tags;
  if (tags.some((t) => !/^[a-z0-9-]+$/.test(t))) throw new UserError('Tags use lowercase letters, digits and hyphens.');
  if (tags.some((t) => t.length < 2 || t.length > 30)) throw new UserError('Each tag needs 2 to 30 characters.');
  if (tags.length > 8) throw new UserError('Use at most 8 tags.');

  let interval = card ? card.review_interval_days : 90;
  if (has('review_interval_days')) {
    const p = parseInterval(input.review_interval_days);
    if (!p.ok) throw new UserError('Pick how often this card is reviewed.');
    interval = p.value;
  }
  return { title, body, questions, tags, interval };
}

/** R4: the owner must be an active editor of the collection (or an admin). */
function assertCanOwn(db, person, collection) {
  if (!person) throw new UserError('Pick an owner from the list.');
  if (!person.active) throw new UserError(`${person.name} is inactive, so they can't own cards in ${collection.name}.`);
  if (!isEditor(db, person, collection.id)) throw new UserError(`${person.name} isn't an editor of ${collection.name}.`);
}

// ---------- shared pieces ----------

function addEvent(db, card, actor, at, type, data = {}) {
  db.prepare('INSERT INTO card_event (id, card_id, actor_id, created_at, type, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), card.id, actor ? actor.id : null, at, type, JSON.stringify(data));
}

/** Resolve every open flag of the card; returns the flags that were resolved. */
function resolveOpenFlags(db, card, actor, at, resolution) {
  const flags = db.prepare("SELECT * FROM flag WHERE card_id = ? AND status = 'open' ORDER BY created_at, rowid").all(card.id);
  db.prepare(`UPDATE flag SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = ?
    WHERE card_id = ? AND status = 'open'`).run(at, actor.id, resolution, card.id);
  return flags;
}

/** Section 6 "Verifying": returns the open flags it resolved. */
function applyVerification(db, card, owner, nowMs, nowIso, timeZone, interval) {
  db.prepare(`UPDATE card SET verified_at = ?, verified_by = ?, verified_until = ?,
    needs_verification = NULL, needs_verification_by = NULL, needs_verification_at = NULL,
    reminder_sent_for = NULL, overdue_sent_for = NULL WHERE id = ?`)
    .run(nowIso, owner.id, verifiedUntilFor(nowMs, interval, timeZone), card.id);
  return resolveOpenFlags(db, card, owner, nowIso, 'verified');
}

function setNeedsVerification(db, card, kind, by, at) {
  db.prepare('UPDATE card SET needs_verification = ?, needs_verification_by = ?, needs_verification_at = ? WHERE id = ?')
    .run(kind, by.id, at, card.id);
}

function stateError(card) {
  return new UserError(`${kb(card.number)} is ${card.status === 'draft' ? 'a draft' : card.status}.`, 409);
}

function requireStatus(card, ...allowed) {
  if (!allowed.includes(card.status)) throw stateError(card);
}

function requireEditor(db, actor, collection) {
  if (!isEditor(db, actor, collection.id)) throw new UserError(`Only editors of ${collection.name} can do this.`, 403);
}

function nextCardNumber(db) {
  const stored = Number(getMeta(db, 'next_card_number')) || 0;
  const max = db.prepare('SELECT MAX(number) AS n FROM card').get().n || 100;
  const n = Math.max(stored, max + 1, 101);
  setMeta(db, 'next_card_number', String(n + 1));
  return n;
}

// ---------- actions (section 7) ----------

/**
 * Create (and optionally publish in the same transaction). input: title, body, questions, tags,
 * review_interval_days, owner_id, verify_now. Returns the card number.
 */
export function createCard(db, clock, actor, collectionId, input, { publish = false } = {}) {
  return tx(db, () => {
    const collection = getCollection(db, collectionId);
    if (!collection || !canSeeCollectionId(db, actor, collection)) throw new UserError('Not found', 404);
    requireEditor(db, actor, collection);
    const f = cardFields(db, input, { card: null, collection, publishing: false });
    const ownerId = input.owner_id === undefined ? actor.id : trim(input.owner_id) || null;
    const owner = ownerId ? getPerson(db, ownerId) : null;
    if (ownerId && !owner) throw new UserError('Pick an owner from the list.');
    if (owner) assertCanOwn(db, owner, collection);
    const now = clock.nowIso();
    const id = randomUUID();
    const number = nextCardNumber(db);
    db.prepare(`INSERT INTO card (id, number, collection_id, status, title, body, questions, tags, owner_id,
      review_interval_days, version, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`)
      .run(id, number, collection.id, f.title, f.body, JSON.stringify(f.questions), JSON.stringify(f.tags),
        owner ? owner.id : null, f.interval, actor.id, now, actor.id, now);
    const card = getCardByNumber(db, number);
    addEvent(db, card, actor, now, 'created', {});
    if (publish) publishInTx(db, clock, actor, card, collection, { ...input, version: '0', owner_id: undefined });
    return number;
  });
}

/** Edit draft: draft → draft, nothing else (an owner change by the owner or an admin is a Change owner). */
export function saveDraft(db, clock, actor, number, input) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireEditor(db, actor, collection);
    checkVersion(db, card, input);
    requireStatus(card, 'draft');
    const f = cardFields(db, input, { card, collection, publishing: false });
    const now = clock.nowIso();
    db.prepare(`UPDATE card SET title = ?, body = ?, questions = ?, tags = ?, review_interval_days = ?,
      updated_by = ?, updated_at = ? WHERE id = ?`)
      .run(f.title, f.body, JSON.stringify(f.questions), JSON.stringify(f.tags), f.interval, actor.id, now, card.id);
    draftOwnerChange(db, actor, card, collection, input, now);
    return card.number;
  });
}

/** An owner picked in the draft editor. A first owner is part of editing; replacing one follows R10. */
function draftOwnerChange(db, actor, card, collection, input, now) {
  if (input.owner_id === undefined) return;
  const newId = trim(input.owner_id) || null;
  if (newId === card.owner_id) return;
  if (card.owner_id && !(actor.id === card.owner_id || actor.is_admin)) {
    throw new UserError(`Only the card's owner, ${nameOf(db, card.owner_id)}, or an admin can change its owner.`, 403);
  }
  const owner = newId ? getPerson(db, newId) : null;
  if (newId && !owner) throw new UserError('Pick an owner from the list.');
  if (owner) assertCanOwn(db, owner, collection);
  db.prepare('UPDATE card SET owner_id = ? WHERE id = ?').run(newId, card.id);
  if (card.owner_id) addEvent(db, card, actor, now, 'owner_changed', { old_owner_id: card.owner_id, new_owner_id: newId });
}

/** R6: the form carries the version it was opened at; checked inside the saving transaction. */
function checkVersion(db, card, input) {
  if (input.version === undefined || input.version === null || trim(input.version) === '') {
    throw new UserError('Reload the card and edit again: the form didn\'t say which version you were editing.', 409);
  }
  if (Number(input.version) !== card.version) {
    throw new UserError(`Someone published a newer version (version ${card.version} by ${nameOf(db, card.updated_by)}) while you were editing. Copy your changes, reload and edit again.`, 409);
  }
}

/**
 * Publish (draft → published, version 1) or Edit (published → published, a new version with a change note).
 * input: the card fields, version (the version the form was opened at), change_note, verify_now,
 * notify_followers, and for drafts owner_id.
 */
export function publishCard(db, clock, actor, number, input) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireEditor(db, actor, collection);
    checkVersion(db, card, input);
    requireStatus(card, 'draft', 'published');
    publishInTx(db, clock, actor, card, collection, input);
    return card.number;
  });
}

function publishInTx(db, clock, actor, card, collection, input) {
  const first = card.status === 'draft';
  const f = cardFields(db, input, { card, collection, publishing: true });
  const now = clock.nowIso();
  const nowMs = clock.nowMs();

  if (first) {
    draftOwnerChange(db, actor, card, collection, input, now);
  } else if (input.owner_id !== undefined && trim(input.owner_id) !== (card.owner_id || '')) {
    throw new UserError('Use Change owner to hand this card to someone else.');
  }
  const ownerId = db.prepare('SELECT owner_id FROM card WHERE id = ?').get(card.id).owner_id;
  const owner = ownerId ? getPerson(db, ownerId) : null;
  if (first) {
    if (!owner) throw new UserError('Pick an owner before publishing.');
    assertCanOwn(db, owner, collection);
  }

  let changeNote = '';
  if (!first) {
    changeNote = trim(input.change_note);
    if (chars(changeNote) < 3 || chars(changeNote) > 200) throw new UserError('Say what changed in 3 to 200 characters.');
  }

  const version = card.version + 1;
  const res = db.prepare(`UPDATE card SET status = 'published', title = ?, body = ?, questions = ?, tags = ?,
    review_interval_days = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ? AND version = ?`)
    .run(f.title, f.body, JSON.stringify(f.questions), JSON.stringify(f.tags), f.interval, version, actor.id, now, card.id, card.version);
  if (res.changes !== 1) throw new UserError('Someone published a newer version while you were editing. Copy your changes, reload and edit again.', 409);
  db.prepare(`INSERT INTO card_version (id, card_id, number, title, body, questions, tags, change_note, author_id, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), card.id, version, f.title, f.body, JSON.stringify(f.questions), JSON.stringify(f.tags), changeNote, actor.id, now);

  // R8: the owner may verify now (ticked by default in the form); anyone else leaves it for the owner.
  const isOwner = !!owner && owner.id === actor.id;
  const verifyNow = isOwner && bool(input.verify_now) && canOwn(db, owner, collection.id);
  const data = { version, verified: verifyNow };
  let resolved = [];
  if (verifyNow) {
    resolved = applyVerification(db, card, owner, nowMs, now, clock.timeZone(), f.interval);
    data.flags_resolved = resolved.length;
  } else {
    setNeedsVerification(db, card, first ? 'not_verified' : 'edited', actor, now);
  }
  // An unticked checkbox sends nothing, so the editor also sends notify_followers_shown: then a missing box
  // means unticked. A request without either (a direct API call) keeps the default, ticked.
  const notifyFollowers = !first && (input.notify_followers !== undefined
    ? bool(input.notify_followers)
    : !bool(input.notify_followers_shown));
  if (!first) data.notify_followers = notifyFollowers;
  addEvent(db, card, actor, now, first ? 'published' : 'updated', data);

  // Section 11, in the same transaction (R17).
  const saved = getCardByNumber(db, card.number);
  if (!isOwner) notify.notifyVerifyRequestAfterPublish(db, clock, { actor, owner, card: saved, version, changeNote });
  if (resolved.length) notify.notifyFlagsResolved(db, clock, { actor, card: saved, flags: resolved, how: 'verified' });
  if (notifyFollowers) notify.notifyFollowers(db, clock, { actor, card: saved, version, changeNote });
}

/** Verify (R7, section 6). */
export function verifyCard(db, clock, actor, number) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'published');
    if (card.owner_id !== actor.id) {
      throw new UserError(`Only the card's owner, ${nameOf(db, card.owner_id)}, can verify it.`, 403);
    }
    if (!canOwn(db, actor, collection.id)) throw new UserError('This card needs a new owner first.', 409);
    const now = clock.nowIso();
    const resolved = applyVerification(db, card, actor, clock.nowMs(), now, clock.timeZone(), card.review_interval_days);
    addEvent(db, card, actor, now, 'verified', { flags_resolved: resolved.length });
    notify.notifyFlagsResolved(db, clock, { actor, card: getCardByNumber(db, card.number), flags: resolved, how: 'verified' });
    return resolved.length;
  });
}

/** Flag (R9). */
export function flagCard(db, clock, actor, number, input) {
  return tx(db, () => {
    const { card } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'published');
    if (card.owner_id === actor.id) throw new UserError('You own this card. Edit or verify it instead.', 403);
    const reason = trim(input.reason);
    if (chars(reason) < 5 || chars(reason) > 500) throw new UserError('Explain what\'s wrong in 5 to 500 characters.');
    if (db.prepare("SELECT 1 FROM flag WHERE card_id = ? AND person_id = ? AND status = 'open'").get(card.id, actor.id)) {
      throw new UserError('You already flagged this card.', 409);
    }
    const now = clock.nowIso();
    const flagId = randomUUID();
    db.prepare("INSERT INTO flag (id, card_id, person_id, reason, created_at, status) VALUES (?, ?, ?, ?, ?, 'open')")
      .run(flagId, card.id, actor.id, reason, now);
    addEvent(db, card, actor, now, 'flagged', { flag_id: flagId });
    notify.notifyFlagged(db, clock, { actor, owner: card.owner_id ? getPerson(db, card.owner_id) : null, card, reason });
    return flagId;
  });
}

/** Withdraw flag: only the person who flagged (R9). */
export function withdrawFlag(db, clock, actor, number, flagId = null) {
  return tx(db, () => {
    const { card } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'published');
    const flag = flagId
      ? db.prepare("SELECT * FROM flag WHERE id = ? AND card_id = ? AND status = 'open'").get(flagId, card.id)
      : db.prepare("SELECT * FROM flag WHERE card_id = ? AND person_id = ? AND status = 'open'").get(card.id, actor.id);
    if (!flag) throw new UserError('There is no open flag of yours on this card.', 409);
    if (flag.person_id !== actor.id) throw new UserError('Only the person who flagged can withdraw it.', 403);
    const now = clock.nowIso();
    db.prepare("UPDATE flag SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = 'withdrawn' WHERE id = ?")
      .run(now, actor.id, flag.id);
    addEvent(db, card, actor, now, 'flag_withdrawn', { flag_id: flag.id });
  });
}

/** Change owner (R10): the current owner or an admin hands the card to another active editor (R4). */
export function changeOwner(db, clock, actor, number, input) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'draft', 'published');
    if (!(actor.is_admin || (card.owner_id && card.owner_id === actor.id))) {
      throw new UserError(card.owner_id
        ? `Only the card's owner, ${nameOf(db, card.owner_id)}, or an admin can change its owner.`
        : 'Only an admin can change the owner of this card.', 403);
    }
    const newOwner = getPerson(db, trim(input.owner_id));
    if (!newOwner) throw new UserError('Pick an owner from the list.');
    if (newOwner.id === card.owner_id) throw new UserError(`${newOwner.name} already owns ${kb(card.number)}.`);
    assertCanOwn(db, newOwner, collection);
    const now = clock.nowIso();
    db.prepare('UPDATE card SET owner_id = ? WHERE id = ?').run(newOwner.id, card.id);
    if (card.status === 'published') setNeedsVerification(db, card, 'not_verified', actor, now);
    addEvent(db, card, actor, now, 'owner_changed', { old_owner_id: card.owner_id, new_owner_id: newOwner.id });
    // R10: the new owner of a published card is told (a draft can't be verified yet).
    if (card.status === 'published') notify.notifyVerifyRequestAfterOwnerChange(db, clock, { actor, newOwner, card });
  });
}

/** Archive: editors of the collection, or the owner (R11). Open flags are resolved as archived. */
export function archiveCard(db, clock, actor, number) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'published');
    if (card.owner_id !== actor.id) requireEditor(db, actor, collection);
    const now = clock.nowIso();
    db.prepare("UPDATE card SET status = 'archived', archived_by = ?, archived_at = ? WHERE id = ?").run(actor.id, now, card.id);
    const resolved = resolveOpenFlags(db, card, actor, now, 'archived');
    addEvent(db, card, actor, now, 'archived', { flags_resolved: resolved.length });
    notify.notifyFlagsResolved(db, clock, { actor, card: getCardByNumber(db, card.number), flags: resolved, how: 'archived' });
    return resolved.length;
  });
}

/** Restore: editors of the collection; Unverified until the owner verifies it (R11). */
export function restoreCard(db, clock, actor, number) {
  return tx(db, () => {
    const { card, collection } = requireVisibleCard(db, actor, number);
    requireEditor(db, actor, collection);
    requireStatus(card, 'archived');
    const now = clock.nowIso();
    db.prepare("UPDATE card SET status = 'published', archived_by = NULL, archived_at = NULL WHERE id = ?").run(card.id);
    setNeedsVerification(db, card, 'restored', actor, now);
    addEvent(db, card, actor, now, 'restored', {});
  });
}

/** Delete: only drafts, by the draft's creator or an admin. Removes the card, its events and follows. */
export function deleteDraft(db, clock, actor, number) {
  return tx(db, () => {
    const { card } = requireVisibleCard(db, actor, number);
    if (card.status !== 'draft') throw new UserError(`${kb(card.number)} is ${card.status}. Only drafts can be deleted.`, 409);
    if (!(actor.is_admin || card.created_by === actor.id)) {
      throw new UserError(`Only the draft's creator, ${nameOf(db, card.created_by)}, or an admin can delete it.`, 403);
    }
    // Events go first: the database only lets events of a draft be deleted.
    db.prepare('DELETE FROM card_event WHERE card_id = ?').run(card.id);
    db.prepare('DELETE FROM follow WHERE card_id = ?').run(card.id);
    db.prepare('DELETE FROM flag WHERE card_id = ?').run(card.id);
    db.prepare('DELETE FROM card WHERE id = ?').run(card.id);
    return card.collection_id;
  });
}

/** Follow (R13): anyone who can see a published card. Not a section 7 action, so no event. */
export function followCard(db, clock, actor, number) {
  return tx(db, () => {
    const { card } = requireVisibleCard(db, actor, number);
    requireStatus(card, 'published');
    db.prepare('INSERT INTO follow (card_id, person_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(card.id, actor.id, clock.nowIso());
  });
}

export function unfollowCard(db, clock, actor, number) {
  return tx(db, () => {
    const { card } = requireVisibleCard(db, actor, number);
    db.prepare('DELETE FROM follow WHERE card_id = ? AND person_id = ?').run(card.id, actor.id);
  });
}

// ---------- reads for the screens ----------

export function cardVersions(db, cardId) {
  return db.prepare(`SELECT v.*, p.name AS author_name FROM card_version v JOIN person p ON p.id = v.author_id
    WHERE v.card_id = ? ORDER BY v.number DESC`).all(cardId);
}

export function cardEvents(db, cardId) {
  return db.prepare(`SELECT e.*, p.name AS actor_name FROM card_event e LEFT JOIN person p ON p.id = e.actor_id
    WHERE e.card_id = ? ORDER BY e.created_at DESC, e.rowid DESC`).all(cardId);
}

/** Active editors of the collection and active admins: who can own a card there (screen 4). */
export function ownerCandidates(db, collectionId) {
  return db.prepare(`SELECT * FROM person WHERE active = 1 AND (is_admin = 1 OR id IN
    (SELECT person_id FROM collection_editor WHERE collection_id = ?)) ORDER BY name COLLATE NOCASE`).all(collectionId);
}

export function isFollowing(db, cardId, personId) {
  return !!db.prepare('SELECT 1 FROM follow WHERE card_id = ? AND person_id = ?').get(cardId, personId);
}

export { nameOf };
