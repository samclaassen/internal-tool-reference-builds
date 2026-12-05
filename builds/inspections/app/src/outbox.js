'use strict';
// Section 10: every email is written to the outbox (the notification table)
// first, then sent. With no provider configured it is marked "logged", not
// sent. A failed email never blocks the change that caused it: queueing
// errors are caught, and delivery happens after the change is committed.
const repo = require('./repo');
const { fmtDate, fmtDateShort, fmtDateTime, localDateStr } = require('./clock');

// ---- email content (pure) ---------------------------------------------------

const PRIORITY_LABEL = { high: 'High', normal: 'Normal' };

function actionCreatedEmail({ action, siteName, inspection, templateName, answerText, note, repeat, previousNumber, link }) {
  return {
    kind: 'action_created',
    subject: `New action at ${siteName}: ${action.title} (due ${fmtDateShort(action.due_on)})`,
    body: [
      `A corrective action was created from inspection ${inspection.number} (${templateName}) at ${siteName}.`,
      '',
      `Action: ${action.number} ${action.title}`,
      `Priority: ${PRIORITY_LABEL[action.priority] || action.priority}`,
      `Due: ${fmtDate(action.due_on)}`,
      `Failed answer: ${answerText}`,
      note ? `Inspector's note: ${note}` : null,
      repeat ? `Repeat failure: this also failed in the previous inspection${previousNumber ? ` (${previousNumber})` : ''}.` : null,
      '',
      `To close it, add a note${action.priority === 'high' ? ' and a photo of the fix' : ''}.`,
      link ? `Open the action: ${link}` : null,
    ].filter((l) => l !== null).join('\n'),
  };
}

function repeatFailureEmail({ siteName, questionText, inspection, templateName, previous, actionNumber, completedAt, tz, link }) {
  return {
    kind: 'repeat_failure',
    subject: `Repeat failure at ${siteName}: ${questionText}`,
    body: [
      `“${questionText}” failed again at ${siteName}.`,
      '',
      `This inspection: ${inspection.number} (${templateName}), completed ${fmtDateTime(completedAt, tz)}.`,
      previous ? `Previous inspection: ${previous.number}, completed ${fmtDateTime(previous.completed_at, tz)}, where it also failed.` : null,
      actionNumber ? `Corrective action: ${actionNumber}.` : null,
      link ? `Open the report: ${link}` : null,
    ].filter((l) => l !== null).join('\n'),
  };
}

// Section 10, sent by the hourly job (Phase 3).
// "Missed: Daily opening checklist at Harbor, Oct 14" to the site manager.
function inspectionMissedEmail({ inspection, templateName, siteName, assigneeName, tz, link }) {
  const dueDate = localDateStr(new Date(inspection.due_at), tz);
  return {
    kind: 'inspection_missed',
    subject: `Missed: ${templateName} at ${siteName}, ${fmtDateShort(dueDate)}`,
    body: [
      `${inspection.number} ${templateName} at ${siteName} was not completed within 12 hours of its due time.`,
      '',
      `Due: ${fmtDateTime(inspection.due_at, tz)}`,
      `Assigned to: ${assigneeName || 'Unassigned'}`,
      inspection.status === 'in_progress' ? 'It was started but not completed.' : 'It was not started.',
      '',
      'The next scheduled inspection is still created on time.',
      link ? `Open the inspection: ${link}` : null,
    ].filter((l) => l !== null).join('\n'),
  };
}

// "Due today: Stockroom tidy at Riverside" to the assignee (R4).
function actionDueTodayEmail({ action, siteName, link }) {
  return {
    kind: 'action_due_today',
    subject: `Due today: ${action.title} at ${siteName}`,
    body: [
      `Corrective action ${action.number} “${action.title}” at ${siteName} is due today (${fmtDate(action.due_on)}).`,
      '',
      `Priority: ${PRIORITY_LABEL[action.priority] || action.priority}`,
      `To close it, add a note${action.priority === 'high' ? ' and a photo of the fix' : ''}.`,
      link ? `Open the action: ${link}` : null,
    ].filter((l) => l !== null).join('\n'),
  };
}

