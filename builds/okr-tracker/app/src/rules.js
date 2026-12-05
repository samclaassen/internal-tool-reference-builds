'use strict';
// Section 4 permissions and business rules R1, R2, R6 plus section 13 edge
// cases. Pure functions: no database access, so they can be unit tested.

const { parseValue } = require('./engine');

const MAX_KRS = 5;
const MAX_OBJECTIVES = 5;
const METRICS = ['number', 'percent', 'currency', 'milestone'];
const DIRECTIONS = ['increase', 'decrease'];
const CONFIDENCES = ['on_track', 'at_risk', 'off_track'];
const ROLES = ['admin', 'member'];

// ---------- permissions (section 4) ----------

function isActive(person) { return !!person && Number(person.active) === 1; }
function isAdmin(person) { return isActive(person) && person.role === 'admin'; }

function teamLeadId(teamId, teams) {
  if (!teamId) return null;
  const t = Array.isArray(teams) ? teams.find((x) => x.id === teamId) : teams[teamId];
  return t ? t.lead_id : null;
}

/** Is this person the lead of the given team? */
function leadsTeam(person, teamId, teams) {
  return isActive(person) && !!teamId && teamLeadId(teamId, teams) === person.id;
}

function canCreateObjective(person, level, teamId, teams) {
  if (isAdmin(person)) return true;
  return level === 'team' && leadsTeam(person, teamId, teams);
}

/** Edit an objective and add, edit, reorder or delete its key results. */
function canEditObjective(person, obj, teams) {
  if (!isActive(person) || !obj) return false;
  if (isAdmin(person)) return true;
  if (obj.level === 'team' && leadsTeam(person, obj.team_id, teams)) return true;
  return obj.owner_id === person.id;
}

/** Delete an objective or change who owns it: admins and the team's lead. */
function canManageObjective(person, obj, teams) {
  if (!isActive(person) || !obj) return false;
  if (isAdmin(person)) return true;
  return obj.level === 'team' && leadsTeam(person, obj.team_id, teams);
}

/** Who may check in a key result (section 4). Used from Phase 2 on. */
function canCheckIn(person, kr, obj, teams) {
  if (!isActive(person) || !kr || !obj) return false;
  if (isAdmin(person)) return true;
  if (kr.owner_id === person.id || obj.owner_id === person.id) return true;
  return obj.level === 'team' && leadsTeam(person, obj.team_id, teams);
}

function canManagePeople(person) { return isAdmin(person); }
function canEditSettings(person) { return isAdmin(person); }

// ---------- cycles ----------

function cycleWritableError(cycle) {
  if (!cycle) return 'That cycle does not exist.';
  if (cycle.status === 'closed') return `${cycle.name} is closed.`;
  return null;
}

// ---------- R1 limits ----------

function objectiveLimitError(existingCount, level, teamName) {
  if (existingCount >= MAX_OBJECTIVES) {
    return level === 'company'
      ? `The company already has ${MAX_OBJECTIVES} objectives in this cycle, the maximum.`
      : `${teamName || 'This team'} already has ${MAX_OBJECTIVES} objectives in this cycle, the maximum.`;
  }
  return null;
}

function addKeyResultLimitError(existingCount) {
  if (existingCount >= MAX_KRS) return `An objective can have at most ${MAX_KRS} key results. This one already has ${existingCount}.`;
  return null;
}

function deleteKeyResultLimitError(existingCount) {
  if (existingCount <= 1) return 'An objective needs at least 1 key result. Add another key result before deleting this one.';
  return null;
}

// ---------- objective validation (R6) ----------

/**
 * raw: { title, description, owner_id, aligned_to_id }
 * ctx: { level, cycleId, people: Map|Array, objectivesById: Map }
 */
