import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { planRun, runJob, finalStep, loadSteps } from '../src/run.js';
import { createDispatcher } from '../src/outbox.js';
import {
  recordPayment, recordPromise, recordDispute, resolveDispute, addInvoiceNote, writeOff, pauseCustomer, resumeCustomer,
  markBrokenPromises, needsCall, parseFormAmount, ActionError,
} from '../src/actions.js';

const TZ = 'America/New_York';
const NOW = '2026-10-15T14:00:00.000Z';
const TODAY = '2026-10-15';
const MAYA = { id: 'per_maya', role: 'admin' };
const THEO = { id: 'per_theo', role: 'member' };
const inv = (db, id) => db.prepare('SELECT * FROM invoice WHERE id = ?').get(id);
const cus = (db, id) => db.prepare('SELECT * FROM customer WHERE id = ?').get(id);
const notes = (db, invoiceId) => db.prepare('SELECT * FROM note WHERE invoice_id = ? ORDER BY at, rowid').all(invoiceId);
const events = (db, type) => db.prepare('SELECT * FROM event WHERE type = ?').all(type);
const email = (plan, customer) => plan.emails.find((e) => e.customer_name === customer);
const skipReason = (plan, number) => plan.skipped.find((s) => s.number === number)?.reason;
const finalId = (db) => finalStep(loadSteps(db)).id;
const fails = (fn, status, re) => assert.throws(fn, (e) => e instanceof ActionError && e.status === status && (!re || re.test(e.message)));

// ---------- Payments (R1) ----------

test('parseFormAmount accepts plain numbers, $ and thousands commas; refuses anything else', () => {
  assert.equal(parseFormAmount('2500'), 250000);
  assert.equal(parseFormAmount('2500.5'), 250050);
  assert.equal(parseFormAmount('$2,500.00'), 250000);
  assert.equal(parseFormAmount(' 1,000 '), 100000);
  assert.equal(parseFormAmount('12,000,000.01'), 1200000001);
  for (const bad of ['', 'abc', '-5', '2,50', '25,00.00', '1.234', '1e3', '$', '2500.']) assert.equal(parseFormAmount(bad), null, bad);
});

test('a payment equal to the balance marks the invoice paid; Acme\'s email then lists INV-1041 only', () => {
  const { db } = seededDb();
  const r = recordPayment(db, { invoiceId: 'inv_1032', amount: '2500.00', date: '', note: 'Wire', person: THEO, today: TODAY, nowIso: NOW });
  assert.equal(r.paid, true);
  const i = inv(db, 'inv_1032');
  assert.equal(i.balance_cents, 0);
  assert.equal(i.status, 'paid');
  const pay = db.prepare('SELECT * FROM payment WHERE invoice_id = ?').all('inv_1032');
  assert.equal(pay.length, 1);
  assert.deepEqual([pay[0].date, pay[0].amount_cents, pay[0].note, pay[0].recorded_by], [TODAY, 250000, 'Wire', 'per_theo']);
  const n = notes(db, 'inv_1032').at(-1);
  assert.equal(n.kind, 'payment');
  assert.match(n.text, /Payment of \$2,500\.00 received Oct 15, 2026\. Balance now \$0\.00; invoice paid\. Wire/);
  assert.equal(events(db, 'payment.recorded').length, 1);
  assert.equal(events(db, 'invoice.paid').length, 1);
  const acme = email(planRun(db, TODAY), 'Acme Corp');
  assert.deepEqual(acme.invoices.map((x) => x.number), ['INV-1041']);
  assert.equal(acme.total_cents, 480000);
  assert.equal(acme.step_name, 'Heads-up');
  // A paid invoice takes no more payments.
  fails(() => recordPayment(db, { invoiceId: 'inv_1032', amount: '1', person: THEO, today: TODAY, nowIso: NOW }), 409, /is paid/);
});

