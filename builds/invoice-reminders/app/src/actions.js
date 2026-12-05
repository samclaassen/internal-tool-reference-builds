// Phase 3: invoice actions (record payment, promise, dispute, note, write-off),
// customer pausing, broken promises (R4) and the Needs a call list.
//
// R1: payments are integer cents; a payment larger than the balance is refused.
// R4: a promise needs a date within 30 days. The day after the promise date, if
//     the invoice is still open, the promise is marked broken in a note, the
//     account owner is emailed, and reminders resume with the current step.
// R5: a dispute needs a reason and stops reminders; an admin or member resolves
//     it with a note, which reopens the invoice.
// R6: a write-off is admin-only, needs a reason, and sets the balance to zero
//     with status written_off.
// R10: every change writes an event; notes are append-only.
import { getSettings, newId, writeEvent, writeNote, tx } from './db.js';
import { addDays, daysBetween, isValidYMD, fmtDate, fmtDateShort, ymdInTz } from './dates.js';
import { parseAmountToCents, checkPayment, formatCents } from './money.js';
import { writeNotification } from './outbox.js';

export const PROMISE_MAX_DAYS = 30;
export const FINAL_NOTICE_CALL_AFTER_DAYS = 7;

export class ActionError extends Error {
  constructor(message, status = 400, field = null) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

const text = (v) => (v == null ? '' : String(v)).trim();

function loadInvoice(db, id) {
  const inv = db.prepare(`SELECT i.*, c.name AS customer_name FROM invoice i JOIN customer c ON c.id = i.customer_id
    WHERE i.id = ?`).get(id);
  if (!inv) throw new ActionError('No such invoice.', 404);
  return inv;
}

const STATUS_WORDS = { paid: 'paid', written_off: 'written off', disputed: 'disputed', open: 'open' };

function requireStatus(inv, allowed, what) {
  if (!allowed.includes(inv.status)) {
    throw new ActionError(`${inv.number} is ${STATUS_WORDS[inv.status]}, so you can't ${what}.`, 409);
  }
}

/**
 * Parse an amount typed into a form: "2500", "2500.00", "2,500.00" or "$2,500".
 * Commas must be thousands separators. Returns cents or null.
 */
export function parseFormAmount(input) {
  let s = text(input);
  if (s.startsWith('$')) s = s.slice(1).trim();
  if (s.includes(',')) {
    if (!/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) return null;
    s = s.replace(/,/g, '');
  }
  return parseAmountToCents(s);
}

/** Record a payment (R1). A payment equal to the balance sets the invoice to paid. */
export function recordPayment(db, { invoiceId, amount, date, note, person, today, nowIso }) {
  const amountCents = typeof amount === 'number' && Number.isSafeInteger(amount) ? amount : parseFormAmount(amount);
  if (amountCents == null) throw new ActionError('Enter the amount as a number of dollars, such as 2500.00.', 400, 'amount');
  const payDate = text(date) || today;
  if (!isValidYMD(payDate)) throw new ActionError('Enter the payment date as YYYY-MM-DD.', 400, 'date');
  if (payDate > today) throw new ActionError('The payment date can\'t be in the future.', 400, 'date');
  const noteText = text(note);
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    requireStatus(inv, ['open', 'disputed'], 'record a payment');
    const check = checkPayment(inv.balance_cents, amountCents);
    if (!check.ok) throw new ActionError(check.error, 400, 'amount');
    const status = check.paid ? 'paid' : inv.status;
    const paymentId = newId('pay');
    db.prepare('INSERT INTO payment (id, invoice_id, date, amount_cents, note, recorded_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(paymentId, inv.id, payDate, amountCents, noteText || null, person.id);
    db.prepare('UPDATE invoice SET balance_cents = ?, status = ? WHERE id = ?').run(check.newBalance, status, inv.id);
    writeNote(db, {
      invoiceId: inv.id, at: nowIso, byId: person.id, kind: 'payment',
      text: `Payment of ${formatCents(amountCents)} received ${fmtDate(payDate)}. Balance now ${formatCents(check.newBalance)}${check.paid ? '; invoice paid' : ''}.${noteText ? ` ${noteText}` : ''}`,
    });
    writeEvent(db, {
      at: nowIso, actor: person.id, type: 'payment.recorded',
      data: { payment_id: paymentId, invoice_id: inv.id, number: inv.number, date: payDate, amount_cents: amountCents, balance_before: inv.balance_cents, balance_after: check.newBalance },
    });
    if (status !== inv.status) {
      writeEvent(db, { at: nowIso, actor: person.id, type: 'invoice.paid', data: { invoice_id: inv.id, number: inv.number, status_before: inv.status } });
    }
    return { invoice: loadInvoice(db, inv.id), payment_id: paymentId, paid: check.paid };
  });
}

