import { id, nowIso, nowMs, today, settings, nextNumber, logEvent, queueEmail, tx } from './db.js';
import { addDays, dowDate, isYmd, diffDays, localDateOf } from './dates.js';
import { UserError, getWo, statusUrl } from './core.js';

export const completionHooks = []; // Phase 3 registers schedule advancement here.
const PRIS = ['high', 'medium', 'low'];
const person = (db, pid) => (pid ? db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(pid) : null);
const reqByNumber = (db, n) => db.prepare('SELECT * FROM request WHERE number = ?').get(n);
function mustWo(db, n) { const w = getWo(db, n); if (!w) throw new UserError('Work order not found.', 404); return w; }
function staffOnly(me) { if (!me) throw new UserError('Sign in required.', 401); }
function assigneeOrAdmin(me, w) { staffOnly(me); if (me.role !== 'admin' && w.assignee_id !== me.id) throw new UserError('Only the assignee or an admin can do that.', 403); }
function notDone(w) { if (w.status === 'done') throw new UserError('This work order is done and read-only.', 409); }

export function dueFor(db, priority, manual) {
  if (manual) { if (!isYmd(manual)) throw new UserError('Due date is not a valid date.'); return manual; }
  const s = settings(db);
  return addDays(today(db), s['due_days_' + priority]);
}
export function emailAssigned(db, w) {
  const p = person(db, w.assignee_id); if (!p) return;
  queueEmail(db, 'assigned', p.email, `Assigned to you: ${w.number}, ${w.title} (due ${dowDate(w.due_on)})`, `${w.number} ${w.title} is assigned to you, due ${dowDate(w.due_on)}.`);
}

// Insert a work order (used by triage, manual creation, follow-ups and schedules).
export function insertWo(db, actor, f) {
  const w = { id: id('wo'), number: nextNumber(db, 'WO'), title: f.title, description: f.description || '', location_id: f.location_id, asset_id: f.asset_id || null, priority: f.priority,
    assignee_id: f.assignee_id || null, due_on: f.due_on, status: 'open', request_id: f.request_id || null, schedule_id: f.schedule_id || null, created_by: actor, created_at: nowIso(db) };
  db.prepare(`INSERT INTO work_order (id, number, title, description, location_id, asset_id, priority, assignee_id, due_on, status, request_id, schedule_id, created_by, created_at)
    VALUES (@id, @number, @title, @description, @location_id, @asset_id, @priority, @assignee_id, @due_on, @status, @request_id, @schedule_id, @created_by, @created_at)`).run(w);
  if (f.checklist_template_id) {
    const tpl = db.prepare('SELECT * FROM checklist_template WHERE id = ?').get(f.checklist_template_id);
    if (tpl) JSON.parse(tpl.items).forEach((it, i) => db.prepare('INSERT INTO checklist_item (work_order_id, position, label, kind, unit, min, max) VALUES (?, ?, ?, ?, ?, ?, ?)').run(w.id, i + 1, it.label, it.kind, it.unit ?? null, it.min ?? null, it.max ?? null));
  }
  logEvent(db, actor, 'work_order.created', { number: w.number, request_id: w.request_id, schedule_id: w.schedule_id });
  if (w.assignee_id) emailAssigned(db, w);
  return w;
}

export function createWorkOrder(db, me, f) {
  staffOnly(me);
  const title = String(f.title || '').trim(); if (title.length < 3) throw new UserError('Give the work order a title.');
  if (!PRIS.includes(f.priority)) throw new UserError('Choose a priority.');
  const loc = db.prepare('SELECT * FROM location WHERE id = ?').get(f.location_id || ''); if (!loc) throw new UserError('Choose a location.');
  if (f.assignee_id && !person(db, f.assignee_id)) throw new UserError('Choose an active person.');
  return tx(db, () => insertWo(db, me.id, { ...f, title, due_on: dueFor(db, f.priority, f.due_on) }));
}