test('a partial payment leaves the balance (shown in the Final notice); a payment over the balance is refused and changes nothing', () => {
  const { db } = seededDb();
  recordPayment(db, { invoiceId: 'inv_1029', amount: '1000', person: MAYA, today: TODAY, nowIso: NOW });
  assert.equal(inv(db, 'inv_1029').balance_cents, 1100000);
  assert.equal(inv(db, 'inv_1029').status, 'open');
  const bb = email(planRun(db, TODAY), 'Bluebird Ltd');
  assert.equal(bb.is_final, true);
  assert.equal(bb.total_cents, 1100000);
  assert.match(bb.body, /\$11,000\.00/);
  fails(() => recordPayment(db, { invoiceId: 'inv_1029', amount: '20000', person: MAYA, today: TODAY, nowIso: NOW }), 400, /more than the balance of \$11,000\.00/);
  assert.equal(inv(db, 'inv_1029').balance_cents, 1100000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment WHERE invoice_id = ?').get('inv_1029').n, 1);
});

test('payment validation: amount, date not in the future, unknown invoice', () => {
  const { db } = seededDb();
  const p = (o) => () => recordPayment(db, { invoiceId: 'inv_1043', amount: '100', person: THEO, today: TODAY, nowIso: NOW, ...o });
  fails(p({ amount: '0' }), 400, /more than \$0\.00/);
  fails(p({ amount: 'ten' }), 400, /number of dollars/);
  fails(p({ amount: '-5' }), 400);
  fails(p({ date: '2026-10-16' }), 400, /future/);
  fails(p({ date: '2026-13-01' }), 400, /YYYY-MM-DD/);
  fails(p({ invoiceId: 'nope' }), 404);
  recordPayment(db, { invoiceId: 'inv_1043', amount: '100', date: '2026-10-01', person: THEO, today: TODAY, nowIso: NOW });
  assert.equal(db.prepare('SELECT date FROM payment WHERE invoice_id = ?').get('inv_1043').date, '2026-10-01');
});

test('a payment on a disputed invoice is allowed; paying it in full marks it paid', () => {
  const { db } = seededDb();
  recordDispute(db, { invoiceId: 'inv_1041', reason: 'Wrong rate', person: THEO, nowIso: NOW });
  recordPayment(db, { invoiceId: 'inv_1041', amount: '800', person: THEO, today: TODAY, nowIso: NOW });
  assert.equal(inv(db, 'inv_1041').status, 'disputed');
  recordPayment(db, { invoiceId: 'inv_1041', amount: '4000', person: THEO, today: TODAY, nowIso: NOW });
  assert.equal(inv(db, 'inv_1041').status, 'paid');
  assert.equal(inv(db, 'inv_1041').balance_cents, 0);
});

// ---------- Promises (R4) ----------

test('R4: a promise needs a date from today to 30 days ahead; it holds reminders', () => {
  const { db } = seededDb();
  const p = (d) => () => recordPromise(db, { invoiceId: 'inv_1032', promiseDate: d, person: THEO, today: TODAY, nowIso: NOW });
  fails(p('2026-10-14'), 400, /past/);
  fails(p('2026-11-15'), 400, /within 30 days \(by Nov 14, 2026\)/);
  fails(p('soon'), 400, /YYYY-MM-DD/);
  p('2026-11-14')();
  assert.equal(inv(db, 'inv_1032').promise_date, '2026-11-14');
  p(TODAY)();
  assert.equal(inv(db, 'inv_1032').promise_date, TODAY);
  const last = notes(db, 'inv_1032').at(-1);
  assert.equal(last.kind, 'promise');
  assert.match(last.text, /Promised to pay by Oct 15, 2026 \(replaces the promise for Nov 14, 2026\)\./);
  const plan = planRun(db, TODAY);
  assert.equal(skipReason(plan, 'INV-1032'), 'Promised to pay by Oct 15');
  // INV-1041 still goes to Acme on its own.
  assert.deepEqual(email(plan, 'Acme Corp').invoices.map((x) => x.number), ['INV-1041']);
  assert.equal(events(db, 'invoice.promise_recorded').length, 2);
  // Not on a disputed invoice.
  recordDispute(db, { invoiceId: 'inv_1043', reason: 'x', person: THEO, nowIso: NOW });
  fails(() => recordPromise(db, { invoiceId: 'inv_1043', promiseDate: '2026-10-20', person: THEO, today: TODAY, nowIso: NOW }), 409, /disputed/);
});

test('R4: the day after the promise date, an open invoice\'s promise is marked broken once, with a note and an email to the account owner', () => {
  const { db } = seededDb();
  assert.deepEqual(markBrokenPromises(db, { today: '2026-10-20', nowIso: NOW }), []); // promise date itself: still held
  assert.equal(inv(db, 'inv_1035').promise_date, '2026-10-20');
  const broken = markBrokenPromises(db, { today: '2026-10-21', nowIso: NOW });
  assert.equal(broken.length, 1);
  assert.equal(broken[0].number, 'INV-1035');
  assert.equal(broken[0].to, 'theo@northwind.example');
  assert.equal(broken[0].subject, 'Kestrel Schools didn\'t pay INV-1035 by Oct 20');
  assert.equal(inv(db, 'inv_1035').promise_date, null);
  const n = notes(db, 'inv_1035').at(-1);
  assert.equal(n.kind, 'promise');
  assert.equal(n.by_id, null);
  assert.match(n.text, /^Promise broken: Kestrel Schools promised to pay by Oct 20, 2026 and INV-1035 is still unpaid \(balance \$3,200\.00\)\. Reminders resume/);
  const mail = db.prepare("SELECT * FROM notification WHERE kind = 'promise_broken'").all();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].status, 'queued');
  assert.equal(mail[0].to_email, 'theo@northwind.example');
  assert.match(mail[0].body, /Hello Theo,/);
  assert.match(mail[0].body, /Promise logged by Theo Park on Oct 13, 2026\./);
  assert.equal(events(db, 'invoice.promise_broken').length, 1);
  // Safe to run again.
  assert.deepEqual(markBrokenPromises(db, { today: '2026-10-21', nowIso: NOW }), []);
  assert.deepEqual(markBrokenPromises(db, { today: '2026-10-22', nowIso: NOW }), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'promise_broken'").get().n, 1);
  // Reminders resume with the current step.
  const plan = planRun(db, '2026-10-21');
  const k = email(plan, 'Kestrel Schools');
  assert.equal(k.step_name, '14 days overdue');
  assert.deepEqual(k.invoices.map((x) => x.number), ['INV-1035']);
});

