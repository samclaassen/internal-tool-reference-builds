// Section 7 incident actions with R4 (forward-only flow, message length), R5 (corrections),
// R6 (returning to normal) and R12 (every change writes an event). Updates with notify on are emailed
// to subscribers through the outbox (R9, Phase 3).
import { transaction, IMPACTS } from './db.js';
import { getComponent, listUpdates, incidentComponentIds, newId, parseJson, writeEvent } from './model.js';
import { toIso } from './time.js';
import { STATUS_LABELS } from './status.js';
import { notifyIncidentUpdate } from './notify.js';
import { RuleError, invalid, forbidden, notFound, nextNumber, checkMessage, reconcileComponent, OPEN_INCIDENT_STATUSES, FLOW } from './rules.js';

// Statuses an incident update may set for a component. Under maintenance is set only by maintenance.
export const INCIDENT_COMPONENT_STATUSES = ['operational', 'degraded_performance', 'partial_outage', 'major_outage'];

export function getIncident(db, id) {
  return db.prepare('SELECT * FROM incidents WHERE id = ?').get(id);
}

export function getIncidentByNumber(db, number) {
  return db.prepare('SELECT * FROM incidents WHERE number = ? COLLATE NOCASE').get(String(number));
}

export function getDraftUpdate(db, incidentId) {
  const u = db.prepare('SELECT * FROM incident_updates WHERE incident_id = ? AND published_at IS NULL ORDER BY rowid DESC').get(incidentId);
  return u ? { ...u, component_statuses: parseJson(u.component_statuses, []) } : null;
}

export function isOpen(incident) {
  return OPEN_INCIDENT_STATUSES.includes(incident.status);
}

// This incident's current claim for each component it affects (from its latest update naming it).
export function incidentClaims(db, incidentId) {
  const claims = new Map();
  for (const u of listUpdates(db, incidentId)) {
    for (const cs of u.component_statuses) if (!claims.has(cs.component_id)) claims.set(cs.component_id, cs.status);
  }
  return claims;
}

function cleanTitle(raw) {
  const title = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!title) throw invalid('Enter a title.');
  if ([...title].length > 200) throw invalid('The title can be at most 200 characters.');
  return title;
}

function cleanImpact(raw) {
  const impact = String(raw ?? '');
  if (!IMPACTS.includes(impact)) throw invalid('Choose an impact: none, minor, major or critical.');
  return impact;
}

// [{component_id, status}] -> validated, de-duplicated, only visible components.
export function cleanComponentStatuses(db, entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries || []) {
    if (!e || !e.component_id || !e.status) continue;
    if (seen.has(e.component_id)) continue;
    const c = getComponent(db, e.component_id);
    if (!c) throw invalid('One of the components does not exist.');
    if (c.hidden) throw invalid(`"${c.name}" is hidden from the public page and can't be part of an incident.`);
    if (!INCIDENT_COMPONENT_STATUSES.includes(e.status)) throw invalid(`Choose a valid status for ${c.name}.`);
    seen.add(e.component_id);
    out.push({ component_id: e.component_id, status: e.status });
  }
  return out;
}

const names = (db, entries) =>
  Object.fromEntries(entries.map((e) => [getComponent(db, e.component_id)?.name || e.component_id, e.status]));

function loadForAction(db, incidentId) {
  const inc = getIncident(db, incidentId);
  if (!inc) throw notFound('That incident does not exist.');
  return inc;
}

