// The daily reminder run (spec section 6), its preview, and the job (section 10).
// R2: each invoice gets each step at most once (unique ReminderSent) and each
//     customer at most one reminder email a day.
// R3: paid, disputed and written-off invoices, paused customers and invoices
//     with a promise date of today or later are never included.
// R8: with sending_enabled off every reminder is written to the outbox as held.
import { getSettings, newId, writeEvent, tx } from './db.js';
import { addDays, daysBetween, stepDate, isBusinessDay, nextBusinessDay, zonedParts, fmtDateShort, fmtDate } from './dates.js';
import { formatCents } from './money.js';
import { writeNotification } from './outbox.js';
import { mergeValues, renderTemplate } from './templates.js';
import { markBrokenPromises } from './actions.js';

const splitEmails = (s) => String(s || '').split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean);

function uniqueEmails(list, exclude = []) {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  const out = [];
  for (const e of list) {
    const k = e.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

export function loadSteps(db) {
  return db.prepare('SELECT * FROM step ORDER BY offset_days, position').all();
}

/**
 * The Final notice is the last step of the schedule: the step with the largest
 * offset_days (active or not). With the default schedule this is "Final notice" +30.
 */
export function finalStep(steps) {
  return steps.reduce((best, s) => (!best || s.offset_days > best.offset_days ? s : best), null);
}

/**
 * Section 6, rule 1: the current step is the latest active step whose date
 * (due_date + offset_days, moved to the next business day if it falls on a
 * weekend) is on or before runDate. Returns { step, date } or null.
 */
export function currentStep(dueDate, steps, runDate) {
  let best = null;
  for (const s of steps) {
    if (!s.active) continue;
    const date = stepDate(dueDate, s.offset_days);
    if (date > runDate) continue;
    if (!best || s.offset_days > best.step.offset_days) best = { step: s, date };
  }
  return best;
}

/** The next active step that has not come round yet (for the "no step yet" reason). */
export function nextStep(dueDate, steps, runDate) {
  let best = null;
  for (const s of steps) {
    if (!s.active) continue;
    const date = stepDate(dueDate, s.offset_days);
    if (date <= runDate) continue;
    if (!best || s.offset_days < best.step.offset_days) best = { step: s, date };
  }
  return best;
}

/**
 * Work out what a run on runDate ('YYYY-MM-DD', company time zone) would send and
 * skip, with reasons. Pure read: used for the preview and, inside the run's
 * transaction, for the run itself (so the run re-checks every invoice).
 */
export function planRun(db, runDate) {
  const settings = getSettings(db);
  const steps = loadSteps(db);
  const final = finalStep(steps);
  const templates = Object.fromEntries(db.prepare('SELECT * FROM template').all().map((t) => [t.id, t]));
  const invoices = db.prepare(`
    SELECT i.*, c.name AS customer_name, c.contact_email, c.cc_emails, c.paused AS customer_paused, c.paused_reason,
      c.account_owner_id, p.name AS owner_name, p.email AS owner_email, p.active AS owner_active
    FROM invoice i JOIN customer c ON c.id = i.customer_id LEFT JOIN person p ON p.id = c.account_owner_id
    WHERE i.status IN ('open', 'disputed') AND i.balance_cents > 0
    ORDER BY c.name COLLATE NOCASE, i.due_date, i.number`).all();
  const sentRows = db.prepare(`SELECT r.invoice_id, r.step_id, r.sent_on FROM reminder_sent r`).all();
  const sent = new Map();
  for (const r of sentRows) {
    if (!sent.has(r.invoice_id)) sent.set(r.invoice_id, new Map());
    sent.get(r.invoice_id).set(r.step_id, r.sent_on);
  }
  const emailedToday = new Set(db.prepare(`SELECT DISTINCT i.customer_id FROM reminder_sent r
    JOIN invoice i ON i.id = r.invoice_id WHERE r.sent_on = ?`).all(runDate).map((r) => r.customer_id));
  const stepById = Object.fromEntries(steps.map((s) => [s.id, s]));

  const skipped = [];
  const byCustomer = new Map();

  for (const inv of invoices) {
    const days = daysBetween(inv.due_date, runDate);
    const base = {
      invoice_id: inv.id, number: inv.number, customer_id: inv.customer_id, customer_name: inv.customer_name,
      due_date: inv.due_date, days_overdue: days, balance_cents: inv.balance_cents,
    };
    const skip = (code, reason, extra = {}) => skipped.push({ ...base, reason_code: code, reason, ...extra });
    const cur = currentStep(inv.due_date, steps, runDate);
    const invSent = sent.get(inv.id) || new Map();

    if (inv.customer_paused) { skip('paused', `Customer paused${inv.paused_reason ? ` ("${inv.paused_reason}")` : ''}`); continue; }
    if (inv.status === 'disputed') { skip('disputed', `Disputed${inv.dispute_reason ? ` ("${inv.dispute_reason}")` : ''}`); continue; }
    if (inv.promise_date && inv.promise_date >= runDate) { skip('promised', `Promised to pay by ${fmtDateShort(inv.promise_date)}`); continue; }
    if (!cur) {
      const nxt = nextStep(inv.due_date, steps, runDate);
      skip('no_step', nxt ? `No step yet (${nxt.step.name} on ${fmtDateShort(nxt.date)})` : 'No step yet');
      continue;
    }
    if (invSent.has(cur.step.id)) {
      const on = invSent.get(cur.step.id);
      let reason = `${cur.step.name} already sent on ${fmtDateShort(on)}`;
      let needsCall = false;
      if (final && cur.step.id === final.id && daysBetween(on, runDate) > 7) {
        needsCall = true;
        reason += '; on the Needs a call list';
      }
      skip('already_sent', reason, { step_id: cur.step.id, step_name: cur.step.name, needs_call: needsCall });
      continue;
    }
    // Section 13: steps already sent stay sent; only later steps follow. Never send
    // an earlier, gentler step after a later one (for example after a due date moved
    // later on import, or a step was turned off).
    const later = [...invSent.keys()].map((id) => stepById[id]).filter((s) => s && s.offset_days > cur.step.offset_days)
      .sort((a, b) => b.offset_days - a.offset_days)[0];
    if (later) {
      skip('later_step_sent', `A later step (${later.name}) was already sent on ${fmtDateShort(invSent.get(later.id))}`, { step_id: cur.step.id, step_name: cur.step.name });
      continue;
    }
    if (!String(inv.contact_email || '').trim()) { skip('no_contact', 'No contact email', { step_id: cur.step.id, step_name: cur.step.name }); continue; }
    if (emailedToday.has(inv.customer_id)) { skip('emailed_today', 'Customer already got a reminder today', { step_id: cur.step.id, step_name: cur.step.name }); continue; }

    if (!byCustomer.has(inv.customer_id)) byCustomer.set(inv.customer_id, { inv, items: [] });
    byCustomer.get(inv.customer_id).items.push({
      ...base, issue_date: inv.issue_date, pay_link: inv.pay_link,
      step_id: cur.step.id, step_name: cur.step.name, step_offset: cur.step.offset_days, step_date: cur.date,
    });
  }

  const emails = [];
  for (const [customerId, { inv, items }] of byCustomer) {
    // The most overdue invoice decides the template (ties: the later step, then the invoice number).
    items.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : b.step_offset - a.step_offset || (a.number < b.number ? -1 : 1)));
    const lead = items[0];
    const step = stepById[lead.step_id];
    const template = templates[step.template_id];
    const isFinal = !!final && step.id === final.id;
    const to = inv.contact_email.trim();
    const ccList = splitEmails(inv.cc_emails);
    let ownerCopied = false;
    if (isFinal && settings.account_owner_cc_on_final && inv.owner_email && inv.owner_active) {
      ccList.push(inv.owner_email);
      ownerCopied = true;
    }
    const cc = uniqueEmails(ccList, [to]).join(', ');
    const values = mergeValues({ customerName: inv.customer_name, invoices: items, fromName: settings.from_name });
    const { subject, body } = renderTemplate(template, values);
    emails.push({
      customer_id: customerId, customer_name: inv.customer_name, to, cc,
      owner_copied: ownerCopied, owner_name: ownerCopied ? inv.owner_name : null,
      step_id: step.id, step_name: step.name, template_id: template.id, template_name: template.name,
      is_final: isFinal, kind: isFinal ? 'final_notice' : 'reminder',
      invoices: items.map(({ issue_date, pay_link, step_offset, ...rest }) => rest),
      total_cents: items.reduce((s, i) => s + i.balance_cents, 0),
      subject, body,
    });
  }
  emails.sort((a, b) => a.customer_name.localeCompare(b.customer_name));
  return { run_date: runDate, sending_enabled: !!settings.sending_enabled, emails, skipped };
}

