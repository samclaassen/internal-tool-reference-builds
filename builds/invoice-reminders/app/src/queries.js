// Read models for the Invoices, Invoice, Customers and Aging screens.
import { daysBetween } from './dates.js';

// "Open" for listing and aging purposes: unpaid invoices that are still owed,
// i.e. status open or disputed with a balance above zero.
const OPEN_WHERE = "i.status IN ('open', 'disputed') AND i.balance_cents > 0";

const LAST_REMINDER = `
  (SELECT s.name FROM reminder_sent r JOIN step s ON s.id = r.step_id
    WHERE r.invoice_id = i.id ORDER BY r.sent_on DESC, s.position DESC LIMIT 1) AS last_step_name,
  (SELECT r.sent_on FROM reminder_sent r JOIN step s ON s.id = r.step_id
    WHERE r.invoice_id = i.id ORDER BY r.sent_on DESC, s.position DESC LIMIT 1) AS last_sent_on`;

export const INVOICE_FILTERS = {
  all: { label: 'All open', test: () => true },
  overdue: { label: 'Overdue', test: (r) => r.days_overdue > 0 },
  disputed: { label: 'Disputed', test: (r) => r.status === 'disputed' },
  promised: { label: 'Promised', test: (r) => r.promised },
  not_in_import: { label: 'Not in latest import', test: (r) => r.not_in_latest_import === 1 },
};

function decorate(row, today) {
  const daysOverdue = daysBetween(row.due_date, today);
  return {
    ...row,
    days_overdue: daysOverdue,
    promised: !!(row.promise_date && row.promise_date >= today),
  };
}

export function openInvoices(db, today, filter = 'all') {
  const rows = db.prepare(`
    SELECT i.*, c.name AS customer_name, c.paused AS customer_paused, c.paused_reason, ${LAST_REMINDER}
    FROM invoice i JOIN customer c ON c.id = i.customer_id
    WHERE ${OPEN_WHERE}
    ORDER BY i.due_date, i.number`).all().map((r) => decorate(r, today));
  const f = INVOICE_FILTERS[filter] || INVOICE_FILTERS.all;
  return rows.filter(f.test);
}

export function invoiceTotals(rows) {
  let total = 0;
  let overdue = 0;
  for (const r of rows) {
    total += r.balance_cents;
    if (r.days_overdue > 0) overdue += r.balance_cents;
  }
  return { count: rows.length, total_cents: total, overdue_cents: overdue };
}

export const AGING_BUCKETS = [
  { key: 'not_due', label: 'Not yet due', test: (d) => d <= 0 },
  { key: 'd1_30', label: '1 to 30 days', test: (d) => d >= 1 && d <= 30 },
  { key: 'd31_60', label: '31 to 60 days', test: (d) => d >= 31 && d <= 60 },
  { key: 'd61_90', label: '61 to 90 days', test: (d) => d >= 61 && d <= 90 },
  { key: 'over_90', label: 'Over 90 days', test: (d) => d > 90 },
];

export function bucketFor(daysOverdue) {
  return AGING_BUCKETS.find((b) => b.test(daysOverdue)).key;
}

/** Aging totals by bucket (spec section 9, screen 6). */
export function aging(db, today) {
  const rows = openInvoices(db, today);
  const buckets = Object.fromEntries(AGING_BUCKETS.map((b) => [b.key, { ...b, cents: 0, count: 0 }]));
  let total = 0;
  for (const r of rows) {
    const b = buckets[bucketFor(r.days_overdue)];
    b.cents += r.balance_cents;
    b.count += 1;
    total += r.balance_cents;
  }
  return {
    buckets: AGING_BUCKETS.map((b) => {
      const { test, ...rest } = buckets[b.key];
      return rest;
    }),
    total_cents: total,
    count: rows.length,
  };
}

export function getInvoice(db, id, today) {
  const row = db.prepare(`
    SELECT i.*, c.name AS customer_name, c.contact_email, c.paused AS customer_paused, c.paused_reason, ${LAST_REMINDER}
    FROM invoice i JOIN customer c ON c.id = i.customer_id WHERE i.id = ?`).get(id);
  if (!row) return null;
  const inv = decorate(row, today);
  inv.payments = db.prepare(`SELECT p.*, pe.name AS recorded_by_name FROM payment p
    LEFT JOIN person pe ON pe.id = p.recorded_by WHERE p.invoice_id = ? ORDER BY p.date, p.id`).all(id);
  inv.reminders = db.prepare(`SELECT r.*, s.name AS step_name, s.offset_days, n.to_email, n.cc, n.subject, n.status AS notification_status
    FROM reminder_sent r JOIN step s ON s.id = r.step_id LEFT JOIN notification n ON n.id = r.notification_id
    WHERE r.invoice_id = ? ORDER BY r.sent_on, s.position`).all(id);
  inv.notes = db.prepare(`SELECT n.*, pe.name AS by_name FROM note n LEFT JOIN person pe ON pe.id = n.by_id
    WHERE n.invoice_id = ? ORDER BY n.at, n.rowid`).all(id);
  return inv;
}

export function listCustomers(db) {
  return db.prepare(`
    SELECT c.*, p.name AS owner_name,
      (SELECT COUNT(*) FROM invoice i WHERE i.customer_id = c.id AND ${OPEN_WHERE}) AS open_count,
      (SELECT COALESCE(SUM(i.balance_cents), 0) FROM invoice i WHERE i.customer_id = c.id AND ${OPEN_WHERE}) AS open_cents
    FROM customer c LEFT JOIN person p ON p.id = c.account_owner_id
    ORDER BY c.name COLLATE NOCASE`).all();
}

export function getCustomer(db, id, today) {
  const c = db.prepare(`SELECT c.*, p.name AS owner_name, p.email AS owner_email FROM customer c
    LEFT JOIN person p ON p.id = c.account_owner_id WHERE c.id = ?`).get(id);
  if (!c) return null;
  c.invoices = db.prepare(`SELECT i.*, ${LAST_REMINDER} FROM invoice i WHERE i.customer_id = ?
    ORDER BY i.due_date, i.number`).all(id).map((r) => decorate(r, today));
  c.timeline = db.prepare(`SELECT n.*, pe.name AS by_name, i.number AS invoice_number FROM note n
    LEFT JOIN person pe ON pe.id = n.by_id LEFT JOIN invoice i ON i.id = n.invoice_id
    WHERE n.customer_id = ? OR i.customer_id = ? ORDER BY n.at, n.rowid`).all(id, id);
  return c;
}

export function listPeople(db, { activeOnly = false } = {}) {
  return db.prepare(`SELECT * FROM person ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY role = 'member', name`).all();
}

export function recentImportRuns(db, limit = 10) {
  return db.prepare(`SELECT r.*, p.name AS by_name FROM import_run r LEFT JOIN person p ON p.id = r.by_id
    ORDER BY r.at DESC LIMIT ?`).all(limit);
}
