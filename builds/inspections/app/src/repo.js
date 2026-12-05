'use strict';
const { newId } = require('./util');

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

const personRow = (r) => r && { ...r, site_ids: parse(r.site_ids, []), active: Boolean(r.active) };
const templateRow = (r) => r && { ...r, sections: parse(r.sections, []) };
const inspectionRow = (r) => r && { ...r, signature: parse(r.signature, null) };
const answerRow = (r) => r && { ...r, not_applicable: Boolean(r.not_applicable), failed: Boolean(r.failed), photos: parse(r.photos, []) };
const actionRow = (r) => r && { ...r, done_photos: parse(r.done_photos, []) };
const scheduleRow = (r) => r && { ...r, active: Boolean(r.active) };

const getSettings = (db) => db.get('SELECT * FROM settings WHERE id = 1') || null;

const people = (db) => db.all('SELECT * FROM person ORDER BY name').map(personRow);
const person = (db, id) => personRow(db.get('SELECT * FROM person WHERE id = ?', id));
const personByEmail = (db, email) => personRow(db.get('SELECT * FROM person WHERE email = ? COLLATE NOCASE', String(email || '').trim()));

const sites = (db) => db.all('SELECT * FROM site ORDER BY name').map((r) => ({ ...r }));
const site = (db, id) => { const r = db.get('SELECT * FROM site WHERE id = ?', id); return r ? { ...r } : null; };

const templateVersions = (db, id) => db.all('SELECT * FROM template WHERE id = ? ORDER BY version DESC', id).map(templateRow);
const templateVersion = (db, id, v) => templateRow(db.get('SELECT * FROM template WHERE id = ? AND version = ?', id, Number(v)));
const publishedVersion = (db, id) => templateRow(db.get("SELECT * FROM template WHERE id = ? AND status = 'published' ORDER BY version DESC LIMIT 1", id));
const draftVersion = (db, id) => templateRow(db.get("SELECT * FROM template WHERE id = ? AND status = 'draft' ORDER BY version DESC LIMIT 1", id));
const publishedTemplates = (db) => db.all("SELECT * FROM template WHERE status = 'published' ORDER BY name").map(templateRow);
const templateIds = (db) => db.all('SELECT DISTINCT id FROM template').map((r) => r.id);

const inspections = (db) => db.all('SELECT * FROM inspection ORDER BY CAST(SUBSTR(number, 3) AS INTEGER) DESC').map(inspectionRow);
const inspectionByNumber = (db, n) => inspectionRow(db.get('SELECT * FROM inspection WHERE number = ? OR id = ?', String(n), String(n)));

function answersMap(db, inspectionId) {
  const m = {};
  for (const r of db.all('SELECT * FROM answer WHERE inspection_id = ?', inspectionId)) m[r.question_id] = answerRow(r);
  return m;
}

function upsertAnswer(db, a) {
  db.run(
    `INSERT INTO answer (inspection_id, question_id, value, not_applicable, failed, note, photos)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(inspection_id, question_id) DO UPDATE SET
       value = excluded.value, not_applicable = excluded.not_applicable, failed = excluded.failed,
       note = excluded.note, photos = excluded.photos`,
    a.inspection_id, a.question_id, a.value ?? null, a.not_applicable ? 1 : 0, a.failed ? 1 : 0,
    a.note ?? null, JSON.stringify(a.photos || []),
  );
}

const actionsForInspection = (db, inspectionId) => db.all('SELECT * FROM action WHERE inspection_id = ? ORDER BY number', inspectionId).map(actionRow);
const openActionsAtSite = (db, siteId) => db.all("SELECT * FROM action WHERE site_id = ? AND status = 'open'", siteId).map(actionRow);
const actions = (db) => db.all('SELECT * FROM action ORDER BY CAST(SUBSTR(number, 3) AS INTEGER)').map(actionRow);
const actionByNumber = (db, n) => actionRow(db.get('SELECT * FROM action WHERE number = ? OR id = ?', String(n), String(n)));
const inspectionById = (db, id) => inspectionRow(db.get('SELECT * FROM inspection WHERE id = ?', id));

const failedQuestionIds = (db, inspectionId) => db.all('SELECT question_id FROM answer WHERE inspection_id = ? AND failed = 1', inspectionId).map((r) => r.question_id);