// ---------- triage ----------
export function convertRequest(db, me, number, f) {
  staffOnly(me);
  const r = reqByNumber(db, number); if (!r) throw new UserError('Request not found.', 404);
  if (r.status !== 'new') throw new UserError(`${r.number} was already triaged.`, 409);
  if (!PRIS.includes(f.priority)) throw new UserError('Choose a priority.');
  if (f.assignee_id && !person(db, f.assignee_id)) throw new UserError('Choose an active person.');
  return tx(db, () => {
    const w = insertWo(db, me.id, { title: String(f.title || '').trim() || r.title, description: r.description, location_id: r.location_id, asset_id: r.asset_id, priority: f.priority, assignee_id: f.assignee_id || null, due_on: dueFor(db, f.priority, f.due_on), request_id: r.id });
    db.prepare("UPDATE request SET status = 'converted', work_order_id = ? WHERE id = ?").run(w.id, r.id);
    logEvent(db, me.id, 'request.converted', { request: r.number, work_order: w.number });
    queueEmail(db, 'request_converted', r.requester_email, `${r.number} is now work order ${w.number}`, `Hi ${r.requester_name},\n\nYour request "${r.title}" is now work order ${w.number}, due ${dowDate(w.due_on)}.\nStatus: ${statusUrl(r)}\n`);
    return w;
  });
}
export function declineRequest(db, me, number, reason) {
  staffOnly(me);
  const r = reqByNumber(db, number); if (!r) throw new UserError('Request not found.', 404);
  if (r.status !== 'new') throw new UserError(`${r.number} was already triaged.`, 409);
  reason = String(reason || '').trim(); if (!reason) throw new UserError('Give a reason for declining.');
  tx(db, () => {
    db.prepare("UPDATE request SET status = 'declined', decline_reason = ? WHERE id = ?").run(reason, r.id);
    logEvent(db, me.id, 'request.declined', { request: r.number, reason });
    queueEmail(db, 'request_declined', r.requester_email, `${r.number} was declined`, `Hi ${r.requester_name},\n\nYour request "${r.title}" was declined: ${reason}\nStatus: ${statusUrl(r)}\n`);
  });
}
// Section 13: a duplicate request is linked to an existing work order; both requesters get the updates.
export function linkRequest(db, me, number, woNumber) {
  staffOnly(me);
  const r = reqByNumber(db, number); if (!r) throw new UserError('Request not found.', 404);
  if (r.status !== 'new') throw new UserError(`${r.number} was already triaged.`, 409);
  const w = mustWo(db, woNumber); notDone(w);
  tx(db, () => {
    db.prepare("UPDATE request SET status = 'converted', work_order_id = ? WHERE id = ?").run(w.id, r.id);
    logEvent(db, me.id, 'request.linked', { request: r.number, work_order: w.number });
    queueEmail(db, 'request_converted', r.requester_email, `${r.number} is now work order ${w.number}`, `Hi ${r.requester_name},\n\nYour request matches work order ${w.number}, which is already open.\nStatus: ${statusUrl(r)}\n`);
  });
}

