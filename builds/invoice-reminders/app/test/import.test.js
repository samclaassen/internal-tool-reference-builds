import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, SAMPLE_CSV, HEADER } from './helpers.js';
import { planImport, applyImport, ImportError, importSummary } from '../src/importer.js';
import { openInvoices, invoiceTotals } from '../src/queries.js';

const maya = { id: 'per_maya', name: 'Maya Ortiz', email: 'maya@northwind.example' };
const NOW = '2026-10-15T14:05:00.000Z';
const snapshot = (db) => JSON.stringify(['invoice', 'customer', 'note', 'event', 'import_run', 'notification']
  .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));

test('acceptance: checking the section 12 sample file', () => {
  const { db } = seededDb();
  const plan = planImport(db, SAMPLE_CSV);
  assert.deepEqual(plan.counts, { new: 2, updated: 1, unchanged: 5, errors: 1, missing: 1 });
  const by = Object.fromEntries(plan.rows.map((r) => [r.invoice_number, r]));
  for (const n of ['INV-1025', 'INV-1029', 'INV-1035', 'INV-1037', 'INV-1041']) assert.equal(by[n].result, 'unchanged', n);
  assert.equal(by['INV-1043'].result, 'updated');
  assert.deepEqual(by['INV-1043'].changes, ['Balance $6,500.00 to $3,500.00']);
  assert.equal(by['INV-1044'].result, 'new');
  assert.equal(by['INV-1044'].new_customer, undefined);
  assert.equal(by['INV-1045'].result, 'new');
  assert.equal(by['INV-1045'].new_customer, true);
  assert.deepEqual(by['INV-1045'].changes, ['New customer Quill Studio']);
  assert.equal(by['INV-1046'].result, 'error');
  assert.deepEqual(by['INV-1046'].reasons, ['Missing due_date']);
  assert.deepEqual(plan.missing.map((m) => m.number), ['INV-1032']);
});

test('the preview changes nothing', () => {
  const { db } = seededDb();
  const before = snapshot(db);
  planImport(db, SAMPLE_CSV);
  assert.equal(snapshot(db), before);
});

test('acceptance: importing the sample makes the open total $32,500', () => {
  const { db } = seededDb();
  const result = applyImport(db, { csvText: SAMPLE_CSV, fileName: 'sample.csv', person: maya, nowIso: NOW });
  assert.deepEqual(result.counts, { new: 2, updated: 1, unchanged: 5, errors: 1, missing: 1 });
  const rows = openInvoices(db, '2026-10-15');
  assert.equal(invoiceTotals(rows).total_cents, 3250000);
  assert.equal(rows.length, 9);

  const inv = (n) => db.prepare('SELECT * FROM invoice WHERE number = ?').get(n);
  assert.equal(inv('INV-1043').balance_cents, 350000);
  assert.equal(inv('INV-1043').amount_cents, 650000);
  assert.equal(inv('INV-1046'), undefined); // nothing imported from the error row
  // INV-1032 is flagged, not marked paid (R7 / section 7).
  assert.equal(inv('INV-1032').not_in_latest_import, 1);
  assert.equal(inv('INV-1032').status, 'open');
  assert.equal(inv('INV-1032').balance_cents, 250000);
  assert.equal(inv('INV-1025').not_in_latest_import, 0);
  assert.equal(inv('INV-1025').last_imported_at, NOW);

  const quill = db.prepare("SELECT * FROM customer WHERE name = 'Quill Studio'").get();
  assert.equal(quill.contact_email, 'billing@quill.example');
  assert.equal(inv('INV-1045').customer_id, quill.id);
  assert.equal(inv('INV-1044').customer_id, 'cus_acme');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer WHERE name = 'Acme Corp'").get().n, 1);

  // A note records the change.
  const notes = db.prepare("SELECT text FROM note WHERE invoice_id = ? AND kind = 'import'").all(inv('INV-1043').id);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /Balance \$6,500\.00 to \$3,500\.00/);
  assert.match(db.prepare("SELECT text FROM note WHERE invoice_id = 'inv_1032'").get().text, /Not in latest import/);

  // ImportRun and the "Import finished" email (logged, no provider configured).
  const run = db.prepare('SELECT * FROM import_run').get();
  assert.deepEqual([run.new_count, run.updated_count, run.unchanged_count, run.error_count, run.missing_count], [2, 1, 5, 1, 1]);
  assert.equal(run.by_id, 'per_maya');
  assert.equal(run.file_name, 'sample.csv');
  const mail = db.prepare("SELECT * FROM notification WHERE kind = 'import_finished'").get();
  assert.equal(mail.subject, 'Import: 2 new, 1 updated, 1 error, 1 not in file');
  assert.equal(mail.to_email, 'maya@northwind.example');
  assert.equal(mail.status, 'logged');

  const types = db.prepare('SELECT type FROM event').all().map((e) => e.type);
  for (const t of ['customer.created', 'invoice.created', 'invoice.updated', 'invoice.not_in_latest_import', 'import.completed']) {
    assert.ok(types.includes(t), t);
  }
});

