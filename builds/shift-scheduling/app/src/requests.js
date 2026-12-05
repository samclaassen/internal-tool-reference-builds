// Phase 3: claims, swaps and drops (section 7), with conflict checks for the
// person taking the shift (section 6), R3 visibility and the request emails
// (section 10). Routes call into these functions; everything is enforced here,
// on the server.

import { newId, logEvent, getSettings } from './db.js';
import { now, nowIso } from './clock.js';
import { enqueue } from './notify.js';
import { firstName } from './rules.js';
import { fmtDayDate } from './time.js';
import {
  announceOpenShift, checkShift, describeShift, overrideNoteError, shiftLocal,
} from './schedule.js';

export const PENDING = ['pending_target', 'pending_manager'];
export const DROP_REASON_MAX = 300;

// A refusal with an HTTP status and a message for the person.
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const KIND_LABEL = { claim: 'claim', swap: 'swap', drop: 'drop' };

// "1st", "2nd", "3rd", "4th", "11th", "22nd"
export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

export function getPerson(db, id) {
  return id ? db.prepare('SELECT * FROM person WHERE id = ?').get(id) : null;
}

// A shift with its week status and position name.
export function getShiftFull(db, id) {
  return db.prepare(`SELECT s.*, w.status week_status, w.week_start, pos.name position_name
    FROM shift s JOIN week w ON w.id = s.week_id JOIN position pos ON pos.id = s.position_id WHERE s.id = ?`).get(String(id || ''));
}

export function holdsPosition(db, personId, positionId) {
  return !!db.prepare('SELECT 1 FROM person_position WHERE person_id = ? AND position_id = ?').get(personId, positionId);
}

// Section 7: eligible means active and holding the shift's position.
export function isEligible(db, person, shift) {
  return !!person && !!person.active && holdsPosition(db, person.id, shift.position_id);
}

// R3: staff see published shifts for positions they hold, their own shifts,
// and open shifts they are eligible for. Draft weeks are invisible.
export function staffCanSee(db, person, shift) {
  if (!shift || shift.week_status !== 'published') return false;
  return shift.person_id === person.id || holdsPosition(db, person.id, shift.position_id);
}

export function hasStarted(shift) {
  return Date.parse(shift.starts_at) <= now().getTime();
}

export function shiftDay(db, shift) {
  return fmtDayDate(shiftLocal(shift, getSettings(db).time_zone).date);
}

function shiftText(db, shift) {
  const tz = getSettings(db).time_zone;
  return describeShift(shift, tz, shift.position_name || db.prepare('SELECT name FROM position WHERE id = ?').get(shift.position_id)?.name);
}

export function pendingOnShift(db, shiftId, kinds = ['claim', 'swap', 'drop']) {
  return db.prepare(`SELECT * FROM shift_request WHERE shift_id = ? AND status IN ('pending_target', 'pending_manager')
    AND kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY rowid`).all(shiftId, ...kinds);
}

// Place in line of a pending claim among the pending claims on its shift (1-based).
export function placeInLine(db, req) {
  const claims = pendingOnShift(db, req.shift_id, ['claim']);
  const i = claims.findIndex((c) => c.id === req.id);
  return i < 0 ? null : i + 1;
}

// The person who would take the shift if the request were approved.
export function takerOf(req) {
  if (req.kind === 'claim') return req.requested_by;
  if (req.kind === 'swap') return req.target_person_id;
  return null;
}

// Section 6 checks for the person taking the shift.
export function checksFor(db, shift, personId) {
  return checkShift(db, { id: shift.id, week_id: shift.week_id, position_id: shift.position_id, starts_at: shift.starts_at, ends_at: shift.ends_at, person_id: personId });
}

function startedMessage(what) {
  return `That shift has already started, so it can't be ${what}.`;
}

function loc(db) {
  return getSettings(db).location_name;
}

function mail(db, person, kind, subject, body) {
  if (!person) return;
  enqueue(db, { kind, to_email: person.email, subject, body: `Hi ${firstName(person)},\n\n${body}\n\n${loc(db)}` });
}

// ---------------------------------------------------------------- Staff actions