// ---------- Create (blank or from a template) -> draft ----------
export function createIncident(db, { member, now, input, templateId = null, publish = false }) {
  return transaction(db, () => {
    const title = cleanTitle(input.title);
    const impact = cleanImpact(input.impact || 'minor');
    const status = String(input.status || 'investigating');
    if (!OPEN_INCIDENT_STATUSES.includes(status)) throw invalid('Choose investigating, identified or monitoring for the first update.');
    const message = checkMessage(input.message);
    const components = cleanComponentStatuses(db, input.components);
    const notify = input.notify ? 1 : 0;
    const id = newId('inc');
    const number = nextNumber(db, 'incident');
    db.prepare(
      `INSERT INTO incidents (id, number, title, status, impact, started_at, resolved_at, postmortem, created_by)
       VALUES (?, ?, ?, 'draft', ?, NULL, NULL, NULL, ?)`,
    ).run(id, number, title, impact, member.id);
    db.prepare(
      `INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(newId('upd'), id, status, message, JSON.stringify(components), notify, member.id);
    let template = null;
    if (templateId) template = db.prepare('SELECT name FROM templates WHERE id = ?').get(templateId)?.name || null;
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.created',
      data: { incident: number, title, impact, status, components: names(db, components), notify: !!notify, template },
    });
    if (publish) publishIncident(db, id, { member, now, input: { title, impact, status, message, components, notify: !!notify } });
    return getIncident(db, id);
  });
}

// ---------- Save a draft ----------
export function saveDraft(db, incidentId, { member, now, input }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status !== 'draft') throw forbidden(`${inc.number} is already published; post an update instead.`);
    const title = cleanTitle(input.title);
    const impact = cleanImpact(input.impact);
    const status = String(input.status || 'investigating');
    if (!OPEN_INCIDENT_STATUSES.includes(status)) throw invalid('Choose investigating, identified or monitoring for the first update.');
    const message = checkMessage(input.message);
    const components = cleanComponentStatuses(db, input.components);
    const notify = input.notify ? 1 : 0;
    db.prepare('UPDATE incidents SET title = ?, impact = ? WHERE id = ?').run(title, impact, incidentId);
    const draft = getDraftUpdate(db, incidentId);
    if (draft) {
      db.prepare('UPDATE incident_updates SET status = ?, message = ?, component_statuses = ?, notify = ?, author_id = ? WHERE id = ?').run(
        status,
        message,
        JSON.stringify(components),
        notify,
        member.id,
        draft.id,
      );
    } else {
      db.prepare(
        `INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(newId('upd'), incidentId, status, message, JSON.stringify(components), notify, member.id);
    }
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.draft_saved',
      data: { incident: inc.number, title, impact, status, components: names(db, components), notify: !!notify },
    });
    return getIncident(db, incidentId);
  });
}

