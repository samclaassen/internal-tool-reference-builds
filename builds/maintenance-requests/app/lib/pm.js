import { today, settings, logEvent, queueEmail, tx, nowIso } from './db.js';
import { addDays, addInterval, shortDate, localDateOf, isYmd } from './dates.js';
import { UserError, woRows } from './core.js';
import { insertWo, completionHooks } from './actions.js';

const openWoFor = (db, sid) => db.prepare("SELECT * FROM work_order WHERE schedule_id = ? AND status != 'done' ORDER BY due_on DESC").get(sid);

// Section 7 for one schedule on day t. Returns what happened.
export function processSchedule(db, s, t, actor = 'job') {
  const lead = settings(db).pm_lead_days;
  const open = openWoFor(db, s.id);
  if (!open) {
    if (t < addDays(s.next_due_on, -lead)) return null;
    if (db.prepare('SELECT 1 FROM work_order WHERE schedule_id = ? AND due_on = ?').get(s.id, s.next_due_on)) return null; // safe to run twice
    const w = insertWo(db, actor, { title: s.title, location_id: s.location_id, asset_id: s.asset_id, priority: s.priority, assignee_id: s.assignee_id, due_on: s.next_due_on, schedule_id: s.id, checklist_template_id: s.checklist_template_id });
    return { created: w.number };
  }
  if (s.mode !== 'fixed') return null; // after-completion schedules wait for the completion date
  // The occurrence after the open one; if it would be created by now, flag the open work order instead of stacking.
  let next = addInterval(open.due_on, s.every_n, s.every_unit);
  if (t < addDays(next, -lead)) return null;
  for (let guard = 0; guard < 500; guard++) { const after = addInterval(next, s.every_n, s.every_unit); if (t >= addDays(after, -lead)) next = after; else break; }
  const flag = `Next due ${shortDate(next)} too`;
  if (open.next_due_flag === flag) return null;
  db.prepare('UPDATE work_order SET next_due_flag = ? WHERE id = ?').run(flag, open.id);
  logEvent(db, actor, 'work_order.flagged', { number: open.number, flag });
  return { flagged: open.number, flag };
}

// R5: the daily job. Safe to run twice: no stacking, no duplicate work orders, one digest per person per day.
export function runDaily(db, actor = 'job') {
  return tx(db, () => {
    const t = today(db);
    const results = [];
    for (const s of db.prepare('SELECT * FROM schedule WHERE active = 1 ORDER BY next_due_on, title').all()) {
      const r = processSchedule(db, s, t, actor); if (r) results.push({ schedule: s.title, ...r });
    }
    const digests = [];
    for (const p of db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all()) {
      const od = woRows(db, "w.assignee_id = ? AND w.status != 'done' AND w.due_on < ?", [p.id, t]).sort((a, b) => (a.due_on < b.due_on ? -1 : 1));
      if (!od.length) continue;
      if (db.prepare('SELECT 1 FROM digest_log WHERE person_id = ? AND on_date = ?').get(p.id, t)) continue;
      db.prepare('INSERT INTO digest_log (person_id, on_date) VALUES (?, ?)').run(p.id, t);
      const n = od.length;
      queueEmail(db, 'overdue_digest', p.email, `${n} overdue work order${n === 1 ? '' : 's'}`, `Hi ${p.name},\n\nThese work orders are overdue:\n${od.map(w => `- ${w.number} ${w.title} (due ${shortDate(w.due_on)})`).join('\n')}\n`);
      digests.push({ to: p.name, count: n });
    }
    logEvent(db, actor, 'job.daily_ran', { on: t, results, digests });
    return { on: t, results, digests };
  });
}

// Completing a preventive work order moves its schedule (section 7).
completionHooks.push((db, me, w) => {
  if (!w.schedule_id) return;
  const s = db.prepare('SELECT * FROM schedule WHERE id = ?').get(w.schedule_id); if (!s) return;
  if (w.due_on !== s.next_due_on) return; // an older or extra work order does not move the schedule
  const next = s.mode === 'fixed' ? addInterval(w.due_on, s.every_n, s.every_unit) : addInterval(localDateOf(w.completed_at, settings(db).time_zone), s.every_n, s.every_unit);
  db.prepare('UPDATE schedule SET next_due_on = ? WHERE id = ?').run(next, s.id);
  logEvent(db, me.id, 'schedule.advanced', { schedule: s.title, from: s.next_due_on, to: next });
});

