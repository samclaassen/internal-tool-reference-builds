// Phase 4: reports and exports (spec sections 9 screen 6, and 12).
// - The aging report by customer, and its CSV export.
// - The reminders sent in a date range, and its CSV export.
import { AGING_BUCKETS, bucketFor, openInvoices } from './queries.js';
import { addDays, isValidYMD, weekday, daysBetween } from './dates.js';
import { csvEscape } from './csv.js';

// ---------- CSV writing ----------

/** 1200050 -> "12000.50" (plain number, like the import format in section 7). */
export function centsToPlain(cents) {
  const n = Number(cents) || 0;
  const abs = Math.abs(n);
  return `${n < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * A text cell that a spreadsheet would run as a formula (=, +, -, @, tab, CR at
 * the start) gets a leading apostrophe, so an exported customer name can't
 * become a formula. Numbers we write ourselves are passed as numbers and kept.
 */
export function safeCell(v) {
  if (typeof v === 'number') return String(v);
  const s = v == null ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Header plus rows, RFC 4180: CRLF line ends, quoted where needed. */
export function toCsv(header, rows) {
  const line = (cells) => cells.map((c) => csvEscape(safeCell(c))).join(',');
  return [line(header), ...rows.map(line)].join('\r\n') + '\r\n';
}

// ---------- Aging by customer ----------

const emptyBuckets = () => Object.fromEntries(AGING_BUCKETS.map((b) => [b.key, 0]));

/**
 * Balances by customer in the aging buckets, with totals (screen 6). Uses the same
 * open invoices as the Invoices list and the bucket summary (open or disputed,
 * balance above zero), so the totals row always equals the summary.
 */
export function agingByCustomer(db, today) {
  const byCustomer = new Map();
  const totals = { buckets: emptyBuckets(), total_cents: 0, count: 0 };
  for (const inv of openInvoices(db, today)) {
    let c = byCustomer.get(inv.customer_id);
    if (!c) {
      c = {
        customer_id: inv.customer_id, customer_name: inv.customer_name, paused: !!inv.customer_paused,
        buckets: emptyBuckets(), total_cents: 0, count: 0, oldest_days_overdue: null,
      };
      byCustomer.set(inv.customer_id, c);
    }
    const key = bucketFor(inv.days_overdue);
    c.buckets[key] += inv.balance_cents;
    c.total_cents += inv.balance_cents;
    c.count += 1;
    c.oldest_days_overdue = c.oldest_days_overdue == null ? inv.days_overdue : Math.max(c.oldest_days_overdue, inv.days_overdue);
    totals.buckets[key] += inv.balance_cents;
    totals.total_cents += inv.balance_cents;
    totals.count += 1;
  }
  const customers = [...byCustomer.values()]
    .sort((a, b) => a.customer_name.localeCompare(b.customer_name, 'en', { sensitivity: 'base' }));
  return {
    as_of: today,
    buckets: AGING_BUCKETS.map(({ key, label }) => ({ key, label })),
    customers,
    totals,
  };
}

export const AGING_CSV_HEADER = ['customer', 'not_yet_due', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90_days', 'total'];

/** The CSV of the per-customer aging report: one row per customer, then a Total row. */
export function agingCsv(report) {
  const keys = AGING_BUCKETS.map((b) => b.key);
  const rows = report.customers.map((c) => [c.customer_name, ...keys.map((k) => centsToPlain(c.buckets[k])), centsToPlain(c.total_cents)]);
  rows.push(['Total', ...keys.map((k) => centsToPlain(report.totals.buckets[k])), centsToPlain(report.totals.total_cents)]);
  return toCsv(AGING_CSV_HEADER, rows);
}

// ---------- Date ranges ----------

/** Monday of the week that contains `ymd` (weeks run Monday to Sunday). */
export function startOfWeek(ymd) {
  return addDays(ymd, -((weekday(ymd) + 6) % 7));
}

export const RANGE_PRESETS = {
  this_week: { label: 'This week', range: (t) => ({ from: startOfWeek(t), to: addDays(startOfWeek(t), 6) }) },
  last_week: { label: 'Last week', range: (t) => ({ from: addDays(startOfWeek(t), -7), to: addDays(startOfWeek(t), -1) }) },
  this_month: { label: 'This month', range: (t) => ({ from: `${t.slice(0, 8)}01`, to: lastOfMonth(t) }) },
  last_30_days: { label: 'Last 30 days', range: (t) => ({ from: addDays(t, -29), to: t }) },
};

function lastOfMonth(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return addDays(next, -1);
}

export const MAX_RANGE_DAYS = 366 * 3;

/**
 * Read the range from query parameters: from and to (YYYY-MM-DD, inclusive), or
 * range=this_week|last_week|this_month|last_30_days. Default: this week.
 * Returns { from, to, preset } or { error, field }.
 */
export function parseRange(params, today) {
  const get = (k) => {
    const v = params.get(k);
    return v == null ? '' : String(v).trim();
  };
  const preset = get('range');
  const fromRaw = get('from');
  const toRaw = get('to');
  if (!fromRaw && !toRaw) {
    const key = RANGE_PRESETS[preset] ? preset : 'this_week';
    if (preset && !RANGE_PRESETS[preset]) return { error: `Unknown range "${preset}".`, field: 'range' };
    return { ...RANGE_PRESETS[key].range(today), preset: key };
  }
  const from = fromRaw || toRaw;
  const to = toRaw || fromRaw;
  if (!isValidYMD(from)) return { error: 'The "from" date must be a real date as YYYY-MM-DD.', field: 'from' };
  if (!isValidYMD(to)) return { error: 'The "to" date must be a real date as YYYY-MM-DD.', field: 'to' };
  if (from > to) return { error: 'The "from" date must be on or before the "to" date.', field: 'from' };
  if (daysBetween(from, to) >= MAX_RANGE_DAYS) return { error: 'Choose a range of at most three years.', field: 'from' };
  const match = Object.entries(RANGE_PRESETS).find(([, p]) => {
    const r = p.range(today);
    return r.from === from && r.to === to;
  });
  return { from, to, preset: match ? match[0] : null };
}

// ---------- Reminders sent ----------

/**
 * The reminder emails sent in a date range (inclusive, by ReminderSent.sent_on,
 * the run date in the company time zone). One row per email (Notification), with
 * every invoice it covered. The email's step is the firmest step among its
 * invoices (largest offset), which is the step whose template the run used
 * (section 6 rule 3: the most overdue invoice's step).
 */
export function remindersSent(db, { from, to }) {
  const rows = db.prepare(`
    SELECT r.id AS reminder_id, r.invoice_id, r.step_id, r.notification_id, r.sent_on,
      i.number, i.due_date, i.customer_id, c.name AS customer_name,
      s.name AS step_name, s.offset_days,
      n.to_email, n.cc, n.status, n.kind, n.subject, n.error
    FROM reminder_sent r
    JOIN invoice i ON i.id = r.invoice_id
    JOIN customer c ON c.id = i.customer_id
    JOIN step s ON s.id = r.step_id
    LEFT JOIN notification n ON n.id = r.notification_id
    WHERE r.sent_on >= ? AND r.sent_on <= ?
    ORDER BY r.sent_on, c.name COLLATE NOCASE, i.due_date, i.number`).all(from, to);
  const emails = new Map();
  for (const r of rows) {
    // ReminderSent always points at its email; group without one by day and customer.
    const key = r.notification_id || `none:${r.sent_on}:${r.customer_id}`;
    let e = emails.get(key);
    if (!e) {
      e = {
        date: r.sent_on, customer_id: r.customer_id, customer_name: r.customer_name,
        notification_id: r.notification_id, to: r.to_email || '', cc: r.cc || '',
        status: r.status || 'unknown', kind: r.kind || null, subject: r.subject || '', error: r.error || null,
        step_id: null, step_name: null, step_offset: null, invoices: [],
      };
      emails.set(key, e);
    }
    e.invoices.push({ invoice_id: r.invoice_id, number: r.number, step_id: r.step_id, step_name: r.step_name });
    if (e.step_offset == null || r.offset_days > e.step_offset) {
      e.step_id = r.step_id;
      e.step_name = r.step_name;
      e.step_offset = r.offset_days;
    }
  }
  const list = [...emails.values()];
  const byStatus = {};
  for (const e of list) byStatus[e.status] = (byStatus[e.status] || 0) + 1;
  return {
    from, to, emails: list,
    totals: { emails: list.length, invoices: rows.length, by_status: byStatus },
  };
}

export const REMINDERS_CSV_HEADER = ['date', 'customer', 'invoices', 'step', 'to', 'status', 'cc'];

/** The CSV of the reminders-sent report (section 12: date, customer, invoices, step, to, status; plus cc). */
export function remindersCsv(report) {
  return toCsv(REMINDERS_CSV_HEADER, report.emails.map((e) => [
    e.date, e.customer_name, e.invoices.map((i) => i.number).join('; '), e.step_name, e.to, e.status, e.cc,
  ]));
}
