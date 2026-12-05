// Phase 4 logic: aging by customer, CSV writing, date ranges, reminders sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { aging } from '../src/queries.js';
import { parseCsv } from '../src/csv.js';
import { executeRun } from '../src/run.js';
import { recordPayment, recordDispute } from '../src/actions.js';
import {
  agingByCustomer, agingCsv, AGING_CSV_HEADER, centsToPlain, safeCell, toCsv, startOfWeek, parseRange,
  remindersSent, remindersCsv, REMINDERS_CSV_HEADER,
} from '../src/reports.js';

const TODAY = '2026-10-15';
const NOW = '2026-10-15T14:00:00.000Z';
const maya = { id: 'per_maya', name: 'Maya Ortiz', role: 'admin' };
const rowsOf = (csv) => parseCsv(csv).map((r) => r.fields);

test('aging by customer on the seed: Bluebird $12,000 in 1 to 30, Olsen $900 in 31 to 60', () => {
  const { db } = seededDb();
  const r = agingByCustomer(db, TODAY);
  const by = Object.fromEntries(r.customers.map((c) => [c.customer_name, c]));
  assert.deepEqual(Object.keys(by), ['Acme Corp', 'Bluebird Ltd', 'Harbor Clinic', 'Kestrel Schools', 'Olsen & Co', 'Pine Labs']);
  assert.deepEqual(by['Bluebird Ltd'].buckets, { not_due: 0, d1_30: 1200000, d31_60: 0, d61_90: 0, over_90: 0 });
  assert.deepEqual(by['Olsen & Co'].buckets, { not_due: 0, d1_30: 0, d31_60: 90000, d61_90: 0, over_90: 0 });
  assert.deepEqual(by['Acme Corp'].buckets, { not_due: 480000, d1_30: 250000, d31_60: 0, d61_90: 0, over_90: 0 });
  assert.equal(by['Acme Corp'].total_cents, 730000);
  assert.equal(by['Acme Corp'].count, 2);
  assert.equal(by['Harbor Clinic'].paused, true);
  assert.deepEqual(r.totals.buckets, { not_due: 1130000, d1_30: 1960000, d31_60: 90000, d61_90: 0, over_90: 0 });
  assert.equal(r.totals.total_cents, 3180000);
  assert.equal(r.totals.count, 7);
});

test('aging by customer: totals always equal the bucket summary; paid invoices drop out, disputed stay', () => {
  const { db } = seededDb();
  recordPayment(db, { invoiceId: 'inv_1025', amount: '900', person: maya, today: TODAY, nowIso: NOW });
  recordDispute(db, { invoiceId: 'inv_1041', reason: 'Wrong rate', person: maya, nowIso: NOW });
  for (const day of [TODAY, '2026-11-20', '2027-01-20']) {
    const r = agingByCustomer(db, day);
    const summary = aging(db, day);
    assert.deepEqual(r.totals.buckets, Object.fromEntries(summary.buckets.map((b) => [b.key, b.cents])));
    assert.equal(r.totals.total_cents, summary.total_cents);
    const sumRows = r.customers.reduce((s, c) => s + c.total_cents, 0);
    assert.equal(sumRows, r.totals.total_cents);
  }
  const names = agingByCustomer(db, TODAY).customers.map((c) => c.customer_name);
  assert.ok(!names.includes('Olsen & Co'), 'a customer with nothing owed is not listed');
  assert.ok(names.includes('Acme Corp'));
  // Months later Bluebird moves through the buckets.
  const later = agingByCustomer(db, '2027-01-20').customers.find((c) => c.customer_name === 'Bluebird Ltd');
  assert.equal(later.buckets.over_90, 1200000);
});

