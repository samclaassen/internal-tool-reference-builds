// Section 10 subscriber emails, written to the outbox inside the action's transaction.
// A failure here never blocks the action: the email part runs in its own savepoint and errors are logged.
import { transaction } from './db.js';
import { getSettings, getBaseUrl, getComponent, listUpdates, incidentComponentIds, parseJson } from './model.js';
import { fromIso } from './time.js';
import { enqueueEmail } from './outbox.js';
import { incidentEmail, maintenanceEmail } from './emails.js';
import { recipientsFor, manageUrl, unsubscribeUrl, subscriberHeaders } from './subscribers.js';

function safely(db, label, fn) {
  try {
    return transaction(db, fn);
  } catch (err) {
    console.error(`[notify] ${label} failed; the action went ahead without these emails`, err);
    return 0;
  }
}

const visibleNames = (db, ids) =>
  [...ids]
    .map((id) => getComponent(db, id))
    .filter((c) => c && !c.hidden)
    .map((c) => c.name);

// R9: an update with notify on emails each confirmed subscriber who follows all components or at least
// one component the incident affects, once per update. Returns the number of emails written.
export function notifyIncidentUpdate(db, { incidentId, updateId, now }) {
  return safely(db, `incident update ${updateId}`, () => {
    const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
    const u = db.prepare('SELECT * FROM incident_updates WHERE id = ?').get(updateId);
    if (!inc || !u || !u.notify || !u.published_at) return 0;
    const updates = listUpdates(db, incidentId);
    const affected = incidentComponentIds(updates);
    // Each component with the status this incident currently sets for it (from its latest update naming it).
    const claims = new Map();
    for (const up of updates) for (const cs of up.component_statuses) if (!claims.has(cs.component_id)) claims.set(cs.component_id, cs.status);
    const components = [...affected]
      .map((id) => getComponent(db, id))
      .filter((c) => c && !c.hidden)
      .map((c) => ({ name: c.name, status: u.status === 'resolved' ? null : claims.get(c.id) }));
    const settings = getSettings(db);
    const base = getBaseUrl(db);
    let n = 0;
    for (const s of recipientsFor(db, affected)) {
      const email = incidentEmail({
        settings,
        baseUrl: base,
        number: inc.number,
        title: inc.title,
        status: u.status,
        message: u.message,
        components,
        at: fromIso(u.published_at),
        manageLink: manageUrl(base, s),
        unsubscribeLink: unsubscribeUrl(base, s),
      });
      const id = enqueueEmail(db, {
        kind: u.status === 'resolved' ? 'incident_resolved' : 'incident_update',
        to: s.email,
        subject: email.subject,
        body: email.body,
        headers: subscriberHeaders(base, s),
        ref: `update:${u.id}`,
        at: now,
      });
      if (id) n++;
    }
    return n;
  });
}

// Maintenance emails (scheduled, reminder, started, completed, cancelled), only when notify is on.
// Recipients follow R9 for the maintenance's components; a cancellation goes to the subscribers who
// were sent the "scheduled" email and are still subscribed.
export function notifyMaintenance(db, { maintenanceId, kind, now }) {
  return safely(db, `maintenance ${kind} ${maintenanceId}`, () => {
    const row = db.prepare('SELECT * FROM maintenances WHERE id = ?').get(maintenanceId);
    if (!row || !row.notify) return 0;
    const componentIds = parseJson(row.components, []);
    const m = {
      number: row.number,
      title: row.title,
      message: row.message,
      startsAt: fromIso(row.starts_at),
      endsAt: fromIso(row.ends_at),
      componentNames: visibleNames(db, componentIds),
    };
    let recipients;
    if (kind === 'cancelled') {
      const told = new Set(
        db
          .prepare('SELECT to_email FROM notification_meta WHERE ref = ?')
          .all(`maintenance:${row.id}:scheduled`)
          .map((r) => r.to_email),
      );
      recipients = db
        .prepare('SELECT * FROM subscribers WHERE confirmed_at IS NOT NULL AND unsubscribed_at IS NULL ORDER BY email')
        .all()
        .filter((s) => told.has(s.email));
    } else {
      recipients = recipientsFor(db, componentIds);
    }
    const settings = getSettings(db);
    const base = getBaseUrl(db);
    const ref = kind === 'reminder' ? `maintenance:${row.id}:reminder:${row.starts_at}` : `maintenance:${row.id}:${kind}`;
    let n = 0;
    for (const s of recipients) {
      const email = maintenanceEmail({ settings, baseUrl: base, kind, m, at: now, manageLink: manageUrl(base, s), unsubscribeLink: unsubscribeUrl(base, s) });
      const id = enqueueEmail(db, {
        kind: `maintenance_${kind}`,
        to: s.email,
        subject: email.subject,
        body: email.body,
        headers: subscriberHeaders(base, s),
        ref,
        at: now,
      });
      if (id) n++;
    }
    return n;
  });
}

// Who an incident update would email (for the editor preview).
export function previewRecipientCount(db, componentIds) {
  return recipientsFor(db, componentIds).length;
}
