// Shared rule helpers for Phase 2: rule errors, numbering, R6 component reconciliation, message checks.
import { getState, setState } from './db.js';
import { listUpdates, listMaintenances, setComponentStatus, getComponent } from './model.js';
import { worstStatus } from './status.js';

// kind 'invalid': bad input from a form (shown as an alert, the form is kept).
// kind 'forbidden': the current state or role does not allow the action (HTTP 403).
// kind 'not_found': the record does not exist (HTTP 404).
export class RuleError extends Error {
  constructor(message, kind = 'invalid') {
    super(message);
    this.kind = kind;
  }
}
export const invalid = (m) => new RuleError(m, 'invalid');
export const forbidden = (m) => new RuleError(m, 'forbidden');
export const notFound = (m) => new RuleError(m, 'not_found');

// Sequential numbers (INC-0015, M-0004). Counters live in app_state and are set by the seed.
export function nextNumber(db, kind) {
  const key = kind === 'incident' ? 'next_incident_number' : 'next_maintenance_number';
  const prefix = kind === 'incident' ? 'INC' : 'M';
  const table = kind === 'incident' ? 'incidents' : 'maintenances';
  let n = Number(getState(db, key, '0')) || 0;
  // Never reuse a number, even if the counter is missing or behind.
  for (const row of db.prepare(`SELECT number FROM ${table}`).all()) {
    const m = String(row.number).match(/(\d+)$/);
    if (m && Number(m[1]) >= n) n = Number(m[1]) + 1;
  }
  if (n < 1) n = 1;
  setState(db, key, n + 1);
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

// R4: 10 to 2,000 characters (counted as characters, after trimming).
export function checkMessage(raw) {
  const message = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  const len = [...message].length;
  if (len < 10) throw invalid(`The message needs at least 10 characters (it has ${len}).`);
  if (len > 2000) throw invalid(`The message can be at most 2,000 characters (it has ${len}).`);
  return message;
}

export const OPEN_INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring'];
export const FLOW = ['investigating', 'identified', 'monitoring', 'resolved'];

// What each open incident and in-progress maintenance currently says about a component.
// An open incident's claim is the status set by its latest published update that names the component.
export function componentClaims(db, componentId, { excludeIncidentId = null } = {}) {
  const claims = [];
  const open = db
    .prepare(`SELECT * FROM incidents WHERE status IN ('investigating','identified','monitoring') ORDER BY started_at`)
    .all();
  for (const inc of open) {
    if (inc.id === excludeIncidentId) continue;
    for (const u of listUpdates(db, inc.id)) {
      const cs = u.component_statuses.find((x) => x.component_id === componentId);
      if (cs) {
        claims.push({ source: 'incident', id: inc.id, number: inc.number, status: cs.status });
        break;
      }
    }
  }
  for (const m of listMaintenances(db, ['in_progress'])) {
    if (m.components.includes(componentId)) claims.push({ source: 'maintenance', id: m.id, number: m.number, status: 'under_maintenance' });
  }
  return claims;
}

// R6 and section 13: a component shows the worst status still set by open incidents and in-progress
// maintenance, or operational when nothing affects it any more. Writes a StatusChange row (R2) only
// when the status actually changes. Returns the resulting status.
export function reconcileComponent(db, componentId, { at, actor, incidentId = null, maintenanceId = null }) {
  if (!getComponent(db, componentId)) return null;
  const claims = componentClaims(db, componentId);
  const status = claims.length ? worstStatus(claims.map((c) => c.status)) : 'operational';
  setComponentStatus(db, { componentId, status, at, actor, incidentId, maintenanceId });
  return status;
}
