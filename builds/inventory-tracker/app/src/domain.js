// Business logic: people, locations, suppliers, items, quantities, history and low stock (R4).
// Recording stock (use, move, adjust) is in stock.js.
// Every permission rule is enforced here, on the server, regardless of what a screen shows.
import crypto from 'node:crypto';
import { transaction } from './db.js';
import { AppError, ValidationError, NotFoundError, isAdmin, requireAdmin } from './errors.js';
import { parseMoneyToCents, qtyUnit } from './format.js';

export const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SKU_RE = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9-]{0,11}$/;
const BARCODE_RE = /^[\x21-\x7E]{1,64}$/;
const MAX_INT = 1_000_000;

const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();

function parseWhole(v, field, fields, { min = 0, max = MAX_INT, label } = {}) {
  const s = str(v);
  if (!/^\d+$/.test(s)) { fields[field] = `${label} must be a whole number.`; return null; }
  const n = Number(s);
  if (n < min || n > max) { fields[field] = `${label} must be between ${min} and ${max}.`; return null; }
  return n;
}

function isUniqueViolation(err) {
  return err && /UNIQUE constraint failed/i.test(String(err.message));
}

export function createDomain({ db, clock, allowedDomain = '', photoStore = null, outbox = null, appUrl = '' }) {
  const q = (sql) => db.prepare(sql);

  function logEvent(actor, type, data) {
    q('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
      .run(newId('evt'), clock.nowIso(), actor ? actor.id : null, type, JSON.stringify(data ?? {}));
  }

  // ---------------------------------------------------------------- people
  function getPerson(id) {
    return q(`SELECT p.*, l.name AS default_location_name FROM person p
              LEFT JOIN location l ON l.id = p.default_location_id WHERE p.id = ?`).get(id) || null;
  }

  function findPersonByEmail(email) {
    return q('SELECT * FROM person WHERE email = ?').get(str(email).toLowerCase()) || null;
  }

  function listAllPeopleForDevSwitcher() {
    return q('SELECT id, name, email, role, active FROM person ORDER BY active DESC, role, name').all();
  }

  function listPeople(viewer) {
    requireAdmin(viewer, 'manage people');
    return q(`SELECT p.*, l.name AS default_location_name FROM person p
              LEFT JOIN location l ON l.id = p.default_location_id
              ORDER BY p.active DESC, p.name`).all();
  }

  function validatePerson(input, existing) {
    const fields = {};
    const name = str(input.name);
    if (!name) fields.name = 'Name is required.';
    else if (name.length > 100) fields.name = 'Name must be 100 characters or fewer.';

    const email = str(input.email).toLowerCase();
    if (!email) fields.email = 'Email is required.';
    else if (!EMAIL_RE.test(email)) fields.email = 'Enter a valid email address.';
    else if (allowedDomain && !email.endsWith('@' + allowedDomain)) {
      fields.email = `Email must be a company address ending in @${allowedDomain}.`;
    } else {
      const other = findPersonByEmail(email);
      if (other && (!existing || other.id !== existing.id)) {
        fields.email = `${email} is already used by ${other.name}.`;
      }
    }

    const role = str(input.role);
    if (role !== 'admin' && role !== 'staff') fields.role = 'Choose Admin or Staff.';

    let default_location_id = str(input.default_location_id) || null;
    if (default_location_id) {
      const loc = q('SELECT * FROM location WHERE id = ?').get(default_location_id);
      if (!loc) fields.default_location_id = 'Choose a location from the list.';
      else if (!loc.active && (!existing || existing.default_location_id !== loc.id)) {
        fields.default_location_id = `${loc.name} is inactive; choose an active location.`;
      }
    }

    const active = input.active === undefined
      ? (existing ? existing.active : 1)
      : (input.active === true || input.active === '1' || input.active === 'on' || input.active === 1 ? 1 : 0);

    if (Object.keys(fields).length) throw new ValidationError(fields);
    return { name, email, role, default_location_id, active };
  }

  function createPerson(viewer, input) {
    requireAdmin(viewer, 'add people');
    return transaction(db, () => {
      const v = validatePerson(input, null);
      const id = newId('per');
      q(`INSERT INTO person (id, name, email, role, default_location_id, active)
         VALUES (?, ?, ?, ?, ?, ?)`).run(id, v.name, v.email, v.role, v.default_location_id, v.active);
      logEvent(viewer, 'person.created', { person_id: id, ...v });
      return getPerson(id);
    });
  }

  function updatePerson(viewer, id, input) {
    requireAdmin(viewer, 'edit people');
    return transaction(db, () => {
      const existing = getPerson(id);
      if (!existing) throw new NotFoundError('That person does not exist.');
      const v = validatePerson(input, existing);
      if (existing.id === viewer.id && !v.active) {
        throw new ValidationError({ active: 'You cannot deactivate yourself.' });
      }
      const losingAdmin = existing.role === 'admin' && existing.active && (v.role !== 'admin' || !v.active);
      if (losingAdmin) {
        const others = q(`SELECT COUNT(*) AS n FROM person WHERE role = 'admin' AND active = 1 AND id <> ?`).get(id).n;
        if (others === 0) {
          throw new ValidationError({ role: 'There must always be at least one active admin.' });
        }
      }
      q(`UPDATE person SET name = ?, email = ?, role = ?, default_location_id = ?, active = ? WHERE id = ?`)
        .run(v.name, v.email, v.role, v.default_location_id, v.active, id);
      if (!v.active) q('DELETE FROM session WHERE person_id = ?').run(id);
      logEvent(viewer, 'person.updated', { person_id: id, before: pick(existing, v), after: v });
      return getPerson(id);
    });
  }

  // ------------------------------------------------------------- locations
  function listLocations({ activeOnly = false } = {}) {
    return q(`SELECT l.*,
                COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.location_id = l.id), 0) AS units_on_hand
              FROM location l ${activeOnly ? 'WHERE l.active = 1' : ''}
              ORDER BY l.active DESC, CASE l.code WHEN 'STORE' THEN 0 ELSE 1 END, l.name`).all();
  }

  function getLocation(id) {
    return q('SELECT * FROM location WHERE id = ?').get(id) || null;
  }

  function validateLocation(input, existing) {
    const fields = {};
    const name = str(input.name);
    if (!name) fields.name = 'Name is required.';
    else if (name.length > 60) fields.name = 'Name must be 60 characters or fewer.';
    else {
      const other = q('SELECT * FROM location WHERE name = ? COLLATE NOCASE').get(name);
      if (other && (!existing || other.id !== existing.id)) fields.name = `A location named ${other.name} already exists.`;
    }
    const code = str(input.code).toUpperCase();
    if (!code) fields.code = 'Code is required.';
    else if (!CODE_RE.test(code)) fields.code = 'Code must be up to 12 letters, digits or dashes, such as VAN1.';
    else {
      const other = q('SELECT * FROM location WHERE code = ? COLLATE NOCASE').get(code);
      if (other && (!existing || other.id !== existing.id)) fields.code = `Code ${code} is already used by ${other.name}.`;
    }
    if (Object.keys(fields).length) throw new ValidationError(fields);
    return { name, code };
  }

  function createLocation(viewer, input) {
    requireAdmin(viewer, 'add locations');
    return transaction(db, () => {
      const v = validateLocation(input, null);
      const id = newId('loc');
      q('INSERT INTO location (id, name, code, active) VALUES (?, ?, ?, 1)').run(id, v.name, v.code);
      logEvent(viewer, 'location.created', { location_id: id, ...v });
      return getLocation(id);
    });
  }

  function updateLocation(viewer, id, input) {
    requireAdmin(viewer, 'edit locations');
    return transaction(db, () => {
      const existing = getLocation(id);
      if (!existing) throw new NotFoundError('That location does not exist.');
      const v = validateLocation(input, existing);
      q('UPDATE location SET name = ?, code = ? WHERE id = ?').run(v.name, v.code, id);
      logEvent(viewer, 'location.updated', { location_id: id, before: pick(existing, v), after: v });
      return getLocation(id);
    });
  }

  // R8: locations can be deactivated only when empty.
  function setLocationActive(viewer, id, active) {
    requireAdmin(viewer, 'deactivate locations');
    return transaction(db, () => {
      const loc = getLocation(id);
      if (!loc) throw new NotFoundError('That location does not exist.');
      if (!active) {
        const stock = q(`SELECT i.name, i.unit, SUM(m.quantity) AS qty FROM movement m JOIN item i ON i.id = m.item_id
                         WHERE m.location_id = ? GROUP BY m.item_id HAVING SUM(m.quantity) <> 0 ORDER BY i.name`).all(id);
        if (stock.length) {
          const total = stock.reduce((a, r) => a + r.qty, 0);
          const list = stock.slice(0, 3).map((r) => `${r.name} ${r.qty}`).join(', ') + (stock.length > 3 ? ', ...' : '');
          throw new AppError(`${loc.name} can be deactivated only when empty; it has ${total} units on hand across ${stock.length} item${stock.length === 1 ? '' : 's'} (${list}).`, { status: 409 });
        }
        const people = q('SELECT name FROM person WHERE default_location_id = ? AND active = 1 ORDER BY name').all(id);
        if (people.length) {
          throw new AppError(`${loc.name} is the default location for ${people.map((p) => p.name).join(', ')}; change that first.`, { status: 409 });
        }
      }
      q('UPDATE location SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
      logEvent(viewer, active ? 'location.activated' : 'location.deactivated', { location_id: id });
      return getLocation(id);
    });
  }

  // ------------------------------------------------------------- suppliers
  // Supplier names are visible to everyone (item pages, filters); the Suppliers screen is admin-only.
  function supplierNames() {
    return q('SELECT id, name FROM supplier ORDER BY name').all();
  }

  function listSuppliers(viewer) {
    requireAdmin(viewer, 'manage suppliers');
    return q(`SELECT s.*, (SELECT COUNT(*) FROM item i WHERE i.supplier_id = s.id AND i.archived = 0) AS item_count
              FROM supplier s ORDER BY s.name`).all();
  }

  function getSupplier(viewer, id) {
    requireAdmin(viewer, 'manage suppliers');
    return q('SELECT * FROM supplier WHERE id = ?').get(id) || null;
  }

  function validateSupplier(input) {
    const fields = {};
    const name = str(input.name);
    if (!name) fields.name = 'Name is required.';
    else if (name.length > 100) fields.name = 'Name must be 100 characters or fewer.';
    const email = str(input.email).toLowerCase();
    if (!email) fields.email = 'Email is required (purchase orders are emailed to it).';
    else if (!EMAIL_RE.test(email)) fields.email = 'Enter a valid email address.';
    const lead_time_days = parseWhole(input.lead_time_days, 'lead_time_days', fields, { max: 365, label: 'Lead time' });
    if (Object.keys(fields).length) throw new ValidationError(fields);
    return { name, email, lead_time_days };
  }

  function createSupplier(viewer, input) {
    requireAdmin(viewer, 'add suppliers');
    return transaction(db, () => {
      const v = validateSupplier(input);
      const id = newId('sup');
      q('INSERT INTO supplier (id, name, email, lead_time_days) VALUES (?, ?, ?, ?)').run(id, v.name, v.email, v.lead_time_days);
      logEvent(viewer, 'supplier.created', { supplier_id: id, ...v });
      return q('SELECT * FROM supplier WHERE id = ?').get(id);
    });
  }

  function updateSupplier(viewer, id, input) {
    requireAdmin(viewer, 'edit suppliers');
    return transaction(db, () => {
      const existing = q('SELECT * FROM supplier WHERE id = ?').get(id);
      if (!existing) throw new NotFoundError('That supplier does not exist.');
      const v = validateSupplier(input);
      q('UPDATE supplier SET name = ?, email = ?, lead_time_days = ? WHERE id = ?').run(v.name, v.email, v.lead_time_days, id);
      logEvent(viewer, 'supplier.updated', { supplier_id: id, before: pick(existing, v), after: v });
      return q('SELECT * FROM supplier WHERE id = ?').get(id);
    });
  }

  // ----------------------------------------------------------------- items
  const ON_HAND_SQL = `COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = i.id), 0)`;
  // R3: outstanding quantity on sent and partially received purchase orders.
  const ON_ORDER_SQL = `COALESCE((SELECT SUM(l.qty_ordered - l.qty_received) FROM po_line l
                          JOIN purchase_order po ON po.id = l.po_id
                          WHERE l.item_id = i.id AND po.status IN ('sent', 'partially_received')), 0)`;

  /**
   * R9: the only place item rows are shaped for output. Costs and values are
   * included for admins only; staff never receive them from the server.
   */
  function presentItem(row, viewer) {
    const total = row.on_hand ?? 0;
    const out = {
      id: row.id,
      sku: row.sku,
      name: row.name,
      unit: row.unit,
      barcode: row.barcode,
      photo: row.photo,
      reorder_point: row.reorder_point,
      reorder_qty: row.reorder_qty,
      supplier_id: row.supplier_id,
      supplier_name: row.supplier_name ?? null,
      low_alerted: !!row.low_alerted,
      archived: !!row.archived,
      on_hand: total,
      on_order: row.on_order ?? 0,
      low: !row.archived && total <= row.reorder_point,
    };
    if (row.at_location !== undefined) out.at_location = row.at_location;
    if (isAdmin(viewer)) {
      out.unit_cost_cents = row.unit_cost_cents;
      out.value_cents = total * row.unit_cost_cents;
    }
    return out;
  }

  function listItems(viewer, filters = {}) {
    if (!viewer) throw new AppError('Sign in first.', { status: 401 });
    const where = [];
    const params = [];
    if (!filters.archived) where.push('i.archived = 0');
    const search = str(filters.q);
    if (search) {
      const like = '%' + search.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      where.push(`(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\')`);
      params.push(like, like, like);
    }
    if (filters.supplier_id) { where.push('i.supplier_id = ?'); params.push(filters.supplier_id); }
    let atLocation = '';
    const locParams = [];
    if (filters.location_id) {
      atLocation = `, COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = i.id AND m.location_id = ?), 0) AS at_location`;
      locParams.push(filters.location_id);
      where.push('EXISTS (SELECT 1 FROM movement m WHERE m.item_id = i.id AND m.location_id = ? GROUP BY m.item_id HAVING SUM(m.quantity) <> 0)');
      params.push(filters.location_id);
    }
    const sql = `SELECT i.*, s.name AS supplier_name, ${ON_HAND_SQL} AS on_hand, ${ON_ORDER_SQL} AS on_order ${atLocation}
                 FROM item i LEFT JOIN supplier s ON s.id = i.supplier_id
                 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY i.archived, i.name COLLATE NOCASE`;
    let rows = q(sql).all(...locParams, ...params).map((r) => presentItem(r, viewer));
    if (filters.low) rows = rows.filter((r) => r.low);
    return rows;
  }

  function itemRowBy(column, value) {
    return q(`SELECT i.*, s.name AS supplier_name, ${ON_HAND_SQL} AS on_hand, ${ON_ORDER_SQL} AS on_order
              FROM item i LEFT JOIN supplier s ON s.id = i.supplier_id WHERE i.${column} = ?`).get(value) || null;
  }

  function getItem(viewer, sku) {
    if (!viewer) throw new AppError('Sign in first.', { status: 401 });
    const row = itemRowBy('sku', str(sku).toUpperCase());
    if (!row) throw new NotFoundError(`No item has SKU ${str(sku)}.`);
    return presentItem(row, viewer);
  }

  /** R9: a direct request for an item's cost is refused for staff. */
  function getItemCost(viewer, sku) {
    requireAdmin(viewer, 'see unit costs and stock values');
    const item = getItem(viewer, sku);
    return { sku: item.sku, unit_cost_cents: item.unit_cost_cents, value_cents: item.value_cents };
  }

  function quantitiesByLocation(itemId) {
    // Every active location, plus any inactive one that somehow still holds this item.
    return q(`SELECT l.id, l.name, l.code, l.active,
                COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = ? AND m.location_id = l.id), 0) AS quantity
              FROM location l
              ORDER BY CASE l.code WHEN 'STORE' THEN 0 ELSE 1 END, l.name`).all(itemId)
      .filter((r) => r.active || r.quantity !== 0);
  }

  function onOrderLines(itemId) {
    return q(`SELECT po.number, po.status, po.expected_date, l.qty_ordered, l.qty_received,
                l.qty_ordered - l.qty_received AS outstanding
              FROM po_line l JOIN purchase_order po ON po.id = l.po_id
              WHERE l.item_id = ? AND po.status IN ('sent', 'partially_received') AND l.qty_ordered > l.qty_received
              ORDER BY po.number`).all(itemId);
  }

  /** Full movement history, oldest first, with the two sides of each move joined into one entry. */
  function movementHistory(viewer, itemId) {
    const rows = q(`SELECT m.*, l.name AS location_name, p.name AS person_name, po.number AS po_number,
                      c.number AS count_number, pl.unit_cost_cents AS line_cost_cents
                    FROM movement m
                    JOIN location l ON l.id = m.location_id
                    LEFT JOIN person p ON p.id = m.person_id
                    LEFT JOIN po_line pl ON pl.id = m.po_line_id
                    LEFT JOIN purchase_order po ON po.id = pl.po_id
                    LEFT JOIN "count" c ON c.id = m.count_id
                    WHERE m.item_id = ? ORDER BY m.at, m.rowid`).all(itemId);
    const entries = [];
    const moves = new Map();
    let running = 0;
    for (const r of rows) {
      running += r.quantity;
      if (r.type === 'move' && r.transfer_id) {
        let e = moves.get(r.transfer_id);
        if (!e) {
          e = { id: r.id, at: r.at, type: 'move', quantity: 0, moved: Math.abs(r.quantity), from: null, to: null,
                location_name: null, person_name: r.person_name, reason: r.reason, po_number: null, count_number: null,
                transfer_id: r.transfer_id };
          moves.set(r.transfer_id, e);
          entries.push(e);
        }
        if (r.quantity < 0) e.from = r.location_name; else e.to = r.location_name;
        e.total_after = running;
        continue;
      }
      const e = { id: r.id, at: r.at, type: r.type, quantity: r.quantity, location_name: r.location_name,
                  person_name: r.person_name, reason: r.reason, po_number: r.po_number, count_number: r.count_number,
                  total_after: running };
      if (isAdmin(viewer) && r.line_cost_cents !== null) e.unit_cost_cents = r.line_cost_cents;
      entries.push(e);
    }
    return { entries, sum: running };
  }

  function costHistory(viewer, itemId) {
    if (!isAdmin(viewer)) return [];
    return q(`SELECT e.at, e.data, p.name AS actor_name FROM event e LEFT JOIN person p ON p.id = e.actor
              WHERE e.type = 'item.unit_cost_changed' AND json_extract(e.data, '$.item_id') = ?
              ORDER BY e.at`).all(itemId).map((r) => ({ at: r.at, actor_name: r.actor_name, ...JSON.parse(r.data) }));
  }

  function itemPage(viewer, sku) {
    const item = getItem(viewer, sku);
    const history = movementHistory(viewer, item.id);
    return {
      item,
      locations: quantitiesByLocation(item.id),
      onOrder: onOrderLines(item.id),
      history: history.entries,
      historySum: history.sum,
      costHistory: costHistory(viewer, item.id),
      movementCount: q('SELECT COUNT(*) AS n FROM movement WHERE item_id = ?').get(item.id).n,
    };
  }

  function validateItem(input, existing) {
    const fields = {};
    const sku = str(input.sku).toUpperCase();
    if (!sku) fields.sku = 'SKU is required.';
    else if (!SKU_RE.test(sku)) fields.sku = 'SKU must be up to 32 letters, digits, dots, dashes or underscores, such as GC-32.';
    else {
      const other = q('SELECT id, name, sku FROM item WHERE sku = ? COLLATE NOCASE').get(sku);
      if (other && (!existing || other.id !== existing.id)) {
        fields.sku = `SKU ${sku} is already used by ${other.name}. SKUs must be unique.`;
      }
    }

    const name = str(input.name);
    if (!name) fields.name = 'Name is required.';
    else if (name.length > 120) fields.name = 'Name must be 120 characters or fewer.';

    const unit = str(input.unit);
    if (!unit) fields.unit = 'Unit is required, such as bottle, box, case or each.';
    else if (unit.length > 20) fields.unit = 'Unit must be 20 characters or fewer.';
    else if (existing && unit !== existing.unit) {
      // R10: the unit cannot change once the item has movements.
      const n = q('SELECT COUNT(*) AS n FROM movement WHERE item_id = ?').get(existing.id).n;
      if (n > 0) fields.unit = `The unit cannot change once an item has movements (this one has ${n}); create a new item instead.`;
    }

    const barcodeRaw = str(input.barcode);
    let barcode = null;
    if (barcodeRaw) {
      if (!BARCODE_RE.test(barcodeRaw)) fields.barcode = 'Barcode must be up to 64 characters with no spaces.';
      else {
        const other = q('SELECT id, name FROM item WHERE barcode = ?').get(barcodeRaw);
        if (other && (!existing || other.id !== existing.id)) fields.barcode = `Barcode ${barcodeRaw} is already used by ${other.name}.`;
        else barcode = barcodeRaw;
      }
    }

    const unit_cost_cents = parseMoneyToCents(input.unit_cost);
    if (unit_cost_cents === null) fields.unit_cost = 'Unit cost must be an amount in dollars, such as 4.25.';

    const reorder_point = parseWhole(input.reorder_point, 'reorder_point', fields, { label: 'Reorder point' });
    const reorder_qty = parseWhole(input.reorder_qty, 'reorder_qty', fields, { label: 'Reorder quantity' });

    const supplier_id = str(input.supplier_id);
    if (!supplier_id) fields.supplier_id = 'Choose a supplier.';
    else if (!q('SELECT 1 FROM supplier WHERE id = ?').get(supplier_id)) fields.supplier_id = 'Choose a supplier from the list.';

    if (Object.keys(fields).length) throw new ValidationError(fields);
    return { sku, name, unit, barcode, unit_cost_cents, reorder_point, reorder_qty, supplier_id };
  }

  function savePhoto(photo) {
    if (!photo) return null;
    if (!photoStore) throw new AppError('Photo storage is not configured.');
    return photoStore.save(photo);
  }

  function createItem(viewer, input, { photo = null } = {}) {
    requireAdmin(viewer, 'add items');
    let savedPhoto = null;
    try {
      return transaction(db, () => {
        const v = validateItem(input, null);
        savedPhoto = savePhoto(photo);
        const id = newId('itm');
        q(`INSERT INTO item (id, sku, name, unit, barcode, photo, unit_cost_cents, reorder_point, reorder_qty,
             supplier_id, low_alerted, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`)
          .run(id, v.sku, v.name, v.unit, v.barcode, savedPhoto, v.unit_cost_cents, v.reorder_point, v.reorder_qty, v.supplier_id);
        logEvent(viewer, 'item.created', { item_id: id, ...v, photo: savedPhoto });
        return getItem(viewer, v.sku);
      });
    } catch (err) {
      if (savedPhoto) photoStore.remove(savedPhoto);
      if (isUniqueViolation(err)) throw new ValidationError({ sku: 'That SKU or barcode is already used by another item.' });
      throw err;
    }
  }

  function updateItem(viewer, id, input, { photo = null, removePhoto = false } = {}) {
    requireAdmin(viewer, 'edit items');
    let savedPhoto = null;
    let oldPhoto = null;
    try {
      const result = transaction(db, () => {
        const existing = q('SELECT * FROM item WHERE id = ?').get(id);
        if (!existing) throw new NotFoundError('That item does not exist.');
        const v = validateItem(input, existing);
        savedPhoto = savePhoto(photo);
        let newPhoto = existing.photo;
        if (savedPhoto) newPhoto = savedPhoto;
        else if (removePhoto) newPhoto = null;
        if (newPhoto !== existing.photo) oldPhoto = existing.photo;
        q(`UPDATE item SET sku = ?, name = ?, unit = ?, barcode = ?, photo = ?, unit_cost_cents = ?, reorder_point = ?,
             reorder_qty = ?, supplier_id = ? WHERE id = ?`)
          .run(v.sku, v.name, v.unit, v.barcode, newPhoto, v.unit_cost_cents, v.reorder_point, v.reorder_qty, v.supplier_id, id);
        // R4: a new reorder point can make the item low (one email) or clear low_alerted.
        if (v.reorder_point !== existing.reorder_point) {
          checkLowStock(id, { actor: viewer, cause: `${viewer.name} changed the reorder point from ${existing.reorder_point} to ${v.reorder_point}.` });
        }
        if (v.unit_cost_cents !== existing.unit_cost_cents) {
          logEvent(viewer, 'item.unit_cost_changed', { item_id: id, from_cents: existing.unit_cost_cents, to_cents: v.unit_cost_cents, source: 'edit' });
        }
        logEvent(viewer, 'item.updated', { item_id: id, before: pick(existing, v), after: { ...v, photo: newPhoto } });
        return getItem(viewer, v.sku);
      });
      if (oldPhoto && photoStore) photoStore.remove(oldPhoto);
      if (outbox) outbox.deliverQueued();
      return result;
    } catch (err) {
      if (savedPhoto) photoStore.remove(savedPhoto);
      if (isUniqueViolation(err)) throw new ValidationError({ sku: 'That SKU or barcode is already used by another item.' });
      throw err;
    }
  }

  // R8: archived, never deleted, and only with nothing on hand and nothing on order.
  function archiveItem(viewer, id) {
    requireAdmin(viewer, 'archive items');
    return transaction(db, () => {
      const row = itemRowBy('id', id);
      if (!row) throw new NotFoundError('That item does not exist.');
      if (row.archived) return presentItem(row, viewer);
      if (row.on_hand !== 0) {
        const where = quantitiesByLocation(id).filter((l) => l.quantity !== 0).map((l) => `${l.name} ${l.quantity}`).join(', ');
        throw new AppError(`${row.name} cannot be archived: ${qtyUnit(row.on_hand, row.unit)} on hand (${where}). Items can be archived only when nothing is on hand.`, { status: 409 });
      }
      const orders = onOrderLines(id);
      if (orders.length) {
        throw new AppError(orders.map((o) => `${o.number} has ${o.outstanding} on order.`).join(' '), { status: 409 });
      }
      q('UPDATE item SET archived = 1 WHERE id = ?').run(id);
      logEvent(viewer, 'item.archived', { item_id: id });
      return presentItem(itemRowBy('id', id), viewer);
    });
  }

  function unarchiveItem(viewer, id) {
    requireAdmin(viewer, 'restore items');
    return transaction(db, () => {
      const row = itemRowBy('id', id);
      if (!row) throw new NotFoundError('That item does not exist.');
      q('UPDATE item SET archived = 0 WHERE id = ?').run(id);
      logEvent(viewer, 'item.restored', { item_id: id });
      return presentItem(itemRowBy('id', id), viewer);
    });
  }

  function getItemRowById(id) { return q('SELECT * FROM item WHERE id = ?').get(id) || null; }

  // ------------------------------------------------------------- low stock (R4)
  function lowStockSubject(name, total, reorderPoint) {
    return `Low stock: ${name} (${total} left, reorder at ${reorderPoint})`;
  }

  function itemUrl(sku) {
    return appUrl ? new URL(`/i/${encodeURIComponent(sku)}`, appUrl).toString() : `/i/${encodeURIComponent(sku)}`;
  }

  /**
   * R4. Call inside the transaction that changed the item's stock (or reorder point).
   * The first time the total is at or below the reorder point, every active admin gets one email
   * and low_alerted is set; when the total rises above the reorder point, low_alerted clears.
   * Returns { alerted: true, notifications } when emails were written, else { alerted: false }.
   */
  function checkLowStock(itemId, { actor = null, movementId = null, cause = '' } = {}) {
    const row = itemRowBy('id', itemId);
    if (!row || row.archived) return { alerted: false };
    const total = row.on_hand;
    if (total > row.reorder_point) {
      if (row.low_alerted) {
        q('UPDATE item SET low_alerted = 0 WHERE id = ?').run(itemId);
        logEvent(actor, 'item.low_cleared', { item_id: itemId, total, reorder_point: row.reorder_point, movement_id: movementId });
      }
      return { alerted: false };
    }
    if (row.low_alerted) return { alerted: false };
    q('UPDATE item SET low_alerted = 1 WHERE id = ?').run(itemId);
    const admins = q(`SELECT id, name, email FROM person WHERE role = 'admin' AND active = 1 ORDER BY name`).all();
    const subject = lowStockSubject(row.name, total, row.reorder_point);
    const where = quantitiesByLocation(itemId).map((l) => `  ${l.name}: ${l.quantity}`).join('\n');
    const orders = onOrderLines(itemId);
    const onOrderText = orders.length
      ? orders.map((o) => `  ${o.number}: ${qtyUnit(o.outstanding, row.unit)} outstanding${o.expected_date ? `, expected ${o.expected_date}` : ''}`).join('\n')
      : '  Nothing on order.';
    const body = [
      `${row.name} (${row.sku}) is low: ${qtyUnit(total, row.unit)} left across all locations; the reorder point is ${row.reorder_point}.`,
      '',
      'On hand by location:',
      where,
      '',
      'On order:',
      onOrderText,
      '',
      `Reorder quantity: ${qtyUnit(row.reorder_qty, row.unit)}${row.supplier_name ? ` from ${row.supplier_name}` : ''}.`,
      cause ? `\nWhat happened: ${cause}` : '',
      '',
      `Open the item: ${itemUrl(row.sku)}`,
      '',
      'You will not get another low stock email for this item until its total rises above the reorder point.',
    ].join('\n').replace(/\n{3,}/g, '\n\n');
    const notifications = outbox
      ? admins.map((a) => outbox.enqueue({ kind: 'low_stock', to: a.email, subject, body, data: { item_id: itemId, movement_id: movementId } }))
      : [];
    logEvent(actor, 'item.low_alerted', {
      item_id: itemId, total, reorder_point: row.reorder_point, movement_id: movementId,
      recipients: admins.map((a) => a.email), notifications,
    });
    return { alerted: true, total, reorderPoint: row.reorder_point, notifications, subject };
  }

  return {
    logEvent,
    // people
    getPerson, findPersonByEmail, listPeople, createPerson, updatePerson, listAllPeopleForDevSwitcher,
    // locations
    listLocations, getLocation, createLocation, updateLocation, setLocationActive,
    // suppliers
    supplierNames, listSuppliers, getSupplier, createSupplier, updateSupplier,
    // items
    listItems, getItem, getItemCost, itemPage, createItem, updateItem, archiveItem, unarchiveItem,
    getItemRowById, presentItem, quantitiesByLocation, onOrderLines, movementHistory, itemRowBy,
    // low stock (R4)
    checkLowStock, lowStockSubject,
  };
}

function pick(obj, keysFrom) {
  const out = {};
  for (const k of Object.keys(keysFrom)) out[k] = obj[k];
  return out;
}