test('aging CSV has the same rows and totals as the per-customer view', () => {
  const { db } = seededDb();
  const r = agingByCustomer(db, TODAY);
  const csv = agingCsv(r);
  assert.ok(csv.endsWith('\r\n'));
  const rows = rowsOf(csv);
  assert.deepEqual(rows[0], AGING_CSV_HEADER);
  assert.equal(rows.length, 1 + r.customers.length + 1);
  assert.deepEqual(rows.find((x) => x[0] === 'Bluebird Ltd'), ['Bluebird Ltd', '0.00', '12000.00', '0.00', '0.00', '0.00', '12000.00']);
  assert.deepEqual(rows.find((x) => x[0] === 'Olsen & Co'), ['Olsen & Co', '0.00', '0.00', '900.00', '0.00', '0.00', '900.00']);
  assert.deepEqual(rows.at(-1), ['Total', '11300.00', '19600.00', '900.00', '0.00', '0.00', '31800.00']);
  r.customers.forEach((c, i) => assert.equal(rows[i + 1][0], c.customer_name));
});

test('CSV writing: plain amounts, quoting, and no spreadsheet formulas', () => {
  assert.equal(centsToPlain(0), '0.00');
  assert.equal(centsToPlain(5), '0.05');
  assert.equal(centsToPlain(1200050), '12000.50');
  assert.equal(safeCell('=HYPERLINK("x")'), '\'=HYPERLINK("x")');
  assert.equal(safeCell('+1'), "'+1");
  assert.equal(safeCell('-1'), "'-1");
  assert.equal(safeCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(safeCell('Olsen & Co'), 'Olsen & Co');
  assert.equal(safeCell(null), '');
  const csv = toCsv(['a', 'b'], [['Smith, Jones "and" Co', 'line1\nline2'], ['=1+1', 'ok']]);
  assert.deepEqual(rowsOf(csv), [['a', 'b'], ['Smith, Jones "and" Co', 'line1\nline2'], ["'=1+1", 'ok']]);
});

test('weeks run Monday to Sunday', () => {
  assert.equal(startOfWeek('2026-10-15'), '2026-10-12'); // Thursday
  assert.equal(startOfWeek('2026-10-12'), '2026-10-12'); // Monday
  assert.equal(startOfWeek('2026-10-18'), '2026-10-12'); // Sunday
  assert.equal(startOfWeek('2026-10-19'), '2026-10-19');
  assert.equal(startOfWeek('2026-11-01'), '2026-10-26'); // across a month
});

test('date ranges: default this week, presets, from/to, and errors', () => {
  const p = (q) => parseRange(new URLSearchParams(q), TODAY);
  assert.deepEqual(p(''), { from: '2026-10-12', to: '2026-10-18', preset: 'this_week' });
  assert.deepEqual(p('range=last_week'), { from: '2026-10-05', to: '2026-10-11', preset: 'last_week' });
  assert.deepEqual(p('range=this_month'), { from: '2026-10-01', to: '2026-10-31', preset: 'this_month' });
  assert.deepEqual(p('range=last_30_days'), { from: '2026-09-16', to: '2026-10-15', preset: 'last_30_days' });
  assert.deepEqual(p('from=2026-09-01&to=2026-09-30'), { from: '2026-09-01', to: '2026-09-30', preset: null });
  assert.deepEqual(p('from=2026-10-12&to=2026-10-18'), { from: '2026-10-12', to: '2026-10-18', preset: 'this_week' });
  assert.deepEqual(p('from=2026-10-15'), { from: '2026-10-15', to: '2026-10-15', preset: null });
  assert.equal(p('range=forever').field, 'range');
  assert.equal(p('from=2026-02-30&to=2026-03-01').field, 'from');
  assert.equal(p('from=2026-10-01&to=10/15/2026').field, 'to');
  assert.match(p('from=2026-10-20&to=2026-10-01').error, /on or before/);
  assert.match(p('from=2000-01-01&to=2026-10-01').error, /three years/);
});

test('reminders sent: the seed history is one email per seeded reminder', () => {
  const { db } = seededDb();
  const r = remindersSent(db, { from: '2026-08-01', to: '2026-10-14' });
  // Olsen 5, Bluebird 4, Acme INV-1032 2.
  assert.equal(r.totals.emails, 11);
  assert.equal(r.totals.invoices, 11);
  assert.deepEqual(r.totals.by_status, { sent: 11 });
  const dates = r.emails.map((e) => e.date);
  assert.deepEqual(dates, [...dates].sort(), 'oldest first');
  const olsenFinal = r.emails.find((e) => e.customer_name === 'Olsen & Co' && e.step_name === 'Final notice');
  assert.equal(olsenFinal.date, '2026-09-30');
  assert.equal(olsenFinal.cc, 'theo@northwind.example');
  // This week, before the run: nothing.
  assert.equal(remindersSent(db, { from: '2026-10-12', to: '2026-10-18' }).totals.emails, 0);
});

test('reminders sent: after today\'s run this week lists the Acme and Bluebird emails, held', () => {
  const { db } = seededDb();
  executeRun(db, { runDate: TODAY, actor: 'test', nowIso: NOW });
  const r = remindersSent(db, { from: '2026-10-12', to: '2026-10-18' });
  assert.equal(r.totals.emails, 2);
  assert.equal(r.totals.invoices, 3);
  const [acme, bluebird] = r.emails;
  assert.equal(acme.customer_name, 'Acme Corp');
  assert.equal(acme.date, TODAY);
  assert.deepEqual(acme.invoices.map((i) => [i.number, i.step_name]), [['INV-1032', '7 days overdue'], ['INV-1041', 'Heads-up']]);
  assert.equal(acme.step_name, '7 days overdue', 'the email\'s step is its template\'s step');
  assert.equal(acme.to, 'ap@acme.example');
  assert.equal(acme.status, 'held');
  assert.equal(bluebird.customer_name, 'Bluebird Ltd');
  assert.equal(bluebird.step_name, 'Final notice');
  assert.equal(bluebird.cc, 'nina@northwind.example');
  assert.equal(bluebird.status, 'held');
  // The range is inclusive at both ends, and excludes other days.
  assert.equal(remindersSent(db, { from: TODAY, to: TODAY }).totals.emails, 2);
  assert.equal(remindersSent(db, { from: '2026-10-16', to: '2026-10-18' }).totals.emails, 0);
  assert.equal(remindersSent(db, { from: '2026-10-01', to: '2026-10-14' }).totals.emails, 2); // the seeded INV-1032 ones

  const rows = rowsOf(remindersCsv(r));
  assert.deepEqual(rows[0], REMINDERS_CSV_HEADER);
  assert.deepEqual(rows[0].slice(0, 6), ['date', 'customer', 'invoices', 'step', 'to', 'status']);
  assert.deepEqual(rows.slice(1), [
    ['2026-10-15', 'Acme Corp', 'INV-1032; INV-1041', '7 days overdue', 'ap@acme.example', 'held', ''],
    ['2026-10-15', 'Bluebird Ltd', 'INV-1029', 'Final notice', 'payables@bluebird.example', 'held', 'nina@northwind.example'],
  ]);
});

test('reminders sent: the status follows the outbox (a held email stays held; a dispatched one shows logged)', () => {
  const { db } = seededDb();
  db.prepare("UPDATE settings SET sending_enabled = 1 WHERE id = 'settings'").run();
  executeRun(db, { runDate: TODAY, actor: 'test', nowIso: NOW });
  let r = remindersSent(db, { from: TODAY, to: TODAY });
  assert.deepEqual(r.totals.by_status, { queued: 2 });
  db.prepare("UPDATE notification SET status = 'logged' WHERE status = 'queued'").run();
  r = remindersSent(db, { from: TODAY, to: TODAY });
  assert.deepEqual(r.emails.map((e) => e.status), ['logged', 'logged']);
});
