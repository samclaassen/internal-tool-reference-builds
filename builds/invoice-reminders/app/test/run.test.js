import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { planRun, executeRun, currentStep, runJob, runSchedule, finalStep, loadSteps } from '../src/run.js';
import { createDispatcher } from '../src/outbox.js';
import { validateTemplate, unknownFields, invoiceTable, mergeValues, renderTemplate } from '../src/templates.js';
import { saveStep, saveTemplate, ValidationError, listSteps } from '../src/schedule.js';

const TZ = 'America/New_York';
const NOW = '2026-10-15T14:00:00.000Z';
const notifications = (db) => db.prepare('SELECT * FROM notification WHERE kind IN (\'reminder\', \'final_notice\') AND id NOT LIKE \'ntf_seed%\' ORDER BY to_email').all();
const reason = (plan, number) => plan.skipped.find((s) => s.number === number)?.reason;

// ---------- Templates (R9) ----------

test('R9: an unknown merge field is refused with the exact message', () => {
  const errs = validateTemplate({ name: 'X', subject: 'Hello {customer_name}', body: 'You owe {amount_due}.' });
  assert.equal(errs.body, '{amount_due} isn\'t a merge field.');
  assert.equal(errs.subject, undefined);
  const both = validateTemplate({ name: 'X', subject: '{Total_Due}', body: '{a} {b} {a}' });
  assert.equal(both.subject, '{Total_Due} isn\'t a merge field.');
  assert.equal(both.body, '{a} isn\'t a merge field. {b} isn\'t a merge field.');
  assert.deepEqual(validateTemplate({ name: 'X', subject: '{total_due} due', body: '{customer_name}{invoice_table}{total_due}{oldest_days_overdue}{pay_links}{from_name}' }), {});
  assert.deepEqual(unknownFields('{ } {} {from_name}'), [' ', '']);
  assert.ok(validateTemplate({ name: '', subject: '', body: '' }).name);
});

test('templates render the merge fields; the invoice table has number, due date, days overdue, balance and a total', () => {
  const invoices = [
    { number: 'INV-1032', due_date: '2026-10-08', days_overdue: 7, balance_cents: 250000, pay_link: 'https://pay.example/1032' },
    { number: 'INV-1041', due_date: '2026-10-18', days_overdue: -3, balance_cents: 480000, pay_link: null },
  ];
  const v = mergeValues({ customerName: 'Acme Corp', invoices, fromName: 'Northwind Design' });
  assert.equal(v.total_due, '$7,300.00');
  assert.equal(v.oldest_days_overdue, '7');
  assert.equal(v.pay_links, 'Pay INV-1032: https://pay.example/1032');
  const table = invoiceTable(invoices);
  assert.match(table, /INV-1032\s+Oct 8, 2026\s+7\s+\$2,500\.00/);
  assert.match(table, /INV-1041\s+Oct 18, 2026\s+not yet due\s+\$4,800\.00/);
  assert.match(table, /Total\s+\$7,300\.00/);
  const r = renderTemplate({ subject: '{from_name}: {total_due}\n', body: 'Hi {customer_name}\n\n{pay_links}\n\n\n\nBye' }, { ...v, pay_links: '' });
  assert.equal(r.subject, 'Northwind Design: $7,300.00');
  assert.equal(r.body, 'Hi Acme Corp\n\nBye\n');
});

// ---------- Section 6 ----------

test('the current step is the latest active step on or before today; a weekend step date moves to Monday', () => {
  const { db } = seededDb();
  const steps = loadSteps(db);
  // INV-1041 is due Sunday Oct 18.
  assert.equal(currentStep('2026-10-18', steps, '2026-10-14'), null);
  assert.equal(currentStep('2026-10-18', steps, '2026-10-15').step.name, 'Heads-up');
  assert.equal(currentStep('2026-10-18', steps, '2026-10-18').step.name, 'Heads-up');
  const monday = currentStep('2026-10-18', steps, '2026-10-19');
  assert.equal(monday.step.name, 'Due today');
  assert.equal(monday.date, '2026-10-19');
  assert.equal(currentStep('2026-08-31', steps, '2026-10-15').step.name, 'Final notice');
  assert.equal(finalStep(steps).name, 'Final notice');
});