// ---------- Publish: draft -> investigating, identified or monitoring ----------
export function publishIncident(db, incidentId, { member, now, input }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status !== 'draft') throw forbidden(`${inc.number} is already published.`);
    const title = cleanTitle(input.title);
    const impact = cleanImpact(input.impact);
    const status = String(input.status || '');
    if (!OPEN_INCIDENT_STATUSES.includes(status)) throw invalid('An incident is published as investigating, identified or monitoring.');
    const message = checkMessage(input.message);
    const components = cleanComponentStatuses(db, input.components);
    const notify = input.notify ? 1 : 0;
    const at = toIso(now);
    db.prepare('UPDATE incidents SET title = ?, impact = ?, status = ?, started_at = ? WHERE id = ?').run(title, impact, status, at, incidentId);
    const draft = getDraftUpdate(db, incidentId);
    let updateId;
    if (draft) {
      updateId = draft.id;
      db.prepare(
        'UPDATE incident_updates SET status = ?, message = ?, component_statuses = ?, notify = ?, published_at = ?, author_id = ? WHERE id = ?',
      ).run(status, message, JSON.stringify(components), notify, at, member.id, draft.id);
    } else {
      updateId = newId('upd');
      db.prepare(
        `INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(updateId, incidentId, status, message, JSON.stringify(components), notify, at, member.id);
    }
    const applied = {};
    for (const cs of components) {
      const result = reconcileComponent(db, cs.component_id, { at: now, actor: member.id, incidentId });
      applied[getComponent(db, cs.component_id).name] = result;
    }
    const emails = notifyIncidentUpdate(db, { incidentId, updateId, now });
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.published',
      data: { incident: inc.number, title, impact, status, message, components: names(db, components), applied, notify: !!notify, emails },
    });
    return getIncident(db, incidentId);
  });
}

// ---------- Post update: open -> open or resolved (R4 forward only) ----------
export function postUpdate(db, incidentId, { member, now, input }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status === 'draft') throw forbidden(`${inc.number} is a draft; publish it first.`);
    if (inc.status === 'resolved') throw forbidden(`${inc.number} is resolved and can't be reopened. Open a new incident instead.`);
    const status = String(input.status || '');
    if (!FLOW.includes(status)) throw invalid('Choose a status for the update.');
    if (FLOW.indexOf(status) < FLOW.indexOf(inc.status)) {
      throw forbidden(`${inc.number} is ${inc.status}; incident statuses move forward only (R4), so it can't go back to ${status}.`);
    }
    const message = checkMessage(input.message);
    const title = input.title !== undefined ? cleanTitle(input.title) : inc.title;
    const impact = input.impact !== undefined ? cleanImpact(input.impact) : inc.impact;
    const notify = input.notify ? 1 : 0;
    const resolving = status === 'resolved';
    let components;
    if (resolving) {
      // Resolving ends this incident's claim on every component it affected (R6).
      const affected = incidentComponentIds(listUpdates(db, incidentId));
      components = [...affected].filter((id) => getComponent(db, id)).map((id) => ({ component_id: id, status: 'operational' }));
    } else {
      components = cleanComponentStatuses(db, input.components);
    }
    const at = toIso(now);
    const updateId = newId('upd');
    db.prepare(
      `INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(updateId, incidentId, status, message, JSON.stringify(components), notify, at, member.id);
    db.prepare('UPDATE incidents SET status = ?, title = ?, impact = ?, resolved_at = ? WHERE id = ?').run(
      status,
      title,
      impact,
      resolving ? at : null,
      incidentId,
    );
    const applied = {};
    for (const cs of components) {
      const result = reconcileComponent(db, cs.component_id, { at: now, actor: member.id, incidentId });
      applied[getComponent(db, cs.component_id).name] = result;
    }
    const emails = notifyIncidentUpdate(db, { incidentId, updateId, now });
    const details = {};
    if (title !== inc.title) details.title = { from: inc.title, to: title };
    if (impact !== inc.impact) details.impact = { from: inc.impact, to: impact };
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: resolving ? 'incident.resolved' : 'incident.updated',
      data: {
        incident: inc.number,
        from_status: inc.status,
        status,
        message,
        components: names(db, components),
        applied,
        notify: !!notify,
        emails,
        ...(Object.keys(details).length ? { changed: details } : {}),
      },
    });
    return getIncident(db, incidentId);
  });
}

export function resolveIncident(db, incidentId, { member, now, message, notify = true }) {
  return postUpdate(db, incidentId, { member, now, input: { status: 'resolved', message, notify } });
}

// ---------- Title and impact of a published incident ----------
export function updateDetails(db, incidentId, { member, now, input }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status === 'draft') throw forbidden(`${inc.number} is a draft; save the draft instead.`);
    const title = cleanTitle(input.title);
    const impact = cleanImpact(input.impact);
    if (title === inc.title && impact === inc.impact) return inc;
    db.prepare('UPDATE incidents SET title = ?, impact = ? WHERE id = ?').run(title, impact, incidentId);
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.details_changed',
      data: { incident: inc.number, from: { title: inc.title, impact: inc.impact }, to: { title, impact } },
    });
    return getIncident(db, incidentId);
  });
}

// ---------- Delete: drafts only ----------
export function deleteDraft(db, incidentId, { member, now }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status !== 'draft') throw forbidden(`${inc.number} is published, and published incidents can't be deleted.`);
    const draft = getDraftUpdate(db, incidentId);
    db.prepare('DELETE FROM incident_updates WHERE incident_id = ?').run(incidentId);
    db.prepare('DELETE FROM incidents WHERE id = ?').run(incidentId);
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.deleted',
      data: { incident: inc.number, title: inc.title, message: draft?.message ?? null },
    });
    return inc;
  });
}

