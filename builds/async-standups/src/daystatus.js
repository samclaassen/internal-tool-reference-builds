'use strict';
// Section 7 "Day status": who reported, who is waiting, who missed and who is
// away for one report date of one standup. The feed uses it now; the Phase 3
// daily summary reuses it.
//
// dayStatus() is pure (no database, no clock reads). loadDayStatus() gathers
// its inputs with SELECTs only (R18).

const { computeCheckInTimes, scheduleZoneFor } = require('./schedule');
const { fromIso, isoWeekday } = require('./tz');

const SUBMITTED = new Set(['on_time', 'late']);

// Screens treat an open check-in whose closes_at has passed as missed until
// the scheduled job records it (section 7).
function effectiveStatus(checkIn, now) {
  if (checkIn.status === 'open' && fromIso(checkIn.closes_at) <= now) return 'missed';
  return checkIn.status;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name);

// In:
//   standup     { id, status, days, timing, time_zone, prompt_time, due_time }
//   reportDate  "YYYY-MM-DD"
//   members     [{ person_id, name, email, time_zone, active, reports, removed_at, joined_at }]
//               every membership row of the standup (removed ones included)
//   checkIns    [{ ...check_in }] the standup's check-ins for reportDate
//   outOfOffice [{ person_id, start_date, end_date }]
//   people      { [person_id]: { id, name, email, time_zone } } (for check-ins of non-members)
//   now         epoch ms
// Out: { report_date, reported, waiting, missed, away, reported_count, counted, line }
//   Each entry: { person_id, name, email, check_in (or null), status }
function dayStatus({ standup, reportDate, members, checkIns, outOfOffice, people, now }) {
  const byPerson = new Map(checkIns.map((c) => [c.person_id, c]));
  const listed = new Map(); // person_id -> entry
  const reported = []; const waiting = []; const missed = []; const away = [];

  function place(entry, bucket) {
    listed.set(entry.person_id, entry);
    entry.status = bucket;
    ({ reported, waiting, missed, away })[bucket].push(entry);
  }

  // Members who report (not removed, person active).
  for (const m of members) {
    if (!m.reports || m.removed_at || !m.active) continue;
    const c = byPerson.get(m.person_id) || null;
    const entry = { person_id: m.person_id, name: m.name, email: m.email, check_in: c };
    if (c) {
      const s = effectiveStatus(c, now);
      if (SUBMITTED.has(s)) place(entry, 'reported');
      else if (s === 'away') place(entry, 'away');
      else if (s === 'missed') place(entry, 'missed');
      else place(entry, 'waiting');
      continue;
    }
    // No check-in for D.
    if (standup.status === 'paused') continue;
    if (!standup.days.includes(isoWeekday(reportDate))) continue;
    const zone = scheduleZoneFor(standup, m);
    const t = computeCheckInTimes(standup, zone, reportDate);
    if (fromIso(t.closes_at) <= now) continue; // that day isn't counted
    if (!(fromIso(m.joined_at) < fromIso(t.prompt_at))) continue;
    const ooo = outOfOffice.some((p) => p.person_id === m.person_id && p.start_date <= reportDate && reportDate <= p.end_date);
    place(entry, ooo ? 'away' : 'waiting');
  }

  // Anyone else with a submitted check-in for D (removed members, members who
  // no longer report, deactivated people) stays listed under Reported.
  for (const c of checkIns) {
    if (listed.has(c.person_id) || !SUBMITTED.has(c.status)) continue;
    const p = people[c.person_id] || { name: '', email: '' };
    place({ person_id: c.person_id, name: p.name, email: p.email, check_in: c, removed: true }, 'reported');
  }

  reported.sort((a, b) => a.check_in.submitted_at.localeCompare(b.check_in.submitted_at) || byName(a, b));
  waiting.sort(byName); missed.sort(byName); away.sort(byName);
  const counted = reported.length + waiting.length + missed.length;
  return {
    report_date: reportDate,
    reported, waiting, missed, away,
    reported_count: reported.length,
    counted,
    line: `${reported.length} of ${counted} reported`,
  };
}

// Reads everything dayStatus() needs. SELECTs only.
function loadDayStatus(db, standup, reportDate, now) {
  const members = db.prepare(`SELECT m.person_id, m.reports, m.removed_at, m.joined_at, p.name, p.email, p.time_zone, p.active
    FROM member m JOIN person p ON p.id = m.person_id WHERE m.standup_id = ?`).all(standup.id)
    .map((m) => ({ ...m, reports: !!m.reports, active: !!m.active }));
  const checkIns = db.prepare('SELECT * FROM check_in WHERE standup_id = ? AND report_date = ?').all(standup.id, reportDate);
  const outOfOffice = db.prepare(`SELECT o.person_id, o.start_date, o.end_date FROM out_of_office o
    WHERE o.start_date <= ? AND o.end_date >= ?`).all(reportDate, reportDate);
  const people = {};
  for (const c of checkIns) {
    const p = db.prepare('SELECT id, name, email, time_zone FROM person WHERE id = ?').get(c.person_id);
    if (p) people[p.id] = p;
  }
  return dayStatus({ standup, reportDate, members, checkIns, outOfOffice, people, now });
}

module.exports = { dayStatus, loadDayStatus, effectiveStatus, SUBMITTED };