// "Overdue: Stockroom tidy at Riverside (due Oct 13)" to the site manager (R4).
function actionOverdueEmail({ action, siteName, assigneeName, link }) {
  return {
    kind: 'action_overdue',
    subject: `Overdue: ${action.title} at ${siteName} (due ${fmtDateShort(action.due_on)})`,
    body: [
      `Corrective action ${action.number} “${action.title}” at ${siteName} was due ${fmtDate(action.due_on)} and is still open.`,
      '',
      `Priority: ${PRIORITY_LABEL[action.priority] || action.priority}`,
      `Assigned to: ${assigneeName || 'Unassigned'}`,
      link ? `Open the action: ${link}` : null,
    ].filter((l) => l !== null).join('\n'),
  };
}

// ---- queue and deliver --------------------------------------------------------

// provider: optional { name, send: async ({ to, subject, body, kind }) => void }.
function createOutbox({ db, clock, provider = null, log = () => {} }) {
  const pending = new Set();

  // Write one email to the outbox (status "queued"). Call it inside the same
  // transaction as the change that causes it. Never throws.
  function queue(actorId, { kind, to_email: to, subject, body, data }) {
    try {
      if (!to) throw new Error('No recipient email address.');
      const id = repo.nextNotificationId(db);
      db.run("INSERT INTO notification (id, kind, to_email, subject, body, status, error) VALUES (?, ?, ?, ?, ?, 'queued', NULL)",
        id, kind, to, subject, body);
      repo.addEvent(db, clock, actorId, 'notification.queued', { notification_id: id, kind, to_email: to, subject, ...(data || {}) });
      return id;
    } catch (e) {
      log(`outbox: could not queue ${kind} email: ${e.message}`);
      try { repo.addEvent(db, clock, actorId, 'notification.not_queued', { kind, to_email: to || null, subject, error: e.message }); } catch { /* ignore */ }
      return null;
    }
  }

  function setStatus(id, status, error) {
    try {
      db.run('UPDATE notification SET status = ?, error = ? WHERE id = ?', status, error || null, id);
      repo.addEvent(db, clock, null, `notification.${status}`, { notification_id: id, ...(error ? { error } : {}) });
    } catch (e) { log(`outbox: could not update ${id}: ${e.message}`); }
  }

  // Send queued emails. With no provider they are marked "logged" straight
  // away; with one, each is sent in the background and marked sent or failed.
  function deliver(ids) {
    for (const id of ids || []) {
      if (!id) continue;
      const n = repo.notification(db, id);
      if (!n || n.status !== 'queued') continue;
      if (!provider) { setStatus(id, 'logged', null); continue; }
      const p = (async () => {
        try {
          await provider.send({ to: n.to_email, subject: n.subject, body: n.body, kind: n.kind });
          setStatus(id, 'sent', null);
        } catch (e) {
          setStatus(id, 'failed', String((e && e.message) || e).slice(0, 500));
        }
      })();
      pending.add(p);
      p.finally(() => pending.delete(p));
    }
  }

  // Anything left "queued" (for example after a restart) is delivered.
  function deliverQueued() {
    const ids = db.all("SELECT id FROM notification WHERE status = 'queued' ORDER BY CAST(SUBSTR(id, 3) AS INTEGER)").map((r) => r.id);
    deliver(ids);
    return ids.length;
  }

  async function idle() { while (pending.size) await Promise.allSettled([...pending]); }

  return { queue, deliver, deliverQueued, idle, providerName: provider ? (provider.name || 'custom') : null };
}

module.exports = {
  createOutbox, actionCreatedEmail, repeatFailureEmail, inspectionMissedEmail, actionDueTodayEmail, actionOverdueEmail,
};