test('R4: a promise on an invoice that was paid, or is disputed, is not marked broken', () => {
  const { db } = seededDb();
  recordPayment(db, { invoiceId: 'inv_1035', amount: '3200', person: THEO, today: TODAY, nowIso: NOW });
  assert.deepEqual(markBrokenPromises(db, { today: '2026-10-21', nowIso: NOW }), []);
  const { db: db2 } = seededDb();
  recordDispute(db2, { invoiceId: 'inv_1035', reason: 'Hours', person: THEO, nowIso: NOW });
  assert.deepEqual(markBrokenPromises(db2, { today: '2026-10-21', nowIso: NOW }), []);
  // Once the dispute is resolved and the date has passed, it is marked broken.
  resolveDispute(db2, { invoiceId: 'inv_1035', note: 'Agreed', person: THEO, nowIso: NOW });
  assert.equal(markBrokenPromises(db2, { today: '2026-10-22', nowIso: NOW }).length, 1);
});

test('R4: with no active account owner the promise-broken email goes to the admins', () => {
  const { db } = seededDb();
  db.prepare("UPDATE customer SET account_owner_id = NULL WHERE id = 'cus_kestrel'").run();
  const [b] = markBrokenPromises(db, { today: '2026-10-21', nowIso: NOW });
  assert.equal(b.to, 'maya@northwind.example');
  assert.equal(b.recipient, 'admins');
});