test('worked examples: today\'s preview (Thursday Oct 15, 2026)', () => {
  const { db } = seededDb();
  const plan = planRun(db, '2026-10-15');
  assert.equal(plan.sending_enabled, false);
  assert.deepEqual(plan.emails.map((e) => e.customer_name), ['Acme Corp', 'Bluebird Ltd']);
  const [acme, bluebird] = plan.emails;
  assert.equal(acme.to, 'ap@acme.example');
  assert.equal(acme.cc, '');
  assert.equal(acme.step_name, '7 days overdue');
  assert.equal(acme.template_id, 'tpl_7_days');
  assert.deepEqual(acme.invoices.map((i) => [i.number, i.step_name]), [['INV-1032', '7 days overdue'], ['INV-1041', 'Heads-up']]);
  assert.equal(acme.total_cents, 730000);
  assert.match(acme.body, /INV-1032/);
  assert.match(acme.body, /INV-1041/);
  assert.match(acme.body, /\$7,300\.00/);
  assert.equal(bluebird.is_final, true);
  assert.equal(bluebird.kind, 'final_notice');
  assert.equal(bluebird.to, 'payables@bluebird.example');
  assert.equal(bluebird.cc, 'nina@northwind.example');
  assert.equal(bluebird.owner_name, 'Nina Shah');
  assert.deepEqual(bluebird.invoices.map((i) => i.number), ['INV-1029']);
  assert.match(bluebird.subject, /^Final notice/);
  assert.equal(reason(plan, 'INV-1035'), 'Promised to pay by Oct 20');
  assert.equal(reason(plan, 'INV-1037'), 'Customer paused ("disputing the September hours")');
  assert.equal(reason(plan, 'INV-1025'), 'Final notice already sent on Sep 30; on the Needs a call list');
  assert.equal(reason(plan, 'INV-1043'), 'No step yet (Heads-up on Nov 11)');
  assert.equal(plan.skipped.length, 4);
});

