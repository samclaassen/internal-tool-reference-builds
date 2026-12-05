// Data access shared by routes, seed and tests.
import crypto from 'node:crypto';
import { toIso, fromIso } from './time.js';
import { toTimeline } from './status.js';
import { getState, setState } from './db.js';

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(5).toString('hex')}`;
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function parseJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

// ---------- Settings ----------
export function getSettings(db) {
  return (
    db.prepare('SELECT * FROM settings WHERE id = 1').get() || {
      id: 1,
      page_name: 'Status',
      company_name: 'Company',
      logo: null,
      time_zone: 'America/Chicago',
      support_url: null,
      from_email: null,
    }
  );
}

// ---------- Team ----------
export function listTeam(db) {
  return db.prepare('SELECT * FROM team_members ORDER BY active DESC, name COLLATE NOCASE').all();
}
export function getMember(db, id) {
  return db.prepare('SELECT * FROM team_members WHERE id = ?').get(id);
}
export function getMemberByEmail(db, email) {
  return db.prepare('SELECT * FROM team_members WHERE email = ? COLLATE NOCASE').get(email);
}
export function countActiveAdmins(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM team_members WHERE role = 'admin' AND active = 1").get().n;
}

// ---------- Groups and components ----------
export function listGroups(db) {
  return db.prepare('SELECT * FROM component_groups ORDER BY position, name').all();
}
export function getGroup(db, id) {
  return db.prepare('SELECT * FROM component_groups WHERE id = ?').get(id);
}
export function listComponents(db, { includeHidden = true } = {}) {
  const where = includeHidden ? '' : 'WHERE c.hidden = 0';
  return db
    .prepare(
      `SELECT c.* FROM components c LEFT JOIN component_groups g ON g.id = c.group_id ${where}
       ORDER BY CASE WHEN c.group_id IS NULL THEN 0 ELSE 1 END, g.position, c.position, c.name`,
    )
    .all();
}
export function getComponent(db, id) {
  return db.prepare('SELECT * FROM components WHERE id = ?').get(id);
}

export function componentTimeline(db, componentId) {
  return toTimeline(
    db.prepare('SELECT status, at FROM status_changes WHERE component_id = ? ORDER BY at, rowid').all(componentId),
  );
}

// R2: the only way component statuses change. Appends a StatusChange row when the status differs.
export function setComponentStatus(db, { componentId, status, at, actor, incidentId = null, maintenanceId = null }) {
  const c = getComponent(db, componentId);
  if (!c) throw new Error(`Unknown component ${componentId}`);
  if (c.status === status) return false;
  db.prepare('UPDATE components SET status = ? WHERE id = ?').run(status, componentId);
  db.prepare(
    'INSERT INTO status_changes (id, component_id, status, at, incident_id, maintenance_id, actor) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(newId('sc'), componentId, status, toIso(at), incidentId, maintenanceId, actor);
  return true;
}

export function recordInitialStatus(db, { componentId, status = 'operational', at, actor }) {
  db.prepare(
    'INSERT INTO status_changes (id, component_id, status, at, incident_id, maintenance_id, actor) VALUES (?, ?, ?, ?, NULL, NULL, ?)',
  ).run(newId('sc'), componentId, status, toIso(at), actor);
}

// ---------- Incidents ----------
export function getIncidentByNumber(db, number) {
  return db.prepare('SELECT * FROM incidents WHERE number = ? COLLATE NOCASE').get(number);
}

export function listPublishedIncidents(db) {
  return db.prepare("SELECT * FROM incidents WHERE status != 'draft' ORDER BY started_at DESC").all();
}

export function listUpdates(db, incidentId, { publishedOnly = true } = {}) {
  const filter = publishedOnly ? 'AND published_at IS NOT NULL' : '';
  return db
    .prepare(`SELECT * FROM incident_updates WHERE incident_id = ? ${filter} ORDER BY published_at DESC, rowid DESC`)
    .all(incidentId)
    .map((u) => ({ ...u, component_statuses: parseJson(u.component_statuses, []) }));
}

export function incidentComponentIds(updates) {
  const ids = new Set();
  for (const u of updates) for (const cs of u.component_statuses) ids.add(cs.component_id);
  return ids;
}

// Published incidents in the shape used by componentHistory().
export function incidentsForBars(db) {
  return listPublishedIncidents(db).map((inc) => ({
    number: inc.number,
    title: inc.title,
    startedAt: fromIso(inc.started_at),
    resolvedAt: fromIso(inc.resolved_at),
    componentIds: incidentComponentIds(listUpdates(db, inc.id)),
  }));
}

// ---------- Maintenance ----------
export function listMaintenances(db, statuses) {
  const rows = statuses
    ? db
        .prepare(`SELECT * FROM maintenances WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY starts_at`)
        .all(...statuses)
    : db.prepare('SELECT * FROM maintenances ORDER BY starts_at').all();
  return rows.map((m) => ({ ...m, components: parseJson(m.components, []) }));
}

// Section 13: open incidents and in-progress maintenance that still affect a component.
export function openWorkAffecting(db, componentId) {
  const open = db
    .prepare("SELECT * FROM incidents WHERE status IN ('investigating','identified','monitoring')")
    .all()
    .filter((inc) => incidentComponentIds(listUpdates(db, inc.id)).has(componentId));
  const maint = listMaintenances(db, ['in_progress']).filter((m) => m.components.includes(componentId));
  return { incidents: open, maintenances: maint };
}

export function componentHasHistory(db, componentId) {
  const inUpdates = db
    .prepare('SELECT component_statuses FROM incident_updates')
    .all()
    .some((u) => parseJson(u.component_statuses, []).some((cs) => cs.component_id === componentId));
  const inMaint = listMaintenances(db).some((m) => m.components.includes(componentId));
  const inTemplates = db
    .prepare('SELECT components FROM templates')
    .all()
    .some((t) => parseJson(t.components, []).some((cs) => cs.component_id === componentId));
  return inUpdates || inMaint || inTemplates;
}

// ---------- Events (R12, append-only) ----------
export function writeEvent(db, { at, actor, type, data = {} }) {
  db.prepare('INSERT INTO events (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)').run(
    newId('ev'),
    toIso(at),
    actor,
    type,
    JSON.stringify(data),
  );
}

// Notifications (outbox) live in outbox.js.

// ---------- Base URL for links in emails and feeds ----------
// BASE_URL wins. Otherwise the app remembers the origin of trusted requests (see app.js), so emails
// written by the every-minute job carry the same links as emails written during a request.
export function getBaseUrl(db, env = process.env) {
  return (env.BASE_URL || getState(db, 'base_url', null) || `http://localhost:${env.PORT || 3100}`).replace(/\/+$/, '');
}
export function rememberBaseUrl(db, url) {
  if (getState(db, 'base_url', null) !== url) setState(db, 'base_url', url);
}
