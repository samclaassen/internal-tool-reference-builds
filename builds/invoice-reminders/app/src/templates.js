// Reminder templates: the merge fields from spec section 5, R9 validation and rendering.
import { formatCents } from './money.js';
import { fmtDate } from './dates.js';

export const MERGE_FIELDS = ['customer_name', 'invoice_table', 'total_due', 'oldest_days_overdue', 'pay_links', 'from_name'];

const FIELD_RE = /\{([^{}]*)\}/g;

/** Every {field} in the text that is not one of the merge fields, in order, without repeats. */
export function unknownFields(text) {
  const out = [];
  for (const m of String(text || '').matchAll(FIELD_RE)) {
    if (!MERGE_FIELDS.includes(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * R9. Templates may only use the merge fields in section 5. Returns an object of
 * field errors ({} when valid). The message for an unknown field is exactly
 * "{amount_due} isn't a merge field."
 */
export function validateTemplate({ name, subject, body }) {
  const errors = {};
  if (!String(name || '').trim()) errors.name = 'Give the template a name.';
  if (!String(subject || '').trim()) errors.subject = 'The subject can\'t be empty.';
  else if (/[\r\n]/.test(subject)) errors.subject = 'The subject must be one line.';
  if (!String(body || '').trim()) errors.body = 'The body can\'t be empty.';
  for (const key of ['subject', 'body']) {
    if (errors[key]) continue;
    const bad = unknownFields(key === 'subject' ? subject : body);
    if (bad.length) errors[key] = bad.map((f) => `{${f}} isn't a merge field.`).join(' ');
  }
  return errors;
}

function daysCell(d) {
  if (d > 0) return String(d);
  if (d === 0) return 'due today';
  return 'not yet due';
}

/** Plain-text table: number, due date, days overdue and balance, then the total. */
export function invoiceTable(invoices) {
  const rows = [['Invoice', 'Due date', 'Days overdue', 'Balance']];
  for (const i of invoices) rows.push([i.number, fmtDate(i.due_date), daysCell(i.days_overdue), formatCents(i.balance_cents)]);
  const total = invoices.reduce((s, i) => s + i.balance_cents, 0);
  rows.push(['Total', '', '', formatCents(total)]);
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  const line = (r) => r.map((cell, c) => (c === 3 ? cell.padStart(widths[c]) : cell.padEnd(widths[c]))).join('   ').trimEnd();
  const out = rows.map(line);
  out.splice(rows.length - 1, 0, '-'.repeat(out[0].length));
  return out.join('\n');
}

export function payLinks(invoices) {
  return invoices.filter((i) => i.pay_link).map((i) => `Pay ${i.number}: ${i.pay_link}`).join('\n');
}

/** The values of the merge fields for one customer's email. */
export function mergeValues({ customerName, invoices, fromName }) {
  const total = invoices.reduce((s, i) => s + i.balance_cents, 0);
  const oldest = Math.max(0, ...invoices.map((i) => i.days_overdue));
  return {
    customer_name: customerName,
    invoice_table: invoiceTable(invoices),
    total_due: formatCents(total),
    oldest_days_overdue: String(oldest),
    pay_links: payLinks(invoices),
    from_name: fromName,
  };
}

export function fill(text, values) {
  return String(text).replace(FIELD_RE, (whole, k) => (Object.hasOwn(values, k) ? values[k] : whole));
}

/** Render a template's subject and body. Blank lines left by an empty {pay_links} are collapsed. */
export function renderTemplate(template, values) {
  const subject = fill(template.subject, values).replace(/\s+/g, ' ').trim();
  const body = fill(template.body, values).replace(/\n{3,}/g, '\n\n').trim() + '\n';
  return { subject, body };
}
