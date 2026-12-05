import { today, settings } from './db.js';
import { addDays, diffDays, localDateOf, monthRange, isYmd } from './dates.js';
import { woRows, overdueDays, PRI_RANK } from './core.js';

const tzOf = (db) => settings(db).time_zone;
export const createdIn = (db, from, to) => woRows(db).filter(w => { const d = localDateOf(w.created_at, tzOf(db)); return d >= from && d <= to; }).sort((a, b) => (a.number < b.number ? -1 : 1));

export function openByPriority(db) {
  const out = { high: 0, medium: 0, low: 0 };
  for (const w of woRows(db, "w.status != 'done'")) out[w.priority]++;
  return out;
}
export function overdue(db) { const t = today(db); return woRows(db, "w.status != 'done' AND w.due_on < ?", [t]).map(w => ({ ...w, days: overdueDays(w, t) })).sort((a, b) => b.days - a.days); }

// Time to complete = calendar days from the created date to the completed date (org time zone), for work completed in the last 30 days.
export function timeToComplete(db, days = 30) {
  const t = today(db), from = addDays(t, -days), tz = tzOf(db);
  const rows = woRows(db, "w.status = 'done'").map(w => ({ ...w, done_on: localDateOf(w.completed_at, tz), days: diffDays(localDateOf(w.created_at, tz), localDateOf(w.completed_at, tz)) }))
    .filter(w => w.done_on >= from && w.done_on <= t).sort((a, b) => (a.number < b.number ? -1 : 1));
  const avg = rows.length ? rows.reduce((s, r) => s + r.days, 0) / rows.length : null;
  return { from, to: t, rows, avg };
}

// Preventive compliance = preventive work orders due in the period completed on or before due_on ÷ preventive work orders due in the period.
export function pmCompliance(db, from, to) {
  const tz = tzOf(db);
  const due = woRows(db, 'w.schedule_id IS NOT NULL AND w.due_on >= ? AND w.due_on <= ?', [from, to]).map(w => ({ ...w, on_time: w.status === 'done' && localDateOf(w.completed_at, tz) <= w.due_on }));
  const onTime = due.filter(w => w.on_time).length;
  const bySchedule = {};
  for (const w of due) { const k = w.schedule_title || w.schedule_id; (bySchedule[k] ||= { schedule: k, due: 0, on_time: 0 }); bySchedule[k].due++; if (w.on_time) bySchedule[k].on_time++; }
  return { from, to, due: due.length, onTime, pct: due.length ? Math.round((onTime / due.length) * 100) : null, rows: due, bySchedule: Object.values(bySchedule).sort((a, b) => (a.schedule < b.schedule ? -1 : 1)) };
}

// Cost (parts) and time by asset and by location for work orders created in the period; every location and asset is listed, even at $0.
export function costs(db, from, to) {
  const wos = createdIn(db, from, to);
  const locs = db.prepare('SELECT * FROM location ORDER BY name').all().map(l => ({ name: l.name, cents: 0, minutes: 0, id: l.id }));
  const assets = db.prepare('SELECT a.*, l.name AS location_name FROM asset a JOIN location l ON l.id = a.location_id ORDER BY l.name, a.name').all().map(a => ({ name: a.name, location: a.location_name, id: a.id, cents: 0, minutes: 0 }));
  for (const w of wos) {
    const l = locs.find(x => x.id === w.location_id); l.cents += w.parts_cents; l.minutes += w.minutes;
    const a = assets.find(x => x.id === w.asset_id); if (a) { a.cents += w.parts_cents; a.minutes += w.minutes; }
  }
  return { locs, assets };
}

const esc = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const toCsv = (header, rows) => [header, ...rows].map(r => r.map(esc).join(',')).join('\r\n') + '\r\n';
export function workOrdersCsv(db, from, to) {
  const tz = tzOf(db);
  return toCsv(['number', 'title', 'location', 'asset', 'priority', 'assignee', 'status', 'created', 'due', 'completed', 'minutes', 'parts_cost', 'request_number', 'schedule'],
    createdIn(db, from, to).map(w => [w.number, w.title, w.location_name, w.asset_name || '', w.priority, w.assignee_name || '', w.status, localDateOf(w.created_at, tz), w.due_on, w.completed_at ? localDateOf(w.completed_at, tz) : '', w.minutes, (w.parts_cents / 100).toFixed(2), w.request_number || '', w.schedule_title || '']));
}
export function complianceCsv(db, from, to) {
  const c = pmCompliance(db, from, to);
  return toCsv(['schedule', 'due_in_period', 'completed_on_time', 'compliance_percent'], c.bySchedule.map(s => [s.schedule, s.due, s.on_time, Math.round((s.on_time / s.due) * 100)]));
}
export function parseRange(db, q) {
  const t = today(db);
  if (isYmd(q.get('from')) && isYmd(q.get('to'))) return [q.get('from'), q.get('to')];
  const ym = /^\d{4}-\d{2}$/.test(q.get('month') || '') ? q.get('month') : t.slice(0, 7);
  return monthRange(ym);
}
export { PRI_RANK };