// ---------- section 6 actions ----------
export function transition(db, me, number, action, f = {}) {
  const w = mustWo(db, number); staffOnly(me);
  const now = nowIso(db);
  const done = (to, extra = {}) => {
    const sets = Object.keys(extra).map(k => `${k} = @${k}`).join(', ');
    db.prepare(`UPDATE work_order SET status = @to${sets ? ', ' + sets : ''} WHERE id = @id`).run({ to, id: w.id, ...extra });
    logEvent(db, me.id, 'work_order.' + action, { number: w.number, from: w.status, to, ...f });
  };
  if (action === 'reopen') {
    if (me.role !== 'admin') throw new UserError('Only an admin can reopen a work order.', 403);
    if (w.status !== 'done') throw new UserError('Only a done work order can be reopened.', 409);
    if (diffDays(localDateOf(w.completed_at, settings(db).time_zone), today(db)) > 7) throw new UserError('Work orders can only be reopened within 7 days of completion.', 409);
    const reason = String(f.reason || '').trim(); if (!reason) throw new UserError('Give a reason for reopening.');
    return tx(db, () => done('in_progress', { completed_at: null, completion_note: null }));
  }
  assigneeOrAdmin(me, w); notDone(w);
  if (action === 'start') { if (w.status !== 'open') throw new UserError('Only an open work order can be started.', 409); return tx(db, () => done('in_progress')); }
  if (action === 'hold') {
    if (!['open', 'in_progress'].includes(w.status)) throw new UserError('Only open or in-progress work can be put on hold.', 409);
    const reason = String(f.reason || '').trim(); if (!reason) throw new UserError('Give a reason for the hold, such as "waiting for part".');
    return tx(db, () => done('on_hold', { hold_reason: reason }));
  }
  if (action === 'resume') { if (w.status !== 'on_hold') throw new UserError('Only work on hold can be resumed.', 409); return tx(db, () => done('in_progress', { hold_reason: null })); }
  if (action === 'complete') {
    if (w.status !== 'in_progress') throw new UserError('Start the work order before completing it.', 409);
    const open = db.prepare('SELECT label FROM checklist_item WHERE work_order_id = ? AND done = 0 AND (na_reason IS NULL OR na_reason = \'\') ORDER BY position').all(w.id);
    if (open.length) throw new UserError(`Finish or mark not applicable: ${open.map(i => i.label).join(', ')}.`, 409);
    const note = String(f.note || '').trim(); if (!note) throw new UserError('Add a completion note.');
    return tx(db, () => {
      done('done', { completion_note: note, completed_at: now, next_due_flag: null });
      const fresh = getWo(db, w.number);
      for (const hook of completionHooks) hook(db, me, fresh);
      for (const r of db.prepare('SELECT * FROM request WHERE work_order_id = ?').all(w.id)) {
        queueEmail(db, 'work_order_done', r.requester_email, `Fixed: ${w.title}`, `Hi ${r.requester_name},\n\n${w.title} is fixed.\n\n${note}\n\nStatus: ${statusUrl(r)}\n`);
      }
    });
  }
  throw new UserError('Unknown action.');
}

export function assign(db, me, number, assigneeId) {
  const w = mustWo(db, number); staffOnly(me); notDone(w);
  const p = assigneeId ? person(db, assigneeId) : null;
  if (assigneeId && !p) throw new UserError('Choose an active person.');
  if ((w.assignee_id || null) === (assigneeId || null)) return;
  tx(db, () => {
    db.prepare('UPDATE work_order SET assignee_id = ? WHERE id = ?').run(assigneeId || null, w.id);
    logEvent(db, me.id, 'work_order.assigned', { number: w.number, from: w.assignee_id, to: assigneeId || null });
    if (p) emailAssigned(db, { ...w, assignee_id: p.id });
  });
}