test('R4 in the job: on Wed Oct 21 the job marks the promise broken, emails Theo and sends Kestrel the 14 days overdue reminder', async () => {
  const { db, clock } = seededDb();
  const dispatcher = createDispatcher(db, { clock, log: { error() {} } });
  clock.setLocal('2026-10-21', '09:15', TZ);
  const r = await runJob({ db, clock, dispatcher });
  assert.equal(r.daily_run, 'ran');
  assert.deepEqual(r.promises_broken.map((p) => p.number), ['INV-1035']);
  const owner = db.prepare("SELECT * FROM notification WHERE kind = 'promise_broken'").get();
  assert.equal(owner.to_email, 'theo@northwind.example');
  assert.equal(owner.status, 'logged'); // queued, then the job's outbox step (no email provider)
  const k = db.prepare("SELECT * FROM notification WHERE kind = 'reminder' AND to_email = 'finance@kestrel.example'").all();
  assert.equal(k.length, 1);
  assert.equal(k[0].status, 'held');
  const rs = db.prepare('SELECT r.*, s.name FROM reminder_sent r JOIN step s ON s.id = r.step_id WHERE r.invoice_id = ?').all('inv_1035');
  assert.deepEqual(rs.map((x) => [x.name, x.sent_on]), [['14 days overdue', '2026-10-21']]);
  // Running the job again adds nothing.
  const again = await runJob({ db, clock, dispatcher });
  assert.deepEqual(again.promises_broken, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'promise_broken'").get().n, 1);
});

test('R4 at a weekend: the job marks a promise broken even when there is no daily run', async () => {
  const { db, clock } = seededDb();
  const dispatcher = createDispatcher(db, { clock, log: { error() {} } });
  recordPromise(db, { invoiceId: 'inv_1032', promiseDate: '2026-10-16', person: THEO, today: TODAY, nowIso: NOW });
  clock.setLocal('2026-10-17', '08:00', TZ);
  const r = await runJob({ db, clock, dispatcher });
  assert.equal(r.daily_run, 'not_a_business_day');
  assert.deepEqual(r.promises_broken.map((p) => p.to), ['nina@northwind.example']);
});

// ---------- Disputes (R5) ----------

test('R5: a dispute needs a reason and stops reminders; resolving needs a note and reopens the invoice', () => {
  const { db } = seededDb();
  fails(() => recordDispute(db, { invoiceId: 'inv_1041', reason: '  ', person: THEO, nowIso: NOW }), 400, /reason/);
  recordDispute(db, { invoiceId: 'inv_1041', reason: 'Hours not agreed', person: THEO, nowIso: NOW });
  let i = inv(db, 'inv_1041');
  assert.equal(i.status, 'disputed');
  assert.equal(i.dispute_reason, 'Hours not agreed');
  let plan = planRun(db, TODAY);
  assert.deepEqual(email(plan, 'Acme Corp').invoices.map((x) => x.number), ['INV-1032']);
  assert.equal(skipReason(plan, 'INV-1041'), 'Disputed ("Hours not agreed")');
  fails(() => recordDispute(db, { invoiceId: 'inv_1041', reason: 'again', person: THEO, nowIso: NOW }), 409);
  fails(() => resolveDispute(db, { invoiceId: 'inv_1041', note: '', person: THEO, nowIso: NOW }), 400, /note/);
  fails(() => resolveDispute(db, { invoiceId: 'inv_1032', note: 'x', person: THEO, nowIso: NOW }), 409, /not disputed/);
  resolveDispute(db, { invoiceId: 'inv_1041', note: 'Customer agreed the hours', person: MAYA, nowIso: NOW });
  i = inv(db, 'inv_1041');
  assert.equal(i.status, 'open');
  assert.equal(i.dispute_reason, null);
  plan = planRun(db, TODAY);
  assert.deepEqual(email(plan, 'Acme Corp').invoices.map((x) => x.number).sort(), ['INV-1032', 'INV-1041']);
  const ns = notes(db, 'inv_1041');
  assert.deepEqual(ns.map((n) => n.kind), ['dispute', 'dispute']);
  assert.match(ns[1].text, /Dispute resolved: Customer agreed the hours \(was: Hours not agreed\)\. Invoice reopened\./);
  assert.equal(events(db, 'invoice.disputed').length, 1);
  assert.equal(events(db, 'invoice.dispute_resolved').length, 1);
});

// ---------- Notes ----------

test('notes and call logs: append-only, kind note or call, not empty', () => {
  const { db } = seededDb();
  addInvoiceNote(db, { invoiceId: 'inv_1025', kind: 'call', text: 'Left a voicemail', person: THEO, nowIso: NOW });
  addInvoiceNote(db, { invoiceId: 'inv_1025', text: 'Plain note', person: THEO, nowIso: NOW });
  assert.deepEqual(notes(db, 'inv_1025').map((n) => n.kind), ['call', 'note']);
  fails(() => addInvoiceNote(db, { invoiceId: 'inv_1025', text: ' ', person: THEO, nowIso: NOW }), 400);
  fails(() => addInvoiceNote(db, { invoiceId: 'inv_1025', kind: 'payment', text: 'x', person: THEO, nowIso: NOW }), 400);
  assert.throws(() => db.prepare('DELETE FROM note').run(), /append-only/);
  const call = needsCall(db, { today: TODAY, finalStepId: finalId(db) })[0];
  assert.equal(call.last_call_text, 'Left a voicemail');
});

// ---------- Write-offs (R6) ----------

test('R6: write-offs are admin only, need a reason, and set the balance to zero with status written_off', () => {
  const { db } = seededDb();
  fails(() => writeOff(db, { invoiceId: 'inv_1025', reason: 'Gone', person: THEO, nowIso: NOW }), 403, /Only an admin/);
  fails(() => writeOff(db, { invoiceId: 'inv_1025', reason: '', person: MAYA, nowIso: NOW }), 400, /reason/);
  assert.equal(inv(db, 'inv_1025').balance_cents, 90000);
  const r = writeOff(db, { invoiceId: 'inv_1025', reason: 'Customer closed', person: MAYA, nowIso: NOW });
  assert.equal(r.written_off_cents, 90000);
  const i = inv(db, 'inv_1025');
  assert.equal(i.balance_cents, 0);
  assert.equal(i.status, 'written_off');
  assert.equal(i.amount_cents, 90000);
  assert.match(notes(db, 'inv_1025').at(-1).text, /^Written off \$900\.00: Customer closed$/);
  assert.equal(events(db, 'invoice.written_off').length, 1);
  assert.deepEqual(needsCall(db, { today: TODAY, finalStepId: finalId(db) }), []);
  assert.equal(planRun(db, TODAY).skipped.find((s) => s.number === 'INV-1025'), undefined);
  fails(() => writeOff(db, { invoiceId: 'inv_1025', reason: 'again', person: MAYA, nowIso: NOW }), 409, /written off/);
  fails(() => recordPayment(db, { invoiceId: 'inv_1025', amount: '1', person: MAYA, today: TODAY, nowIso: NOW }), 409);
});

// ---------- Customer pausing ----------

test('pausing a customer needs a reason and stops their reminders; resuming brings them back', () => {
  const { db } = seededDb();
  fails(() => pauseCustomer(db, { customerId: 'cus_acme', reason: '', person: THEO, nowIso: NOW }), 400, /reason/);
  pauseCustomer(db, { customerId: 'cus_acme', reason: 'Restructuring AP', person: THEO, nowIso: NOW });
  assert.equal(cus(db, 'cus_acme').paused, 1);
  let plan = planRun(db, TODAY);
  assert.equal(email(plan, 'Acme Corp'), undefined);
  assert.equal(skipReason(plan, 'INV-1032'), 'Customer paused ("Restructuring AP")');
  fails(() => pauseCustomer(db, { customerId: 'cus_acme', reason: 'x', person: THEO, nowIso: NOW }), 409);
  resumeCustomer(db, { customerId: 'cus_acme', note: 'Sorted', person: THEO, nowIso: NOW });
  assert.equal(cus(db, 'cus_acme').paused, 0);
  assert.equal(cus(db, 'cus_acme').paused_reason, null);
  plan = planRun(db, TODAY);
  assert.equal(email(plan, 'Acme Corp').total_cents, 730000);
  const cn = db.prepare('SELECT * FROM note WHERE customer_id = ? ORDER BY at, rowid').all('cus_acme');
  assert.deepEqual(cn.map((n) => n.kind), ['pause', 'pause']);
  assert.match(cn[1].text, /Reminders resumed \(was paused: Restructuring AP\)\. Sorted/);
  fails(() => resumeCustomer(db, { customerId: 'cus_acme', person: THEO, nowIso: NOW }), 409);
  fails(() => pauseCustomer(db, { customerId: 'nope', reason: 'x', person: THEO, nowIso: NOW }), 404);
  // Harbor (seeded paused) can be resumed.
  resumeCustomer(db, { customerId: 'cus_harbor', person: THEO, nowIso: NOW });
  assert.equal(email(planRun(db, TODAY), 'Harbor Clinic').invoices[0].number, 'INV-1037');
});

// ---------- Needs a call (section 6 rule 6, screen 5) ----------

test('Needs a call: open invoices whose Final notice went out more than 7 days ago, oldest first', () => {
  const { db } = seededDb();
  let rows = needsCall(db, { today: TODAY, finalStepId: finalId(db) });
  assert.deepEqual(rows.map((r) => r.number), ['INV-1025']);
  assert.equal(rows[0].final_label, 'Final notice sent Sep 30');
  assert.equal(rows[0].days_since_final, 15);
  assert.equal(rows[0].customer_name, 'Olsen & Co');
  // Bluebird's Final notice goes out today; 7 days later it is not on the list yet, 8 days later it is.
  db.prepare("INSERT INTO reminder_sent (id, invoice_id, step_id, notification_id, sent_on) VALUES ('rs_t', 'inv_1029', 'step_final', NULL, ?)").run(TODAY);
  assert.deepEqual(needsCall(db, { today: '2026-10-22', finalStepId: finalId(db) }).map((r) => r.number), ['INV-1025']);
  rows = needsCall(db, { today: '2026-10-23', finalStepId: finalId(db) });
  assert.deepEqual(rows.map((r) => r.number), ['INV-1025', 'INV-1029']);
  // Disputed and paid invoices drop off.
  recordDispute(db, { invoiceId: 'inv_1025', reason: 'x', person: THEO, nowIso: NOW });
  recordPayment(db, { invoiceId: 'inv_1029', amount: '12000', person: THEO, today: TODAY, nowIso: NOW });
  assert.deepEqual(needsCall(db, { today: '2026-10-23', finalStepId: finalId(db) }), []);
  assert.deepEqual(needsCall(db, { today: TODAY, finalStepId: null }), []);
});
