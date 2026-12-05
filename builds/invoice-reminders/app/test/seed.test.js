import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { openInvoices, invoiceTotals, aging, getInvoice, getCustomer } from '../src/queries.js';
import { getSettings } from '../src/db.js';
import { loadSeed } from '../src/seed.js';
import { openDb } from '../src/db.js';

test('reset makes today Thursday Oct 15 2026 in New York', () => {
  const { clock } = seededDb();
  assert.equal(clock.today('America/New_York'), '2026-10-15');
});

test('settings and people match section 14', () => {
  const { db } = seededDb();
  const s = getSettings(db);
  assert.equal(s.company_name, 'Northwind Design');
  assert.equal(s.from_email, 'accounts@northwind.example');
  assert.equal(s.time_zone, 'America/New_York');
  assert.equal(s.send_time, '09:00');
  assert.equal(s.sending_enabled, 0);
  assert.equal(s.account_owner_cc_on_final, 1);
  const people = db.prepare('SELECT name, email, role FROM person ORDER BY name').all().map((p) => ({ ...p }));
  assert.deepEqual(people, [
    { name: 'Maya Ortiz', email: 'maya@northwind.example', role: 'admin' },
    { name: 'Nina Shah', email: 'nina@northwind.example', role: 'member' },
    { name: 'Theo Park', email: 'theo@northwind.example', role: 'member' },
  ]);
  const owners = Object.fromEntries(db.prepare('SELECT c.name, p.name AS owner FROM customer c JOIN person p ON p.id = c.account_owner_id').all().map((r) => [r.name, r.owner]));
  assert.equal(owners['Bluebird Ltd'], 'Nina Shah');
  assert.equal(owners['Acme Corp'], 'Nina Shah');
  for (const c of ['Olsen & Co', 'Kestrel Schools', 'Harbor Clinic', 'Pine Labs']) assert.equal(owners[c], 'Theo Park');
});

test('default steps', () => {
  const { db } = seededDb();
  const steps = db.prepare('SELECT name, offset_days, active FROM step ORDER BY position').all().map((s) => [s.name, s.offset_days, s.active]);
  assert.deepEqual(steps, [['Heads-up', -3, 1], ['Due today', 0, 1], ['7 days overdue', 7, 1], ['14 days overdue', 14, 1], ['Final notice', 30, 1]]);
});

test('acceptance: seven open invoices totalling $31,800, $20,500 overdue', () => {
  const { db } = seededDb();
  const rows = openInvoices(db, '2026-10-15');
  assert.equal(rows.length, 7);
  const t = invoiceTotals(rows);
  assert.equal(t.total_cents, 3180000);
  assert.equal(t.overdue_cents, 2050000);
  const due = Object.fromEntries(rows.map((r) => [r.number, r.due_date]));
  assert.deepEqual(due, {
    'INV-1025': '2026-08-31', 'INV-1029': '2026-09-15', 'INV-1032': '2026-10-08', 'INV-1035': '2026-10-01',
    'INV-1037': '2026-10-05', 'INV-1041': '2026-10-18', 'INV-1043': '2026-11-14',
  });
});

test('acceptance: aging buckets', () => {
  const { db } = seededDb();
  const r = aging(db, '2026-10-15');
  const by = Object.fromEntries(r.buckets.map((b) => [b.key, b.cents]));
  assert.deepEqual(by, { not_due: 1130000, d1_30: 1960000, d31_60: 90000, d61_90: 0, over_90: 0 });
  assert.equal(r.total_cents, 3180000);
});

test('reminders already sent match section 14', () => {
  const { db } = seededDb();
  const sent = (n) => db.prepare(`SELECT s.name, r.sent_on FROM reminder_sent r JOIN step s ON s.id = r.step_id
    JOIN invoice i ON i.id = r.invoice_id WHERE i.number = ? ORDER BY s.position`).all(n).map((r) => [r.name, r.sent_on]);
  assert.deepEqual(sent('INV-1025').at(-1), ['Final notice', '2026-09-30']);
  assert.equal(sent('INV-1025').length, 5);
  assert.deepEqual(sent('INV-1029').map((r) => r[0]), ['Heads-up', 'Due today', '7 days overdue', '14 days overdue']);
  // Bluebird's Heads-up (Sat Sep 12) moved to Monday.
  assert.deepEqual(sent('INV-1029')[0], ['Heads-up', '2026-09-14']);
  assert.deepEqual(sent('INV-1032').map((r) => r[0]), ['Heads-up', 'Due today']);
  for (const n of ['INV-1035', 'INV-1037', 'INV-1041', 'INV-1043']) assert.equal(sent(n).length, 0, n);
  // Each ReminderSent has its outbox row; Olsen's Final notice copied Theo.
  const final = db.prepare(`SELECT n.* FROM reminder_sent r JOIN notification n ON n.id = r.notification_id
    WHERE r.id = 'rs_seed_INV-1025_5'`).get();
  assert.equal(final.to_email, 'accounts@olsen.example');
  assert.equal(final.cc, 'theo@northwind.example');
});

test('ReminderSent is unique on invoice and step', () => {
  const { db } = seededDb();
  assert.throws(() => db.prepare("INSERT INTO reminder_sent (id, invoice_id, step_id, notification_id, sent_on) VALUES ('x', 'inv_1025', 'step_final', NULL, '2026-10-15')").run(), /UNIQUE/);
});

test('promise and pause from the seed', () => {
  const { db } = seededDb();
  const k = getInvoice(db, 'inv_1035', '2026-10-15');
  assert.equal(k.promise_date, '2026-10-20');
  assert.equal(k.promised, true);
  assert.equal(k.notes[0].kind, 'promise');
  assert.equal(k.notes[0].by_name, 'Theo Park');
  const h = getCustomer(db, 'cus_harbor', '2026-10-15');
  assert.equal(h.paused, 1);
  assert.equal(h.paused_reason, 'disputing the September hours');
  assert.equal(h.timeline[0].kind, 'pause');
});

test('notes and events are append-only', () => {
  const { db } = seededDb();
  assert.throws(() => db.exec("UPDATE note SET text = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM note'), /append-only/);
  assert.throws(() => db.exec("UPDATE event SET type = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM event'), /append-only/);
});

test('seed dates are relative to whatever today is', () => {
  const db = openDb(':memory:');
  loadSeed(db, { today: '2027-03-04', nowIso: new Date().toISOString() });
  const t = invoiceTotals(openInvoices(db, '2027-03-04'));
  assert.equal(t.total_cents, 3180000);
  assert.equal(t.overdue_cents, 2050000);
  const inv = db.prepare("SELECT due_date, promise_date FROM invoice WHERE number = 'INV-1035'").get();
  assert.equal(inv.due_date, '2027-02-18');
  assert.equal(inv.promise_date, '2027-03-09');
});
