// Section 7 maintenance actions and the every-minute job (R7). With notify on, subscribers of the
// maintenance's components are emailed through the outbox when it is scheduled, 1 hour before it
// starts, when it starts and completes, and (if they had been told) when it is cancelled.
import { transaction } from './db.js';
import { getComponent, listMaintenances, newId, parseJson, writeEvent } from './model.js';
import { toIso, fromIso, formatWindow } from './time.js';
import { notifyMaintenance } from './notify.js';
import { invalid, forbidden, notFound, nextNumber, reconcileComponent } from './rules.js';

export const SCHEDULE_ACTOR = 'schedule';
export const REMINDER_MINUTES = 60;

export const MAINTENANCE_LABELS = { scheduled: 'Scheduled', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };

export function getMaintenance(db, id) {
  const m = db.prepare('SELECT * FROM maintenances WHERE id = ?').get(id);
  return m ? { ...m, components: parseJson(m.components, []) } : null;
}

export function getMaintenanceByNumber(db, number) {
  const m = db.prepare('SELECT * FROM maintenances WHERE number = ? COLLATE NOCASE').get(String(number));
  return m ? { ...m, components: parseJson(m.components, []) } : null;
}

function cleanTitle(raw) {
  const title = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!title) throw invalid('Enter a title.');
  if ([...title].length > 200) throw invalid('The title can be at most 200 characters.');
  return title;
}

function cleanMessage(raw) {
  const message = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if ([...message].length > 2000) throw invalid('The message can be at most 2,000 characters.');
  return message;
}

function cleanComponents(db, ids) {
  const out = [];
  for (const id of ids || []) {
    if (!id || out.includes(id)) continue;
    const c = getComponent(db, id);
    if (!c) throw invalid('One of the components does not exist.');
    if (c.hidden) throw invalid(`"${c.name}" is hidden from the public page and can't be part of maintenance.`);
    out.push(id);
  }
  if (!out.length) throw invalid('Choose at least one component for the maintenance.');
  return out;
}

function checkWindow(startsAt, endsAt) {
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) throw invalid('Enter a start and an end date and time.');
  if (endsAt <= startsAt) throw invalid('The end time must be after the start time.');
}

const componentNames = (db, ids) => ids.map((id) => getComponent(db, id)?.name || id);

// ---------- Schedule maintenance -> scheduled ----------
export function scheduleMaintenance(db, { member, now, input }) {
  return transaction(db, () => {
    const title = cleanTitle(input.title);
    const message = cleanMessage(input.message);
    const components = cleanComponents(db, input.components);
    checkWindow(input.startsAt, input.endsAt);
    if (input.endsAt <= now) throw invalid('The maintenance window has already ended. Choose an end time in the future.');
    const notify = input.notify ? 1 : 0;
    const id = newId('mnt');
    const number = nextNumber(db, 'maintenance');
    db.prepare(
      `INSERT INTO maintenances (id, number, title, message, starts_at, ends_at, components, status, notify)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?)`,
    ).run(id, number, title, message, toIso(input.startsAt), toIso(input.endsAt), JSON.stringify(components), notify);
    const emails = notify ? notifyMaintenance(db, { maintenanceId: id, kind: 'scheduled', now }) : 0;
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'maintenance.scheduled',
      data: {
        maintenance: number,
        maintenance_id: id,
        title,
        starts_at: toIso(input.startsAt),
        ends_at: toIso(input.endsAt),
        components: componentNames(db, components),
        notify: !!notify,
        emails,
      },
    });
    return getMaintenance(db, id);
  });
}

