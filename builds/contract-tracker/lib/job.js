'use strict';
const D = require('./dates');
const K = require('./keydates');
const N = require('./notify');

// The daily job (R2, R3). Safe to run twice: reminders are unique in ReminderSent and roll-over
// only happens while today is after the current end date.
// ctx: { today, nowIso, settings, actor }
function runDaily(db, ctx) {
  const { today, nowIso, settings } = ctx;
  const summary = { rolledOver: [], ended: [], reminders: [] };
  const people = new Map(db.prepare('SELECT * FROM person').all().map((p) => [p.id, p]));
  const admins = () => db.prepare("SELECT email FROM person WHERE role = 'admin' AND active = 1").all().map((p) => p.email);
  const ev = (type, contractId, data) => db.prepare("INSERT INTO event (at, actor, type, contract_id, data) VALUES (?, 'daily job', ?, ?, ?)").run(nowIso, type, contractId, JSON.stringify(data));
  const counterpartyName = (c) => db.prepare('SELECT name FROM counterparty WHERE id = ?').get(c.counterparty_id).name;

  db.exec('BEGIN');
  try {
    const contracts = db.prepare("SELECT * FROM contract WHERE status IN ('active','ending') ORDER BY number").all();
    for (let c of contracts) {
      // 1. Roll-over or end, as many terms as needed (edge case: end date already in the past).
      while (c.end_date && today > c.end_date) {
        if (c.auto_renew && c.decision !== 'cancel' && c.status !== 'ending') {
          const start = D.addDays(c.end_date, 1);
          const end = D.addMonths(c.end_date, c.renewal_term_months);
          db.prepare("INSERT INTO term (contract_id, start_date, end_date, how) VALUES (?, ?, ?, 'auto_renewed')").run(c.id, start, end);
          db.prepare("UPDATE contract SET start_date = ?, end_date = ?, decision = 'none', decision_note = '', notice_sent_on = NULL, late_notice = 0, status = 'active' WHERE id = ?").run(start, end, c.id);
          ev('contract.rolled_over', c.id, { previous_end: c.end_date, start, end, decision_was: c.decision });
          const owner = people.get(c.owner_id);
          N.email(db, nowIso, 'renewed', [owner.email], `Renewed: ${c.title}, now to ${D.fmt(end)}`,
            `${c.title} (${c.number}) with ${counterpartyName(c)} renewed automatically for ${c.renewal_term_months} months: ${D.fmt(start)} to ${D.fmt(end)}. The next notice deadline is ${D.weekday(K.noticeDeadline({ ...c, end_date: end }))}, ${D.fmt(K.noticeDeadline({ ...c, end_date: end }))}.`);
          summary.rolledOver.push(`${c.number} to ${end}`);
          c = db.prepare('SELECT * FROM contract WHERE id = ?').get(c.id);
        } else {
          db.prepare("UPDATE contract SET status = 'ended' WHERE id = ?").run(c.id);
          ev('contract.ended', c.id, { end_date: c.end_date, decision: c.decision });
          summary.ended.push(c.number);
          c = db.prepare('SELECT * FROM contract WHERE id = ?').get(c.id);
          break;
        }
      }
      if (c.status === 'ended') continue;
      // 2. Reminders: only while no final decision (none or renegotiate) and the key date hasn't passed.
      if (!['none', 'renegotiate'].includes(c.decision)) continue;
      const due = K.reminderSchedule(c, settings)
        .filter((r) => r.on <= today && r.for_date >= today)
        .filter((r) => !db.prepare('SELECT 1 FROM reminder_sent WHERE contract_id = ? AND kind = ? AND days_before = ? AND for_date = ?').get(c.id, r.kind, r.days_before, r.for_date));
      if (!due.length) continue;
      // If several are due at once (catch-up), send only the nearest one and record the others as covered.
      due.sort((a, b) => a.days_before - b.days_before);
      const r = due[0];
      for (const x of due) db.prepare('INSERT INTO reminder_sent (contract_id, kind, days_before, for_date, sent_on) VALUES (?, ?, ?, ?, ?)').run(c.id, x.kind, x.days_before, x.for_date, today);
      const owner = people.get(c.owner_id);
      const left = D.daysBetween(today, r.for_date);
      const when = `${D.weekday(r.for_date)}, ${D.fmt(r.for_date)}`;
      if (r.kind === 'notice') {
        const to = [owner.email, ...(r.cc_admins ? admins() : [])];
        N.email(db, nowIso, 'notice_reminder', to, `Notice deadline in ${left} days: ${c.title} (${D.fmtShort(r.for_date)})`,
          `The last day to tell ${counterpartyName(c)} you won't renew ${c.title} (${c.number}) is ${when}${D.isWeekend(r.for_date) ? ' (a weekend day)' : ''}. Otherwise it renews for ${c.renewal_term_months} months on ${D.fmt(D.addDays(c.end_date, 1))}. Record a decision: renew, renegotiate or cancel.`);
      } else {
        N.email(db, nowIso, 'expiry_reminder', [owner.email], `Expires in ${left} days: ${c.title} (${D.fmtShort(r.for_date)})`,
          `${c.title} (${c.number}) with ${counterpartyName(c)} ends on ${when} and doesn't renew.`);
      }
      ev('reminder.sent', c.id, { kind: r.kind, days_before: r.days_before, for_date: r.for_date, covered: due.slice(1).map((x) => x.days_before) });
      summary.reminders.push(`${c.number} ${r.kind} ${r.days_before}`);
    }
    db.prepare('INSERT INTO job_run (run_date, at, trigger, summary) VALUES (?, ?, ?, ?)').run(today, nowIso, ctx.trigger || 'manual', JSON.stringify(summary));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return summary;
}

module.exports = { runDaily };