// ---------- checklists (R4) ----------
function item(db, w, pos) { const i = db.prepare('SELECT * FROM checklist_item WHERE work_order_id = ? AND position = ?').get(w.id, Number(pos)); if (!i) throw new UserError('Checklist item not found.', 404); return i; }
export function setItem(db, me, number, pos, f) {
  const w = mustWo(db, number); assigneeOrAdmin(me, w); notDone(w);
  const i = item(db, w, pos);
  let value = null, flagged = 0;
  if (f.na_reason !== undefined) {
    const reason = String(f.na_reason || '').trim(); if (!reason) throw new UserError('Give a reason for marking it not applicable.');
    return tx(db, () => { db.prepare('UPDATE checklist_item SET na_reason = ?, done = 0, value = NULL, flagged = 0 WHERE work_order_id = ? AND position = ?').run(reason, w.id, i.position); logEvent(db, me.id, 'checklist.not_applicable', { number: w.number, label: i.label, reason }); });
  }
  if (i.kind === 'number') {
    const s = String(f.value ?? '').trim(); const n = Number(s);
    if (s === '' || !Number.isFinite(n)) throw new UserError(`Enter a number for ${i.label}.`);
    value = String(n); flagged = (i.min != null && n < i.min) || (i.max != null && n > i.max) ? 1 : 0;
  } else if (i.kind === 'pass_fail') {
    if (!['pass', 'fail'].includes(f.value)) throw new UserError(`Choose pass or fail for ${i.label}.`);
    value = f.value;
  } else value = 'done';
  tx(db, () => {
    db.prepare('UPDATE checklist_item SET value = ?, done = 1, flagged = ?, na_reason = NULL WHERE work_order_id = ? AND position = ?').run(value, flagged, w.id, i.position);
    logEvent(db, me.id, 'checklist.recorded', { number: w.number, label: i.label, value, flagged: !!flagged });
  });
  return { flagged: !!flagged };
}
export function followUp(db, me, number, pos) {
  const w = mustWo(db, number); staffOnly(me);
  const i = item(db, w, pos);
  if (!i.flagged) throw new UserError('Only a flagged reading needs a follow-up.', 409);
  const range = `${i.min} to ${i.max}${i.unit ? ' ' + i.unit : ''}`;
  return tx(db, () => insertWo(db, me.id, {
    title: `Follow-up: ${i.label} out of range${w.asset_name ? ' on ' + w.asset_name : ''}`,
    description: `${i.label} read ${i.value}${i.unit ? ' ' + i.unit : ''} on ${w.number} (expected ${range}).`,
    location_id: w.location_id, asset_id: w.asset_id, priority: w.priority, assignee_id: w.assignee_id, due_on: dueFor(db, w.priority),
  }));
}

// ---------- comments, time and parts (R6) ----------
export function addComment(db, me, number, body, photos = [], isPublic = false) {
  const w = mustWo(db, number); staffOnly(me); notDone(w);
  body = String(body || '').trim(); if (!body) throw new UserError('Write a comment.');
  tx(db, () => { db.prepare('INSERT INTO comment (work_order_id, author_id, body, photos, at, public) VALUES (?, ?, ?, ?, ?, ?)').run(w.id, me.id, body, JSON.stringify(photos), nowIso(db), isPublic ? 1 : 0); logEvent(db, me.id, 'comment.added', { number: w.number, public: !!isPublic }); });
}
export function logTime(db, me, number, minutes, note = '') {
  const w = mustWo(db, number); staffOnly(me); notDone(w);
  const m = Number(minutes); if (!Number.isInteger(m) || m <= 0) throw new UserError('Minutes must be a whole number above zero.');
  tx(db, () => { db.prepare('INSERT INTO time_entry (work_order_id, person_id, minutes, note) VALUES (?, ?, ?, ?)').run(w.id, me.id, m, String(note || '')); logEvent(db, me.id, 'time.logged', { number: w.number, minutes: m }); });
}
export function parseCents(s) {
  const t = String(s ?? '').trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new UserError('Unit cost must be an amount like 18.50 (zero is fine).');
  const [d, c = ''] = t.split('.'); return Number(d) * 100 + Number(c.padEnd(2, '0'));
}
export function addPart(db, me, number, name, quantity, unitCost) {
  const w = mustWo(db, number); staffOnly(me); notDone(w);
  name = String(name || '').trim(); if (!name) throw new UserError('Give the part a name.');
  const q = Number(quantity); if (!Number.isInteger(q) || q <= 0) throw new UserError('Quantity must be a whole number above zero.');
  const cents = parseCents(unitCost);
  tx(db, () => { db.prepare('INSERT INTO part_used (work_order_id, name, quantity, unit_cost_cents) VALUES (?, ?, ?, ?)').run(w.id, name, q, cents); logEvent(db, me.id, 'part.used', { number: w.number, name, quantity: q, unit_cost_cents: cents }); });
}