test('R7: an import never deletes anything, and re-importing the same file changes nothing more', () => {
  const { db } = seededDb();
  applyImport(db, { csvText: SAMPLE_CSV, fileName: 'sample.csv', person: maya, nowIso: NOW });
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const before = { invoice: count('invoice'), customer: count('customer'), note: count('note'), reminder: count('reminder_sent') };
  const again = applyImport(db, { csvText: SAMPLE_CSV, fileName: 'sample.csv', person: maya, nowIso: NOW });
  assert.deepEqual(again.counts, { new: 0, updated: 0, unchanged: 8, errors: 1, missing: 1 });
  assert.equal(count('invoice'), before.invoice);
  assert.equal(count('customer'), before.customer);
  assert.equal(count('reminder_sent'), before.reminder);
  assert.equal(count('note'), before.note); // INV-1032 was already flagged: no duplicate note
  // An empty file (header only) flags every open invoice but deletes none.
  const r = applyImport(db, { csvText: `${HEADER}\n`, fileName: 'empty.csv', person: maya, nowIso: NOW });
  assert.equal(r.counts.missing, 9);
  assert.equal(count('invoice'), before.invoice);
  assert.equal(invoiceTotals(openInvoices(db, '2026-10-15')).total_cents, 3250000);
});

test('an invoice back in a later import has its flag cleared', () => {
  const { db } = seededDb();
  applyImport(db, { csvText: SAMPLE_CSV, fileName: 'a.csv', person: maya, nowIso: NOW });
  applyImport(db, { csvText: `${HEADER}\nINV-1032,Acme Corp,ap@acme.example,2026-09-08,2026-10-08,2500.00,2500.00\n`, fileName: 'b.csv', person: maya, nowIso: NOW });
  const inv = db.prepare("SELECT * FROM invoice WHERE number = 'INV-1032'").get();
  assert.equal(inv.not_in_latest_import, 0);
});

test('a due date moved on import is an update with a note', () => {
  const { db } = seededDb();
  const csv = `${HEADER}\nINV-1041,Acme Corp,ap@acme.example,2026-09-18,2026-10-25,4800.00,4800.00\n`;
  const plan = planImport(db, csv);
  assert.equal(plan.rows[0].result, 'updated');
  assert.deepEqual(plan.rows[0].changes, ['Due date Oct 18, 2026 to Oct 25, 2026']);
  applyImport(db, { csvText: csv, fileName: 'x.csv', person: maya, nowIso: NOW });
  assert.equal(db.prepare("SELECT due_date FROM invoice WHERE number = 'INV-1041'").get().due_date, '2026-10-25');
});