test('the run writes held emails with sending off, one ReminderSent per invoice and step, and only once a day', () => {
  const { db } = seededDb();
  const r1 = executeRun(db, { runDate: '2026-10-15', actor: 'job', nowIso: NOW });
  assert.equal(r1.ran, true);
  const mails = notifications(db);
  assert.equal(mails.length, 2);
  assert.ok(mails.every((m) => m.status === 'held'));
  assert.deepEqual(mails.map((m) => [m.to_email, m.cc, m.kind]), [['ap@acme.example', '', 'reminder'], ['payables@bluebird.example', 'nina@northwind.example', 'final_notice']]);
  const sent = db.prepare("SELECT i.number, s.name FROM reminder_sent r JOIN invoice i ON i.id = r.invoice_id JOIN step s ON s.id = r.step_id WHERE r.sent_on = '2026-10-15' ORDER BY i.number").all().map((x) => `${x.number}:${x.name}`);
  assert.deepEqual(sent, ['INV-1029:Final notice', 'INV-1032:7 days overdue', 'INV-1041:Heads-up']);
  const r2 = executeRun(db, { runDate: '2026-10-15', actor: 'job', nowIso: NOW });
  assert.equal(r2.ran, false);
  assert.equal(notifications(db).length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_run').get().n, 1);
  // After the run the preview shows everything as already sent.
  const after = planRun(db, '2026-10-15');
  assert.equal(after.emails.length, 0);
  assert.equal(reason(after, 'INV-1032'), '7 days overdue already sent on Oct 15');
  assert.ok(db.prepare("SELECT 1 FROM event WHERE type = 'run.completed'").get());
});

test('the job: nothing at the weekend or before send time; Monday Oct 19 sends Acme "Due today" for INV-1041', async () => {
  const { db, clock } = seededDb();
  const dispatcher = createDispatcher(db, { clock });
  let r = await runJob({ db, clock, dispatcher });
  assert.equal(r.daily_run, 'ran');
  assert.equal((await runJob({ db, clock, dispatcher })).daily_run, 'already_ran');
  assert.equal(notifications(db).length, 2);
  clock.setLocal('2026-10-17', '10:00', TZ); // Saturday
  r = await runJob({ db, clock, dispatcher });
  assert.equal(r.daily_run, 'not_a_business_day');
  assert.equal(notifications(db).length, 2);
  assert.equal(runSchedule(db, clock).next_run_date, '2026-10-19');
  clock.setLocal('2026-10-19', '08:45', TZ); // Monday, before 09:00
  assert.equal((await runJob({ db, clock, dispatcher })).daily_run, 'before_send_time');
  clock.setLocal('2026-10-19', '09:00', TZ);
  r = await runJob({ db, clock, dispatcher });
  assert.equal(r.daily_run, 'ran');
  assert.equal(r.run.emails, 1);
  const mon = db.prepare("SELECT * FROM notification WHERE at >= ? AND kind = 'reminder'").all(clock.nowIso().slice(0, 10));
  assert.equal(mon.length, 1);
  assert.equal(mon[0].to_email, 'ap@acme.example');
  assert.equal(mon[0].status, 'held');
  const rs = db.prepare("SELECT i.number, s.name FROM reminder_sent r JOIN invoice i ON i.id = r.invoice_id JOIN step s ON s.id = r.step_id WHERE r.sent_on = '2026-10-19'").all();
  assert.deepEqual(rs.map((x) => `${x.number}:${x.name}`), ['INV-1041:Due today']);
});

test('if the job never ran on Thursday, Monday catches up with the current steps', () => {
  const { db } = seededDb();
  const plan = planRun(db, '2026-10-19');
  const acme = plan.emails.find((e) => e.customer_name === 'Acme Corp');
  assert.deepEqual(acme.invoices.map((i) => `${i.number}:${i.step_name}`), ['INV-1032:7 days overdue', 'INV-1041:Due today']);
  assert.equal(acme.template_id, 'tpl_7_days');
  assert.ok(plan.emails.find((e) => e.customer_name === 'Bluebird Ltd').is_final);
});

test('R3: paid, written-off and disputed invoices, promises and paused customers are never included', () => {
  const { db } = seededDb();
  db.exec("UPDATE invoice SET status = 'paid', balance_cents = 0 WHERE number = 'INV-1032'");
  db.exec("UPDATE invoice SET status = 'written_off', balance_cents = 0 WHERE number = 'INV-1029'");
  db.exec("UPDATE invoice SET status = 'disputed', dispute_reason = 'wrong hours' WHERE number = 'INV-1041'");
  const plan = planRun(db, '2026-10-15');
  assert.equal(plan.emails.length, 0);
  assert.equal(reason(plan, 'INV-1041'), 'Disputed ("wrong hours")');
  assert.equal(reason(plan, 'INV-1032'), undefined); // paid: not listed at all
  // A promise date of today still holds reminders; yesterday's doesn't.
  db.exec("UPDATE invoice SET promise_date = '2026-10-15' WHERE number = 'INV-1035'");
  assert.equal(reason(planRun(db, '2026-10-15'), 'INV-1035'), 'Promised to pay by Oct 15');
  db.exec("UPDATE invoice SET promise_date = '2026-10-14' WHERE number = 'INV-1035'");
  const p2 = planRun(db, '2026-10-15');
  assert.deepEqual(p2.emails.map((e) => [e.customer_name, e.step_name]), [['Kestrel Schools', '14 days overdue']]);
  // Kestrel's account owner is not copied: 14 days overdue is not the Final notice.
  assert.equal(p2.emails[0].cc, '');
});

test('a payment recorded after the preview but before the run is left out (the run re-checks)', () => {
  const { db } = seededDb();
  assert.equal(planRun(db, '2026-10-15').emails[0].invoices.length, 2);
  db.exec("UPDATE invoice SET status = 'paid', balance_cents = 0 WHERE number = 'INV-1032'");
  executeRun(db, { runDate: '2026-10-15', nowIso: NOW });
  const acme = notifications(db).find((m) => m.to_email === 'ap@acme.example');
  assert.doesNotMatch(acme.body, /INV-1032/);
  assert.match(acme.body, /INV-1041/);
  assert.match(acme.subject, /coming due/); // Heads-up template now leads
});

test('no contact email: skipped with that reason; cc_emails are copied; the cc-on-final setting is honoured', () => {
  const { db } = seededDb();
  db.exec("UPDATE customer SET contact_email = NULL WHERE name = 'Acme Corp'");
  db.exec("UPDATE customer SET cc_emails = 'ar@bluebird.example, payables@bluebird.example' WHERE name = 'Bluebird Ltd'");
  let plan = planRun(db, '2026-10-15');
  assert.equal(reason(plan, 'INV-1032'), 'No contact email');
  assert.equal(reason(plan, 'INV-1041'), 'No contact email');
  assert.equal(plan.emails.length, 1);
  assert.equal(plan.emails[0].cc, 'ar@bluebird.example, nina@northwind.example');
  db.exec("UPDATE settings SET account_owner_cc_on_final = 0");
  plan = planRun(db, '2026-10-15');
  assert.equal(plan.emails[0].cc, 'ar@bluebird.example');
  assert.equal(plan.emails[0].owner_copied, false);
});

test('a step turned off: the invoice gets the latest earlier active step that was not sent', () => {
  const { db } = seededDb();
  db.exec("UPDATE step SET active = 0 WHERE id = 'step_final'");
  let plan = planRun(db, '2026-10-15');
  // Bluebird's current step would be the Final notice; 14 days overdue was already sent.
  assert.equal(reason(plan, 'INV-1029'), '14 days overdue already sent on Sep 29');
  db.exec("UPDATE step SET active = 0 WHERE id = 'step_7_days'");
  plan = planRun(db, '2026-10-15');
  // Acme's INV-1032 would be at 7 days; the latest earlier active step (Due today) was sent.
  assert.equal(reason(plan, 'INV-1032'), 'Due today already sent on Oct 8');
  assert.deepEqual(plan.emails.map((e) => [e.customer_name, e.step_name]), [['Acme Corp', 'Heads-up']]);
  // An invoice where the earlier step was never sent gets it.
  db.exec("DELETE FROM reminder_sent WHERE id = 'rs_seed_INV-1032_2'");
  plan = planRun(db, '2026-10-15');
  assert.deepEqual(plan.emails[0].invoices.map((i) => `${i.number}:${i.step_name}`), ['INV-1032:Due today', 'INV-1041:Heads-up']);
});

test('a due date moved later on import: steps already sent stay sent, earlier ones are not sent again or late', () => {
  const { db } = seededDb();
  // INV-1029 had steps up to 14 days overdue; its due date moves to Oct 10.
  db.exec("UPDATE invoice SET due_date = '2026-10-10' WHERE number = 'INV-1029'");
  let plan = planRun(db, '2026-10-15');
  assert.equal(reason(plan, 'INV-1029'), 'Due today already sent on Sep 15');
  plan = planRun(db, '2026-10-26'); // 16 days after Oct 10: 14 days overdue (already sent)
  assert.match(reason(plan, 'INV-1029'), /14 days overdue already sent/);
  plan = planRun(db, '2026-11-09'); // 30 days after: the Final notice follows the new date
  assert.equal(plan.emails.find((e) => e.customer_name === 'Bluebird Ltd').step_name, 'Final notice');
  // A gentler step is never sent after a firmer one.
  db.exec("UPDATE invoice SET due_date = '2026-10-14' WHERE number = 'INV-1029'");
  db.exec("DELETE FROM reminder_sent WHERE id = 'rs_seed_INV-1029_2'"); // Due today never sent
  assert.equal(reason(planRun(db, '2026-10-15'), 'INV-1029'), 'A later step (14 days overdue) was already sent on Sep 29');
});

test('the most overdue invoice\'s step chooses the template', () => {
  const { db } = seededDb();
  db.exec("INSERT INTO invoice (id, number, customer_id, issue_date, due_date, amount_cents, balance_cents, status) VALUES ('inv_x', 'INV-2000', 'cus_acme', '2026-08-15', '2026-09-14', 10000, 10000, 'open')");
  const acme = planRun(db, '2026-10-15').emails.find((e) => e.customer_name === 'Acme Corp');
  assert.equal(acme.step_name, 'Final notice');
  assert.equal(acme.cc, 'nina@northwind.example');
  assert.deepEqual(acme.invoices.map((i) => i.number), ['INV-2000', 'INV-1032', 'INV-1041']);
  assert.equal(acme.total_cents, 740000);
});

test('R8: sending on queues emails; the dispatcher logs them with no provider, sends with one, and a failure never throws', async () => {
  const { db, clock } = seededDb();
  db.exec('UPDATE settings SET sending_enabled = 1');
  executeRun(db, { runDate: '2026-10-15', nowIso: NOW });
  assert.ok(notifications(db).every((m) => m.status === 'queued'));
  const delivered = [];
  let fail = true;
  const transport = { async send(m) { if (m.to.includes('acme') && fail) throw new Error('SMTP 550'); delivered.push(m); } };
  const counts = await createDispatcher(db, { clock, transport, log: { error() {} } }).dispatch();
  assert.deepEqual(counts, { sent: 1, logged: 0, failed: 1 });
  const by = Object.fromEntries(notifications(db).map((m) => [m.to_email, m]));
  assert.equal(by['ap@acme.example'].status, 'failed');
  assert.equal(by['ap@acme.example'].error, 'SMTP 550');
  assert.equal(by['payables@bluebird.example'].status, 'sent');
  assert.equal(delivered[0].cc, 'nina@northwind.example');
  assert.equal(delivered[0].from, 'Northwind Design <accounts@northwind.example>');
  // No provider: queued -> logged.
  const { db: db2, clock: c2 } = seededDb();
  db2.exec('UPDATE settings SET sending_enabled = 1');
  executeRun(db2, { runDate: '2026-10-15', nowIso: NOW });
  assert.deepEqual(await createDispatcher(db2, { clock: c2 }).dispatch(), { sent: 0, logged: 2, failed: 0 });
  // Held emails are never dispatched, even after sending is turned on.
  const { db: db3, clock: c3 } = seededDb();
  executeRun(db3, { runDate: '2026-10-15', nowIso: NOW });
  db3.exec('UPDATE settings SET sending_enabled = 1');
  assert.deepEqual(await createDispatcher(db3, { clock: c3, transport }).dispatch(), { sent: 0, logged: 0, failed: 0 });
  assert.ok(notifications(db3).every((m) => m.status === 'held'));
});

// ---------- Schedule and templates ----------

test('steps: validation, unique day, positions follow the schedule, events written', () => {
  const { db } = seededDb();
  const save = (input, id = null) => saveStep(db, { id, input, actor: 'per_maya', nowIso: NOW });
  assert.throws(() => save({ name: 'Second heads-up', offset_days: '-3', template_id: 'tpl_heads_up', active: '1' }), (e) => e instanceof ValidationError && /already at -3 days/.test(e.errors.offset_days));
  assert.throws(() => save({ name: 'Heads-up', offset_days: '-5', template_id: 'tpl_heads_up' }), (e) => /already a step/.test(e.errors.name));
  assert.throws(() => save({ name: 'X', offset_days: '1.5', template_id: 'tpl_heads_up' }), (e) => !!e.errors.offset_days);
  assert.throws(() => save({ name: 'X', offset_days: '3', template_id: 'nope' }), (e) => !!e.errors.template_id);
  const s = save({ name: '3 days overdue', offset_days: '+3', template_id: 'tpl_due_today', active: '1' });
  assert.equal(s.position, 3);
  assert.deepEqual(listSteps(db).map((x) => x.position), [1, 2, 3, 4, 5, 6]);
  const off = save({ name: '3 days overdue', offset_days: '3', template_id: 'tpl_due_today', active: '0' }, s.id);
  assert.equal(off.active, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM event WHERE type IN ('step.created', 'step.updated')").get().n, 2);
});

test('templates: saving {amount_due} is refused and nothing changes; a valid template saves', () => {
  const { db } = seededDb();
  const before = db.prepare("SELECT * FROM template WHERE id = 'tpl_7_days'").get();
  assert.throws(
    () => saveTemplate(db, { id: 'tpl_7_days', input: { name: before.name, subject: before.subject, body: 'Please pay {amount_due}.' }, actor: 'per_maya', nowIso: NOW }),
    (e) => e instanceof ValidationError && e.message === '{amount_due} isn\'t a merge field.',
  );
  assert.deepEqual({ ...db.prepare("SELECT * FROM template WHERE id = 'tpl_7_days'").get() }, { ...before });
  const t = saveTemplate(db, { id: 'tpl_7_days', input: { name: before.name, subject: 'Overdue: {total_due}', body: 'Hi {customer_name}\n{invoice_table}' }, actor: 'per_maya', nowIso: NOW });
  assert.equal(t.subject, 'Overdue: {total_due}');
  assert.equal(planRun(db, '2026-10-15').emails[0].subject, 'Overdue: $7,300.00');
});