// Section 13: when the interval changes, recalculate from the last due date (fixed) or the last completion (after completion).
export function updateSchedule(db, me, sid, f) {
  if (me.role !== 'admin') throw new UserError('Only admins can change schedules.', 403);
  const s = db.prepare('SELECT * FROM schedule WHERE id = ?').get(sid); if (!s) throw new UserError('Schedule not found.', 404);
  const n = Number(f.every_n); if (!Number.isInteger(n) || n <= 0) throw new UserError('The interval must be a whole number above zero.');
  if (!['days', 'weeks', 'months'].includes(f.every_unit)) throw new UserError('Choose days, weeks or months.');
  return tx(db, () => {
    let next = s.next_due_on;
    if (n !== s.every_n || f.every_unit !== s.every_unit) {
      const last = db.prepare("SELECT * FROM work_order WHERE schedule_id = ? AND status = 'done' ORDER BY due_on DESC").get(s.id);
      if (last) next = s.mode === 'fixed' ? addInterval(last.due_on, n, f.every_unit) : addInterval(localDateOf(last.completed_at, settings(db).time_zone), n, f.every_unit);
      // With no completed work yet there is no last due date or completion to recalculate from; next_due_on stays.
    }
    const active = f.active === undefined ? s.active : (f.active === '1' || f.active === true ? 1 : 0);
    db.prepare('UPDATE schedule SET every_n = ?, every_unit = ?, next_due_on = ?, active = ? WHERE id = ?').run(n, f.every_unit, next, active, s.id);
    logEvent(db, me.id, 'schedule.updated', { schedule: s.title, every_n: n, every_unit: f.every_unit, next_due_on: next, active });
  });
}

export function createSchedule(db, me, f, id) {
  if (me.role !== 'admin') throw new UserError('Only admins can add schedules.', 403);
  const title = String(f.title || '').trim(); if (!title) throw new UserError('Give the schedule a title.');
  const loc = db.prepare('SELECT * FROM location WHERE id = ?').get(f.location_id || ''); if (!loc) throw new UserError('Choose a location.');
  const n = Number(f.every_n); if (!Number.isInteger(n) || n <= 0) throw new UserError('The interval must be a whole number above zero.');
  if (!['days', 'weeks', 'months'].includes(f.every_unit)) throw new UserError('Choose days, weeks or months.');
  if (!['fixed', 'after_completion'].includes(f.mode)) throw new UserError('Choose fixed or after completion.');
  if (!isYmd(f.next_due_on)) throw new UserError('Choose the next due date.');
  if (!['high', 'medium', 'low'].includes(f.priority)) throw new UserError('Choose a priority.');
  return tx(db, () => {
    const sid = id('s');
    db.prepare('INSERT INTO schedule (id, title, asset_id, location_id, checklist_template_id, every_n, every_unit, mode, next_due_on, assignee_id, priority, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
      .run(sid, title, f.asset_id || null, loc.id, f.checklist_template_id || null, n, f.every_unit, f.mode, f.next_due_on, f.assignee_id || null, f.priority);
    logEvent(db, me.id, 'schedule.created', { id: sid, title });
    return sid;
  });
}

// Upcoming work for the calendar: each active schedule's occurrences in the next `days` days.
export function upcoming(db, days = 120) {
  const t = today(db), end = addDays(t, days); const out = [];
  for (const s of db.prepare('SELECT s.*, p.name AS assignee_name FROM schedule s LEFT JOIN person p ON p.id = s.assignee_id WHERE s.active = 1').all()) {
    let d = s.next_due_on;
    for (let i = 0; i < 60 && d <= end; i++) { if (d >= t || i === 0) out.push({ date: d, title: s.title, assignee: s.assignee_name, overdue: d < t }); d = addInterval(d, s.every_n, s.every_unit); }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