function validateObjective(raw, ctx) {
  const errors = [];
  const title = String(raw.title ?? '').trim();
  const description = String(raw.description ?? '').trim();
  if (!title) errors.push('Objective title is required.');
  else if (title.length > 200) errors.push('Objective title can be at most 200 characters.');
  if (description.length > 2000) errors.push('Description can be at most 2,000 characters.');
  const owner = findPerson(ctx.people, raw.owner_id);
  if (!isActive(owner)) errors.push('Choose an objective owner who is active.');
  let aligned = null;
  const alignedId = String(raw.aligned_to_id ?? '').trim();
  if (alignedId) {
    if (ctx.level !== 'team') errors.push('Only team objectives can be aligned to a company objective.');
    else {
      const target = ctx.objectivesById.get(alignedId);
      if (!target || target.level !== 'company' || target.cycle_id !== ctx.cycleId) {
        errors.push('A team objective can only align to a company objective in the same cycle.');
      } else aligned = alignedId;
    }
  }
  return { errors, values: { title, description, owner_id: owner ? owner.id : null, aligned_to_id: aligned } };
}

/** R6: deleting a company objective that team objectives align to is refused. */
function deleteObjectiveAlignmentError(obj, alignedTeamObjectives) {
  if (obj.level === 'company' && alignedTeamObjectives.length) {
    const names = alignedTeamObjectives.map((o) => o.title).join(', ');
    const verb = alignedTeamObjectives.length === 1 ? 'is' : 'are';
    return `"${obj.title}" can't be deleted because ${names} ${verb} aligned to it.`;
  }
  return null;
}

// ---------- key result validation (R2, section 13) ----------

function findPerson(people, id) {
  if (!id) return null;
  if (people instanceof Map) return people.get(id) || null;
  return people.find((p) => p.id === id) || null;
}

/**
 * raw: { title, owner_id, metric, unit, direction, start, target }
 * ctx: { people, existing (key result row or null), hasCheckIns, cycleStatus }
 * Returns { errors, values } where values hold stored columns.
 */
function validateKeyResult(raw, ctx) {
  const errors = [];
  const existing = ctx.existing || null;
  const title = String(raw.title ?? '').trim();
  if (!title) errors.push('Key result title is required.');
  else if (title.length > 200) errors.push('Key result title can be at most 200 characters.');

  const owner = findPerson(ctx.people, raw.owner_id);
  if (!isActive(owner)) errors.push('Choose a key result owner who is active.');

  const metric = String(raw.metric ?? '').trim();
  if (!METRICS.includes(metric)) errors.push('Choose a metric: number, percent, currency or milestone.');
  if (existing && METRICS.includes(metric) && metric !== existing.metric && ctx.hasCheckIns) {
    errors.push("The metric can't be changed after check-ins exist. Create a new key result instead.");
  }

  let unit = String(raw.unit ?? '').trim();
  let direction = String(raw.direction ?? '').trim();
  let start = null, target = null;

  if (metric === 'milestone') {
    unit = ''; direction = 'increase'; start = 0; target = 100;
  } else if (METRICS.includes(metric)) {
    if (metric === 'percent' || metric === 'currency') unit = '';
    if (unit.length > 30) errors.push('Unit can be at most 30 characters.');
    if (!DIRECTIONS.includes(direction)) errors.push('Choose a direction: higher is better or lower is better.');
    const s = parseValue(raw.start, metric, 'Start');
    const t = parseValue(raw.target, metric, 'Target');
    if (!s.ok) errors.push(s.error); else start = s.value;
    if (!t.ok) errors.push(t.error); else target = t.value;
    if (metric === 'percent') {
      if (s.ok && (start < 0 || start > 10000)) errors.push('Percent values must be between 0 and 100. Start is out of range.');
      if (t.ok && (target < 0 || target > 10000)) errors.push('Percent values must be between 0 and 100. Target is out of range.');
    }
    if (s.ok && t.ok) {
      if (start === target) errors.push('The target must be different from the start.');
      else if (direction === 'decrease' && target > start) errors.push('For lower is better, the target must be below the start.');
      else if (direction === 'increase' && target < start) errors.push('For higher is better, the target must be above the start.');
    }
  }

  // R5: in an active cycle, a start or target change needs a reason.
  let changes = [];
  let reason = '';
  if (existing && start !== null && target !== null) {
    changes = startTargetChanges(existing, start, target);
    if (changes.length && ctx.cycleStatus === 'active') {
      const rv = validateReason(ctx.reason);
      if (rv.error) errors.push(rv.error);
      reason = rv.reason;
    }
  }

  return {
    errors,
    changes,
    reason,
    values: {
      title, owner_id: owner ? owner.id : null, metric, unit, direction,
      start_x100: start, target_x100: target,
    },
  };
}