// Claim an open shift: eligible staff; conflict checks for the claimant; staff
// cannot override warnings. Several claims can wait on one shift, in order.
export function createClaim(db, actor, shiftId) {
  const shift = getShiftFull(db, shiftId);
  if (!shift || shift.week_status !== 'published') throw new Refused(404, 'Not found.');
  if (!isEligible(db, actor, shift)) throw new Refused(403, 'You can only claim open shifts for positions you hold.');
  if (shift.person_id) throw new Refused(409, shift.person_id === actor.id ? 'That shift is already yours.' : 'That shift is no longer open.');
  if (hasStarted(shift)) throw new Refused(409, startedMessage('claimed'));
  const mine = db.prepare(`SELECT 1 FROM shift_request WHERE shift_id = ? AND requested_by = ? AND kind = 'claim' AND status = 'pending_manager'`).get(shift.id, actor.id);
  if (mine) throw new Refused(409, 'You have already claimed this shift. It is waiting for a manager.');
  const { hard, warnings } = checksFor(db, shift, actor.id);
  if (hard.length || warnings.length) throw new Refused(422, `You can't claim this shift: ${[...hard, ...warnings].join(' ')}`);
  const id = newId('req');
  db.prepare(`INSERT INTO shift_request (id, kind, shift_id, requested_by, target_person_id, reason, status, decided_by, decided_at)
    VALUES (?, 'claim', ?, ?, NULL, NULL, 'pending_manager', NULL, NULL)`).run(id, shift.id, actor.id);
  const req = db.prepare('SELECT * FROM shift_request WHERE id = ?').get(id);
  const place = placeInLine(db, req);
  logEvent(db, { actor_id: actor.id, type: 'request.claimed', shift_id: shift.id, week_id: shift.week_id, data: { request_id: id, kind: 'claim', place, summary: `claimed the open shift ${shiftText(db, shift)} (${ordinal(place)} in line)` } });
  return { req, place, shift };
}

// Validate that the actor may ask to swap or drop this shift of theirs.
function ownShiftForRequest(db, actor, shiftId, what) {
  const shift = getShiftFull(db, shiftId);
  if (!shift || !staffCanSee(db, actor, shift)) throw new Refused(404, 'Not found.');
  if (shift.person_id !== actor.id) throw new Refused(403, `Only the person working a shift can ask to ${what} it.`);
  if (hasStarted(shift)) throw new Refused(409, startedMessage(what === 'swap' ? 'swapped' : 'dropped'));
  const pending = pendingOnShift(db, shift.id, ['swap', 'drop']);
  if (pending.length) throw new Refused(409, `This shift already has a pending ${pending[0].kind}. Cancel it first.`);
  return shift;
}

// Request a swap: the shift's person asks an eligible colleague to take it.
export function createSwap(db, actor, shiftId, targetId) {
  const shift = ownShiftForRequest(db, actor, shiftId, 'swap');
  const target = getPerson(db, targetId);
  if (!target || target.id === actor.id || !isEligible(db, target, shift)) {
    throw new Refused(422, `Choose a colleague who works ${shift.position_name}.`);
  }
  const id = newId('req');
  db.prepare(`INSERT INTO shift_request (id, kind, shift_id, requested_by, target_person_id, reason, status, decided_by, decided_at)
    VALUES (?, 'swap', ?, ?, ?, NULL, 'pending_target', NULL, NULL)`).run(id, shift.id, actor.id, target.id);
  logEvent(db, { actor_id: actor.id, type: 'request.swap_requested', shift_id: shift.id, week_id: shift.week_id, data: { request_id: id, kind: 'swap', target_person_id: target.id, summary: `asked ${target.name} to take ${shiftText(db, shift)}` } });
  const day = shiftDay(db, shift);
  mail(db, target, 'swap_requested', `${actor.name} asked you to take their shift on ${day}`,
    `${actor.name} asked you to take their shift: ${shiftText(db, shift)}.\n\nAccept or decline it on My shifts. If you accept, a manager still has to approve the swap.`);
  return { id, shift, target };
}