// ---------- Edit: everything while scheduled; title, message and end time while in progress ----------
export function updateMaintenance(db, id, { member, now, input }) {
  return transaction(db, () => {
    const m = getMaintenance(db, id);
    if (!m) throw notFound('That maintenance does not exist.');
    if (m.status === 'completed' || m.status === 'cancelled') throw forbidden(`${m.number} is ${m.status} and can't be changed.`);
    const title = cleanTitle(input.title);
    const message = cleanMessage(input.message);
    const before = { title: m.title, message: m.message, starts_at: m.starts_at, ends_at: m.ends_at, components: m.components, notify: !!m.notify };
    let after;
    if (m.status === 'scheduled') {
      const components = cleanComponents(db, input.components);
      checkWindow(input.startsAt, input.endsAt);
      if (input.endsAt <= now) throw invalid('The maintenance window would already be over. Choose an end time in the future, or cancel it.');
      after = { title, message, starts_at: toIso(input.startsAt), ends_at: toIso(input.endsAt), components, notify: !!input.notify };
    } else {
      // In progress: the start and the components are fixed. An end time moved earlier than now
      // completes the maintenance on the next job run (section 13).
      const startsAt = fromIso(m.starts_at);
      checkWindow(startsAt, input.endsAt);
      after = { title, message, starts_at: m.starts_at, ends_at: toIso(input.endsAt), components: m.components, notify: !!m.notify };
    }
    db.prepare('UPDATE maintenances SET title = ?, message = ?, starts_at = ?, ends_at = ?, components = ?, notify = ? WHERE id = ?').run(
      after.title,
      after.message,
      after.starts_at,
      after.ends_at,
      JSON.stringify(after.components),
      after.notify ? 1 : 0,
      id,
    );
    const from = {};
    const to = {};
    for (const k of Object.keys(after)) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
        from[k] = k === 'components' ? componentNames(db, before[k]) : before[k];
        to[k] = k === 'components' ? componentNames(db, after[k]) : after[k];
      }
    }
    if (Object.keys(to).length) {
      writeEvent(db, { at: now, actor: member.id, type: 'maintenance.updated', data: { maintenance: m.number, maintenance_id: id, from, to } });
    }
    return getMaintenance(db, id);
  });
}

function applyStart(db, m, { now, actor, early }) {
  const res = db.prepare("UPDATE maintenances SET status = 'in_progress' WHERE id = ? AND status = 'scheduled'").run(m.id);
  if (!res.changes) return false;
  if (early && now < fromIso(m.starts_at)) db.prepare('UPDATE maintenances SET starts_at = ? WHERE id = ?').run(toIso(now), m.id);
  const applied = {};
  // A window that is already over when the job first sees it is started and completed in the same run,
  // without flipping the components to under maintenance for zero minutes.
  const alreadyOver = !early && fromIso(m.ends_at) <= now;
  let emails = 0;
  if (!alreadyOver) {
    for (const cid of m.components) applied[getComponent(db, cid)?.name || cid] = reconcileComponent(db, cid, { at: now, actor, maintenanceId: m.id });
    emails = notifyMaintenance(db, { maintenanceId: m.id, kind: 'started', now });
  }
  writeEvent(db, {
    at: now,
    actor,
    type: 'maintenance.started',
    data: { maintenance: m.number, maintenance_id: m.id, title: m.title, early: !!early, applied, emails },
  });
  return true;
}

function applyComplete(db, m, { now, actor, early }) {
  const res = db.prepare("UPDATE maintenances SET status = 'completed' WHERE id = ? AND status = 'in_progress'").run(m.id);
  if (!res.changes) return false;
  if (early && now < fromIso(m.ends_at)) db.prepare('UPDATE maintenances SET ends_at = ? WHERE id = ?').run(toIso(now), m.id);
  // R6: each component returns to operational unless an open incident or other maintenance still affects it.
  const applied = {};
  for (const cid of m.components) applied[getComponent(db, cid)?.name || cid] = reconcileComponent(db, cid, { at: now, actor, maintenanceId: m.id });
  const emails = notifyMaintenance(db, { maintenanceId: m.id, kind: 'completed', now });
  writeEvent(db, {
    at: now,
    actor,
    type: 'maintenance.completed',
    data: { maintenance: m.number, maintenance_id: m.id, title: m.title, early: !!early, applied, emails },
  });
  return true;
}

