// Spec section 7 and R7: import a CSV of all open invoices. planImport() is the
// preview (changes nothing); applyImport() re-plans against current data and
// applies it in one transaction. An import never deletes anything.
import { parseCsv, CsvError } from './csv.js';
import { isValidYMD, fmtDate } from './dates.js';
import { parseAmountToCents, formatCents } from './money.js';
import { newId, tx, writeEvent, writeNote } from './db.js';

export const COLUMNS = ['invoice_number', 'customer', 'contact_email', 'issue_date', 'due_date', 'amount', 'balance'];
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export class ImportError extends Error {}

function plural(n, word, pluralWord = `${word}s`) {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

export function importSummary(counts) {
  return `Import: ${counts.new} new, ${counts.updated} updated, ${plural(counts.errors, 'error')}, ${counts.missing} not in file`;
}

/** Validate and classify every row. Returns { rows, missing, counts } or throws ImportError for an unreadable file. */
export function planImport(db, csvText) {
  let records;
  try {
    records = parseCsv(csvText);
  } catch (err) {
    if (err instanceof CsvError) throw new ImportError(err.message);
    throw err;
  }
  if (records.length === 0) throw new ImportError('The file is empty.');
  const header = records[0].fields.map((h) => h.trim().toLowerCase());
  const missingCols = COLUMNS.filter((c) => !header.includes(c));
  if (missingCols.length) {
    throw new ImportError(`The file is missing the column${missingCols.length > 1 ? 's' : ''} ${missingCols.join(', ')}. Expected: ${COLUMNS.join(',')}`);
  }
  const col = Object.fromEntries(COLUMNS.map((c) => [c, header.indexOf(c)]));

  const invoiceByNumber = new Map(
    db.prepare('SELECT i.*, c.name AS customer_name FROM invoice i JOIN customer c ON c.id = i.customer_id').all()
      .map((i) => [i.number.toLowerCase(), i]),
  );
  const customerByName = new Map(db.prepare('SELECT * FROM customer').all().map((c) => [c.name.trim().toLowerCase(), c]));
  const seenNumbers = new Map(); // number (lower) -> line
  const newCustomersInFile = new Set();
  const rows = [];

  for (const rec of records.slice(1)) {
    const get = (c) => (rec.fields[col[c]] ?? '').trim();
    const data = Object.fromEntries(COLUMNS.map((c) => [c, get(c)]));
    const row = { line: rec.line, ...data, result: null, reasons: [], changes: [] };
    const errors = row.reasons;

    for (const c of COLUMNS) if (data[c] === '') errors.push(`Missing ${c}`);
    if (data.contact_email && !EMAIL_RE.test(data.contact_email)) errors.push(`Invalid contact_email "${data.contact_email}"`);
    for (const c of ['issue_date', 'due_date']) {
      if (data[c] && !isValidYMD(data[c])) errors.push(`Invalid ${c} "${data[c]}" (use YYYY-MM-DD)`);
    }
    const amount = data.amount ? parseAmountToCents(data.amount) : null;
    const balance = data.balance ? parseAmountToCents(data.balance) : null;
    if (data.amount && amount === null) errors.push(`Invalid amount "${data.amount}" (use a plain number such as 1200.00)`);
    if (data.balance && balance === null) errors.push(`Invalid balance "${data.balance}" (use a plain number such as 1200.00)`);
    if (amount !== null && balance !== null && balance > amount) errors.push('Balance is more than the amount');
    if (isValidYMD(data.issue_date) && isValidYMD(data.due_date) && data.due_date < data.issue_date) {
      errors.push('Due date is before the issue date');
    }
    const key = data.invoice_number.toLowerCase();
    if (data.invoice_number && seenNumbers.has(key)) {
      errors.push(`Duplicate invoice_number (also on line ${seenNumbers.get(key)})`);
    }
    if (data.invoice_number && !seenNumbers.has(key)) seenNumbers.set(key, rec.line);

    const existing = data.invoice_number ? invoiceByNumber.get(key) : null;
    if (existing && data.customer && existing.customer_name.trim().toLowerCase() !== data.customer.toLowerCase()) {
      errors.push(`${existing.number} belongs to ${existing.customer_name} in the app, not ${data.customer}`);
    }

    row.amount_cents = amount;
    row.balance_cents = balance;
    if (errors.length) {
      row.result = 'error';
      rows.push(row);
      continue;
    }

    if (!existing) {
      row.result = 'new';
      const ckey = data.customer.toLowerCase();
      if (!customerByName.has(ckey) && !newCustomersInFile.has(ckey)) {
        newCustomersInFile.add(ckey);
        row.new_customer = true;
        row.changes.push(`New customer ${data.customer}`);
      }
      rows.push(row);
      continue;
    }

    row.invoice_id = existing.id;
    row.existing_status = existing.status;
    if (existing.status === 'written_off') {
      row.result = 'unchanged';
      row.changes.push('Written off in the app; left as it is');
      rows.push(row);
      continue;
    }
    if (existing.balance_cents !== balance) {
      row.changes.push(`Balance ${formatCents(existing.balance_cents)} to ${formatCents(balance)}`);
    }
    if (existing.due_date !== data.due_date) {
      row.changes.push(`Due date ${fmtDate(existing.due_date)} to ${fmtDate(data.due_date)}`);
    }
    row.result = row.changes.length ? 'updated' : 'unchanged';
    rows.push(row);
  }

  // Open invoices in the app that are not in the file. A row that is in the file
  // but has an error still counts as "in the file".
  const missing = db.prepare(`SELECT i.id, i.number, i.balance_cents, i.due_date, i.not_in_latest_import, c.name AS customer_name
      FROM invoice i JOIN customer c ON c.id = i.customer_id
      WHERE i.status IN ('open', 'disputed') AND i.balance_cents > 0 ORDER BY i.number`).all()
    .filter((i) => !seenNumbers.has(i.number.toLowerCase()));

  const counts = { new: 0, updated: 0, unchanged: 0, errors: 0, missing: missing.length };
  for (const r of rows) {
    if (r.result === 'error') counts.errors++;
    else counts[r.result]++;
  }
  return { rows, missing, counts };
}

/** Apply the import. Re-plans against the current data so the result matches what is stored now. */
export function applyImport(db, { csvText, fileName, person, nowIso }) {
  const plan = planImport(db, csvText);
  const actor = person.id;
  const label = fileName || 'import.csv';
  let runId;
  tx(db, () => {
    const customerByName = new Map(db.prepare('SELECT * FROM customer').all().map((c) => [c.name.trim().toLowerCase(), c]));
    for (const row of plan.rows) {
      if (row.result === 'error') continue;
      if (row.result === 'new') {
        const ckey = row.customer.toLowerCase();
        let customer = customerByName.get(ckey);
        if (!customer) {
          customer = { id: newId('cus'), name: row.customer };
          db.prepare(`INSERT INTO customer (id, name, contact_email, cc_emails, account_owner_id, paused, paused_reason, notes)
            VALUES (?, ?, ?, '', NULL, 0, NULL, '')`).run(customer.id, row.customer, row.contact_email);
          customerByName.set(ckey, customer);
          writeNote(db, { customerId: customer.id, at: nowIso, byId: actor, kind: 'import', text: `Customer created by import of ${label}.` });
          writeEvent(db, { at: nowIso, actor, type: 'customer.created', data: { customer_id: customer.id, name: row.customer, source: 'import' } });
        }
        const id = newId('inv');
        const status = row.balance_cents === 0 ? 'paid' : 'open';
        db.prepare(`INSERT INTO invoice (id, number, customer_id, issue_date, due_date, amount_cents, balance_cents, status, pay_link, dispute_reason, promise_date, not_in_latest_import, last_imported_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?)`)
          .run(id, row.invoice_number, customer.id, row.issue_date, row.due_date, row.amount_cents, row.balance_cents, status, nowIso);
        writeNote(db, { invoiceId: id, at: nowIso, byId: actor, kind: 'import', text: `Created by import of ${label}: balance ${formatCents(row.balance_cents)}, due ${fmtDate(row.due_date)}.` });
        writeEvent(db, { at: nowIso, actor, type: 'invoice.created', data: { invoice_id: id, number: row.invoice_number, source: 'import' } });
        continue;
      }
      const inv = db.prepare('SELECT * FROM invoice WHERE id = ?').get(row.invoice_id);
      if (row.result === 'updated') {
        let status = inv.status;
        if (row.balance_cents === 0 && status === 'open') status = 'paid';
        else if (row.balance_cents > 0 && status === 'paid') status = 'open';
        db.prepare('UPDATE invoice SET balance_cents = ?, due_date = ?, status = ?, not_in_latest_import = 0, last_imported_at = ? WHERE id = ?')
          .run(row.balance_cents, row.due_date, status, nowIso, inv.id);
        const statusText = status !== inv.status ? ` Status ${inv.status} to ${status}.` : '';
        writeNote(db, { invoiceId: inv.id, at: nowIso, byId: actor, kind: 'import', text: `Updated by import of ${label}: ${row.changes.join('; ')}.${statusText}` });
        writeEvent(db, {
          at: nowIso, actor, type: 'invoice.updated',
          data: {
            invoice_id: inv.id, number: inv.number, source: 'import',
            before: { balance_cents: inv.balance_cents, due_date: inv.due_date, status: inv.status },
            after: { balance_cents: row.balance_cents, due_date: row.due_date, status },
          },
        });
      } else {
        // Unchanged (including written-off invoices, which are left as they are).
        db.prepare('UPDATE invoice SET not_in_latest_import = 0, last_imported_at = ? WHERE id = ?').run(nowIso, inv.id);
        if (inv.not_in_latest_import) {
          writeNote(db, { invoiceId: inv.id, at: nowIso, byId: actor, kind: 'import', text: `Back in the latest import (${label}).` });
          writeEvent(db, { at: nowIso, actor, type: 'invoice.import_flag_cleared', data: { invoice_id: inv.id, number: inv.number } });
        }
      }
    }
    for (const m of plan.missing) {
      if (m.not_in_latest_import) continue; // already flagged
      db.prepare('UPDATE invoice SET not_in_latest_import = 1 WHERE id = ?').run(m.id);
      writeNote(db, { invoiceId: m.id, at: nowIso, byId: actor, kind: 'import', text: `Not in latest import (${label}). Check whether it was paid or voided; it has not been changed.` });
      writeEvent(db, { at: nowIso, actor, type: 'invoice.not_in_latest_import', data: { invoice_id: m.id, number: m.number } });
    }

    runId = newId('imp');
    const c = plan.counts;
    db.prepare(`INSERT INTO import_run (id, at, by_id, file_name, new_count, updated_count, unchanged_count, error_count, missing_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(runId, nowIso, actor, label, c.new, c.updated, c.unchanged, c.errors, c.missing);
    writeEvent(db, { at: nowIso, actor, type: 'import.completed', data: { import_run_id: runId, file_name: label, counts: c } });

    // Section 10: "Import finished" email to the person who imported. Written to
    // the outbox; with no email provider configured it is logged, not sent.
    const errorLines = plan.rows.filter((r) => r.result === 'error')
      .map((r) => `  Line ${r.line} ${r.invoice_number || '(no number)'}: ${r.reasons.join('; ')}`);
    const missingLines = plan.missing.map((m) => `  ${m.number} (${m.customer_name})`);
    const body = [
      `Hello ${person.name},`, '',
      `Your import of ${label} has finished.`, '',
      `New: ${c.new}`, `Updated: ${c.updated}`, `Unchanged: ${c.unchanged}`, `Errors: ${c.errors}`, `Not in file: ${c.missing}`,
      ...(errorLines.length ? ['', 'Errors:', ...errorLines] : []),
      ...(missingLines.length ? ['', 'Not in file (flagged for checking, not marked paid):', ...missingLines] : []),
    ].join('\n');
    const notifId = newId('ntf');
    db.prepare(`INSERT INTO notification (id, at, kind, to_email, cc, subject, body, status, error)
      VALUES (?, ?, 'import_finished', ?, '', ?, ?, 'logged', NULL)`).run(notifId, nowIso, person.email, importSummary(c), body);
    writeEvent(db, { at: nowIso, actor: 'system', type: 'notification.logged', data: { notification_id: notifId, kind: 'import_finished' } });
  });
  return { runId, ...plan };
}
