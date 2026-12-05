'use strict';
// Standup feed (screen 4): one report date at a time, built on the section 7
// day status. SELECTs only (R18).

const { dateInZone, timeInZone, fromIso, addDays, isoWeekday, isValidDate } = require('./tz');
const { AppError, canManage } = require('./access');
const { loadDayStatus } = require('./daystatus');
const { listOpen } = require('./blockers');
const { fmtDate } = require('./format');

// The standup's report dates are its weekdays; previous/next step between them.
function stepDate(standup, date, dir) {
  let d = date;
  for (let i = 0; i < 7; i++) {
    d = addDays(d, dir);
    if (standup.days.includes(isoWeekday(d))) return d;
  }
  return addDays(date, dir);
}

// The latest date worth showing: today in the standup's zone, or a later
// report date that already has check-ins (zones ahead of the standup's).
function latestDate(db, standup, now) {
  const today = dateInZone(now, standup.time_zone);
  const row = db.prepare('SELECT MAX(report_date) AS d FROM check_in WHERE standup_id = ?').get(standup.id);
  return row && row.d && row.d > today ? row.d : today;
}
function earliestDate(db, standup) {
  const created = standup.created_at.slice(0, 10);
  const row = db.prepare('SELECT MIN(report_date) AS d FROM check_in WHERE standup_id = ?').get(standup.id);
  return row && row.d && row.d < created ? row.d : created;
}

function feedData(db, user, standup, dateParam, now) {
  const today = dateInZone(now, standup.time_zone);
  let date = today;
  if (dateParam !== undefined && dateParam !== null && dateParam !== '') {
    if (!isValidDate(String(dateParam))) throw new AppError(400, 'Pick a date as YYYY-MM-DD.');
    date = String(dateParam);
  }
  const year = Number(dateInZone(now, user.time_zone).slice(0, 4));
  const status = loadDayStatus(db, standup, date, now);
  const qPos = {};
  for (const q of db.prepare('SELECT id, position, required FROM question WHERE standup_id = ?').all(standup.id)) qPos[q.id] = q;

  const reports = status.reported.map((e) => {
    const c = e.check_in;
    const ms = fromIso(c.submitted_at);
    const localDate = dateInZone(ms, user.time_zone);
    const time = timeInZone(ms, user.time_zone);
    const answers = db.prepare('SELECT * FROM answer WHERE check_in_id = ?').all(c.id)
      .sort((a, b) => (qPos[a.question_id] ? qPos[a.question_id].position : 0) - (qPos[b.question_id] ? qPos[b.question_id].position : 0))
      .map((a) => ({
        question_id: a.question_id, position: qPos[a.question_id] ? qPos[a.question_id].position : null,
        question: a.question_text, kind: a.kind,
        answer: a.kind === 'choice' ? (a.choice || '') : (a.text || ''),
        blocker_action: a.blocker_action,
      }))
      .filter((a) => a.answer !== ''); // empty optional answers are skipped
    return {
      person_id: e.person_id, name: e.name, email: e.email, check_in_id: c.id, status: c.status,
      submitted_at: c.submitted_at, edited_at: c.edited_at,
      time: localDate === date ? time : `${fmtDate(localDate, year)} ${time}`,
      late: c.status === 'late', edited: !!c.edited_at, answers,
    };
  });
  const manager = canManage(db, user, standup);
  const nudgerName = (id) => (id ? (db.prepare('SELECT name FROM person WHERE id = ?').get(id) || {}).name || null : null);
  const names = (list) => list.map((e) => {
    const c = e.check_in;
    const out = {
      person_id: e.person_id, name: e.name, email: e.email,
      check_in_id: c ? c.id : null, check_in_status: c ? c.status : null,
    };
    if (c) {
      out.nudged_at = c.nudged_at || null;
      out.nudged_time = c.nudged_at ? timeInZone(fromIso(c.nudged_at), user.time_zone) : null;
      out.nudged_by = nudgerName(c.nudged_by);
    }
    // R14: managers and admins see Nudge next to waiting people with an open check-in.
    out.can_nudge = !!(manager && c && c.status === 'open' && fromIso(c.closes_at) > now);
    return out;
  });
  const next = stepDate(standup, date, 1);
  const prev = stepDate(standup, date, -1);
  return {
    standup: { id: standup.id, name: standup.name, status: standup.status },
    can_manage: manager,
    date, date_label: fmtDate(date, year), today,
    is_report_day: standup.days.includes(isoWeekday(date)),
    header: status.line, reported_count: status.reported_count, counted: status.counted,
    reports,
    waiting: names(status.waiting), missed: names(status.missed), away: names(status.away),
    open_blockers: listOpen(db, user, now, { standupId: standup.id }),
    prev: prev >= earliestDate(db, standup) ? prev : null,
    next: next <= latestDate(db, standup, now) ? next : null,
  };
}

module.exports = { feedData, stepDate };
