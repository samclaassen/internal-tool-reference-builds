// Purchase orders and reorder suggestions (section 7, section 9 screen 5) with R3, R5 and R6,
// the purchase order emails (section 10) and the daily job (overdue reminders, failed email retries).
// Every permission rule is enforced here, on the server. Staff may receive deliveries against sent
// orders but never see unit costs or purchase order totals (R9): presentPO() is the only place a
// purchase order is shaped for output, and it adds money fields for admins only.
import crypto from 'node:crypto';
import { transaction } from './db.js';
import { AppError, ValidationError, NotFoundError, isAdmin, requireAdmin } from './errors.js';
import { newId } from './domain.js';
import { formatMoney, formatDate, parseMoneyToCents, qtyUnit, dateInZone, addDaysYmd } from './format.js';

const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();
const MAX_QTY = 1_000_000;
const OPEN = ['sent', 'partially_received'];
export const PO_STATUS_LABELS = {
  draft: 'Draft', sent: 'Sent', partially_received: 'Partially received', received: 'Received', cancelled: 'Cancelled',
};

export function createPurchasing({ db, clock, domain, outbox, appUrl = '', companyName = () => '' }) {
  const q = (sql) => db.prepare(sql);
  const today = () => dateInZone(clock.now());

  function requireViewer(viewer) {
    if (!viewer) throw new AppError('Sign in first.', { status: 401 });
  }

  function poUrl(number) {
    const p = `/purchase-orders/${encodeURIComponent(number)}`;
    return appUrl ? new URL(p, appUrl).toString() : p;
  }

  // ------------------------------------------------------------ reading
  function poRow(ref) {
    const r = str(ref);
    return q(`SELECT po.*, s.name AS supplier_name, s.email AS supplier_email, s.lead_time_days,
                p.name AS created_by_name, p.email AS created_by_email
              FROM purchase_order po JOIN supplier s ON s.id = po.supplier_id
              LEFT JOIN person p ON p.id = po.created_by
              WHERE po.id = ? OR po.number = ? COLLATE NOCASE`).get(r, r.toUpperCase()) || null;
  }

  function lineRows(poId) {
    return q(`SELECT l.*, i.sku, i.name AS item_name, i.unit, i.archived AS item_archived, i.unit_cost_cents AS item_unit_cost_cents
              FROM po_line l JOIN item i ON i.id = l.item_id WHERE l.po_id = ? ORDER BY l.rowid`).all(poId);
  }

  function isOverdue(po) {
    return OPEN.includes(po.status) && !!po.expected_date && po.expected_date < today();
  }

  /** R9: the only place purchase orders are shaped for output. Money fields are for admins only. */
  function presentPO(po, lines, viewer) {
    const admin = isAdmin(viewer);
    const out = {
      id: po.id,
      number: po.number,
      supplier_id: po.supplier_id,
      supplier_name: po.supplier_name,
      status: po.status,
      status_label: PO_STATUS_LABELS[po.status],
      expected_date: po.expected_date,
      sent_at: po.sent_at,
      closed_short: !!po.closed_short,
      notes: po.notes,
      created_by: po.created_by,
      created_by_name: po.created_by_name,
      overdue: isOverdue(po),
      lines: lines.map((l) => {
        const line = {
          id: l.id, item_id: l.item_id, sku: l.sku, item_name: l.item_name, unit: l.unit,
          qty_ordered: l.qty_ordered, qty_received: l.qty_received,
          outstanding: l.qty_ordered - l.qty_received,
          // Closed short or cancelled: what was outstanding is cancelled, so nothing is on order (R3).
          on_order: OPEN.includes(po.status) ? l.qty_ordered - l.qty_received : 0,
        };
        if (admin) {
          line.unit_cost_cents = l.unit_cost_cents;
          line.line_total_cents = l.qty_ordered * l.unit_cost_cents;
          line.item_unit_cost_cents = l.item_unit_cost_cents;
        }
        return line;
      }),
    };
    out.outstanding = out.lines.reduce((a, l) => a + l.outstanding, 0);
    if (admin) {
      out.supplier_email = po.supplier_email;
      out.lead_time_days = po.lead_time_days;
      out.total_cents = out.lines.reduce((a, l) => a + l.line_total_cents, 0);
    }
    return out;
  }

  /** Staff see sent, partially received and received orders (to receive deliveries); drafts and cancelled are admin-only. */
  function staffMayView(po) {
    return ['sent', 'partially_received', 'received'].includes(po.status);
  }

  function getPO(viewer, ref) {
    requireViewer(viewer);
    const po = poRow(ref);
    if (!po || (!isAdmin(viewer) && !staffMayView(po))) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
    return presentPO(po, lineRows(po.id), viewer);
  }

  function listPOs(viewer, { status = '' } = {}) {
    requireViewer(viewer);
    const admin = isAdmin(viewer);
    const where = [];
    const params = [];
    if (!admin) where.push(`po.status IN ('sent', 'partially_received')`);
    if (status && PO_STATUS_LABELS[status]) { where.push('po.status = ?'); params.push(status); }
    if (status === 'open') where.push(`po.status IN ('draft', 'sent', 'partially_received')`);
    const rows = q(`SELECT po.*, s.name AS supplier_name, p.name AS created_by_name FROM purchase_order po
                    JOIN supplier s ON s.id = po.supplier_id LEFT JOIN person p ON p.id = po.created_by
                    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY po.number DESC`).all(...params);
    return rows.map((po) => presentPO(po, lineRows(po.id), viewer));
  }

  /** Receipts recorded against a purchase order, oldest first. */
  function receipts(viewer, poId) {
    requireViewer(viewer);
    return q(`SELECT m.at, m.quantity, i.name AS item_name, i.unit, i.sku, l.name AS location_name, p.name AS person_name
              FROM movement m JOIN po_line pl ON pl.id = m.po_line_id JOIN item i ON i.id = m.item_id
              JOIN location l ON l.id = m.location_id LEFT JOIN person p ON p.id = m.person_id
              WHERE pl.po_id = ? AND m.type = 'receive' ORDER BY m.at, m.rowid`).all(poId);
  }

  // ------------------------------------------------------------ R5 reorder suggestions
  /**
   * R5: suggest an item when on hand plus on order (R3) is at or below its reorder point; the
   * suggested quantity is its reorder quantity at its current unit cost. Grouped by supplier.
   * Each suggestion also names any draft purchase order that already has the item on it.
   */
  function suggestions(viewer) {
    requireAdmin(viewer, 'see reorder suggestions');
    const rows = q(`SELECT i.*, s.name AS supplier_name, s.lead_time_days,
                      COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = i.id), 0) AS on_hand,
                      COALESCE((SELECT SUM(l.qty_ordered - l.qty_received) FROM po_line l JOIN purchase_order po ON po.id = l.po_id
                                WHERE l.item_id = i.id AND po.status IN ('sent', 'partially_received')), 0) AS on_order
                    FROM item i JOIN supplier s ON s.id = i.supplier_id
                    WHERE i.archived = 0 AND i.reorder_qty > 0
                    ORDER BY s.name COLLATE NOCASE, i.name COLLATE NOCASE`).all();
    const drafts = q(`SELECT l.item_id, po.number FROM po_line l JOIN purchase_order po ON po.id = l.po_id
                      WHERE po.status = 'draft' ORDER BY po.number`).all();
    const groups = new Map();
    for (const r of rows) {
      if (r.on_hand + r.on_order > r.reorder_point) continue;
      if (!groups.has(r.supplier_id)) {
        groups.set(r.supplier_id, { supplier_id: r.supplier_id, supplier_name: r.supplier_name, lead_time_days: r.lead_time_days, items: [], total_cents: 0 });
      }
      const g = groups.get(r.supplier_id);
      const line = {
        item_id: r.id, sku: r.sku, name: r.name, unit: r.unit, on_hand: r.on_hand, on_order: r.on_order,
        reorder_point: r.reorder_point, qty: r.reorder_qty, unit_cost_cents: r.unit_cost_cents,
        line_total_cents: r.reorder_qty * r.unit_cost_cents,
        in_drafts: drafts.filter((d) => d.item_id === r.id).map((d) => d.number),
      };
      g.items.push(line);
      g.total_cents += line.line_total_cents;
    }
    return [...groups.values()];
  }

  // ------------------------------------------------------------ creating drafts
  function nextNumber() {
    const max = q(`SELECT MAX(CAST(substr(number, 4) AS INTEGER)) AS n FROM purchase_order WHERE number LIKE 'PO-%'`).get().n || 0;
    return `PO-${String(max + 1).padStart(4, '0')}`;
  }

  function insertPO(viewer, supplierId, notes) {
    const id = newId('po');
    const number = nextNumber();
    q(`INSERT INTO purchase_order (id, number, supplier_id, status, expected_date, sent_at, closed_short, notes, created_by)
       VALUES (?, ?, ?, 'draft', NULL, NULL, 0, ?, ?)`).run(id, number, supplierId, notes || null, viewer.id);
    return { id, number };
  }

  function insertLine(poId, itemId, qty, costCents) {
    const id = newId('pol');
    q('INSERT INTO po_line (id, po_id, item_id, qty_ordered, qty_received, unit_cost_cents) VALUES (?, ?, ?, ?, 0, ?)')
      .run(id, poId, itemId, qty, costCents);
    return id;
  }

  function validNotes(v, fields) {
    const notes = str(v);
    if (notes.length > 2000) fields.notes = 'Notes must be 2,000 characters or fewer.';
    return notes;
  }

  /** A blank draft for one supplier. */
  function createBlank(viewer, input) {
    requireAdmin(viewer, 'create purchase orders');
    return transaction(db, () => {
      const fields = {};
      const supplierId = str(input.supplier_id);
      const supplier = supplierId ? q('SELECT * FROM supplier WHERE id = ?').get(supplierId) : null;
      if (!supplier) fields.supplier_id = 'Choose a supplier.';
      const notes = validNotes(input.notes, fields);
      if (Object.keys(fields).length) throw new ValidationError(fields);
      const po = insertPO(viewer, supplier.id, notes);
      domain.logEvent(viewer, 'po.created', { po_id: po.id, number: po.number, supplier_id: supplier.id, from: 'blank' });
      return getPO(viewer, po.id);
    });
  }

  /**
   * From suggestions: one draft per supplier, each chosen item at its reorder quantity and current
   * unit cost. itemIds limits it to the chosen items (all current suggestions when omitted); items
   * that are no longer suggested are skipped.
   */
  function createFromSuggestions(viewer, itemIds = null) {
    requireAdmin(viewer, 'create purchase orders');
    return transaction(db, () => {
      const wanted = itemIds === null ? null : new Set([].concat(itemIds).map(str).filter(Boolean));
      if (wanted && wanted.size === 0) throw new AppError('Choose at least one suggested item.', { status: 422 });
      const created = [];
      for (const g of suggestions(viewer)) {
        const items = g.items.filter((i) => !wanted || wanted.has(i.item_id));
        if (!items.length) continue;
        const po = insertPO(viewer, g.supplier_id, '');
        for (const i of items) insertLine(po.id, i.item_id, i.qty, i.unit_cost_cents);
        domain.logEvent(viewer, 'po.created', {
          po_id: po.id, number: po.number, supplier_id: g.supplier_id, from: 'suggestions',
          lines: items.map((i) => ({ item_id: i.item_id, qty: i.qty, unit_cost_cents: i.unit_cost_cents })),
        });
        created.push(po.number);
      }
      if (!created.length) throw new AppError('None of the chosen items is suggested any more; nothing was created.', { status: 409 });
      return created;
    });
  }

  // ------------------------------------------------------------ editing drafts
  function draftFor(viewer, ref, what) {
    requireAdmin(viewer, what);
    const po = poRow(ref);
    if (!po) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
    if (po.status !== 'draft') throw new AppError(`${po.number} is ${PO_STATUS_LABELS[po.status].toLowerCase()}; only draft orders can be edited.`, { status: 409 });
    return po;
  }

  function parseQty(v, field, fields, label = 'Quantity') {
    const s = str(v);
    if (!/^\d+$/.test(s) || Number(s) < 1) { fields[field] = `${label} must be a whole number of at least 1.`; return null; }
    if (Number(s) > MAX_QTY) { fields[field] = `${label} must be ${MAX_QTY.toLocaleString('en-US')} or less.`; return null; }
    return Number(s);
  }

  function addLine(viewer, ref, input) {
    return transaction(db, () => {
      const po = draftFor(viewer, ref, 'edit purchase orders');
      const fields = {};
      const itemRef = str(input.item_id ?? input.item ?? input.sku);
      const item = itemRef ? q('SELECT * FROM item WHERE id = ? OR sku = ? COLLATE NOCASE').get(itemRef, itemRef.toUpperCase()) : null;
      if (!item) fields.item_id = 'Choose an item.';
      else if (item.archived) fields.item_id = `${item.name} is archived; restore it before ordering it.`;
      else if (q('SELECT 1 FROM po_line WHERE po_id = ? AND item_id = ?').get(po.id, item.id)) {
        fields.item_id = `${item.name} is already on ${po.number}; change its quantity instead.`;
      }
      const qtyRaw = str(input.qty_ordered ?? input.quantity);
      const qty = qtyRaw === '' && item ? (item.reorder_qty || null) : parseQty(qtyRaw, 'qty_ordered', fields);
      if (qty === null && !fields.qty_ordered) fields.qty_ordered = 'Quantity must be a whole number of at least 1.';
      let cost = item ? item.unit_cost_cents : null;
      const costRaw = str(input.unit_cost);
      if (costRaw !== '') {
        cost = parseMoneyToCents(costRaw);
        if (cost === null) fields.unit_cost = 'Unit cost must be an amount in dollars, such as 4.25.';
      }
      if (Object.keys(fields).length) throw new ValidationError(fields);
      const lineId = insertLine(po.id, item.id, qty, cost);
      domain.logEvent(viewer, 'po.line_added', { po_id: po.id, line_id: lineId, item_id: item.id, qty, unit_cost_cents: cost });
      return getPO(viewer, po.id);
    });
  }

  /** Update quantities and unit costs of a draft's lines; input lines: { [lineId]: { qty_ordered, unit_cost } }. */
  function updateLines(viewer, ref, { lines = {}, notes } = {}) {
    return transaction(db, () => {
      const po = draftFor(viewer, ref, 'edit purchase orders');
      const fields = {};
      const changes = [];
      const existing = lineRows(po.id);
      for (const l of existing) {
        const v = lines[l.id];
        if (!v) continue;
        const qty = parseQty(v.qty_ordered, `qty_${l.id}`, fields, `${l.item_name}: quantity`);
        let cost = l.unit_cost_cents;
        if (v.unit_cost !== undefined) {
          cost = parseMoneyToCents(v.unit_cost);
          if (cost === null) fields[`cost_${l.id}`] = `${l.item_name}: unit cost must be an amount in dollars, such as 4.25.`;
        }
        if (qty !== null && cost !== null && (qty !== l.qty_ordered || cost !== l.unit_cost_cents)) {
          changes.push({ line_id: l.id, item_id: l.item_id, from: { qty: l.qty_ordered, cost: l.unit_cost_cents }, to: { qty, cost } });
        }
      }
      const newNotes = notes === undefined ? po.notes : validNotes(notes, fields);
      if (Object.keys(fields).length) throw new ValidationError(fields);
      for (const c of changes) q('UPDATE po_line SET qty_ordered = ?, unit_cost_cents = ? WHERE id = ?').run(c.to.qty, c.to.cost, c.line_id);
      if (notes !== undefined && (newNotes || null) !== (po.notes || null)) q('UPDATE purchase_order SET notes = ? WHERE id = ?').run(newNotes || null, po.id);
      domain.logEvent(viewer, 'po.lines_updated', { po_id: po.id, changes, notes: newNotes });
      return getPO(viewer, po.id);
    });
  }

  function removeLine(viewer, ref, lineId) {
    return transaction(db, () => {
      const po = draftFor(viewer, ref, 'edit purchase orders');
      const line = q('SELECT * FROM po_line WHERE id = ? AND po_id = ?').get(str(lineId), po.id);
      if (!line) throw new NotFoundError('That line is not on this purchase order.');
      // Draft lines are not movements or events, so removing one is allowed (R2 covers movements and events).
      q('DELETE FROM po_line WHERE id = ?').run(line.id);
      domain.logEvent(viewer, 'po.line_removed', { po_id: po.id, line_id: line.id, item_id: line.item_id, qty: line.qty_ordered, unit_cost_cents: line.unit_cost_cents });
      return getPO(viewer, po.id);
    });
  }

  // ------------------------------------------------------------ send
  function defaultExpectedDate(po) {
    return addDaysYmd(today(), po.lead_time_days || 0);
  }

  function lineTable(lines, { withCosts = true } = {}) {
    return lines.map((l) => {
      const parts = [`  ${l.sku}  ${l.item_name}: ${qtyUnit(l.qty_ordered, l.unit)}`];
      if (withCosts) parts.push(` at ${formatMoney(l.unit_cost_cents)} = ${formatMoney(l.qty_ordered * l.unit_cost_cents)}`);
      return parts.join('');
    }).join('\n');
  }

  function sendEmailBody(po, lines, viewer, expected) {
    const total = lines.reduce((a, l) => a + l.qty_ordered * l.unit_cost_cents, 0);
    return [
      `Purchase order ${po.number} from ${companyName()}`,
      '',
      `To: ${po.supplier_name}`,
      `Order date: ${formatDate(today())}`,
      `Expected delivery: ${formatDate(expected)}`,
      '',
      'Please supply:',
      lineTable(lines),
      '',
      `Total: ${formatMoney(total)}`,
      po.notes ? `\nNotes: ${po.notes}` : '',
      '',
      `Please quote ${po.number} on your delivery note and invoice.`,
      `Questions: ${viewer.name}, ${viewer.email}`,
    ].join('\n').replace(/\n{3,}/g, '\n\n');
  }

  function send(viewer, ref, input = {}) {
    const res = transaction(db, () => {
      requireAdmin(viewer, 'send purchase orders');
      const po = poRow(ref);
      if (!po) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
      if (po.status !== 'draft') throw new AppError(`${po.number} has already been ${po.status === 'cancelled' ? 'cancelled' : 'sent'}; only draft orders can be sent.`, { status: 409 });
      const lines = lineRows(po.id);
      const fields = {};
      if (!lines.length) throw new AppError(`${po.number} has no lines; add at least one item before sending it.`, { status: 409 });
      const archived = lines.filter((l) => l.item_archived);
      if (archived.length) throw new AppError(`${archived.map((l) => l.item_name).join(', ')} ${archived.length === 1 ? 'is' : 'are'} archived; remove ${archived.length === 1 ? 'it' : 'them'} from ${po.number} before sending.`, { status: 409 });
      let expected = str(input.expected_date);
      if (!expected) expected = defaultExpectedDate(po);
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(expected) || Number.isNaN(Date.parse(expected + 'T00:00:00Z'))) {
        fields.expected_date = 'Expected date must be a date, such as 2026-10-20.';
      } else if (expected < today()) fields.expected_date = 'Expected date cannot be in the past.';
      if (Object.keys(fields).length) throw new ValidationError(fields);
      const sentAt = clock.nowIso();
      q(`UPDATE purchase_order SET status = 'sent', sent_at = ?, expected_date = ? WHERE id = ?`).run(sentAt, expected, po.id);
      const subject = `Purchase order ${po.number} from ${companyName()}`;
      const notificationId = outbox
        ? outbox.enqueue({ kind: 'po_sent', to: po.supplier_email, subject, body: sendEmailBody(po, lines, viewer, expected), data: { po_id: po.id } })
        : null;
      domain.logEvent(viewer, 'po.sent', { po_id: po.id, number: po.number, expected_date: expected, to: po.supplier_email, notification_id: notificationId });
      return getPO(viewer, po.id);
    });
    if (outbox) outbox.deliverQueued(); // after commit; a failed email never blocks the action
    return res;
  }

  // ------------------------------------------------------------ receive (anyone)
  function defaultReceiveLocation() {
    return q(`SELECT * FROM location WHERE active = 1 ORDER BY CASE WHEN code = 'STORE' THEN 0 WHEN name = 'Store room' THEN 1 ELSE 2 END, name LIMIT 1`).get() || null;
  }

  /**
   * Receive quantities against a sent or partially received order into one location.
   * input: { location_id, lines: { [lineId or SKU]: qty } }. All or nothing, in one transaction.
   * R6: each line received sets its item's unit cost to the line's unit cost. R4 is checked per item.
   */
  function receive(viewer, ref, input = {}) {
    requireViewer(viewer);
    const res = transaction(db, () => {
      const po = poRow(ref);
      if (!po || (!isAdmin(viewer) && !staffMayView(po))) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
      if (!OPEN.includes(po.status)) {
        throw new AppError(`${po.number} is ${PO_STATUS_LABELS[po.status].toLowerCase()}; deliveries can be received only against sent or partially received orders.`, { status: 409 });
      }
      const fields = {};
      const locRef = str(input.location_id ?? input.location);
      let loc = null;
      if (!locRef) loc = defaultReceiveLocation();
      else loc = q('SELECT * FROM location WHERE id = ? OR code = ? COLLATE NOCASE').get(locRef, locRef.toUpperCase()) || null;
      if (!loc) fields.location_id = 'Choose a location to receive into.';
      else if (!loc.active) fields.location_id = `${loc.name} is inactive; receive into an active location.`;

      const lines = lineRows(po.id);
      const given = input.lines && typeof input.lines === 'object' ? input.lines : {};
      const wanted = [];
      const over = [];
      for (const l of lines) {
        const raw = given[l.id] ?? given[l.sku] ?? given[l.sku.toLowerCase()];
        const s = str(raw);
        if (s === '' || s === '0') continue;
        if (!/^\d+$/.test(s)) { fields[`receive_${l.id}`] = `${l.item_name}: quantity received must be a whole number (0 or more).`; continue; }
        const qty = Number(s);
        const outstanding = l.qty_ordered - l.qty_received;
        if (qty > outstanding) {
          const msg = `Ordered ${l.qty_ordered}, ${l.qty_received} received; you can receive up to ${outstanding}.`;
          fields[`receive_${l.id}`] = msg;
          over.push(msg);
          continue;
        }
        wanted.push({ line: l, qty });
      }
      const unknown = Object.keys(given).filter((k) => !lines.some((l) => l.id === k || l.sku.toUpperCase() === k.toUpperCase()));
      if (unknown.length) fields.lines = `Not on ${po.number}: ${unknown.join(', ')}.`;
      if (over.length) throw new ValidationError(fields, over.join(' '));
      if (Object.keys(fields).length) throw new ValidationError(fields);
      if (!wanted.length) throw new ValidationError({ lines: 'Enter the quantity received on at least one line.' }, 'Enter the quantity received on at least one line.');

      const at = clock.nowIso();
      const movementIds = [];
      const received = [];
      const insMove = q(`INSERT INTO movement (id, at, item_id, location_id, quantity, type, reason, po_line_id, count_id, transfer_id, person_id)
                         VALUES (?, ?, ?, ?, ?, 'receive', NULL, ?, NULL, NULL, ?)`);
      for (const { line, qty } of wanted) {
        const movId = newId('mov');
        insMove.run(movId, at, line.item_id, loc.id, qty, line.id, viewer.id);
        q('UPDATE po_line SET qty_received = qty_received + ? WHERE id = ?').run(qty, line.id);
        movementIds.push(movId);
        // R6: receiving a line sets the item's unit cost to the line's unit cost.
        const item = q('SELECT unit_cost_cents FROM item WHERE id = ?').get(line.item_id);
        if (item.unit_cost_cents !== line.unit_cost_cents) {
          q('UPDATE item SET unit_cost_cents = ? WHERE id = ?').run(line.unit_cost_cents, line.item_id);
          domain.logEvent(viewer, 'item.unit_cost_changed', {
            item_id: line.item_id, from_cents: item.unit_cost_cents, to_cents: line.unit_cost_cents,
            source: 'receive', po_id: po.id, po_number: po.number, movement_id: movId,
          });
        }
        received.push({ line_id: line.id, item_id: line.item_id, sku: line.sku, name: line.item_name, unit: line.unit, qty, movement_id: movId });
      }
      const remaining = q('SELECT COALESCE(SUM(qty_ordered - qty_received), 0) AS n FROM po_line WHERE po_id = ?').get(po.id).n;
      const status = remaining === 0 ? 'received' : 'partially_received';
      q('UPDATE purchase_order SET status = ? WHERE id = ?').run(status, po.id);
      const alerts = [];
      for (const r of received) {
        // R4: a receipt usually lifts the total above the reorder point, which clears low_alerted.
        const low = domain.checkLowStock(r.item_id, { actor: viewer, movementId: r.movement_id, cause: `${viewer.name} received ${qtyUnit(r.qty, r.unit)} on ${po.number} into ${loc.name}.` });
        if (low.alerted) alerts.push(r.item_id);
      }
      const eventId = newId('evt');
      q('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)').run(eventId, at, viewer.id, 'po.received', JSON.stringify({
        po_id: po.id, number: po.number, location_id: loc.id, location_name: loc.name, status,
        lines: received.map(({ line_id, item_id, name, unit, qty, movement_id }) => ({ line_id, item_id, name, unit, qty, movement_id })),
      }));
      return { po_id: po.id, number: po.number, status, location_id: loc.id, movement_ids: movementIds, received, event_id: eventId, low_alerts: alerts };
    });
    if (outbox) outbox.deliverQueued();
    return res;
  }

  /** Plain-language confirmation of a receipt, built from its stored event. */
  function describeReceipt(viewer, eventId) {
    requireViewer(viewer);
    const e = q(`SELECT data FROM event WHERE id = ? AND type = 'po.received'`).get(str(eventId));
    if (!e) return '';
    const d = JSON.parse(e.data);
    if (!d.lines) return '';
    const what = d.lines.map((l) => `${qtyUnit(l.qty, l.unit)} of ${l.name}`).join(', ');
    return `Received into ${d.location_name}: ${what}. ${d.number} is now ${PO_STATUS_LABELS[d.status].toLowerCase()}.`;
  }

  // ------------------------------------------------------------ close short and cancel
  function closeShort(viewer, ref, input = {}) {
    requireAdmin(viewer, 'close purchase orders short');
    return transaction(db, () => {
      const po = poRow(ref);
      if (!po) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
      if (po.status !== 'partially_received') {
        throw new AppError(`Only partially received orders can be closed short; ${po.number} is ${PO_STATUS_LABELS[po.status].toLowerCase()}.${po.status === 'sent' ? ' Cancel it instead if nothing will arrive.' : ''}`, { status: 409 });
      }
      const outstanding = lineRows(po.id).filter((l) => l.qty_ordered > l.qty_received)
        .map((l) => ({ line_id: l.id, item_id: l.item_id, outstanding: l.qty_ordered - l.qty_received }));
      q(`UPDATE purchase_order SET status = 'received', closed_short = 1 WHERE id = ?`).run(po.id);
      domain.logEvent(viewer, 'po.closed_short', { po_id: po.id, number: po.number, cancelled: outstanding, reason: str(input.reason) || null });
      return getPO(viewer, po.id);
    });
  }

  function cancel(viewer, ref, input = {}) {
    requireAdmin(viewer, 'cancel purchase orders');
    const res = transaction(db, () => {
      const po = poRow(ref);
      if (!po) throw new NotFoundError(`There is no purchase order ${str(ref)}.`);
      const lines = lineRows(po.id);
      const anyReceived = lines.some((l) => l.qty_received > 0);
      if (!(po.status === 'draft' || (po.status === 'sent' && !anyReceived))) {
        const why = po.status === 'partially_received'
          ? `${po.number} has deliveries received against it; close it short instead.`
          : `${po.number} is ${PO_STATUS_LABELS[po.status].toLowerCase()} and cannot be cancelled.`;
        throw new AppError(why, { status: 409 });
      }
      const reason = str(input.reason).slice(0, 500);
      const wasSent = po.status === 'sent';
      q(`UPDATE purchase_order SET status = 'cancelled' WHERE id = ?`).run(po.id);
      let notificationId = null;
      if (wasSent && outbox) {
        const body = [
          `Please cancel purchase order ${po.number} from ${companyName()}, sent on ${formatDate(po.sent_at.slice(0, 10))}.`,
          '',
          'Cancelled lines:',
          lineTable(lines, { withCosts: false }),
          reason ? `\nReason: ${reason}` : '',
          '',
          'Nothing on this order should be delivered or invoiced.',
          `Questions: ${viewer.name}, ${viewer.email}`,
        ].join('\n').replace(/\n{3,}/g, '\n\n');
        notificationId = outbox.enqueue({ kind: 'po_cancelled', to: po.supplier_email, subject: `Cancelled: purchase order ${po.number}`, body, data: { po_id: po.id } });
      }
      domain.logEvent(viewer, 'po.cancelled', { po_id: po.id, number: po.number, was: po.status, reason: reason || null, notification_id: notificationId });
      return getPO(viewer, po.id);
    });
    if (outbox) outbox.deliverQueued();
    return res;
  }

  // ------------------------------------------------------------ daily job
  function overdueBody(po, lines) {
    const outstanding = lines.filter((l) => l.qty_ordered > l.qty_received);
    const days = Math.round((Date.parse(today() + 'T00:00:00Z') - Date.parse(po.expected_date + 'T00:00:00Z')) / 86400000);
    return [
      `${po.number} from ${po.supplier_name} was expected on ${formatDate(po.expected_date)} and is ${days} ${days === 1 ? 'day' : 'days'} overdue.`,
      `Status: ${PO_STATUS_LABELS[po.status]}. Sent ${po.sent_at ? formatDate(po.sent_at.slice(0, 10)) : '(not recorded)'} to ${po.supplier_email}.`,
      '',
      'Still outstanding:',
      outstanding.map((l) => `  ${l.sku}  ${l.item_name}: ${qtyUnit(l.qty_ordered - l.qty_received, l.unit)} (ordered ${l.qty_ordered}, received ${l.qty_received})`).join('\n'),
      '',
      'Chase the supplier, receive what has arrived, or close the order short if the rest will not come.',
      `Open the order: ${poUrl(po.number)}`,
      '',
      'This reminder is sent once per order.',
    ].join('\n');
  }

  /**
   * The daily job: one overdue reminder per purchase order that is past its expected date and not
   * fully received (to the admin who created it), then a retry of every failed email.
   * Safe to run any number of times: the reminder is recorded as an event and never sent twice.
   */
  async function runDailyJob({ trigger = 'cron' } = {}) {
    const result = transaction(db, () => {
      const t = today();
      const candidates = q(`SELECT po.id FROM purchase_order po
                            WHERE po.status IN ('sent', 'partially_received') AND po.expected_date IS NOT NULL AND po.expected_date < ?
                              AND NOT EXISTS (SELECT 1 FROM event e WHERE e.type = 'po.overdue_reminded' AND json_extract(e.data, '$.po_id') = po.id)
                            ORDER BY po.number`).all(t);
      const reminders = [];
      for (const { id } of candidates) {
        const po = poRow(id);
        const creator = po.created_by ? q(`SELECT * FROM person WHERE id = ?`).get(po.created_by) : null;
        // The admin who created it; if they are no longer an active admin, every active admin.
        const recipients = creator && creator.active && creator.role === 'admin'
          ? [creator]
          : q(`SELECT * FROM person WHERE role = 'admin' AND active = 1 ORDER BY name`).all();
        const subject = `${po.number} from ${po.supplier_name} is overdue`;
        const body = overdueBody(po, lineRows(po.id));
        const ids = outbox ? recipients.map((p) => outbox.enqueue({ kind: 'po_overdue', to: p.email, subject, body, data: { po_id: po.id } })) : [];
        domain.logEvent(null, 'po.overdue_reminded', { po_id: po.id, number: po.number, expected_date: po.expected_date, recipients: recipients.map((p) => p.email), notifications: ids });
        reminders.push({ number: po.number, to: recipients.map((p) => p.email), notification_ids: ids });
      }
      // Retry failed emails: put them back in the queue; delivery happens after commit.
      const failed = q(`SELECT id FROM notification WHERE status = 'failed' ORDER BY rowid`).all().map((r) => r.id);
      for (const id of failed) q(`UPDATE notification SET status = 'queued', error = NULL WHERE id = ?`).run(id);
      domain.logEvent(null, 'job.daily', { trigger, today: t, reminders: reminders.map((r) => r.number), retried: failed });
      return { today: t, reminders, retried: failed };
    });
    if (outbox) await outbox.deliverQueued();
    const statusOf = (id) => q('SELECT status FROM notification WHERE id = ?').get(id)?.status;
    return {
      ran_at: clock.nowIso(),
      today: result.today,
      overdue_reminders: result.reminders.map((r) => ({ ...r, statuses: r.notification_ids.map(statusOf) })),
      retried: result.retried.map((id) => ({ id, status: statusOf(id) })),
    };
  }

  function lastDailyJob() {
    const e = q(`SELECT at, data FROM event WHERE type = 'job.daily' ORDER BY at DESC, rowid DESC LIMIT 1`).get();
    return e ? { at: e.at, ...JSON.parse(e.data) } : null;
  }

  function reminderSent(poId) {
    const e = q(`SELECT at, data FROM event WHERE type = 'po.overdue_reminded' AND json_extract(data, '$.po_id') = ?`).get(poId);
    return e ? { at: e.at, ...JSON.parse(e.data) } : null;
  }

  /** Data for a purchase order page. */
  function poPage(viewer, ref) {
    const po = getPO(viewer, ref);
    const data = { po, receipts: receipts(viewer, po.id), today: today() };
    if (isAdmin(viewer)) {
      data.reminder = reminderSent(po.id);
      if (po.status === 'draft') {
        data.defaultExpectedDate = addDaysYmd(today(), po.lead_time_days || 0);
        data.items = q(`SELECT id, sku, name, unit, unit_cost_cents, reorder_qty, supplier_id FROM item WHERE archived = 0
                        ORDER BY CASE WHEN supplier_id = ? THEN 0 ELSE 1 END, name COLLATE NOCASE`).all(po.supplier_id);
      }
    }
    if (OPEN.includes(po.status)) {
      data.locations = domain.listLocations({ activeOnly: true });
      data.defaultLocationId = defaultReceiveLocation()?.id || '';
    }
    return data;
  }

  return {
    listPOs, getPO, poPage, receipts, suggestions, createBlank, createFromSuggestions, addLine, updateLines, removeLine,
    send, receive, describeReceipt, closeShort, cancel, runDailyJob, lastDailyJob, isOverdue, defaultReceiveLocation,
  };
}

/** Constant-time comparison of the cron secret. */
export function cronSecretMatches(expected, given) {
  if (!expected || !given) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(given));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

