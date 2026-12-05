'use strict';
// Phase 3 rules without database access: cycles (section 7, R7) and the
// hourly job's schedule, reminders (R8) and Friday summary (R9).

const T = require('./time');
const E = require('./engine');
const { isActive } = require('./rules');

const STALE_DAYS = 7;

// ---------- cycles ----------

function rangesOverlap(a, b) {
  return a.starts_on <= b.ends_on && b.starts_on <= a.ends_on;
}

/**
 * Create-cycle validation: name, dates, and no overlap with another cycle.
 * raw: { name, starts_on, ends_on }; cycles: existing cycle rows.
 */
function validateCycle(raw, cycles) {
  const errors = [];
  const name = String(raw.name ?? '').trim().replace(/\s+/g, ' ');
  const startsOn = String(raw.starts_on ?? '').trim();
  const endsOn = String(raw.ends_on ?? '').trim();
  if (!name) errors.push('Cycle name is required.');
  else if (name.length > 50) errors.push('Cycle name can be at most 50 characters.');
  else if (cycles.some((c) => c.name.toLowerCase() === name.toLowerCase())) errors.push(`There is already a cycle called ${name}.`);
  const startOk = T.isValidDateStr(startsOn);
  const endOk = T.isValidDateStr(endsOn);
  if (!startOk) errors.push('Enter a valid start date.');
  if (!endOk) errors.push('Enter a valid end date.');
  if (startOk && endOk) {
    if (endsOn <= startsOn) errors.push('The end date must be after the start date.');
    else {
      const clash = cycles.find((c) => rangesOverlap(c, { starts_on: startsOn, ends_on: endsOn }));
      if (clash) {
        errors.push(`These dates overlap ${clash.name} (${T.formatDateStr(clash.starts_on)} to ${T.formatDateStr(clash.ends_on)}). Cycles must not overlap.`);
      }
    }
  }
  return { errors, values: { name, starts_on: startsOn, ends_on: endsOn } };
}

/** Add calendar months to a 'YYYY-MM-DD' date, clamping to the month's last day. */
function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

function quarterNameOf(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  return `Q${Math.ceil(m / 3)} ${y}`;
}

/** The name after "Q4 2026" is "Q1 2027"; other names fall back to the quarter of the start date. */
function nextCycleName(prevName, startsOn) {
  const m = /^Q([1-4]) (\d{4})$/.exec(String(prevName || '').trim());
  if (m) {
    const q = Number(m[1]), y = Number(m[2]);
    return q === 4 ? `Q1 ${y + 1}` : `Q${q + 1} ${y}`;
  }
  return quarterNameOf(startsOn);
}

function uniqueName(name, cycles) {
  const taken = (n) => cycles.some((c) => c.name.toLowerCase() === n.toLowerCase());
  if (!taken(name)) return name;
  for (let i = 2; ; i++) if (!taken(`${name} (${i})`)) return `${name} (${i})`;
}

/**
 * The cycle that follows `after`: it starts the day after `after` ends and
 * lasts three calendar months (a calendar quarter when `after` ends on a
 * quarter end). Without `after`, the calendar quarter containing today.
 */
function suggestNextCycle(after, cycles, today) {
  if (!after) {
    const [y, m] = today.split('-').map(Number);
    const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
    const start = `${y}-${String(qStartMonth).padStart(2, '0')}-01`;
    return { name: uniqueName(quarterNameOf(start), cycles), starts_on: start, ends_on: T.addDays(addMonths(start, 3), -1) };
  }
  const start = T.addDays(after.ends_on, 1);
  return { name: uniqueName(nextCycleName(after.name, start), cycles), starts_on: start, ends_on: T.addDays(addMonths(start, 3), -1) };
}

/** The first cycle that starts after this one ends (the carry-forward target), or null. */
function nextCycleAfter(cycle, cycles) {
  return cycles
    .filter((c) => c.id !== cycle.id && c.starts_on > cycle.ends_on)
    .sort((a, b) => (a.starts_on < b.starts_on ? -1 : 1))[0] || null;
}

