'use strict';
// Phase 4 pure rules: pending items per step, the reminder schedule (R9),
// the overdue list (R9) and the CSV export columns (section 12).
const { isPast, daysBetween, localDate } = require('./time');

// The three steps that have a due date and a person who owes something.
const STEPS = [
  { step: 'self', dueField: 'self_due', label: 'Self review' },
  { step: 'peer', dueField: 'peer_due', label: 'Peer feedback' },
  { step: 'manager', dueField: 'manager_due', label: 'Manager review' },
];
const STEP_BY_ID = Object.fromEntries(STEPS.map((s) => [s.step, s]));

// R9: reminders go out three days before each due date and on the day.
const REMINDER_WHEN = { 3: 'due_in_3', 0: 'due_today' };

const ITEM_LABELS = {
  self_review: 'Self review',
  peer_feedback: 'Peer feedback',
  peer_approval: 'Peer approval',
  manager_review: 'Manager review',
};

// Everything still owed in a cycle, one item per thing to do.
//   self_review     owed by the employee until the self section is submitted
//   manager_review  owed by the manager on the review until the manager section is submitted
//   peer_feedback   owed by an approved peer until they submit (or decline)
//   peer_approval   owed by the manager on the review while a proposed peer is undecided
// Released reviews have nothing pending (R7 makes them read-only).
// data: { reviews, requests, peopleById }
function pendingItems({ reviews, requests, peopleById }) {
  const items = [];
  const byReview = Object.fromEntries(reviews.map((r) => [r.id, r]));
  const active = (id) => !!(peopleById[id] && peopleById[id].active);
  const base = (r, ownerId) => ({
    review_id: r.id, employee_id: r.employee_id, owner_id: ownerId,
    employee_active: active(r.employee_id), owner_active: active(ownerId),
  });
  for (const r of reviews) {
    if (r.released_at) continue;
    if (r.self_status !== 'submitted') items.push({ ...base(r, r.employee_id), step: 'self', kind: 'self_review', status: r.self_status, key: `self-${r.id}` });
    if (r.manager_status !== 'submitted') items.push({ ...base(r, r.manager_id), step: 'manager', kind: 'manager_review', status: r.manager_status, key: `manager-${r.id}` });
  }
  for (const pr of requests) {
    const r = byReview[pr.review_id];
    if (!r || r.released_at) continue;
    if (pr.status === 'approved') items.push({ ...base(r, pr.peer_id), step: 'peer', kind: 'peer_feedback', peer_id: pr.peer_id, request_id: pr.id, key: `peer-${pr.id}` });
    else if (pr.status === 'proposed') items.push({ ...base(r, r.manager_id), step: 'peer', kind: 'peer_approval', peer_id: pr.peer_id, request_id: pr.id, key: `approval-${pr.id}` });
  }
  return items;
}

// Which steps get a reminder today: [{ step, when: 'due_in_3' | 'due_today', due }].
function reminderPlan(cycle, today) {
  if (!cycle || cycle.status !== 'active') return [];
  const out = [];
  for (const s of STEPS) {
    const due = cycle[s.dueField];
    const n = daysBetween(today, due);
    if (REMINDER_WHEN[n]) out.push({ step: s.step, when: REMINDER_WHEN[n], due });
  }
  return out;
}

// Reminder recipients for one planned step: one entry per person, listing all their items.
// Deactivated employees' reviews are excluded (section 13), and so are inactive recipients.
function reminderRecipients(items, step) {
  const by = new Map();
  for (const it of items) {
    if (it.step !== step || !it.employee_active || !it.owner_active) continue;
    if (!by.has(it.owner_id)) by.set(it.owner_id, []);
    by.get(it.owner_id).push(it);
  }
  return [...by.entries()].map(([ownerId, list]) => ({ owner_id: ownerId, items: list }));
}

// R9: the overdue list, from the day after each due date (after 23:59 of the due date,
// company time zone). Only open cycles; released reviews are never overdue.
function overdueItems(cycle, items, now) {
  if (!cycle || cycle.status !== 'active') return [];
  const today = localDate(now);
  const out = [];
  for (const it of items) {
    const due = cycle[STEP_BY_ID[it.step].dueField];
    if (!isPast(due, now)) continue;
    out.push({ ...it, due, days_overdue: daysBetween(due, today) });
  }
  const order = { self: 0, peer: 1, manager: 2 };
  return out.sort((a, b) => order[a.step] - order[b.step] || a.key.localeCompare(b.key));
}

// ---------- CSV export (section 12) ----------
const CSV_COLUMNS = [
  'Employee', 'Team', 'Manager', 'Self status', 'Self submitted date', 'Peers approved', 'Peers submitted',
  'Manager status', 'Manager submitted date', 'Overall rating', 'Calibrated rating', 'Final rating',
  'Released date', 'Acknowledged date',
];

// One cell: quoted when needed (RFC 4180); text that a spreadsheet would run as a
// formula is prefixed with an apostrophe.
function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

module.exports = {
  STEPS, STEP_BY_ID, REMINDER_WHEN, ITEM_LABELS, pendingItems, reminderPlan, reminderRecipients, overdueItems,
  CSV_COLUMNS, csvCell, toCsv,
};
