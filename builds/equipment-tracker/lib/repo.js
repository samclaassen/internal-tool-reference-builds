'use strict';
// Data access and the Phase 1 write actions (add/edit items, types, settings).
const crypto = require('node:crypto');
const { transaction } = require('./db');
const { formatTag } = require('./tags');
const { normalizeEmail } = require('./validate');

class UserError extends Error {
  constructor(messages, { status = 400, stale = false } = {}) {
    const list = Array.isArray(messages) ? messages : [messages];
    super(list.join(' '));
    this.messages = list;
    this.status = status;
    this.stale = stale;
  }
}

const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const plain = (row) => (row ? { ...row } : row);

const ITEM_FIELDS = ['type_id', 'make', 'model', 'serial_number', 'purchase_date', 'cost_cents', 'supplier', 'warranty_end', 'location', 'notes'];

function writeEvent(db, { itemId = null, actorId = null, type, data = null, at }) {
  db.prepare('INSERT INTO event (id, item_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId('evt'), itemId, actorId, type, data == null ? null : JSON.stringify(data), at);
}

// ---------- reads ----------

function getSettings(db) {
  return plain(db.prepare("SELECT * FROM settings WHERE id = 'settings'").get());
}

function listPeople(db) {
  return db.prepare('SELECT * FROM person ORDER BY is_it_admin DESC, name').all().map(plain);
}

function getPerson(db, id) {
  return plain(db.prepare('SELECT * FROM person WHERE id = ?').get(id));
}

function findPersonByEmail(db, email) {
  return plain(db.prepare('SELECT * FROM person WHERE email = ?').get(normalizeEmail(email)));
}

function listTypes(db) {
  return db.prepare(`SELECT t.*, (SELECT count(*) FROM item i WHERE i.type_id = t.id) AS item_count
    FROM item_type t ORDER BY t.active DESC, lower(t.name)`).all().map(plain);
}

const ITEM_SELECT = `SELECT i.*, t.name AS type_name, p.name AS holder_name, p.email AS holder_email
  FROM item i JOIN item_type t ON t.id = i.type_id LEFT JOIN person p ON p.id = i.holder_id`;

function listItems(db) {
  return db.prepare(`${ITEM_SELECT} ORDER BY i.tag`).all().map(plain);
}

function getItemByTag(db, tag) {
  return plain(db.prepare(`${ITEM_SELECT} WHERE i.tag = ?`).get(tag));
}

function listLocations(db) {
  return db.prepare("SELECT DISTINCT location FROM item WHERE location IS NOT NULL AND location <> '' ORDER BY lower(location)")
    .all().map((r) => r.location);
}

function listAssignments(db, itemId) {
  return db.prepare(`SELECT a.*, p.name AS person_name, ob.name AS checked_out_by_name, ib.name AS checked_in_by_name
    FROM assignment a JOIN person p ON p.id = a.person_id
    LEFT JOIN person ob ON ob.id = a.checked_out_by LEFT JOIN person ib ON ib.id = a.checked_in_by
    WHERE a.item_id = ? ORDER BY a.checked_out_at DESC`).all(itemId).map(plain);
}

function listItemEvents(db, itemId) {
  return db.prepare(`SELECT e.*, p.name AS actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id
    WHERE e.item_id = ? ORDER BY e.created_at DESC, e.rowid DESC`).all(itemId)
    .map((e) => ({ ...e, data: e.data ? JSON.parse(e.data) : null }));
}

// ---------- people and what they hold (R9 per-person value) ----------

/** Items a person currently holds, with `since` (when the open assignment started). */
function listHeldItems(db, personId) {
  return db.prepare(`SELECT i.*, t.name AS type_name, a.checked_out_at AS since, a.condition_out AS condition_out, a.id AS assignment_id
    FROM item i JOIN item_type t ON t.id = i.type_id
    LEFT JOIN assignment a ON a.item_id = i.id AND a.checked_in_at IS NULL
    WHERE i.status = 'assigned' AND i.holder_id = ? ORDER BY i.tag`).all(personId).map(plain);
}

/** Every person with the number and value of the items they hold. */
function listPeopleWithHoldings(db) {
  return db.prepare(`SELECT p.*,
      (SELECT count(*) FROM item i WHERE i.status = 'assigned' AND i.holder_id = p.id) AS held_count,
      (SELECT coalesce(sum(i.cost_cents), 0) FROM item i WHERE i.status = 'assigned' AND i.holder_id = p.id) AS held_value_cents,
      (SELECT count(*) FROM item i WHERE i.status = 'assigned' AND i.holder_id = p.id AND i.cost_cents IS NULL) AS held_cost_unknown
    FROM person p ORDER BY p.active DESC, lower(p.name)`).all().map(plain);
}

/** A person's assignments (all, or only the closed ones), newest first, with the item's tag and names. */
function listPersonAssignments(db, personId, { pastOnly = false } = {}) {
  return db.prepare(`SELECT a.*, i.tag, i.make, i.model, i.status AS item_status, ob.name AS checked_out_by_name, ib.name AS checked_in_by_name
    FROM assignment a JOIN item i ON i.id = a.item_id
    LEFT JOIN person ob ON ob.id = a.checked_out_by LEFT JOIN person ib ON ib.id = a.checked_in_by
    WHERE a.person_id = ? ${pastOnly ? 'AND a.checked_in_at IS NOT NULL' : ''}
    ORDER BY a.checked_out_at DESC`).all(personId).map(plain);
}

/** The open assignment of an item, or undefined. */
function getOpenAssignment(db, itemId) {
  return plain(db.prepare('SELECT * FROM assignment WHERE item_id = ? AND checked_in_at IS NULL').get(itemId));
}

// ---------- R4 ----------

function serialClash(db, serial, excludeItemId = null) {
  if (!serial) return null;
  return plain(db.prepare(`SELECT tag FROM item WHERE serial_number IS NOT NULL AND upper(serial_number) = upper(?)
    AND status <> 'retired' AND id IS NOT ? LIMIT 1`).get(serial, excludeItemId));
}

// ---------- items ----------

/** Add an item (in stock). values come from validateItemInput. R1 tag, R4 serial, event `created`. */
function createItem(db, values, { actorId, at }) {
  return transaction(db, () => {
    const clash = serialClash(db, values.serial_number);
    if (clash) throw new UserError(`Serial ${values.serial_number} is already on ${clash.tag}.`);
    const { id, tag } = insertNewItem(db, values, { at });
    writeEvent(db, { itemId: id, actorId, type: 'created', data: itemEventData(tag, values), at });
    return getItemByTag(db, tag);
  });
}

/** The next tags (R1) that new items will get, in order, without using them up. */
function peekNextTags(db, count) {
  const settings = getSettings(db);
  const tags = [];
  let n = settings.next_tag_number;
  while (tags.length < count) {
    const tag = formatTag(settings.tag_prefix, n);
    if (!db.prepare('SELECT 1 FROM item WHERE tag = ?').get(tag)) tags.push(tag);
    n += 1;
  }
  return tags;
}

/**
 * Inserts a new item with the next tag (R1) and moves next_tag_number on. Call inside a transaction.
 * status/holderId default to in stock; the import passes assigned + the holder (R2: holder set iff assigned).
 */
function insertNewItem(db, values, { at, status = 'in_stock', holderId = null }) {
  const settings = getSettings(db);
  let n = settings.next_tag_number;
  let tag = formatTag(settings.tag_prefix, n);
  // Skip any number whose tag already exists (possible only after unusual prefix changes).
  while (db.prepare('SELECT 1 FROM item WHERE tag = ?').get(tag)) { n += 1; tag = formatTag(settings.tag_prefix, n); }
  const id = newId('item');
  db.prepare(`INSERT INTO item (id, tag, type_id, make, model, serial_number, purchase_date, cost_cents, supplier,
    warranty_end, status, holder_id, location, notes, retire_reason, created_at, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1)`)
    .run(id, tag, values.type_id, values.make, values.model, values.serial_number, values.purchase_date,
      values.cost_cents, values.supplier, values.warranty_end, status, holderId, values.location, values.notes ?? null, at);
  db.prepare("UPDATE settings SET next_tag_number = ? WHERE id = 'settings'").run(n + 1);
  return { id, tag };
}

function itemEventData(tag, values) {
  const data = { tag };
  for (const f of ITEM_FIELDS) if (values[f] != null) data[f] = values[f];
  return data;
}

/**
 * Edit an item's fields. R11: refused when the version changed since the page was loaded.
 * Retired items accept corrections only with a correction note (section 6: "final except for corrections by an admin with a note").
 * Returns { item, changed }.
 */
function updateItem(db, tag, values, { expectedVersion, actorId, at, correctionNote = '' }) {
  return transaction(db, () => {
    const item = getItemByTag(db, tag);
    if (!item) throw new UserError(`No item with the tag ${tag}.`, { status: 404 });
    if (!Number.isInteger(expectedVersion) || item.version !== expectedVersion) {
      throw new UserError(`${tag} changed. Reload to see the latest version.`, { status: 409, stale: true });
    }
    const changes = {};
    for (const f of ITEM_FIELDS) {
      const before = item[f] == null ? null : item[f];
      const after = values[f] == null ? null : values[f];
      if (before !== after) changes[f] = { from: before, to: after };
    }
    if (Object.keys(changes).length === 0) return { item, changed: false };

    const note = String(correctionNote || '').trim();
    if (item.status === 'retired') {
      if ([...note].length < 5 || [...note].length > 200) {
        throw new UserError(`${tag} is retired. Corrections need a note of 5 to 200 characters explaining them.`);
      }
    } else {
      const clash = serialClash(db, values.serial_number, item.id);
      if (clash) throw new UserError(`Serial ${values.serial_number} is already on ${clash.tag}.`);
    }
    const res = db.prepare(`UPDATE item SET type_id = ?, make = ?, model = ?, serial_number = ?, purchase_date = ?,
      cost_cents = ?, supplier = ?, warranty_end = ?, location = ?, notes = ?, version = version + 1
      WHERE id = ? AND version = ?`).run(values.type_id, values.make, values.model, values.serial_number,
      values.purchase_date, values.cost_cents, values.supplier, values.warranty_end, values.location, values.notes,
      item.id, expectedVersion);
    if (res.changes !== 1) throw new UserError(`${tag} changed. Reload to see the latest version.`, { status: 409, stale: true });
    const data = { changes };
    if (item.status === 'retired') data.correction_note = note;
    writeEvent(db, { itemId: item.id, actorId, type: 'edited', data, at });
    return { item: getItemByTag(db, tag), changed: true };
  });
}

// ---------- types ----------

function addType(db, name) {
  const id = newId('type');
  db.prepare('INSERT INTO item_type (id, name, active) VALUES (?, ?, 1)').run(id, name);
  return id;
}

function renameType(db, id, name) {
  db.prepare('UPDATE item_type SET name = ? WHERE id = ?').run(name, id);
}

function setTypeActive(db, id, active) {
  db.prepare('UPDATE item_type SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

// ---------- settings ----------

function updateSettings(db, v) {
  db.prepare(`UPDATE settings SET company_name = ?, it_email = ?, time_zone = ?, warranty_notice_days = ?, tag_prefix = ?
    WHERE id = 'settings'`).run(v.company_name, v.it_email, v.time_zone, v.warranty_notice_days, v.tag_prefix);
}

module.exports = {
  UserError, ITEM_FIELDS, getSettings, listPeople, getPerson, findPersonByEmail, listTypes, listItems, getItemByTag,
  listLocations, listAssignments, listItemEvents, serialClash, createItem, updateItem, addType, renameType,
  setTypeActive, updateSettings, listHeldItems, listPeopleWithHoldings, listPersonAssignments, getOpenAssignment,
  insertNewItem, peekNextTags, itemEventData, writeEvent, newId,
};