function activateRefusal(cycle, cycles) {
  if (cycle.status !== 'planning') return `${cycle.name} is ${cycle.status}. Only a cycle in planning can be activated.`;
  const active = cycles.find((c) => c.status === 'active' && c.id !== cycle.id);
  if (active) return `Only one cycle can be active at a time. Close ${active.name} before activating ${cycle.name}.`;
  return null;
}

function closeRefusal(cycle) {
  if (cycle.status === 'closed') return `${cycle.name} is closed.`;
  if (cycle.status !== 'active') return `${cycle.name} is not active. Only the active cycle can be closed.`;
  return null;
}

/** The most recently closed cycle (latest closed_at, then latest end date). */
function mostRecentlyClosed(cycles) {
  return cycles
    .filter((c) => c.status === 'closed')
    .sort((a, b) => ((b.closed_at || '') > (a.closed_at || '') ? 1 : (b.closed_at || '') < (a.closed_at || '') ? -1 : b.ends_on > a.ends_on ? 1 : -1))[0] || null;
}

function reopenRefusal(cycle, cycles) {
  if (cycle.status !== 'closed') return `${cycle.name} is not closed, so it can't be reopened.`;
  const latest = mostRecentlyClosed(cycles);
  if (!latest || latest.id !== cycle.id) return `Only the most recently closed cycle (${latest ? latest.name : 'none'}) can be reopened.`;
  const active = cycles.find((c) => c.status === 'active');
  if (active) return `Only one cycle can be active at a time. Close ${active.name} before reopening ${cycle.name}.`;
  return null;
}

const REOPEN_REASON_MIN = 5;
const REOPEN_REASON_MAX = 300;

function validateReopenReason(raw) {
  const reason = String(raw ?? '').trim();
  if (reason.length < REOPEN_REASON_MIN || reason.length > REOPEN_REASON_MAX) {
    return { reason, error: `Reopening a cycle needs a reason of ${REOPEN_REASON_MIN} to ${REOPEN_REASON_MAX} characters${reason ? ` (it is ${reason.length})` : ''}.` };
  }
  return { reason, error: null };
}

/**
 * R7 final scores. objectives: [{ objective, krs }].
 * Returns [{ objective, finalScoreBp, krs: [{ kr, finalBp }] }].
 * Key result final progress is its exact progress at this moment in basis
 * points; the objective score is the average of the exact progress.
 */
function closingScores(objectives) {
  return objectives.map(({ objective, krs }) => ({
    objective,
    finalScoreBp: krs.length ? E.toBp(E.objectiveProgress(krs)) : null,
    krs: krs.map((kr) => ({ kr, finalBp: E.toBp(E.krProgress(kr).value) })),
  }));
}

/** The key result copied into the next cycle: start = final value, same target (R7). */
function carriedKeyResult(kr) {
  if (kr.metric === 'milestone') return { start_x100: 0, target_x100: 100, current_x100: 0 };
  return { start_x100: Number(kr.current_x100), target_x100: Number(kr.target_x100), current_x100: Number(kr.current_x100) };
}

// ---------- hourly job schedule ----------

/** Is a weekly slot (day + 'HH:MM') due right now? Due from that time until the end of that day, company time. */
function slotDue(now, tz, day, time) {
  const date = T.dateInTz(now, tz);
  const weekday = T.weekdayOf(date);
  const hhmm = T.timeInTz(now, tz);
  return { due: weekday === day && hhmm >= time, date, weekday, time: hhmm };
}

/** The next moment (UTC Date) of a weekly slot strictly after now. */
function nextSlot(now, tz, day, time) {
  const today = T.dateInTz(now, tz);
  for (let i = 0; i <= 7; i++) {
    const d = T.addDays(today, i);
    if (T.weekdayOf(d) !== day) continue;
    const at = T.zonedToUtc(d, time, tz);
    if (at.getTime() > now.getTime()) return at;
  }
  return T.zonedToUtc(T.addDays(today, 7), time, tz);
}

/** Whole days since the last check-in (company calendar days); never checked in counts from the cycle start. */
function daysWithoutCheckIn(kr, cycle, tz, today) {
  const from = kr.last_check_in_at ? T.dateInTz(new Date(kr.last_check_in_at), tz) : cycle.starts_on;
  return Math.max(0, T.daysBetween(from, today));
}