/** Record a promise to pay (R4): the date must be from today to 30 days from today. */
export function recordPromise(db, { invoiceId, promiseDate, note, person, today, nowIso }) {
  const d = text(promiseDate);
  if (!isValidYMD(d)) throw new ActionError('Enter the promised date as YYYY-MM-DD.', 400, 'promise_date');
  const last = addDays(today, PROMISE_MAX_DAYS);
  if (d < today) throw new ActionError('The promised date can\'t be in the past.', 400, 'promise_date');
  if (d > last) throw new ActionError(`A promise needs a date within ${PROMISE_MAX_DAYS} days (by ${fmtDate(last)}).`, 400, 'promise_date');
  const noteText = text(note);
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    requireStatus(inv, ['open'], 'record a promise');
    if (inv.balance_cents <= 0) throw new ActionError(`${inv.number} has no balance.`, 409);
    db.prepare('UPDATE invoice SET promise_date = ? WHERE id = ?').run(d, inv.id);
    const replaced = inv.promise_date && inv.promise_date >= today ? ` (replaces the promise for ${fmtDate(inv.promise_date)})` : '';
    writeNote(db, {
      invoiceId: inv.id, at: nowIso, byId: person.id, kind: 'promise',
      text: `Promised to pay by ${fmtDate(d)}${replaced}.${noteText ? ` ${noteText}` : ''}`,
    });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'invoice.promise_recorded', data: { invoice_id: inv.id, number: inv.number, before: inv.promise_date, after: d } });
    return { invoice: loadInvoice(db, inv.id) };
  });
}

/** Mark an invoice disputed (R5): needs a reason; stops reminders for that invoice. */
export function recordDispute(db, { invoiceId, reason, person, nowIso }) {
  const r = text(reason);
  if (!r) throw new ActionError('Give a reason for the dispute.', 400, 'reason');
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    requireStatus(inv, ['open'], 'mark it disputed');
    if (inv.balance_cents <= 0) throw new ActionError(`${inv.number} has no balance.`, 409);
    db.prepare("UPDATE invoice SET status = 'disputed', dispute_reason = ? WHERE id = ?").run(r, inv.id);
    writeNote(db, { invoiceId: inv.id, at: nowIso, byId: person.id, kind: 'dispute', text: `Disputed: ${r}` });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'invoice.disputed', data: { invoice_id: inv.id, number: inv.number, reason: r } });
    return { invoice: loadInvoice(db, inv.id) };
  });
}

/** Resolve a dispute (R5): an admin or member, with a note; reopens the invoice. */
export function resolveDispute(db, { invoiceId, note, person, nowIso }) {
  const n = text(note);
  if (!n) throw new ActionError('Add a note saying how the dispute was resolved.', 400, 'note');
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    if (inv.status !== 'disputed') throw new ActionError(`${inv.number} is not disputed.`, 409);
    db.prepare("UPDATE invoice SET status = 'open', dispute_reason = NULL WHERE id = ?").run(inv.id);
    writeNote(db, { invoiceId: inv.id, at: nowIso, byId: person.id, kind: 'dispute', text: `Dispute resolved: ${n} (was: ${inv.dispute_reason || 'no reason'}). Invoice reopened.` });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'invoice.dispute_resolved', data: { invoice_id: inv.id, number: inv.number, reason: inv.dispute_reason, note: n } });
    return { invoice: loadInvoice(db, inv.id) };
  });
}

export const NOTE_KINDS = ['note', 'call'];

/** Add a note or a call log to an invoice (any status). */
export function addInvoiceNote(db, { invoiceId, kind = 'note', text: body, person, nowIso }) {
  const k = text(kind) || 'note';
  if (!NOTE_KINDS.includes(k)) throw new ActionError('A note is either a note or a call.', 400, 'kind');
  const t = text(body);
  if (!t) throw new ActionError('The note can\'t be empty.', 400, 'text');
  if (t.length > 5000) throw new ActionError('The note is too long (5,000 characters at most).', 400, 'text');
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    writeNote(db, { invoiceId: inv.id, at: nowIso, byId: person.id, kind: k, text: t });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'note.added', data: { invoice_id: inv.id, number: inv.number, kind: k } });
    return { invoice: inv };
  });
}

