import { newId } from './util.js';
import { nowIso } from './clock.js';

// R10: every change writes an event. Rows are append-only (enforced by triggers).
export function logEvent(db, actor, type, data = {}) {
  db.prepare('INSERT INTO Event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
    .run(newId('evt'), nowIso(), actor, type, JSON.stringify(data));
}

export function actorOf(viewer) {
  if (!viewer || viewer.type === 'visitor') return 'visitor';
  return `${viewer.type}:${viewer.id}`;
}