function isStale(kr, cycle, tz, today) {
  return daysWithoutCheckIn(kr, cycle, tz, today) >= STALE_DAYS;
}

/**
 * R8 recipients. items: [{ kr, objective }] in the active cycle.
 * Each stale key result goes to its owner; if the owner is inactive, to the
 * objective owner, and if that person is inactive too, to the team lead.
 * Returns [{ person, items: [{ kr, objective, days, standIn }] }] in people order.
 */
function reminderPlan(items, { cycle, tz, today, peopleById, teamsById }) {
  const byPerson = new Map();
  for (const it of items) {
    if (!isStale(it.kr, cycle, tz, today)) continue;
    const owner = peopleById.get(it.kr.owner_id);
    let to = owner, standIn = null;
    if (!isActive(owner)) {
      const objOwner = peopleById.get(it.objective.owner_id);
      const team = it.objective.team_id ? teamsById.get(it.objective.team_id) : null;
      const lead = team && team.lead_id ? peopleById.get(team.lead_id) : null;
      if (isActive(objOwner)) { to = objOwner; standIn = 'objective owner'; }
      else if (isActive(lead)) { to = lead; standIn = 'team lead'; }
      else to = null;
    }
    if (!to) continue;
    if (!byPerson.has(to.id)) byPerson.set(to.id, { person: to, items: [] });
    byPerson.get(to.id).items.push({ ...it, days: daysWithoutCheckIn(it.kr, cycle, tz, today), standIn, ownerName: owner ? owner.name : 'Unknown' });
  }
  const order = [...peopleById.keys()];
  return [...byPerson.values()].sort((a, b) => order.indexOf(a.person.id) - order.indexOf(b.person.id));
}

/** R9 recipients: active admins and active team leads, one each, in people order. */
function summaryRecipients(people, teams) {
  const leads = new Set(teams.map((t) => t.lead_id).filter(Boolean));
  return people.filter((p) => isActive(p) && (p.role === 'admin' || leads.has(p.id)));
}

/**
 * R9 summary facts for a cycle, using the shared engine (R3).
 * objectives: [{ objective, krs }].
 */
function summaryFacts(cycle, objectives, { tz, today, peopleById }) {
  const elapsed = E.cycleElapsed(cycle, today);
  const all = [];
  const objectiveRows = objectives.map(({ objective, krs }) => {
    const prog = E.objectiveProgress(krs);
    for (const kr of krs) {
      const p = E.krProgress(kr);
      const owner = peopleById.get(kr.owner_id);
      all.push({
        kr, objective, pct: E.toPercent(p.value), exceeded: p.exceeded,
        pace: E.krPace(kr, elapsed.fraction), ownerName: owner ? owner.name : 'Unknown',
        days: daysWithoutCheckIn(kr, cycle, tz, today), neverCheckedIn: !kr.last_check_in_at,
      });
    }
    return { objective, progress: prog, pct: E.toPercent(prog) };
  });
  let overall = E.ZERO;
  if (objectiveRows.length) {
    let sum = E.ZERO;
    for (const r of objectiveRows) sum = E.add(sum, r.progress);
    overall = E.frac(sum.n, sum.d * BigInt(objectiveRows.length));
  }
  return {
    elapsed, expectedPct: E.toPercent(elapsed.fraction), overallPct: E.toPercent(overall), objectiveRows,
    behind: all.filter((x) => x.pace === 'behind'),
    atRisk: all.filter((x) => x.kr.confidence === 'at_risk'),
    offTrack: all.filter((x) => x.kr.confidence === 'off_track'),
    stale: all.filter((x) => x.days >= STALE_DAYS),
  };
}

module.exports = {
  STALE_DAYS, validateCycle, addMonths, nextCycleName, suggestNextCycle, nextCycleAfter, rangesOverlap,
  activateRefusal, closeRefusal, reopenRefusal, mostRecentlyClosed, validateReopenReason,
  REOPEN_REASON_MIN, REOPEN_REASON_MAX, closingScores, carriedKeyResult,
  slotDue, nextSlot, daysWithoutCheckIn, isStale, reminderPlan, summaryRecipients, summaryFacts,
};
