// Reports (section 9 screen 7, admins only): stock value by location and by supplier, low stock with
// on order, usage by item over the last 30 or 90 days, and the movement export (section 12) as CSV.
// Stock value is quantity times each item's current unit cost (R6), an estimate, not a valuation.
import { requireAdmin } from './errors.js';
import { appTimeZone } from './format.js';

export const USAGE_WINDOWS = [30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;

export const MOVEMENT_CSV_COLUMNS = [
  'Date and time', 'SKU', 'Item', 'Location', 'Type', 'Quantity', 'Person', 'Reason', 'Purchase order', 'Count',
];

export function createReports({ db, clock, domain }) {
  const q = (sql) => db.prepare(sql);

  /** Units and value on hand at each location (every active location, and inactive ones that hold stock). */
  function stockValueByLocation(viewer) {
    requireAdmin(viewer, 'see reports');
    const rows = q(`SELECT l.id, l.name, l.code, l.active,
                      COALESCE(SUM(m.quantity), 0) AS units,
                      COALESCE(SUM(m.quantity * i.unit_cost_cents), 0) AS value_cents
                    FROM location l
                    LEFT JOIN movement m ON m.location_id = l.id
                    LEFT JOIN item i ON i.id = m.item_id
                    GROUP BY l.id
                    ORDER BY CASE l.code WHEN 'STORE' THEN 0 ELSE 1 END, l.name COLLATE NOCASE`).all()
      .filter((r) => r.active || r.units !== 0);
    return { rows, units: rows.reduce((a, r) => a + r.units, 0), value_cents: rows.reduce((a, r) => a + r.value_cents, 0) };
  }

  /** Units and value on hand per supplier (by each item's supplier). */
  function stockValueBySupplier(viewer) {
    requireAdmin(viewer, 'see reports');
    const items = domain.listItems(viewer, { archived: true });
    const groups = new Map();
    for (const s of domain.supplierNames()) groups.set(s.id, { supplier_id: s.id, name: s.name, items: 0, units: 0, value_cents: 0 });
    for (const i of items) {
      const key = i.supplier_id || '';
      if (!groups.has(key)) groups.set(key, { supplier_id: key || null, name: 'No supplier', items: 0, units: 0, value_cents: 0 });
      const g = groups.get(key);
      if (!i.archived) g.items += 1;
      g.units += i.on_hand;
      g.value_cents += i.value_cents;
    }
    const rows = [...groups.values()].filter((g) => g.items > 0 || g.units !== 0);
    return { rows, units: rows.reduce((a, r) => a + r.units, 0), value_cents: rows.reduce((a, r) => a + r.value_cents, 0) };
  }

  /** R4 low items with what is on order (R3), and whether R5 would still suggest reordering them. */
  function lowStock(viewer) {
    requireAdmin(viewer, 'see reports');
    return domain.listItems(viewer, { low: true }).map((i) => ({
      ...i,
      covered: i.on_hand + i.on_order > i.reorder_point,
    }));
  }

  /** "use" movements per item within the last `days` days on the app clock (section 11). */
  function usage(viewer, days = 30) {
    requireAdmin(viewer, 'see reports');
    const d = USAGE_WINDOWS.includes(Number(days)) ? Number(days) : 30;
    const now = clock.now();
    const from = new Date(now.getTime() - d * DAY_MS).toISOString();
    const rows = q(`SELECT i.id, i.sku, i.name, i.unit, i.unit_cost_cents, i.archived,
                      -SUM(m.quantity) AS used, COUNT(*) AS uses
                    FROM movement m JOIN item i ON i.id = m.item_id
                    WHERE m.type = 'use' AND m.at >= ? AND m.at <= ?
                    GROUP BY i.id
                    ORDER BY used DESC, i.name COLLATE NOCASE`).all(from, now.toISOString())
      .map((r) => ({ ...r, value_cents: r.used * r.unit_cost_cents }));
    return { days: d, from, to: now.toISOString(), rows, value_cents: rows.reduce((a, r) => a + r.value_cents, 0) };
  }

  // ------------------------------------------------------------ movement export (section 12)
  function movementRows(viewer) {
    requireAdmin(viewer, 'export movements');
    return q(`SELECT m.at, i.sku, i.name AS item, l.name AS location, m.type, m.quantity, p.name AS person, m.reason,
                po.number AS po_number, c.number AS count_number
              FROM movement m
              JOIN item i ON i.id = m.item_id
              JOIN location l ON l.id = m.location_id
              LEFT JOIN person p ON p.id = m.person_id
              LEFT JOIN po_line pl ON pl.id = m.po_line_id
              LEFT JOIN purchase_order po ON po.id = pl.po_id
              LEFT JOIN "count" c ON c.id = m.count_id
              ORDER BY m.at, m.rowid`).all();
  }

  /** Every movement as CSV (RFC 4180, CRLF, UTF-8 with a byte order mark so spreadsheets read it as UTF-8). */
  function movementsCsv(viewer) {
    const rows = movementRows(viewer);
    const tz = appTimeZone();
    const header = MOVEMENT_CSV_COLUMNS.map((c, k) => (k === 0 ? `${c} (${tz})` : c));
    const lines = [header.map(csvText).join(',')];
    for (const r of rows) {
      lines.push([
        csvText(csvDateTime(r.at)), csvText(r.sku), csvText(r.item), csvText(r.location), csvText(r.type),
        String(r.quantity), csvText(r.person), csvText(r.reason), csvText(r.po_number), csvText(r.count_number),
      ].join(','));
    }
    return { csv: '﻿' + lines.join('\r\n') + '\r\n', rows: rows.length };
  }

  return { stockValueByLocation, stockValueBySupplier, lowStock, usage, movementRows, movementsCsv };
}

/**
 * A text cell: quoted when needed, and with a leading apostrophe when it would otherwise start a
 * spreadsheet formula (=, +, -, @, tab, carriage return), so an item name cannot run as a formula.
 */
export function csvText(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "2026-10-15 14:05:00" in the app time zone. */
export function csvDateTime(iso) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: appTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}