// ---------- Start early / complete early by hand ----------
export function startMaintenanceNow(db, id, { member, now }) {
  return transaction(db, () => {
    const m = getMaintenance(db, id);
    if (!m) throw notFound('That maintenance does not exist.');
    if (m.status !== 'scheduled') throw forbidden(`${m.number} is ${MAINTENANCE_LABELS[m.status].toLowerCase()}; only scheduled maintenance can be started.`);
    applyStart(db, m, { now, actor: member.id, early: true });
    return getMaintenance(db, id);
  });
}

export function completeMaintenanceNow(db, id, { member, now }) {
  return transaction(db, () => {
    const m = getMaintenance(db, id);
    if (!m) throw notFound('That maintenance does not exist.');
    if (m.status !== 'in_progress') throw forbidden(`${m.number} is ${MAINTENANCE_LABELS[m.status].toLowerCase()}; only maintenance in progress can be completed.`);
    applyComplete(db, m, { now, actor: member.id, early: true });
    return getMaintenance(db, id);
  });
}

// ---------- Cancel: scheduled -> cancelled ----------
export function cancelMaintenance(db, id, { member, now }) {
  return transaction(db, () => {
    const m = getMaintenance(db, id);
    if (!m) throw notFound('That maintenance does not exist.');
    if (m.status !== 'scheduled') throw forbidden(`${m.number} is ${MAINTENANCE_LABELS[m.status].toLowerCase()}; only scheduled maintenance can be cancelled.`);
    db.prepare("UPDATE maintenances SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").run(id);
    const emails = m.notify ? notifyMaintenance(db, { maintenanceId: id, kind: 'cancelled', now }) : 0;
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'maintenance.cancelled',
      data: {
        maintenance: m.number,
        maintenance_id: id,
        title: m.title,
        subscribers_were_told: !!m.notify,
        emails,
      },
    });
    return getMaintenance(db, id);
  });
}

function reminderAlreadyRecorded(db, m) {
  return db
    .prepare("SELECT 1 FROM events WHERE type = 'maintenance.reminder_due' AND json_extract(data, '$.maintenance_id') = ? AND json_extract(data, '$.starts_at') = ?")
    .get(m.id, m.starts_at);
}

// ---------- R7: the every-minute job ----------
// Starts and completes maintenance at its times and emails the 1-hour reminder. Each step only
// happens from the right state (conditional updates inside one transaction), so running the job
// twice, or from two processes at once, changes nothing the second time.
export function runEveryMinuteJob(db, { now, tz = 'America/Chicago' }) {
  return transaction(db, () => {
    const result = { at: toIso(now), started: [], completed: [], reminders: [] };
    for (const m of listMaintenances(db, ['scheduled'])) {
      const start = fromIso(m.starts_at);
      const end = fromIso(m.ends_at);
      if (start > now && start - now <= REMINDER_MINUTES * 60000 && m.notify && !reminderAlreadyRecorded(db, m)) {
        const emails = notifyMaintenance(db, { maintenanceId: m.id, kind: 'reminder', now });
        writeEvent(db, {
          at: now,
          actor: SCHEDULE_ACTOR,
          type: 'maintenance.reminder_due',
          data: {
            maintenance: m.number,
            maintenance_id: m.id,
            title: m.title,
            starts_at: m.starts_at,
            subject: `Starting in 1 hour: ${m.title}`,
            window: formatWindow(start, end, tz),
            emails,
          },
        });
        result.reminders.push(m.number);
      }
      if (start <= now && applyStart(db, m, { now, actor: SCHEDULE_ACTOR, early: false })) result.started.push(m.number);
    }
    for (const m of listMaintenances(db, ['in_progress'])) {
      if (fromIso(m.ends_at) <= now && applyComplete(db, m, { now, actor: SCHEDULE_ACTOR, early: false })) result.completed.push(m.number);
    }
    return result;
  });
}

export function describeJobResult(r) {
  const parts = [];
  if (r.started.length) parts.push(`started ${r.started.join(', ')}`);
  if (r.completed.length) parts.push(`completed ${r.completed.join(', ')}`);
  if (r.reminders.length) parts.push(`1-hour reminder emailed for ${r.reminders.join(', ')}`);
  return parts.length ? `Scheduled job ran: ${parts.join('; ')}.` : 'Scheduled job ran: nothing was due.';
}