// ---------- R5 moving targets ----------

const REASON_MIN = 5;
const REASON_MAX = 300;

/** The start/target fields that differ: [{ field, old_x100, new_x100 }]. */
function startTargetChanges(existing, start, target) {
  const out = [];
  if (Number(existing.start_x100) !== start) out.push({ field: 'start', old_x100: Number(existing.start_x100), new_x100: start });
  if (Number(existing.target_x100) !== target) out.push({ field: 'target', old_x100: Number(existing.target_x100), new_x100: target });
  return out;
}

/** R5 reason: 5 to 300 characters after trimming. */
function validateReason(raw) {
  const reason = String(raw ?? '').trim();
  if (!reason) return { reason, error: `In an active cycle, changing the start or target needs a reason (${REASON_MIN} to ${REASON_MAX} characters).` };
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    return { reason, error: `The reason for changing the start or target must be ${REASON_MIN} to ${REASON_MAX} characters (it is ${reason.length}).` };
  }
  return { reason, error: null };
}

/**
 * Who may change a key result's start or target: anyone who may edit its
 * objective (admin, team lead, objective owner) and the key result's owner.
 */
function canChangeTarget(person, kr, obj, teams) {
  if (!isActive(person) || !kr || !obj) return false;
  return canEditObjective(person, obj, teams) || kr.owner_id === person.id;
}

/** Target-changed email recipients (section 10): objective owner and team lead, active, not the actor. */
function targetChangeRecipients(obj, teams, people, actorId) {
  const ids = [obj.owner_id];
  if (obj.level === 'team') ids.push(teamLeadId(obj.team_id, teams));
  const out = [];
  for (const id of ids) {
    if (!id || id === actorId || out.some((p) => p.id === id)) continue;
    const p = findPerson(people, id);
    if (isActive(p)) out.push(p);
  }
  return out;
}

// ---------- R4 check-ins ----------

const COMMENT_MIN = 3;
const COMMENT_MAX = 1000;

/**
 * Why a person may not check in a key result right now, or null if they may.
 * Returns { status, message }.
 */
function checkInRefusal(person, kr, obj, cycle, teams) {
  if (!canCheckIn(person, kr, obj, teams)) {
    return { status: 403, message: `You can't check in "${kr.title}". Its owner, the objective owner, the team lead or an admin can.` };
  }
  if (!cycle) return { status: 404, message: 'That cycle does not exist.' };
  if (cycle.status === 'closed') return { status: 409, message: `${cycle.name} is closed.` };
  if (cycle.status !== 'active') return { status: 409, message: `${cycle.name} is not active yet. Check-ins open when the cycle is activated.` };
  return null;
}

/**
 * raw: { value, done, confidence, comment } from the check-in form.
 * Milestones use done = 'done' | 'not_done' (value is ignored).
 * Returns { errors, values: { value_x100, confidence, comment } }.
 */
function validateCheckIn(raw, kr) {
  const errors = [];
  let value = null;
  if (kr.metric === 'milestone') {
    const done = String(raw.done ?? '').trim();
    if (done === 'done') value = 100;
    else if (done === 'not_done') value = 0;
    else errors.push('Choose Done or Not done.');
  } else {
    const v = parseValue(raw.value, kr.metric, 'New value');
    if (!v.ok) errors.push(v.error);
    else if (kr.metric === 'percent' && (v.value < 0 || v.value > 10000)) errors.push('Percent values must be between 0 and 100.');
    else value = v.value;
  }
  const confidence = String(raw.confidence ?? '').trim();
  if (!CONFIDENCES.includes(confidence)) errors.push('Choose a confidence: on track, at risk or off track.');
  const comment = String(raw.comment ?? '').trim();
  if (comment.length < COMMENT_MIN) errors.push(`A comment of at least ${COMMENT_MIN} characters is required.`);
  else if (comment.length > COMMENT_MAX) errors.push(`The comment can be at most ${COMMENT_MAX.toLocaleString('en-US')} characters (it is ${comment.length.toLocaleString('en-US')}).`);
  return { errors, values: { value_x100: value, confidence: CONFIDENCES.includes(confidence) ? confidence : null, comment } };
}