/** Write off an invoice (R6): admin only, needs a reason; balance to zero, status written_off. */
export function writeOff(db, { invoiceId, reason, person, nowIso }) {
  if (!person || person.role !== 'admin') throw new ActionError('Only an admin (the finance lead) can write off an invoice.', 403);
  const r = text(reason);
  if (!r) throw new ActionError('Give a reason for the write-off.', 400, 'reason');
  return tx(db, () => {
    const inv = loadInvoice(db, invoiceId);
    requireStatus(inv, ['open', 'disputed'], 'write it off');
    if (inv.balance_cents <= 0) throw new ActionError(`${inv.number} has no balance to write off.`, 409);
    db.prepare("UPDATE invoice SET balance_cents = 0, status = 'written_off' WHERE id = ?").run(inv.id);
    // The Note kinds in section 5 have no "write-off" kind, so it is a note.
    writeNote(db, { invoiceId: inv.id, at: nowIso, byId: person.id, kind: 'note', text: `Written off ${formatCents(inv.balance_cents)}: ${r}` });
    writeEvent(db, {
      at: nowIso, actor: person.id, type: 'invoice.written_off',
      data: { invoice_id: inv.id, number: inv.number, reason: r, balance_before: inv.balance_cents, status_before: inv.status },
    });
    return { invoice: loadInvoice(db, inv.id), written_off_cents: inv.balance_cents };
  });
}

function loadCustomer(db, id) {
  const c = db.prepare('SELECT * FROM customer WHERE id = ?').get(id);
  if (!c) throw new ActionError('No such customer.', 404);
  return c;
}

/** Pause a customer (no reminders for any of their invoices). Needs a reason. */
export function pauseCustomer(db, { customerId, reason, person, nowIso }) {
  const r = text(reason);
  if (!r) throw new ActionError('Give a reason for pausing this customer.', 400, 'reason');
  return tx(db, () => {
    const c = loadCustomer(db, customerId);
    if (c.paused) throw new ActionError(`${c.name} is already paused.`, 409);
    db.prepare('UPDATE customer SET paused = 1, paused_reason = ? WHERE id = ?').run(r, c.id);
    writeNote(db, { customerId: c.id, at: nowIso, byId: person.id, kind: 'pause', text: `Paused: ${r}` });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'customer.paused', data: { customer_id: c.id, name: c.name, reason: r } });
    return { customer: loadCustomer(db, c.id) };
  });
}

/** Resume reminders for a paused customer. A note is optional. */
export function resumeCustomer(db, { customerId, note, person, nowIso }) {
  const n = text(note);
  return tx(db, () => {
    const c = loadCustomer(db, customerId);
    if (!c.paused) throw new ActionError(`${c.name} is not paused.`, 409);
    db.prepare('UPDATE customer SET paused = 0, paused_reason = NULL WHERE id = ?').run(c.id);
    writeNote(db, { customerId: c.id, at: nowIso, byId: person.id, kind: 'pause', text: `Reminders resumed (was paused: ${c.paused_reason || 'no reason'}).${n ? ` ${n}` : ''}` });
    writeEvent(db, { at: nowIso, actor: person.id, type: 'customer.resumed', data: { customer_id: c.id, name: c.name, reason_was: c.paused_reason } });
    return { customer: loadCustomer(db, c.id) };
  });
}

/**
 * R4. Mark broken every promise whose date is before today on an invoice that is
 * still open with a balance: write a note, email the account owner (the
 * "Promise broken" notification in section 10), and clear promise_date so the
 * invoice is chased again from its current step. Safe to call any number of
 * times: a promise is only marked broken once, because promise_date is cleared.
 * Returns the list of broken promises.
 */
