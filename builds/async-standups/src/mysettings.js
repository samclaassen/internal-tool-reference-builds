'use strict';
// My settings (screen 9): the person's own time zone (R13), an email summary
// toggle for each standup they belong to, and out-of-office periods (R12).
// Every action changes only the signed-in person's own data.

const { tx, newId } = require('./db');
const { toIso, dateInZone, isValidDate, isValidTimeZone } = require('./tz');
const { AppError, findStandup } = require('./access');
const { fmtDate, fmtRange } = require('./format');
const { bool, has } = require('./people');

const OOO_MAX_DAYS = 90;
const NOTE_MAX = 100;

const MSG = {
  startBeforeToday: "Out-of-office can't start before today.",
  endBeforeStart: 'The end date is before the start date.',
  tooLong: 'Out-of-office can be at most 90 days.',
  overlaps: (range) => `Overlaps your out-of-office ${range}.`,
  badDate: 'Pick the start and end dates as YYYY-MM-DD.',
  noteLength: 'Keep the note to 100 characters or fewer.',
  zone: 'Pick a time zone from the list.',
};

const last = (v) => (Array.isArray(v) ? v[v.length - 1] : v);
const str = (v) => String(last(v) ?? '').trim();
const yearOf = (now, zone) => Number(dateInZone(now, zone).slice(0, 4));

function memberships(db, user) {
  return db.prepare(`SELECT m.*, s.name AS standup_name FROM member m JOIN standup s ON s.id = m.standup_id
    WHERE m.person_id = ? AND m.removed_at IS NULL ORDER BY s.name COLLATE NOCASE`).all(user.id)
    .map((m) => ({ standup_id: m.standup_id, standup_name: m.standup_name, email_summary: !!m.email_summary, reports: !!m.reports, is_manager: !!m.is_manager }));
}

function periods(db, user, now) {
  const year = yearOf(now, user.time_zone);
  return db.prepare('SELECT * FROM out_of_office WHERE person_id = ? ORDER BY start_date').all(user.id)
    .map((p) => ({ ...p, range: fmtRange(p.start_date, p.end_date, year) }));
}

// SELECTs only (R18).
function mySettingsData(db, user, now) {
  const today = dateInZone(now, user.time_zone);
  return {
    name: user.name, email: user.email, time_zone: user.time_zone, today, today_label: fmtDate(today, yearOf(now, user.time_zone)),
    standups: memberships(db, user),
    out_of_office: periods(db, user, now),
  };
}

function setTimeZone(db, clock, user, input) {
  const zone = str(input.time_zone);
  if (!isValidTimeZone(zone)) throw new AppError(400, MSG.zone);
  return tx(db, () => {
    db.prepare('UPDATE person SET time_zone = ? WHERE id = ?').run(zone, user.id);
    return { time_zone: zone };
  });
}

// Accepts any of:
//   standup=<id|slug> & email_summary=0/1          (one standup)
//   summary_<standup id>=0/1 for each standup      (the My settings form)
//   JSON summaries: { <standup id|slug|name>: true/false }
function setEmailSummaries(db, clock, user, input) {
  const mine = new Map(memberships(db, user).map((m) => [m.standup_id, m]));
  const changes = new Map();
  const resolve = (key) => {
    const s = findStandup(db, String(key));
    if (!s || !mine.has(s.id)) throw new AppError(404, 'Not found');
    return s.id;
  };
  if (has(input, 'standup')) changes.set(resolve(str(input.standup)), bool(input.email_summary));
  if (input.summaries && typeof input.summaries === 'object') {
    for (const [k, v] of Object.entries(input.summaries)) changes.set(resolve(k), bool(v));
  }
  for (const [k, v] of Object.entries(input)) {
    if (k.startsWith('summary_')) changes.set(resolve(k.slice('summary_'.length)), bool(v));
  }
  return tx(db, () => {
    const upd = db.prepare('UPDATE member SET email_summary = ? WHERE standup_id = ? AND person_id = ? AND removed_at IS NULL');
    for (const [standupId, on] of changes) upd.run(on ? 1 : 0, standupId, user.id);
    return { standups: memberships(db, user) };
  });
}

function daysInclusive(start, end) {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
}

// R12: add a period. Saving it turns each open, unsubmitted check-in whose
// report date it covers into away, in the same transaction.
function addOutOfOffice(db, clock, user, input) {
  const start = str(input.start_date);
  const end = has(input, 'end_date') && str(input.end_date) !== '' ? str(input.end_date) : start;
  if (!isValidDate(start) || !isValidDate(end)) throw new AppError(400, MSG.badDate);
  const note = String(last(input.note) ?? '').replace(/\r\n?/g, '\n').trim();
  return tx(db, () => {
    const now = clock.now();
    const today = dateInZone(now, user.time_zone);
    if (start < today) throw new AppError(400, MSG.startBeforeToday);
    if (end < start) throw new AppError(400, MSG.endBeforeStart);
    if (daysInclusive(start, end) > OOO_MAX_DAYS) throw new AppError(400, MSG.tooLong);
    if (note.length > NOTE_MAX) throw new AppError(400, MSG.noteLength);
    const clash = db.prepare(`SELECT * FROM out_of_office WHERE person_id = ? AND start_date <= ? AND end_date >= ?
      ORDER BY start_date LIMIT 1`).get(user.id, end, start);
    if (clash) throw new AppError(409, MSG.overlaps(fmtRange(clash.start_date, clash.end_date, yearOf(now, user.time_zone))));
    const id = newId();
    const nowIso = toIso(now);
    db.prepare('INSERT INTO out_of_office (id, person_id, start_date, end_date, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, user.id, start, end, note || null, nowIso);
    // Open check-ins past closes_at count as missed (section 7), so they stay.
    const away = db.prepare(`UPDATE check_in SET status = 'away' WHERE person_id = ? AND status = 'open' AND submitted_at IS NULL
      AND report_date >= ? AND report_date <= ? AND closes_at > ?`).run(user.id, start, end, nowIso).changes;
    return { id, start_date: start, end_date: end, note: note || null, turned_away: away };
  });
}

// Deleting a period never changes check-ins that already exist.
function deleteOutOfOffice(db, clock, user, id) {
  return tx(db, () => {
    const p = db.prepare('SELECT * FROM out_of_office WHERE id = ?').get(id);
    if (!p || p.person_id !== user.id) throw new AppError(404, 'Not found');
    db.prepare('DELETE FROM out_of_office WHERE id = ?').run(id);
    return { id };
  });
}

// Period lookup by id, or by start date (periods never overlap).
function findPeriodId(db, user, idOrDate) {
  const byId = db.prepare('SELECT id FROM out_of_office WHERE id = ? AND person_id = ?').get(idOrDate, user.id);
  if (byId) return byId.id;
  const byDate = db.prepare('SELECT id FROM out_of_office WHERE start_date = ? AND person_id = ?').get(idOrDate, user.id);
  return byDate ? byDate.id : idOrDate;
}

module.exports = {
  MSG, mySettingsData, setTimeZone, setEmailSummaries, addOutOfOffice, deleteOutOfOffice, findPeriodId,
};