// ---------- people, teams, settings ----------

function validatePerson(raw, ctx) {
  const errors = [];
  const name = String(raw.name ?? '').trim();
  const email = String(raw.email ?? '').trim().toLowerCase();
  const role = String(raw.role ?? '').trim();
  const teamId = String(raw.team_id ?? '').trim() || null;
  if (!name) errors.push('Name is required.');
  else if (name.length > 100) errors.push('Name can be at most 100 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Enter a valid email address.');
  else if (ctx.emailTakenBy && ctx.emailTakenBy !== (ctx.existing && ctx.existing.id)) errors.push(`Someone already uses ${email}.`);
  if (!ROLES.includes(role)) errors.push('Choose a role: admin or member.');
  if (teamId && !ctx.teamIds.includes(teamId)) errors.push('Choose a team that exists.');
  return { errors, values: { name, email, role, team_id: teamId } };
}

function validateTeam(raw, ctx) {
  const errors = [];
  const name = String(raw.name ?? '').trim();
  const leadId = String(raw.lead_id ?? '').trim() || null;
  if (!name) errors.push('Team name is required.');
  else if (name.length > 100) errors.push('Team name can be at most 100 characters.');
  else if (ctx.nameTakenBy && ctx.nameTakenBy !== (ctx.existing && ctx.existing.id)) errors.push(`There is already a team called ${name}.`);
  if (leadId && !isActive(findPerson(ctx.people, leadId))) errors.push('Choose a team lead who is active.');
  return { errors, values: { name, lead_id: leadId } };
}

function validateSettings(raw, { isValidTimeZone, weekdays }) {
  const errors = [];
  const v = {
    company_name: String(raw.company_name ?? '').trim(),
    time_zone: String(raw.time_zone ?? '').trim(),
    reminder_day: String(raw.reminder_day ?? '').trim(),
    reminder_time: String(raw.reminder_time ?? '').trim(),
    summary_day: String(raw.summary_day ?? '').trim(),
    summary_time: String(raw.summary_time ?? '').trim(),
  };
  if (!v.company_name) errors.push('Company name is required.');
  if (!isValidTimeZone(v.time_zone)) errors.push('Time zone must be a valid IANA name such as America/New_York.');
  const timeOk = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  if (!weekdays.includes(v.reminder_day)) errors.push('Choose a reminder day.');
  if (!timeOk(v.reminder_time)) errors.push('Reminder time must be HH:MM (24-hour).');
  if (!weekdays.includes(v.summary_day)) errors.push('Choose a summary day.');
  if (!timeOk(v.summary_time)) errors.push('Summary time must be HH:MM (24-hour).');
  return { errors, values: v };
}

module.exports = {
  MAX_KRS, MAX_OBJECTIVES, METRICS, DIRECTIONS, CONFIDENCES, ROLES,
  isActive, isAdmin, leadsTeam, canCreateObjective, canEditObjective, canManageObjective,
  canCheckIn, canManagePeople, canEditSettings, cycleWritableError,
  objectiveLimitError, addKeyResultLimitError, deleteKeyResultLimitError,
  validateObjective, deleteObjectiveAlignmentError, validateKeyResult,
  validatePerson, validateTeam, validateSettings,
  REASON_MIN, REASON_MAX, COMMENT_MIN, COMMENT_MAX,
  startTargetChanges, validateReason, canChangeTarget, targetChangeRecipients,
  checkInRefusal, validateCheckIn,
};
