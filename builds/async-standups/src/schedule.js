'use strict';
// Section 6: schedules and time zones. Everything here is pure: no database,
// no clock reads. Callers pass "now" in explicitly.

const { localToUtcMs, toIso, fromIso, addDays, isoWeekday, dateInZone } = require('./tz');

// The schedule zone of a member: the person's zone for timing "local", the
// standup's zone for timing "fixed".
function scheduleZoneFor(standup, person) {
  return standup.timing === 'fixed' ? standup.time_zone : person.time_zone;
}

// The three instants of a check-in for report date D in the schedule zone.
// In:  standup ({ prompt_time, due_time }), scheduleZone (IANA), reportDate ("YYYY-MM-DD")
// Out: { prompt_at, due_at, closes_at } as UTC ISO strings.
function computeCheckInTimes(standup, scheduleZone, reportDate) {
  return {
    prompt_at: toIso(localToUtcMs(reportDate, standup.prompt_time, scheduleZone)),
    due_at: toIso(localToUtcMs(reportDate, standup.due_time, scheduleZone)),
    closes_at: toIso(localToUtcMs(addDays(reportDate, 1), '00:00', scheduleZone)),
  };
}

const LOOKAHEAD_DAYS = 60;

// "Next check-in" for one member who reports (section 6).
// In: standup ({ status, days, prompt_time, due_time, timing, time_zone }),
//     scheduleZone, joinedAt (ISO), existingDates (Set of report dates that
//     already have a check-in), outOfOffice ([{ start_date, end_date }]), now (ms).
// Out: { kind: 'paused' } | { kind: 'none' } |
//      { kind: 'next', report_date, prompt_at, due_at, closes_at, away_until }
function nextCheckIn({ standup, scheduleZone, joinedAt, existingDates, outOfOffice, now }) {
  if (standup.status === 'paused') return { kind: 'paused' };
  const days = new Set(standup.days);
  const joinedMs = fromIso(joinedAt);
  const today = dateInZone(now, scheduleZone);
  let awayUntil = null;
  for (let i = 0; i < LOOKAHEAD_DAYS; i++) {
    const d = addDays(today, i);
    if (!days.has(isoWeekday(d))) continue;
    if (existingDates && existingDates.has(d)) continue;
    const t = computeCheckInTimes(standup, scheduleZone, d);
    if (fromIso(t.closes_at) <= now) continue;
    if (fromIso(t.prompt_at) <= joinedMs) continue;
    const ooo = (outOfOffice || []).find((p) => p.start_date <= d && d <= p.end_date);
    if (ooo) { awayUntil = ooo.end_date; continue; }
    return { kind: 'next', report_date: d, ...t, away_until: awayUntil };
  }
  return { kind: 'none', away_until: awayUntil };
}

// Section 6 "Creating check-ins": which check-ins the scheduled job creates
// now. Pure: no database, no clock reads.
// In:
//   standups    [{ id, status, days, timing, time_zone, prompt_time, due_time }]
//   members     [{ standup_id, person_id, reports, removed_at, joined_at }]
//   people      { [person_id]: { id, active, time_zone } }
//   existing    Set of "standup_id|person_id|report_date" for check-ins that exist
//   outOfOffice [{ person_id, start_date, end_date }]
//   now         epoch ms
// Out: [{ standup_id, person_id, report_date, schedule_zone, prompt_at, due_at,
//         closes_at, status: 'open' | 'away' }]
function planCheckIns({ standups, members, people, existing, outOfOffice, now }) {
  const byId = new Map(standups.map((s) => [s.id, s]));
  const out = [];
  for (const m of members) {
    const standup = byId.get(m.standup_id);
    const person = people[m.person_id];
    // 1. Active standup, member reports and is not removed, person active.
    if (!standup || standup.status !== 'active') continue;
    if (!m.reports || m.removed_at || !person || !person.active) continue;
    // 2. D is today in the schedule zone and one of the standup's days.
    const zone = scheduleZoneFor(standup, person);
    const d = dateInZone(now, zone);
    if (!standup.days.includes(isoWeekday(d))) continue;
    // 3. prompt_at <= now < closes_at, and prompt_at later than joined_at.
    const t = computeCheckInTimes(standup, zone, d);
    const promptMs = fromIso(t.prompt_at);
    if (!(promptMs <= now && now < fromIso(t.closes_at))) continue;
    if (!(promptMs > fromIso(m.joined_at))) continue;
    // 4. No check-in exists for that standup, person and D.
    if (existing && existing.has(`${standup.id}|${m.person_id}|${d}`)) continue;
    const away = (outOfOffice || []).some((p) => p.person_id === m.person_id && p.start_date <= d && d <= p.end_date);
    out.push({
      standup_id: standup.id, person_id: m.person_id, report_date: d, schedule_zone: zone,
      ...t, status: away ? 'away' : 'open',
    });
  }
  return out;
}

module.exports = { scheduleZoneFor, computeCheckInTimes, nextCheckIn, planCheckIns, LOOKAHEAD_DAYS };
