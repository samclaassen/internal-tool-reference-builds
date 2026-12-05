'use strict';
// Section 6 lifecycle: which action is allowed from which status, and the refusal messages (R2). Pure functions.
const { charLength } = require('./validate');

const STATUS_TEXT = { in_stock: 'in stock', assigned: 'assigned', in_repair: 'in repair', retired: 'retired', lost: 'lost' };

const ACTIONS = {
  check_out: { label: 'Check out', path: 'check-out', from: ['in_stock'], to: 'assigned', done: 'checked out', event: 'checked_out' },
  check_in: { label: 'Check in', path: 'check-in', from: ['assigned'], to: 'in_stock', done: 'checked in', event: 'checked_in' },
  send_to_repair: { label: 'Send to repair', path: 'send-to-repair', from: ['in_stock', 'assigned'], to: 'in_repair', done: 'sent to repair', event: 'sent_to_repair' },
  back_from_repair: { label: 'Back from repair', path: 'back-from-repair', from: ['in_repair'], to: 'in_stock', done: 'brought back from repair', event: 'back_from_repair' },
  retire: { label: 'Retire', path: 'retire', from: ['in_stock', 'in_repair'], to: 'retired', done: 'retired', event: 'retired' },
  mark_lost: { label: 'Mark lost', path: 'mark-lost', from: ['in_stock', 'assigned', 'in_repair'], to: 'lost', done: 'marked lost', event: 'marked_lost' },
  found: { label: 'Found', path: 'found', from: ['lost'], to: 'in_stock', done: 'marked found', event: 'found' },
  report_problem: { label: 'Report a problem', path: 'report-problem', from: ['assigned'], to: 'assigned', done: 'reported', event: 'problem_reported', holderOnly: true },
};

// The IT admin actions, in the order they appear on the Item screen.
const ADMIN_ACTIONS = ['check_out', 'check_in', 'send_to_repair', 'back_from_repair', 'retire', 'mark_lost', 'found'];

const actionByPath = (p) => Object.keys(ACTIONS).find((k) => ACTIONS[k].path === p) || null;

function joinOr(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;
}

function describeStatus(item) {
  if (item.status === 'assigned') return `assigned to ${item.holder_name || 'someone'}`;
  return STATUS_TEXT[item.status] || item.status;
}

const isAllowed = (action, status) => ACTIONS[action].from.includes(status);

/** null when the action is allowed from the item's status, otherwise the refusal message. */
function statusRefusal(action, item) {
  const a = ACTIONS[action];
  if (a.from.includes(item.status)) return null;
  if (action === 'check_out' && item.status === 'assigned') {
    return `${item.tag} is assigned to ${item.holder_name}. Check it in first.`; // R2, exact wording
  }
  if (action === 'report_problem') {
    return `${item.tag} is ${describeStatus(item)}. Problems can be reported only for items someone holds.`;
  }
  const from = joinOr(a.from.map((s) => STATUS_TEXT[s]));
  return `Can't ${a.label.toLowerCase()} ${item.tag}: it is ${describeStatus(item)}. Only items that are ${from} can be ${a.done}.`;
}

// A required note (5 to max characters) or an optional text (up to max).
function noteField(raw, label, { required, min = 5, max }) {
  const v = String(raw == null ? '' : raw).trim();
  if (v === '') return required ? { error: `${label} is required (${min} to ${max} characters).` } : { value: null };
  const n = charLength(v);
  if (required && n < min) return { error: `${label} must be at least ${min} characters.` };
  if (n > max) return { error: `${label} can be at most ${max} characters.` };
  return { value: v };
}

/**
 * Validates the form fields of an action. Returns { values, errors }.
 * check_out: person_id, condition_out (optional, max 200)
 * check_in: condition_in (optional, max 200)
 * send_to_repair: note (optional, max 200; also the condition in when the item is checked in first)
 * back_from_repair, mark_lost, found, report_problem: note (required, 5 to 300)
 * retire: reason (required, 5 to 200)
 */
function validateActionInput(action, raw) {
  const errors = [];
  const values = {};
  const take = (key, label, opts) => {
    const r = noteField(raw[key], label, opts);
    if (r.error) errors.push(r.error);
    values[key] = r.value ?? null;
  };
  switch (action) {
    case 'check_out':
      values.person_id = String(raw.person_id || '').trim();
      if (!values.person_id) errors.push('Choose who gets the item.');
      take('condition_out', 'Condition', { required: false, max: 200 });
      break;
    case 'check_in':
      take('condition_in', 'Condition', { required: false, max: 200 });
      break;
    case 'send_to_repair':
      take('note', 'Note', { required: false, max: 200 });
      break;
    case 'retire':
      take('reason', 'Reason', { required: true, min: 5, max: 200 });
      break;
    case 'back_from_repair':
    case 'mark_lost':
    case 'found':
    case 'report_problem':
      take('note', 'Note', { required: true, min: 5, max: 300 });
      break;
    default:
      errors.push('Unknown action.');
  }
  return { values, errors };
}

module.exports = { ACTIONS, ADMIN_ACTIONS, STATUS_TEXT, actionByPath, statusRefusal, isAllowed, validateActionInput, describeStatus, joinOr };
