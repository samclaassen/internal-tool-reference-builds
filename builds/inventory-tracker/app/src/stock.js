// Recording stock (section 6): Use, Move and Adjust, with R1 (no negative stock), R2 (movements are
// permanent: only ever appended) and R4 (low stock email), all enforced here on the server.
// Each action checks and writes in one BEGIN IMMEDIATE transaction, so two people taking the last
// unit at the same moment cannot both succeed (the second sees "Only 0 on hand at Van 2.").
import { transaction } from './db.js';
import { AppError, ValidationError, NotFoundError, requireAdmin } from './errors.js';
import { newId } from './domain.js';
import { qtyUnit } from './format.js';

export const ADJUST_REASONS = ['Damaged', 'Lost', 'Found', 'Correction', 'Opening balance'];
const MAX_QTY = 1_000_000;
const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();

export function createStock({ db, clock, domain, outbox }) {
  const q = (sql) => db.prepare(sql);

  function requireViewer(viewer) {
    if (!viewer) throw new AppError('Sign in first.', { status: 401 });
  }

  /** The item by id or SKU; refuses archived items. */
  function stockItem(ref) {
    const r = str(ref);
    const item = q('SELECT * FROM item WHERE id = ? OR sku = ? COLLATE NOCASE').get(r, r.toUpperCase());
    if (!item) throw new NotFoundError(`No item has SKU ${r || '(blank)'}.`);
    if (item.archived) throw new AppError(`${item.name} is archived; restore it before recording stock.`, { status: 409 });
    return item;
  }

  function locationField(id, field, fields, label = 'location') {
    const v = str(id);
    if (!v) { fields[field] = `Choose a ${label}.`; return null; }
    const loc = q('SELECT * FROM location WHERE id = ? OR code = ? COLLATE NOCASE').get(v, v.toUpperCase());
    if (!loc) { fields[field] = `Choose a ${label} from the list.`; return null; }
    if (!loc.active) { fields[field] = `${loc.name} is inactive; stock cannot be recorded there.`; return null; }
    return loc;
  }

  function positiveQty(v, fields, field = 'quantity') {
    const s = str(v);
    if (!/^\d+$/.test(s) || Number(s) < 1) { fields[field] = 'Quantity must be a whole number of at least 1.'; return null; }
    const n = Number(s);
    if (n > MAX_QTY) { fields[field] = `Quantity must be ${MAX_QTY.toLocaleString('en-US')} or less.`; return null; }
    return n;
  }

  function onHandAt(itemId, locationId) {
    return q('SELECT COALESCE(SUM(quantity), 0) AS n FROM movement WHERE item_id = ? AND location_id = ?').get(itemId, locationId).n;
  }

  function onHandTotal(itemId) {
    return q('SELECT COALESCE(SUM(quantity), 0) AS n FROM movement WHERE item_id = ?').get(itemId).n;
  }

  /** R1: refuse anything that would take the location below zero. Call inside the transaction. */
  function ensureAvailable(item, loc, taking) {
    const have = onHandAt(item.id, loc.id);
    if (have - taking < 0) {
      throw new AppError(`Only ${have} on hand at ${loc.name}.`, { status: 409 });
    }
    return have;
  }

  // R2: the only write to movement is this INSERT (the database refuses UPDATE and DELETE).
  const insert = db.prepare(`INSERT INTO movement (id, at, item_id, location_id, quantity, type, reason, po_line_id, count_id, transfer_id, person_id)
                             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`);
  function insertMovement({ at, item, loc, quantity, type, reason = null, transferId = null, viewer }) {
    const id = newId('mov');
    insert.run(id, at, item.id, loc.id, quantity, type, reason, transferId, viewer.id);
    return id;
  }

  function result(item, movementIds, low, extra = {}) {
    return { item_id: item.id, sku: item.sku, movement_ids: movementIds, total: onHandTotal(item.id), low_alert: !!low.alerted, ...extra };
  }

  function afterCommit(res) {
    if (outbox) outbox.deliverQueued(); // never throws; a failed email does not undo the action
    return res;
  }

  // ------------------------------------------------------------------ Use (anyone)
  function use(viewer, input) {
    requireViewer(viewer);
    const res = transaction(db, () => {
      const item = stockItem(input.item ?? input.item_id ?? input.sku);
      const fields = {};
      const loc = locationField(input.location_id ?? input.location, 'location_id', fields);
      const qty = positiveQty(input.quantity, fields);
      if (Object.keys(fields).length) throw new ValidationError(fields);
      ensureAvailable(item, loc, qty);
      const at = clock.nowIso();
      const id = insertMovement({ at, item, loc, quantity: -qty, type: 'use', viewer });
      domain.logEvent(viewer, 'stock.used', { movement_id: id, item_id: item.id, location_id: loc.id, quantity: qty });
      const low = domain.checkLowStock(item.id, { actor: viewer, movementId: id, cause: `${viewer.name} used ${qtyUnit(qty, item.unit)} at ${loc.name}.` });
      return result(item, [id], low, { location_id: loc.id, at_location: onHandAt(item.id, loc.id) });
    });
    return afterCommit(res);
  }

  // ------------------------------------------------------------------ Move (anyone)
  function move(viewer, input) {
    requireViewer(viewer);
    const res = transaction(db, () => {
      const item = stockItem(input.item ?? input.item_id ?? input.sku);
      const fields = {};
      const from = locationField(input.from_location_id ?? input.from, 'from_location_id', fields, 'location to move from');
      const to = locationField(input.to_location_id ?? input.to, 'to_location_id', fields, 'location to move to');
      const qty = positiveQty(input.quantity, fields);
      if (from && to && from.id === to.id) {
        fields.to_location_id = `The destination must be different from the source (both are ${from.name}).`;
      }
      if (Object.keys(fields).length) throw new ValidationError(fields);
      ensureAvailable(item, from, qty);
      const at = clock.nowIso();
      const transferId = newId('trf');
      // Both sides in one transaction, joined by transfer_id.
      const outId = insertMovement({ at, item, loc: from, quantity: -qty, type: 'move', transferId, viewer });
      const inId = insertMovement({ at, item, loc: to, quantity: qty, type: 'move', transferId, viewer });
      domain.logEvent(viewer, 'stock.moved', { movement_ids: [outId, inId], transfer_id: transferId, item_id: item.id, from_location_id: from.id, to_location_id: to.id, quantity: qty });
      // A move never changes the total, but the check keeps R4 state correct regardless.
      const low = domain.checkLowStock(item.id, { actor: viewer, movementId: outId, cause: `${viewer.name} moved ${qtyUnit(qty, item.unit)} from ${from.name} to ${to.name}.` });
      return result(item, [outId, inId], low, { transfer_id: transferId, from_location_id: from.id, to_location_id: to.id });
    });
    return afterCommit(res);
  }

  // ------------------------------------------------------------------ Adjust (admins)
  function adjust(viewer, input) {
    requireViewer(viewer);
    requireAdmin(viewer, 'adjust stock');
    const res = transaction(db, () => {
      const item = stockItem(input.item ?? input.item_id ?? input.sku);
      const fields = {};
      const loc = locationField(input.location_id ?? input.location, 'location_id', fields);
      const raw = str(input.quantity).replace(/^−/, '-').replace(/^\+/, '');
      let change = null;
      if (!/^-?\d+$/.test(raw) || Number(raw) === 0) {
        fields.quantity = 'Change must be a whole number other than 0: negative to remove stock (such as -2), positive to add it.';
      } else if (Math.abs(Number(raw)) > MAX_QTY) {
        fields.quantity = `Change must be between -${MAX_QTY.toLocaleString('en-US')} and ${MAX_QTY.toLocaleString('en-US')}.`;
      } else change = Number(raw);
      const reason = str(input.reason);
      if (!reason) fields.reason = 'Choose a reason: Damaged, Lost, Found, Correction or Opening balance.';
      else if (!ADJUST_REASONS.includes(reason)) fields.reason = 'Choose a reason from the list.';
      else if (change !== null && (reason === 'Damaged' || reason === 'Lost') && change > 0) {
        fields.quantity = `${reason} removes stock, so the change must be negative (such as -${change}).`;
      } else if (change !== null && reason === 'Found' && change < 0) {
        fields.quantity = `Found adds stock, so the change must be positive (such as ${-change}).`;
      }
      if (Object.keys(fields).length) throw new ValidationError(fields);
      if (change < 0) ensureAvailable(item, loc, -change);
      const at = clock.nowIso();
      const id = insertMovement({ at, item, loc, quantity: change, type: 'adjust', reason, viewer });
      domain.logEvent(viewer, 'stock.adjusted', { movement_id: id, item_id: item.id, location_id: loc.id, quantity: change, reason });
      const low = domain.checkLowStock(item.id, { actor: viewer, movementId: id, cause: `${viewer.name} adjusted ${item.name} at ${loc.name} by ${change > 0 ? '+' : ''}${change} (${reason}).` });
      return result(item, [id], low, { location_id: loc.id, at_location: onHandAt(item.id, loc.id) });
    });
    return afterCommit(res);
  }

  // ------------------------------------------------------------------ confirmation text
  /** A plain-language summary of a recorded movement, shown after the redirect. */
  function describeMovement(viewer, movementId) {
    requireViewer(viewer);
    const m = q(`SELECT m.*, i.name AS item_name, i.unit, i.sku, i.reorder_point, l.name AS location_name, p.name AS person_name
                 FROM movement m JOIN item i ON i.id = m.item_id JOIN location l ON l.id = m.location_id
                 LEFT JOIN person p ON p.id = m.person_id WHERE m.id = ?`).get(str(movementId));
    if (!m || !['use', 'move', 'adjust'].includes(m.type)) return null;
    const total = onHandTotal(m.item_id);
    let text;
    if (m.type === 'use') {
      text = `Recorded: ${m.person_name} used ${qtyUnit(-m.quantity, m.unit)} of ${m.item_name} at ${m.location_name}. ${m.location_name} now has ${onHandAt(m.item_id, m.location_id)}; ${total} in total.`;
    } else if (m.type === 'move') {
      const sides = q(`SELECT m.quantity, m.location_id, l.name FROM movement m JOIN location l ON l.id = m.location_id WHERE m.transfer_id = ? ORDER BY m.quantity`).all(m.transfer_id);
      const from = sides.find((s) => s.quantity < 0);
      const to = sides.find((s) => s.quantity > 0);
      text = `Recorded: ${m.person_name} moved ${qtyUnit(to.quantity, m.unit)} of ${m.item_name} from ${from.name} to ${to.name}. ${from.name} now has ${onHandAt(m.item_id, from.location_id)} and ${to.name} has ${onHandAt(m.item_id, to.location_id)}; ${total} in total.`;
    } else {
      text = `Recorded: ${m.person_name} adjusted ${m.item_name} at ${m.location_name} by ${m.quantity > 0 ? '+' : ''}${m.quantity} (${m.reason}). ${m.location_name} now has ${onHandAt(m.item_id, m.location_id)}; ${total} in total.`;
    }
    const alerted = q(`SELECT data FROM event WHERE type = 'item.low_alerted' AND json_extract(data, '$.movement_id') = ?`).get(m.id);
    if (alerted) {
      const d = JSON.parse(alerted.data);
      text += ` ${m.item_name} is now low (${d.total} left, reorder at ${d.reorder_point}); a low stock email went to every admin.`;
    }
    return text;
  }

  // ------------------------------------------------------------------ location page (screen 3)
  function locationPage(viewer, code) {
    requireViewer(viewer);
    const loc = q('SELECT * FROM location WHERE code = ? COLLATE NOCASE').get(str(code));
    if (!loc) throw new NotFoundError(`No location has the code ${str(code)}.`);
    const rows = q(`SELECT i.id, i.sku, i.name, i.unit, i.photo, i.reorder_point,
                      COALESCE(SUM(m.quantity), 0) AS quantity,
                      (SELECT COALESCE(SUM(m2.quantity), 0) FROM movement m2 WHERE m2.item_id = i.id) AS total
                    FROM item i JOIN movement m ON m.item_id = i.id AND m.location_id = ?
                    WHERE i.archived = 0 GROUP BY i.id ORDER BY i.name COLLATE NOCASE`).all(loc.id)
      .map((r) => ({ ...r, low: r.total <= r.reorder_point }));
    const allItems = q(`SELECT i.id, i.sku, i.name, i.unit,
                          COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = i.id AND m.location_id = ?), 0) AS here
                        FROM item i WHERE i.archived = 0 ORDER BY i.name COLLATE NOCASE`).all(loc.id);
    return {
      location: loc,
      inStock: rows.filter((r) => r.quantity > 0),
      outOfStock: rows.filter((r) => r.quantity <= 0),
      items: allItems,
      locations: domain.listLocations({ activeOnly: true }),
    };
  }

  // ------------------------------------------------------------------ scan (screen 4)
  /**
   * Resolve a scanned or typed code. Order: one of our label URLs (/i/<sku>, /l/<code>),
   * then an item barcode, then an item SKU, then a location code.
   * Returns { kind: 'item', sku } | { kind: 'location', code } | { kind: 'none', code }.
   */
  function resolveCode(viewer, rawCode) {
    requireViewer(viewer);
    let code = str(rawCode);
    if (!code) throw new ValidationError({ code: 'Scan or type a barcode, SKU or location code.' });
    if (code.length > 2048) throw new ValidationError({ code: 'That code is too long.' });
    let fromUrl = null;
    if (/^https?:\/\//i.test(code) || code.startsWith('/')) {
      try {
        const u = new URL(code, 'http://x');
        const m = /^\/(i|l)\/([^/]+)\/?$/.exec(u.pathname);
        if (m) fromUrl = { type: m[1], value: decodeURIComponent(m[2]) };
      } catch { /* not a URL after all */ }
    }
    const itemBySku = (v) => q('SELECT sku FROM item WHERE sku = ? COLLATE NOCASE').get(v);
    const locByCode = (v) => q('SELECT code FROM location WHERE code = ? COLLATE NOCASE').get(v);
    if (fromUrl) {
      const hit = fromUrl.type === 'i' ? itemBySku(fromUrl.value) : locByCode(fromUrl.value);
      if (hit) return fromUrl.type === 'i' ? { kind: 'item', sku: hit.sku } : { kind: 'location', code: hit.code };
      code = fromUrl.value;
    }
    const byBarcode = q('SELECT sku FROM item WHERE barcode = ?').get(code);
    if (byBarcode) return { kind: 'item', sku: byBarcode.sku };
    const bySku = itemBySku(code);
    if (bySku) return { kind: 'item', sku: bySku.sku };
    const loc = locByCode(code);
    if (loc) return { kind: 'location', code: loc.code };
    return { kind: 'none', code };
  }

  return { use, move, adjust, describeMovement, locationPage, resolveCode, onHandAt, ADJUST_REASONS };
}