test('rows with missing or invalid fields are errors with reasons', () => {
  const { db } = seededDb();
  const csv = [HEADER,
    'INV-2001,New Co,someone@new.example,2026-10-01,2026-10-31,$100.00,100.00',
    'INV-2002,New Co,not-an-email,2026-10-01,2026-10-31,100.00,100.00',
    'INV-2003,New Co,a@new.example,2026-13-01,2026-10-31,100.00,100.00',
    'INV-2004,New Co,a@new.example,2026-10-01,2026-10-31,100.00,150.00',
    'INV-2005,New Co,a@new.example,2026-10-01,2026-09-30,100.00,100.00',
    'INV-2006,New Co,a@new.example,2026-10-01,2026-10-31,-5,0',
    ',New Co,a@new.example,2026-10-01,2026-10-31,100.00,100.00',
    'INV-2007,New Co,a@new.example,2026-10-01,2026-10-31,1,234.00,100.00',
    'INV-1025,Someone Else,a@new.example,2026-08-01,2026-08-31,900.00,900.00',
    'INV-2008,New Co,a@new.example,2026-10-01,2026-10-31,100.00,100.00',
    'INV-2008,New Co,a@new.example,2026-10-01,2026-10-31,100.00,100.00',
  ].join('\n');
  const plan = planImport(db, csv);
  const reason = (i) => plan.rows[i].reasons.join('; ');
  assert.match(reason(0), /Invalid amount "\$100\.00"/);
  assert.match(reason(1), /Invalid contact_email/);
  assert.match(reason(2), /Invalid issue_date/);
  assert.match(reason(3), /Balance is more than the amount/);
  assert.match(reason(4), /Due date is before the issue date/);
  assert.match(reason(5), /Invalid amount "-5"/);
  assert.match(reason(6), /Missing invoice_number/);
  assert.equal(plan.rows[7].result, 'error'); // unquoted comma shifts columns: balance "234.00" > amount "1"
  assert.match(reason(8), /belongs to Olsen & Co in the app/);
  assert.equal(plan.rows[9].result, 'new');
  assert.match(reason(10), /Duplicate invoice_number \(also on line 11\)/);
  assert.equal(plan.counts.errors, 10);
  assert.equal(plan.counts.new, 1);
  // INV-1025 is in the file (even as an error row), so it is not "missing".
  assert.ok(!plan.missing.some((m) => m.number === 'INV-1025'));
});

test('a file without the required columns is refused as a whole', () => {
  const { db } = seededDb();
  assert.throws(() => planImport(db, 'invoice_number,customer\nINV-1,X\n'), (e) => e instanceof ImportError && /missing the columns contact_email/.test(e.message));
  assert.throws(() => planImport(db, ''), ImportError);
  assert.throws(() => planImport(db, `${HEADER}\n"unterminated,x\n`), ImportError);
});

test('columns may be in any order and customer names match case-insensitively', () => {
  const { db } = seededDb();
  const csv = 'balance,amount,due_date,issue_date,contact_email,customer,invoice_number\n2200.00,2200.00,2026-11-13,2026-10-14,ap@acme.example,ACME CORP,INV-1044\n';
  const plan = planImport(db, csv);
  assert.equal(plan.rows[0].result, 'new');
  assert.equal(plan.rows[0].new_customer, undefined);
  applyImport(db, { csvText: csv, fileName: 'x.csv', person: maya, nowIso: NOW });
  assert.equal(db.prepare("SELECT customer_id FROM invoice WHERE number = 'INV-1044'").get().customer_id, 'cus_acme');
});

test('a balance of zero closes the invoice as paid; a written-off invoice is left alone', () => {
  const { db } = seededDb();
  db.exec("UPDATE invoice SET status = 'written_off', balance_cents = 0 WHERE number = 'INV-1025'");
  const csv = `${HEADER}\nINV-1043,Pine Labs,accounts@pinelabs.example,2026-10-15,2026-11-14,6500.00,0\nINV-1025,Olsen & Co,accounts@olsen.example,2026-08-01,2026-08-31,900.00,900.00\n`;
  const plan = planImport(db, csv);
  assert.equal(plan.rows[1].result, 'unchanged');
  applyImport(db, { csvText: csv, fileName: 'x.csv', person: maya, nowIso: NOW });
  const i43 = db.prepare("SELECT * FROM invoice WHERE number = 'INV-1043'").get();
  assert.equal(i43.status, 'paid');
  assert.equal(i43.balance_cents, 0);
  const i25 = db.prepare("SELECT * FROM invoice WHERE number = 'INV-1025'").get();
  assert.equal(i25.status, 'written_off');
  assert.equal(i25.balance_cents, 0);
});

test('import summary wording', () => {
  assert.equal(importSummary({ new: 2, updated: 1, errors: 1, missing: 1 }), 'Import: 2 new, 1 updated, 1 error, 1 not in file');
  assert.equal(importSummary({ new: 0, updated: 0, errors: 3, missing: 0 }), 'Import: 0 new, 0 updated, 3 errors, 0 not in file');
});