// ---------- R5: an admin corrects the text of a published update ----------
export function correctUpdate(db, updateId, { member, now, message: raw }) {
  return transaction(db, () => {
    if (!member || member.role !== 'admin') throw forbidden('Only admins can correct published updates.');
    const u = db.prepare('SELECT * FROM incident_updates WHERE id = ?').get(updateId);
    if (!u) throw notFound('That update does not exist.');
    if (!u.published_at) throw forbidden('Drafts are edited in the incident editor, not corrected.');
    const inc = getIncident(db, u.incident_id);
    const message = checkMessage(raw);
    if (message === u.message) return u;
    db.prepare('UPDATE incident_updates SET message = ? WHERE id = ?').run(message, updateId);
    // The original text stays in the activity log (events are append-only).
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'incident.update_corrected',
      data: { incident: inc.number, update_id: updateId, update_status: u.status, original: u.message, corrected: message },
    });
    return { ...u, message };
  });
}

// ---------- Postmortems (Phase 4): Markdown on resolved incidents ----------
export const POSTMORTEM_MAX = 20000;

export function savePostmortem(db, incidentId, { member, now, text: raw }) {
  return transaction(db, () => {
    const inc = loadForAction(db, incidentId);
    if (inc.status !== 'resolved') throw forbidden(`${inc.number} is not resolved yet. Postmortems are added to resolved incidents.`);
    const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
    if ([...text].length > POSTMORTEM_MAX) throw invalid(`The postmortem can be at most ${POSTMORTEM_MAX.toLocaleString('en-US')} characters.`);
    const before = inc.postmortem && inc.postmortem.trim() ? inc.postmortem : null;
    const after = text || null;
    if (before === after) return { incident: inc, change: null };
    db.prepare('UPDATE incidents SET postmortem = ? WHERE id = ?').run(after, incidentId);
    const change = !before ? 'added' : !after ? 'removed' : 'edited';
    // The previous text stays in the activity log (events are append-only).
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: `incident.postmortem_${change}`,
      data: { incident: inc.number, ...(before ? { previous: before } : {}), ...(after ? { postmortem: after } : {}) },
    });
    return { incident: getIncident(db, incidentId), change };
  });
}

// When the postmortem was last added or edited (from the activity log), or null.
export function postmortemAt(db, incidentNumber) {
  const row = db
    .prepare("SELECT MAX(at) AS at FROM events WHERE type IN ('incident.postmortem_added', 'incident.postmortem_edited') AND json_extract(data, '$.incident') = ?")
    .get(incidentNumber);
  return row && row.at ? Date.parse(row.at) : null;
}

// ---------- Dashboard status menu: a person sets a component's status directly ----------
export function setComponentStatusByHand(db, componentId, { member, now, status }) {
  return transaction(db, () => {
    const c = getComponent(db, componentId);
    if (!c) throw notFound('That component does not exist.');
    if (!STATUS_LABELS[status]) throw invalid('Choose a valid status.');
    if (c.status === status) return false;
    db.prepare('UPDATE components SET status = ? WHERE id = ?').run(status, componentId);
    db.prepare(
      'INSERT INTO status_changes (id, component_id, status, at, incident_id, maintenance_id, actor) VALUES (?, ?, ?, ?, NULL, NULL, ?)',
    ).run(newId('sc'), componentId, status, toIso(now), member.id);
    writeEvent(db, {
      at: now,
      actor: member.id,
      type: 'component.status_changed',
      data: { component_id: componentId, component: c.name, from: c.status, to: status },
    });
    return true;
  });
}

export { RuleError };
