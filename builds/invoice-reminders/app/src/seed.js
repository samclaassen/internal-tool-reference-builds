// Seed data from spec section 14, with every date relative to "today".
import { recreateSchema, writeEvent, writeNote, tx } from './db.js';
import { addDays, stepDate, zonedTimeToUtc, fmtDate } from './dates.js';

export const SPEC_TODAY = '2026-10-15'; // Thursday, October 15, 2026
export const RESET_TIME = '10:00'; // local time the dev clock is set to on reset
export const TIME_ZONE = 'America/New_York';

export const DEFAULT_TEMPLATES = [
  {
    id: 'tpl_heads_up', name: 'Heads-up',
    subject: '{from_name}: {total_due} coming due',
    body: 'Hello {customer_name},\n\nA friendly heads-up that the invoices below are coming due.\n\n{invoice_table}\n\n{pay_links}\n\nIf you have already sent payment, thank you, and please ignore this note.\n\n{from_name}',
  },
  {
    id: 'tpl_due_today', name: 'Due today',
    subject: '{from_name}: {total_due} due today',
    body: 'Hello {customer_name},\n\nThe invoices below are due today.\n\n{invoice_table}\n\n{pay_links}\n\nThank you,\n{from_name}',
  },
  {
    id: 'tpl_7_days', name: '7 days overdue',
    subject: '{from_name}: {total_due} overdue',
    body: 'Hello {customer_name},\n\nWe have not yet received payment for the invoices below. The oldest is {oldest_days_overdue} days overdue.\n\n{invoice_table}\n\n{pay_links}\n\nPlease let us know when we can expect payment.\n\n{from_name}',
  },
  {
    id: 'tpl_14_days', name: '14 days overdue',
    subject: '{from_name}: {total_due} is {oldest_days_overdue} days overdue',
    body: 'Hello {customer_name},\n\nThe invoices below are now {oldest_days_overdue} days overdue.\n\n{invoice_table}\n\n{pay_links}\n\nPlease arrange payment or reply with a date we can expect it.\n\n{from_name}',
  },
  {
    id: 'tpl_final', name: 'Final notice',
    subject: 'Final notice: {total_due}, {oldest_days_overdue} days overdue',
    body: 'Hello {customer_name},\n\nThis is our final notice for the invoices below, the oldest now {oldest_days_overdue} days overdue.\n\n{invoice_table}\n\n{pay_links}\n\nPlease pay or contact us this week.\n\n{from_name}',
  },
];

export const DEFAULT_STEPS = [
  { id: 'step_heads_up', name: 'Heads-up', offset: -3, template: 'tpl_heads_up', position: 1 },
  { id: 'step_due_today', name: 'Due today', offset: 0, template: 'tpl_due_today', position: 2 },
  { id: 'step_7_days', name: '7 days overdue', offset: 7, template: 'tpl_7_days', position: 3 },
  { id: 'step_14_days', name: '14 days overdue', offset: 14, template: 'tpl_14_days', position: 4 },
  { id: 'step_final', name: 'Final notice', offset: 30, template: 'tpl_final', position: 5 },
];

const PEOPLE = [
  { id: 'per_maya', name: 'Maya Ortiz', email: 'maya@northwind.example', role: 'admin' },
  { id: 'per_nina', name: 'Nina Shah', email: 'nina@northwind.example', role: 'member' },
  { id: 'per_theo', name: 'Theo Park', email: 'theo@northwind.example', role: 'member' },
];

const CUSTOMERS = [
  { id: 'cus_olsen', name: 'Olsen & Co', email: 'accounts@olsen.example', owner: 'per_theo' },
  { id: 'cus_bluebird', name: 'Bluebird Ltd', email: 'payables@bluebird.example', owner: 'per_nina' },
  { id: 'cus_acme', name: 'Acme Corp', email: 'ap@acme.example', owner: 'per_nina' },
  { id: 'cus_kestrel', name: 'Kestrel Schools', email: 'finance@kestrel.example', owner: 'per_theo' },
  { id: 'cus_harbor', name: 'Harbor Clinic', email: 'office@harborclinic.example', owner: 'per_theo' },
  { id: 'cus_pine', name: 'Pine Labs', email: 'accounts@pinelabs.example', owner: 'per_theo' },
];

// due: days relative to today; issue dates are 30 days before due (as in the
// section 12 sample file); stepsSent: how many schedule steps were already sent.
const INVOICES = [
  { id: 'inv_1025', number: 'INV-1025', customer: 'cus_olsen', due: -45, cents: 90000, stepsSent: 5 },
  { id: 'inv_1029', number: 'INV-1029', customer: 'cus_bluebird', due: -30, cents: 1200000, stepsSent: 4 },
  { id: 'inv_1032', number: 'INV-1032', customer: 'cus_acme', due: -7, cents: 250000, stepsSent: 2 },
  { id: 'inv_1035', number: 'INV-1035', customer: 'cus_kestrel', due: -14, cents: 320000, stepsSent: 0, promise: 5 },
  { id: 'inv_1037', number: 'INV-1037', customer: 'cus_harbor', due: -10, cents: 190000, stepsSent: 0 },
  { id: 'inv_1041', number: 'INV-1041', customer: 'cus_acme', due: 3, cents: 480000, stepsSent: 0 },
  { id: 'inv_1043', number: 'INV-1043', customer: 'cus_pine', due: 30, cents: 650000, stepsSent: 0 },
];