// Request a drop: reason required; goes straight to a manager.
export function createDrop(db, actor, shiftId, reasonRaw) {
  const reason = String(reasonRaw || '').trim();
  const shift = ownShiftForRequest(db, actor, shiftId, 'drop');
  if (!reason) throw new Refused(422, 'Give a reason for dropping the shift.');
  if (reason.length > DROP_REASON_MAX) throw new Refused(422, `Keep the reason under ${DROP_REASON_MAX} characters.`);
  const id = newId('req');
  db.prepare(`INSERT INTO shift_request (id, kind, shift_id, requested_by, target_person_id, reason, status, decided_by, decided_at)
    VALUES (?, 'drop', ?, ?, NULL, ?, 'pending_manager', NULL, NULL)`).run(id, shift.id, actor.id, reason);
  logEvent(db, { actor_id: actor.id, type: 'request.drop_requested', shift_id: shift.id, week_id: shift.week_id, data: { request_id: id, kind: 'drop', reason, summary: `asked to drop ${shiftText(db, shift)}` } });
  return { id, shift };
}

function loadRequest(db, id) {
  const req = db.prepare('SELECT * FROM shift_request WHERE id = ?').get(String(id || ''));
  if (!req) throw new Refused(404, 'Not found.');
  const shift = getShiftFull(db, req.shift_id);
  return { req, shift };
}

// Accept a swap: the target; conflict checks for the target (no overrides).
export function acceptSwap(db, actor, reqId) {
  const { req, shift } = loadRequest(db, reqId);
  if (req.kind !== 'swap' || req.target_person_id !== actor.id) throw new Refused(404, 'Not found.');
  if (req.status !== 'pending_target') throw new Refused(409, 'That swap is no longer waiting for you.');
  if (hasStarted(shift)) throw new Refused(409, startedMessage('swapped'));
  if (shift.person_id !== req.requested_by) throw new Refused(409, 'That shift has changed since the swap was requested.');
  const { hard, warnings } = checksFor(db, shift, actor.id);
  if (hard.length || warnings.length) throw new Refused(422, `You can't take this shift: ${[...hard, ...warnings].join(' ')}`);
  db.prepare("UPDATE shift_request SET status = 'pending_manager' WHERE id = ?").run(req.id);
  const requester = getPerson(db, req.requested_by);
  logEvent(db, { actor_id: actor.id, type: 'request.swap_accepted', shift_id: shift.id, week_id: shift.week_id, data: { request_id: req.id, kind: 'swap', summary: `accepted ${requester?.name || 'a'}'s swap for ${shiftText(db, shift)}; waiting for a manager` } });
  return { req, shift, requester };
}

// Cancel: the requester, any pending request. Nothing changes on the schedule.
export function cancelRequest(db, actor, reqId) {
  const { req, shift } = loadRequest(db, reqId);
  if (req.requested_by !== actor.id) throw new Refused(404, 'Not found.');
  if (!PENDING.includes(req.status)) throw new Refused(409, `That ${req.kind} has already been ${req.status}.`);
  db.prepare("UPDATE shift_request SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE id = ?").run(actor.id, nowIso(), req.id);
  logEvent(db, { actor_id: actor.id, type: 'request.cancelled', shift_id: shift.id, week_id: shift.week_id, data: { request_id: req.id, kind: req.kind, reason: 'cancelled by the requester', summary: `cancelled their ${req.kind} for ${shiftText(db, shift)}` } });
  if (req.kind === 'swap') {
    const target = getPerson(db, req.target_person_id);
    mail(db, target, 'request_cancelled', `Cancelled: ${actor.name}'s swap for ${shiftDay(db, shift)}`,
      `${actor.name} cancelled the request for you to take their shift: ${shiftText(db, shift)}. Nothing changes.`);
  }
  return { req, shift };
}

// ---------------------------------------------------------------- Decisions