export function markBrokenPromises(db, { today, nowIso, actor = 'job' }) {
  return tx(db, () => {
    const rows = db.prepare(`
      SELECT i.*, c.name AS customer_name, c.account_owner_id,
        p.name AS owner_name, p.email AS owner_email, p.active AS owner_active
      FROM invoice i JOIN customer c ON c.id = i.customer_id LEFT JOIN person p ON p.id = c.account_owner_id
      WHERE i.status = 'open' AND i.balance_cents > 0 AND i.promise_date IS NOT NULL AND i.promise_date < ?
      ORDER BY i.promise_date, i.number`).all(today);
    if (!rows.length) return [];
    const settings = getSettings(db);
    const admins = db.prepare("SELECT * FROM person WHERE role = 'admin' AND active = 1 ORDER BY name").all();
    const out = [];
    for (const inv of rows) {
      const promiseNote = db.prepare(`SELECT n.*, pe.name AS by_name FROM note n LEFT JOIN person pe ON pe.id = n.by_id
        WHERE n.invoice_id = ? AND n.kind = 'promise' AND n.text LIKE 'Promised to pay by%' ORDER BY n.at DESC, n.rowid DESC LIMIT 1`).get(inv.id);
      db.prepare('UPDATE invoice SET promise_date = NULL WHERE id = ?').run(inv.id);
      writeNote(db, {
        invoiceId: inv.id, at: nowIso, byId: null, kind: 'promise',
        text: `Promise broken: ${inv.customer_name} promised to pay by ${fmtDate(inv.promise_date)} and ${inv.number} is still unpaid (balance ${formatCents(inv.balance_cents)}). Reminders resume with the current step.`,
      });
      writeEvent(db, { at: nowIso, actor, type: 'invoice.promise_broken', data: { invoice_id: inv.id, number: inv.number, promise_date: inv.promise_date, balance_cents: inv.balance_cents } });

      // Section 10: the promise-broken email goes to the account owner. With no
      // active account owner it goes to the admins (the finance lead) instead.
      let to = null;
      let cc = '';
      let recipient = null;
      if (inv.owner_email && inv.owner_active) {
        to = inv.owner_email;
        recipient = 'account_owner';
      } else if (admins.length) {
        to = admins[0].email;
        cc = admins.slice(1).map((a) => a.email).join(', ');
        recipient = 'admins';
      }
      let notificationId = null;
      const subject = `${inv.customer_name} didn't pay ${inv.number} by ${fmtDateShort(inv.promise_date)}`;
      if (to) {
        const days = daysBetween(inv.due_date, today);
        const greeting = recipient === 'account_owner' ? `Hello ${inv.owner_name.split(' ')[0]},` : 'Hello,';
        const body = [
          greeting,
          '',
          `${inv.customer_name} promised to pay ${inv.number} by ${fmtDate(inv.promise_date)}, and it is still unpaid.`,
          '',
          `Invoice: ${inv.number}`,
          `Due date: ${fmtDate(inv.due_date)} (${days > 0 ? `${days} days overdue` : days === 0 ? 'due today' : 'not yet due'})`,
          `Balance: ${formatCents(inv.balance_cents)}`,
          promiseNote ? `Promise logged by ${promiseNote.by_name || 'someone'} on ${fmtDate(ymdInTz(new Date(promiseNote.at), settings.time_zone))}.` : null,
          recipient === 'admins' ? `${inv.customer_name} has no account owner, so this went to the finance lead.` : null,
          '',
          'Reminders to the customer resume with the current step of the schedule. You may want to call them.',
          '',
          `Invoice Reminders · ${settings.company_name}`,
        ].filter((l) => l !== null).join('\n') + '\n';
        notificationId = writeNotification(db, {
          at: nowIso, kind: 'promise_broken', to, cc, subject, body, status: 'queued', actor,
          data: { invoice_id: inv.id, number: inv.number, promise_date: inv.promise_date, recipient },
        });
      }
      out.push({
        invoice_id: inv.id, number: inv.number, customer_name: inv.customer_name, promise_date: inv.promise_date,
        balance_cents: inv.balance_cents, to, cc, recipient, subject, notification_id: notificationId,
      });
    }
    return out;
  });
}

/**
 * Section 6 rule 6 and screen 5: open invoices whose Final notice was sent more
 * than 7 days ago, oldest first (by the date the Final notice was sent). The
 * Final notice is the last step of the schedule (as in the daily run).
 */
export function needsCall(db, { today, finalStepId }) {
  if (!finalStepId) return [];
  const rows = db.prepare(`
    SELECT i.*, c.name AS customer_name, c.contact_email, c.paused AS customer_paused, c.paused_reason,
      p.name AS owner_name, r.sent_on AS final_sent_on, n.status AS final_status,
      (SELECT MAX(x.at) FROM note x WHERE x.invoice_id = i.id AND x.kind = 'call') AS last_call_at,
      (SELECT x.text FROM note x WHERE x.invoice_id = i.id AND x.kind = 'call' ORDER BY x.at DESC, x.rowid DESC LIMIT 1) AS last_call_text
    FROM invoice i
    JOIN customer c ON c.id = i.customer_id
    LEFT JOIN person p ON p.id = c.account_owner_id
    JOIN reminder_sent r ON r.invoice_id = i.id AND r.step_id = ?
    LEFT JOIN notification n ON n.id = r.notification_id
    WHERE i.status = 'open' AND i.balance_cents > 0
    ORDER BY r.sent_on, i.due_date, i.number`).all(finalStepId);
  return rows
    .map((r) => ({
      ...r,
      days_overdue: daysBetween(r.due_date, today),
      days_since_final: daysBetween(r.final_sent_on, today),
      promised: !!(r.promise_date && r.promise_date >= today),
      final_label: `Final notice sent ${fmtDateShort(r.final_sent_on)}`,
    }))
    .filter((r) => r.days_since_final > FINAL_NOTICE_CALL_AFTER_DAYS);
}