/** Load the seed into an empty schema. `today` is 'YYYY-MM-DD' in the company time zone. */
export function loadSeed(db, { today, nowIso }) {
  const tz = TIME_ZONE;
  const at = (ymd, hm = '09:00') => zonedTimeToUtc(ymd, hm, tz).toISOString();
  tx(db, () => {
    db.prepare(`INSERT INTO settings (id, company_name, from_name, from_email, reply_to, time_zone, send_time, sending_enabled, account_owner_cc_on_final)
      VALUES ('settings', ?, ?, ?, ?, ?, '09:00', 0, 1)`)
      .run('Northwind Design', 'Northwind Design', 'accounts@northwind.example', 'accounts@northwind.example', tz);

    const insPerson = db.prepare('INSERT INTO person (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)');
    for (const p of PEOPLE) insPerson.run(p.id, p.name, p.email, p.role);

    const insTpl = db.prepare('INSERT INTO template (id, name, subject, body) VALUES (?, ?, ?, ?)');
    for (const t of DEFAULT_TEMPLATES) insTpl.run(t.id, t.name, t.subject, t.body);
    const insStep = db.prepare('INSERT INTO step (id, name, offset_days, template_id, position, active) VALUES (?, ?, ?, ?, ?, 1)');
    for (const s of DEFAULT_STEPS) insStep.run(s.id, s.name, s.offset, s.template, s.position);

    const insCus = db.prepare(`INSERT INTO customer (id, name, contact_email, cc_emails, account_owner_id, paused, paused_reason, notes)
      VALUES (?, ?, ?, '', ?, 0, NULL, '')`);
    for (const c of CUSTOMERS) insCus.run(c.id, c.name, c.email, c.owner);

    const insInv = db.prepare(`INSERT INTO invoice (id, number, customer_id, issue_date, due_date, amount_cents, balance_cents, status, pay_link, dispute_reason, promise_date, not_in_latest_import, last_imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, 0, NULL)`);
    const insNotif = db.prepare(`INSERT INTO notification (id, at, kind, to_email, cc, subject, body, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', NULL)`);
    const insSent = db.prepare('INSERT INTO reminder_sent (id, invoice_id, step_id, notification_id, sent_on) VALUES (?, ?, ?, ?, ?)');
    const people = Object.fromEntries(PEOPLE.map((p) => [p.id, p]));
    const customers = Object.fromEntries(CUSTOMERS.map((c) => [c.id, c]));

    for (const inv of INVOICES) {
      const due = addDays(today, inv.due);
      const issue = addDays(due, -30);
      const promise = inv.promise != null ? addDays(today, inv.promise) : null;
      insInv.run(inv.id, inv.number, inv.customer, issue, due, inv.cents, inv.cents, promise);
      const cus = customers[inv.customer];
      for (const step of DEFAULT_STEPS.slice(0, inv.stepsSent)) {
        const sentOn = stepDate(due, step.offset);
        const notifId = `ntf_seed_${inv.number}_${step.position}`;
        const isFinal = step.id === 'step_final';
        const cc = isFinal ? people[cus.owner].email : '';
        const subject = isFinal
          ? `Final notice: invoice ${inv.number}, ${step.offset} days overdue`
          : `Northwind Design: ${inv.number} (${step.name})`;
        insNotif.run(notifId, at(sentOn), isFinal ? 'final_notice' : 'reminder', cus.email, cc, subject,
          `${step.name} reminder for ${inv.number}. (Seed history: sent before this app was set up.)`);
        insSent.run(`rs_seed_${inv.number}_${step.position}`, inv.id, step.id, notifId, sentOn);
      }
    }

    // Kestrel Schools: promise to pay by Oct 20, logged by Theo.
    writeNote(db, {
      invoiceId: 'inv_1035', at: at(addDays(today, -2), '11:30'), byId: 'per_theo', kind: 'promise',
      text: `Promised to pay by ${fmtDate(addDays(today, 5))}.`,
    });
    // Harbor Clinic: customer paused.
    db.prepare('UPDATE customer SET paused = 1, paused_reason = ? WHERE id = ?')
      .run('disputing the September hours', 'cus_harbor');
    writeNote(db, {
      customerId: 'cus_harbor', at: at(addDays(today, -3), '14:00'), byId: 'per_theo', kind: 'pause',
      text: 'Paused: disputing the September hours',
    });

    writeEvent(db, { at: nowIso, actor: 'system', type: 'seed.loaded', data: { today } });
  });
}

/** Development reset: wipe everything, set the dev clock to Thu Oct 15 2026 10:00 local, reload the seed. */
export function resetToSeed(db, clock) {
  recreateSchema(db);
  clock.setLocal(SPEC_TODAY, RESET_TIME, TIME_ZONE);
  loadSeed(db, { today: clock.today(TIME_ZONE), nowIso: clock.nowIso() });
}
