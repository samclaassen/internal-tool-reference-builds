'use strict';
// Section 8 blocker lists and R11 resolving. Lists respect R2: blockers of a
// standup the viewer can't see are left out, and so is their count.

const { tx } = require('./db');
const { toIso, fromIso, dateInZone, timeInZone, DAY_MS } = require('./tz');
const { AppError, getStandup, getPerson, canSee, canManage } = require('./access');
const { fmtDate } = require('./format');
const { has } = require('./people');
const notify = require('./notify');

const NOTE_MAX = 300;
const RESOLVED_DAYS = 30;

const MSG = {
  resolveRefusal: (person, standup) => `Only ${person}, a manager of ${standup} or an admin can resolve this blocker.`,
  alreadyResolved: (name) => `This blocker was already resolved by ${name}. Reload to see the change.`,
  noteLength: 'Keep the note to 300 characters or fewer.',
};

function canResolve(db, user, blocker, standup) {
  if (!user || !user.active) return false;
  if (blocker.person_id === user.id) return true;
  return canManage(db, user, standup);
}

// Formats one blocker for the viewer (R16 dates; times in the viewer's zone).
function present(db, user, b, now, cache) {
  const year = Number(dateInZone(now, user.time_zone).slice(0, 4));
  const standup = cache.standups[b.standup_id] || (cache.standups[b.standup_id] = getStandup(db, b.standup_id));
  const person = cache.people[b.person_id] || (cache.people[b.person_id] = getPerson(db, b.person_id));
  let line = `${person.name} · ${standup.name} · ${b.text} · since ${fmtDate(b.opened_on, year)}`;
  if (b.last_reported_on > b.opened_on) line += ` · last reported ${fmtDate(b.last_reported_on, year)}`;
  const out = {
    id: b.id, standup_id: b.standup_id, standup_name: standup.name, person_id: b.person_id, person_name: person.name,
    person_email: person.email, text: b.text, opened_on: b.opened_on, opened_at: b.opened_at,
    last_reported_on: b.last_reported_on, status: b.status, line,
    can_resolve: b.status === 'open' && canResolve(db, user, b, standup),
  };
  if (b.status === 'resolved') {
    const by = b.resolved_by ? (cache.people[b.resolved_by] || (cache.people[b.resolved_by] = getPerson(db, b.resolved_by))) : null;
    const when = fmtDate(dateInZone(fromIso(b.resolved_at), user.time_zone), year);
    Object.assign(out, {
      resolved_at: b.resolved_at, resolved_by: by ? by.name : null, resolution_note: b.resolution_note,
      resolved_check_in_id: b.resolved_check_in_id,
      resolved_time: timeInZone(fromIso(b.resolved_at), user.time_zone),
      resolved_line: `Resolved by ${by ? by.name : 'someone'} on ${when}${b.resolution_note ? `: ${b.resolution_note}` : ''}`,
    });
  }
  return out;
}

// Open blockers, oldest first: opened_on, opened_at, person name.
// standupId limits the list to one standup (the feed).
function listOpen(db, user, now, { standupId = null } = {}) {
  const rows = db.prepare(`SELECT b.* FROM blocker b JOIN person p ON p.id = b.person_id
    WHERE b.status = 'open' ${standupId ? 'AND b.standup_id = ?' : ''}
    ORDER BY b.opened_on, b.opened_at, p.name COLLATE NOCASE`).all(...(standupId ? [standupId] : []));
  const cache = { standups: {}, people: {} };
  return rows.filter((b) => canSee(db, user, cache.standups[b.standup_id] || (cache.standups[b.standup_id] = getStandup(db, b.standup_id))))
    .map((b) => present(db, user, b, now, cache));
}

// Resolved in the last 30 days, newest first.
function listResolved(db, user, now) {
  const since = toIso(now - RESOLVED_DAYS * DAY_MS);
  const rows = db.prepare(`SELECT b.* FROM blocker b JOIN person p ON p.id = b.person_id
    WHERE b.status = 'resolved' AND b.resolved_at >= ? ORDER BY b.resolved_at DESC, p.name COLLATE NOCASE`).all(since);
  const cache = { standups: {}, people: {} };
  return rows.filter((b) => canSee(db, user, cache.standups[b.standup_id] || (cache.standups[b.standup_id] = getStandup(db, b.standup_id))))
    .map((b) => present(db, user, b, now, cache));
}

function openCount(db, user, now) { return listOpen(db, user, now).length; }
function countLine(n) { return `${n} open ${n === 1 ? 'blocker' : 'blockers'}`; }

// R11: resolve from the Blockers page or the feed, with an optional note.
// R10: the status check runs inside the transaction.
function resolveBlocker(db, clock, user, blockerId, input) {
  const b0 = db.prepare('SELECT * FROM blocker WHERE id = ?').get(blockerId);
  if (!b0) throw new AppError(404, 'Not found');
  const standup = getStandup(db, b0.standup_id);
  if (!canSee(db, user, standup)) throw new AppError(404, 'Not found');
  const person = getPerson(db, b0.person_id);
  if (!canResolve(db, user, b0, standup)) throw new AppError(403, MSG.resolveRefusal(person.name, standup.name));
  const note = has(input, 'note') ? String(Array.isArray(input.note) ? input.note[input.note.length - 1] : input.note ?? '').replace(/\r\n?/g, '\n').trim() : '';
  if (note.length > NOTE_MAX) throw new AppError(400, MSG.noteLength);
  return tx(db, () => {
    const b = db.prepare('SELECT * FROM blocker WHERE id = ?').get(blockerId);
    if (b.status !== 'open') {
      const by = b.resolved_by ? getPerson(db, b.resolved_by) : null;
      throw new AppError(409, MSG.alreadyResolved(by ? by.name : 'someone'));
    }
    const nowIso = toIso(clock.now());
    const r = db.prepare(`UPDATE blocker SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = ?, resolved_check_in_id = NULL
      WHERE id = ? AND status = 'open'`).run(nowIso, user.id, note || null, b.id);
    if (r.changes !== 1) throw new AppError(409, MSG.alreadyResolved(user.name));
    // Section 12: when someone else resolves it, the blocked person is told
    // (queued in this transaction, R17).
    const notifications = [];
    if (b.person_id !== user.id) {
      const id = notify.queueBlockerResolved(db, { standup, blocker: b, person: getPerson(db, b.person_id), resolver: user, note: note || null, now: fromIso(nowIso) });
      if (id) notifications.push(id);
    }
    return { id: b.id, standup_id: b.standup_id, resolved_at: nowIso, resolved_by: user.name, resolution_note: note || null, notifications };
  });
}

module.exports = { MSG, listOpen, listResolved, openCount, countLine, resolveBlocker, canResolve, NOTE_MAX };