export function getDailyRun(db, runDate) {
  const row = db.prepare('SELECT * FROM daily_run WHERE run_date = ?').get(runDate);
  if (!row) return null;
  return { ...row, result: JSON.parse(row.result) };
}

export function recentRuns(db, limit = 10) {
  return db.prepare('SELECT run_date, at, actor, emails, invoices, skipped, sending_enabled FROM daily_run ORDER BY run_date DESC LIMIT ?').all(limit);
}

/**
 * Do the daily run for runDate. Runs in one transaction; the daily_run row (one per
 * date) makes it happen at most once a day, however many times it is called.
 * Returns { ran: true, run } or { ran: false, run } (the run that already happened).
 */
export function executeRun(db, { runDate, actor = 'job', nowIso }) {
  return tx(db, () => {
    const existing = getDailyRun(db, runDate);
    if (existing) return { ran: false, run: existing };
    const plan = planRun(db, runDate);
    const status = plan.sending_enabled ? 'queued' : 'held';
    const insSent = db.prepare('INSERT INTO reminder_sent (id, invoice_id, step_id, notification_id, sent_on) VALUES (?, ?, ?, ?, ?)');
    const written = [];
    for (const e of plan.emails) {
      const notificationId = writeNotification(db, {
        at: nowIso, kind: e.kind, to: e.to, cc: e.cc, subject: e.subject, body: e.body, status, actor,
        data: { customer_id: e.customer_id, step_id: e.step_id, invoices: e.invoices.map((i) => i.number), run_date: runDate },
      });
      for (const i of e.invoices) {
        insSent.run(newId('rs'), i.invoice_id, i.step_id, notificationId, runDate);
        writeEvent(db, { at: nowIso, actor, type: 'reminder.recorded', data: { invoice_id: i.invoice_id, number: i.number, step_id: i.step_id, notification_id: notificationId, sent_on: runDate } });
      }
      written.push({ ...e, notification_id: notificationId, status });
    }
    const result = { run_date: runDate, sending_enabled: plan.sending_enabled, emails: written, skipped: plan.skipped };
    const invoiceCount = written.reduce((s, e) => s + e.invoices.length, 0);
    db.prepare(`INSERT INTO daily_run (run_date, at, actor, emails, invoices, skipped, sending_enabled, result)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(runDate, nowIso, actor, written.length, invoiceCount, plan.skipped.length, plan.sending_enabled ? 1 : 0, JSON.stringify(result));
    writeEvent(db, {
      at: nowIso, actor, type: 'run.completed',
      data: { run_date: runDate, emails: written.length, invoices: invoiceCount, skipped: plan.skipped.length, status },
    });
    return { ran: true, run: getDailyRun(db, runDate) };
  });
}

/**
 * Where the clock stands relative to the daily run: today's date and time, whether
 * today is a business day, whether send_time has passed, whether today's run has
 * happened, and the date of the next run (the one the preview shows).
 */
export function runSchedule(db, clock) {
  const settings = getSettings(db);
  const p = zonedParts(clock.now(), settings.time_zone);
  const today = p.ymd;
  const businessDay = isBusinessDay(today);
  const afterSendTime = p.hm >= settings.send_time;
  const todaysRun = businessDay ? getDailyRun(db, today) : null;
  const nextRunDate = businessDay && !todaysRun ? today : nextBusinessDay(addDays(today, 1));
  return {
    today, local_time: p.hm, time_zone: settings.time_zone, send_time: settings.send_time,
    business_day: businessDay, after_send_time: afterSendTime,
    todays_run: todaysRun, next_run_date: nextRunDate,
    due_now: businessDay && afterSendTime && !todaysRun,
  };
}

/**
 * The job (section 10). Called every 15 minutes. Does the daily run once after
 * send_time on business days (safe to call any number of times), then sends
 * whatever is queued in the outbox.
 */
export async function runJob({ db, clock, dispatcher, actor = 'job' }) {
  const sched = runSchedule(db, clock);
  const out = { at: clock.nowIso(), today: sched.today, local_time: sched.local_time, promises_broken: [], daily_run: null, run: null, dispatch: null };
  // R4: on every call (weekends too), promises whose date has passed on invoices
  // that are still open are marked broken first, so today's run already chases them.
  out.promises_broken = markBrokenPromises(db, { today: sched.today, nowIso: clock.nowIso(), actor });
  if (!sched.business_day) out.daily_run = 'not_a_business_day';
  else if (!sched.after_send_time) out.daily_run = 'before_send_time';
  else {
    const r = executeRun(db, { runDate: sched.today, actor, nowIso: clock.nowIso() });
    out.daily_run = r.ran ? 'ran' : 'already_ran';
    out.run = summarize(r.run);
  }
  out.dispatch = dispatcher ? await dispatcher.dispatch() : null;
  return out;
}

export function summarize(run) {
  if (!run) return null;
  return {
    run_date: run.run_date, at: run.at, actor: run.actor, emails: run.emails, invoices: run.invoices, skipped: run.skipped,
    sending_enabled: !!run.sending_enabled,
    sent: run.result.emails.map((e) => ({ customer: e.customer_name, to: e.to, cc: e.cc, step: e.step_name, invoices: e.invoices.map((i) => i.number), total: formatCents(e.total_cents), status: e.status, notification_id: e.notification_id })),
  };
}

export function jobMessage(r) {
  const when = `${fmtDate(r.today)} ${r.local_time}`;
  const what = {
    not_a_business_day: 'not a business day, no run',
    before_send_time: 'before the send time, no run yet',
    already_ran: 'today\'s run already happened, nothing added',
    ran: r.run ? `daily run done: ${r.run.emails} email${r.run.emails === 1 ? '' : 's'} written to the outbox${r.run.emails ? ` (${r.run.sending_enabled ? 'queued' : 'held'})` : ''}` : 'daily run done',
  }[r.daily_run];
  const d = r.dispatch;
  const sentPart = d && (d.sent || d.logged || d.failed) ? `; outbox: ${d.sent} sent, ${d.logged} logged, ${d.failed} failed` : '';
  const pb = r.promises_broken || [];
  const promisePart = pb.length ? `; ${pb.length} promise${pb.length === 1 ? '' : 's'} broken (${pb.map((p) => p.number).join(', ')})` : '';
  return `Job ran at ${when}: ${what}${promisePart}${sentPart}.`;
}