// R7: the previous completed inspection from the same template at the same
// site. For a completed inspection, "previous" means completed before it; for
// one still open, it is the latest completed one.
function previousCompletedInspection(db, insp) {
  const n = Number(String(insp.number).slice(2)) || 0;
  if (insp.status === 'completed' && insp.completed_at) {
    return inspectionRow(db.get(
      `SELECT * FROM inspection WHERE template_id = ? AND site_id = ? AND status = 'completed' AND id <> ?
         AND (completed_at < ? OR (completed_at = ? AND CAST(SUBSTR(number, 3) AS INTEGER) < ?))
       ORDER BY completed_at DESC, CAST(SUBSTR(number, 3) AS INTEGER) DESC LIMIT 1`,
      insp.template_id, insp.site_id, insp.id, insp.completed_at, insp.completed_at, n,
    ));
  }
  return inspectionRow(db.get(
    `SELECT * FROM inspection WHERE template_id = ? AND site_id = ? AND status = 'completed' AND id <> ?
     ORDER BY completed_at DESC, CAST(SUBSTR(number, 3) AS INTEGER) DESC LIMIT 1`,
    insp.template_id, insp.site_id, insp.id,
  ));
}

// Notifications (the outbox). The section 5 row has no timestamp, so the
// time comes from its append-only "notification.queued" event.
const notificationRow = (r) => r && { ...r };
function notifications(db, { kind, status, to } = {}) {
  const where = [];
  const p = [];
  if (kind) { where.push('n.kind = ?'); p.push(kind); }
  if (status) { where.push('n.status = ?'); p.push(status); }
  if (to) { where.push('n.to_email = ? COLLATE NOCASE'); p.push(to); }
  return db.all(
    `SELECT n.*, (SELECT e.at FROM event e WHERE e.type = 'notification.queued' AND json_extract(e.data, '$.notification_id') = n.id LIMIT 1) AS queued_at
     FROM notification n ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY CAST(SUBSTR(n.id, 3) AS INTEGER) DESC`,
    ...p,
  ).map(notificationRow);
}
const notification = (db, id) => notificationRow(db.get('SELECT * FROM notification WHERE id = ?', String(id)));
function nextNotificationId(db) {
  const r = db.get("SELECT MAX(CAST(SUBSTR(id, 3) AS INTEGER)) AS m FROM notification WHERE id LIKE 'N-%'");
  return `N-${String((r && r.m ? Number(r.m) : 0) + 1).padStart(4, '0')}`;
}

function eventsFor(db, key, value) {
  return db.all(`SELECT * FROM event WHERE json_extract(data, '$.${key}') = ? ORDER BY rowid`, value)
    .map((r) => ({ ...r, data: parse(r.data, {}) }));
}

const schedules = (db) => db.all('SELECT * FROM schedule ORDER BY id').map(scheduleRow);
const schedule = (db, id) => scheduleRow(db.get('SELECT * FROM schedule WHERE id = ?', String(id)));
// The most recent inspection a schedule created (by due time).
const lastScheduledInspection = (db, scheduleId) => inspectionRow(db.get('SELECT * FROM inspection WHERE schedule_id = ? ORDER BY due_at DESC LIMIT 1', scheduleId));

function nextNumber(db, table, prefix) {
  const r = db.get(`SELECT MAX(CAST(SUBSTR(number, 3) AS INTEGER)) AS m FROM ${table}`);
  return `${prefix}-${String((r && r.m ? Number(r.m) : 0) + 1).padStart(4, '0')}`;
}

function addEvent(db, clock, actor, type, data) {
  db.run('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)',
    newId('ev'), clock.now().toISOString(), actor || null, type, JSON.stringify(data || {}));
}

module.exports = {
  getSettings, people, person, personByEmail, sites, site, templateVersions, templateVersion, publishedVersion,
  draftVersion, publishedTemplates, templateIds, inspections, inspectionByNumber, answersMap, upsertAnswer,
  actionsForInspection, openActionsAtSite, schedules, schedule, lastScheduledInspection, scheduleRow, actions, actionByNumber, inspectionById, failedQuestionIds,
  previousCompletedInspection, notifications, notification, nextNotificationId, eventsFor, nextNumber, addEvent,
  personRow, templateRow, inspectionRow, answerRow, actionRow,
};