// Decline: a manager (any pending request) or the target of a swap waiting
// for them. The requester is emailed (and the target, for swaps a manager
// declines). Nothing changes on the schedule.
export function declineRequest(db, actor, reqId, { auto = false, why = '' } = {}) {
  const { req, shift } = loadRequest(db, reqId);
  const isTarget = req.kind === 'swap' && req.target_person_id === actor.id && req.status === 'pending_target';
  if (!actor.is_manager && !isTarget) throw new Refused(req.requested_by === actor.id || req.target_person_id === actor.id ? 403 : 404, req.requested_by === actor.id ? 'Only a manager can decline this request. You can cancel it instead.' : 'Not found.');
  if (!PENDING.includes(req.status)) throw new Refused(409, `That ${req.kind} has already been ${req.status}.`);
  db.prepare("UPDATE shift_request SET status = 'declined', decided_by = ?, decided_at = ? WHERE id = ?").run(actor.id, nowIso(), req.id);
  const requester = getPerson(db, req.requested_by);
  const target = getPerson(db, req.target_person_id);
  const day = shiftDay(db, shift);
  const desc = shiftText(db, shift);
  const byTarget = isTarget && !auto;
  logEvent(db, {
    actor_id: actor.id, type: byTarget ? 'request.swap_declined' : 'request.declined', shift_id: shift.id, week_id: shift.week_id,
    data: { request_id: req.id, kind: req.kind, auto, ...(why ? { why } : {}), summary: `declined ${requester?.name || 'a'}'s ${req.kind} for ${desc}${why ? ` (${why})` : ''}` },
  });
  const decider = byTarget ? actor.name : 'A manager';
  const reasonText = why ? ` ${why}` : '';
  mail(db, requester, 'request_decided', `Declined: your ${KIND_LABEL[req.kind]} for ${day}`,
    `${decider} declined your ${req.kind} request for ${desc}.${reasonText} Nothing changes on the schedule.`);
  if (req.kind === 'swap' && target && !byTarget) {
    mail(db, target, 'request_decided', `Declined: your swap for ${day}`,
      `A manager declined ${requester?.name || 'the'}'s swap for ${desc}, so it stays ${requester ? `${firstName(requester)}'s` : 'as it was'}. Nothing changes on the schedule.`);
  }
  return { req, shift, requester, target };
}

// Approve (manager): conflict checks again for the person taking the shift;
// hard conflicts block, warnings need the manager's override note (R4).
// Claim: assign the claimant and decline the other claims; swap: reassign to
// the target; drop: the shift becomes open and is announced.
export function approveRequest(db, manager, reqId, overrideNoteRaw = '') {
  if (!manager.is_manager) throw new Refused(403, 'This is for managers only.');
  const { req, shift } = loadRequest(db, reqId);
  if (req.status !== 'pending_manager') {
    throw new Refused(409, req.status === 'pending_target' ? 'That swap is still waiting for the other person to accept it.' : `That ${req.kind} has already been ${req.status}.`);
  }
  if (shift.week_status !== 'published') throw new Refused(409, 'That shift is not in a published week.');
  if (hasStarted(shift)) throw new Refused(409, `${startedMessage('changed by a request')} Decline the request, or edit the shift on the schedule.`);
  const requester = getPerson(db, req.requested_by);
  const day = shiftDay(db, shift);
  const before = shiftText(db, shift);

  if (req.kind === 'claim' && shift.person_id) throw new Refused(409, 'That shift is no longer open.');
  if ((req.kind === 'swap' || req.kind === 'drop') && shift.person_id !== req.requested_by) throw new Refused(409, 'That shift has changed since the request was made.');

  const takerId = takerOf(req);
  let warnings = [];
  let overrideNote = null;
  if (takerId) {
    const c = checksFor(db, shift, takerId);
    if (c.hard.length) throw new Refused(422, `Not approved: ${c.hard.join(' ')}${c.warnings.length ? ` Also: ${c.warnings.join(' ')}` : ''}`);
    warnings = c.warnings;
    const noteErr = overrideNoteError(overrideNoteRaw, warnings);
    if (noteErr) throw new Refused(422, `Not approved yet: ${warnings.join(' ')} ${noteErr}`);
    if (warnings.length) overrideNote = String(overrideNoteRaw).trim();
  }

  db.prepare("UPDATE shift_request SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?").run(manager.id, nowIso(), req.id);
  const out = { req, shift, requester, declinedOthers: [], announced: 0, told: [] };

  if (req.kind === 'claim') {
    db.prepare('UPDATE shift SET person_id = ?, override_note = ? WHERE id = ?').run(requester.id, overrideNote, shift.id);
    logEvent(db, {
      actor_id: manager.id, type: 'request.approved', shift_id: shift.id, week_id: shift.week_id,
      data: { request_id: req.id, kind: 'claim', before: { person_id: null }, after: { person_id: requester.id }, summary: `approved ${requester.name}'s claim for ${before}`, ...(warnings.length ? { warnings, override_note: overrideNote } : {}) },
    });
    mail(db, requester, 'request_decided', `Approved: your claim for ${day}`,
      `Your claim was approved. This shift is now yours: ${before}.`);
    out.told.push(requester);
    for (const other of pendingOnShift(db, shift.id, ['claim'])) {
      const r = declineRequest(db, manager, other.id, { auto: true, why: `The shift went to ${requester.name}.` });
      out.declinedOthers.push(r.requester);
    }
  } else if (req.kind === 'swap') {
    const target = getPerson(db, req.target_person_id);
    db.prepare('UPDATE shift SET person_id = ?, override_note = ? WHERE id = ?').run(target.id, overrideNote, shift.id);
    logEvent(db, {
      actor_id: manager.id, type: 'request.approved', shift_id: shift.id, week_id: shift.week_id,
      data: { request_id: req.id, kind: 'swap', before: { person_id: requester.id }, after: { person_id: target.id }, summary: `approved ${requester.name}'s swap: ${before} moves to ${target.name}`, ...(warnings.length ? { warnings, override_note: overrideNote } : {}) },
    });
    mail(db, requester, 'request_decided', `Approved: your swap for ${day}`,
      `Your swap was approved. ${target.name} now works this shift instead of you: ${before}.\n\nBefore: yours\nAfter: ${target.name}'s`);
    mail(db, target, 'request_decided', `Approved: your swap for ${day}`,
      `The swap with ${requester.name} was approved. This shift is now yours: ${before}.\n\nBefore: ${requester.name}'s\nAfter: yours`);
    out.told.push(requester, target);
  } else {
    db.prepare('UPDATE shift SET person_id = NULL, override_note = NULL WHERE id = ?').run(shift.id);
    logEvent(db, {
      actor_id: manager.id, type: 'request.approved', shift_id: shift.id, week_id: shift.week_id,
      data: { request_id: req.id, kind: 'drop', reason: req.reason, before: { person_id: requester.id }, after: { person_id: null }, summary: `approved ${requester.name}'s drop: ${before} is now open` },
    });
    mail(db, requester, 'request_decided', `Approved: your drop for ${day}`,
      `Your request to drop this shift was approved. It is no longer yours and is now an open shift: ${before}.`);
    out.told.push(requester);
    out.announced = announceOpenShift(db, { ...shift, person_id: null }, { exclude: [requester.id] });
  }
  return out;
}

// ---------------------------------------------------------------- Lists

// When each request (and time-off request) was made: the rowid of the event
// that created it. Seeded requests have no event and count as the oldest.
export function creationOrder(db) {
  const rows = db.prepare(`SELECT json_extract(data, '$.request_id') rid, json_extract(data, '$.time_off_id') tid, MIN(rowid) n, MIN(at) at
    FROM event WHERE type IN ('request.claimed', 'request.swap_requested', 'request.drop_requested', 'time_off.requested')
    GROUP BY rid, tid`).all();
  const map = new Map();
  for (const r of rows) map.set(r.rid || r.tid, { n: r.n, at: r.at });
  return map;
}

export function requestRows(db, where, ...args) {
  return db.prepare(`SELECT r.*, r.rowid seq, s.starts_at, s.ends_at, s.person_id shift_person_id, s.week_id, s.position_id, pos.name position_name,
      w.status week_status, rq.name requester_name, tg.name target_name, d.name decider_name
    FROM shift_request r JOIN shift s ON s.id = r.shift_id JOIN position pos ON pos.id = s.position_id JOIN week w ON w.id = s.week_id
    JOIN person rq ON rq.id = r.requested_by LEFT JOIN person tg ON tg.id = r.target_person_id LEFT JOIN person d ON d.id = r.decided_by
    WHERE ${where} ORDER BY r.rowid`).all(...args);
}
