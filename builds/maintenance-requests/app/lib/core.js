import { id, token, nowIso, today, settings, nextNumber, logEvent, queueEmail, tx } from './db.js';
import { addDays, diffDays, dowDate, isYmd } from './dates.js';

export class UserError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const BASE = () => process.env.BASE_URL || `http://localhost:${process.env.PORT || 4101}`;
export const statusUrl = (r) => `${BASE()}/s/${r.status_token}`;
export const PRI_RANK = { high: 0, medium: 1, low: 2 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- Requests (R1) ----------
export function createRequest(db, input) {
  const loc = db.prepare('SELECT * FROM location WHERE id = ?').get(input.location_id || '');
  if (!loc) throw new UserError('Choose a location.');
  let asset = null;
  if (input.asset_id) {
    asset = db.prepare('SELECT * FROM asset WHERE id = ? AND location_id = ?').get(input.asset_id, loc.id);
    if (!asset) throw new UserError('That equipment is not at this location.');
    if (!asset.active) throw new UserError('This equipment is no longer in service. Report a problem with the location instead.');
  }
  const title = String(input.title || '').trim();
  if (title.length < 5 || title.length > 120) throw new UserError('The title must be 5 to 120 characters.');
  const name = String(input.requester_name || '').trim();
  if (!name) throw new UserError('Enter your name.');
  const email = String(input.requester_email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new UserError('Enter a valid email address.');
  return tx(db, () => {
    const r = { id: id('req'), number: nextNumber(db, 'REQ'), location_id: loc.id, asset_id: asset?.id || null, title, description: String(input.description || '').trim(), photos: JSON.stringify(input.photos || []),
      requester_name: name, requester_email: email, status_token: token(), status: 'new', created_at: nowIso(db) };
    db.prepare(`INSERT INTO request (id, number, location_id, asset_id, title, description, photos, requester_name, requester_email, status_token, status, created_at)
      VALUES (@id, @number, @location_id, @asset_id, @title, @description, @photos, @requester_name, @requester_email, @status_token, @status, @created_at)`).run(r);
    logEvent(db, 'requester:' + email, 'request.created', { number: r.number });
    queueEmail(db, 'request_received', email, `We got your request: ${title} (${r.number})`, `Hi ${name},\n\nWe got your request "${title}" (${r.number}). Follow its status here: ${statusUrl(r)}\n`);
    return r;
  });
}

// ---------- Work order queries ----------
export function woRows(db, where = '1=1', params = []) {
  return db.prepare(`SELECT w.*, l.name AS location_name, a.name AS asset_name, p.name AS assignee_name,
      (SELECT COALESCE(SUM(minutes),0) FROM time_entry t WHERE t.work_order_id = w.id) AS minutes,
      (SELECT COALESCE(SUM(quantity*unit_cost_cents),0) FROM part_used u WHERE u.work_order_id = w.id) AS parts_cents,
      r.number AS request_number, s.title AS schedule_title
    FROM work_order w JOIN location l ON l.id = w.location_id LEFT JOIN asset a ON a.id = w.asset_id LEFT JOIN person p ON p.id = w.assignee_id
    LEFT JOIN request r ON r.id = w.request_id LEFT JOIN schedule s ON s.id = w.schedule_id WHERE ${where}`).all(...params);
}
export function overdueDays(wo, t) { return wo.status !== 'done' && t > wo.due_on ? diffDays(wo.due_on, t) : 0; }
export function sortWos(list, t) {
  return list.sort((a, b) => {
    const oa = overdueDays(a, t) > 0 ? 0 : 1, ob = overdueDays(b, t) > 0 ? 0 : 1;
    if (oa !== ob) return oa - ob;
    if (PRI_RANK[a.priority] !== PRI_RANK[b.priority]) return PRI_RANK[a.priority] - PRI_RANK[b.priority];
    if (a.due_on !== b.due_on) return a.due_on < b.due_on ? -1 : 1;
    return a.number < b.number ? -1 : 1;
  });
}
export const TABS = ['mine', 'open', 'overdue', 'on_hold', 'done'];
export function listTab(db, tab, me) {
  const t = today(db);
  let rows;
  if (tab === 'mine') rows = woRows(db, "w.assignee_id = ? AND w.status != 'done'", [me.id]);
  else if (tab === 'open') rows = woRows(db, "w.status IN ('open','in_progress')");
  else if (tab === 'overdue') rows = woRows(db, "w.status != 'done' AND w.due_on < ?", [t]);
  else if (tab === 'on_hold') rows = woRows(db, "w.status = 'on_hold'");
  else rows = woRows(db, "w.status = 'done'").sort((a, b) => (a.completed_at < b.completed_at ? 1 : -1));
  return tab === 'done' ? rows : sortWos(rows, t);
}
export const getWo = (db, number) => woRows(db, 'w.number = ?', [number])[0];
export const money = (c) => '$' + (c / 100).toFixed(2);

// Asset history: recent work orders with totals.
export function assetHistory(db, assetId) {
  const rows = woRows(db, 'w.asset_id = ?', [assetId]).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return { rows, minutes: rows.reduce((s, r) => s + r.minutes, 0), parts_cents: rows.reduce((s, r) => s + r.parts_cents, 0) };
}

export { addDays, dowDate, isYmd, settings, today };
