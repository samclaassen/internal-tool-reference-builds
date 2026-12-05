'use strict';
// Admin actions: people, clients, projects, assignments and settings.
// Every rule (R8, R12, section 5 constraints) is enforced here on the server.
const crypto = require('node:crypto');
const { tx } = require('./db');
const { WEEKDAYS, isValidTimeZone, fmtDateShort } = require('./time');
const { parseDollarsToCents, parseHoursToMinutes, fmtMoney } = require('./format');

class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.userMessage = message; }
}

const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

/** Last value of a possibly repeated form field. */
function one(v) { return Array.isArray(v) ? v[v.length - 1] : v; }
function many(v) { return v == null ? [] : (Array.isArray(v) ? v : [v]); }

function flag(v, current) {
  if (v === undefined) return current;
  const s = String(one(v)).trim().toLowerCase();
  return ['1', 'on', 'true', 'yes'].includes(s) ? 1 : 0;
}

/** R8: names are trimmed; 1 to 80 characters. */
function cleanName(v, label) {
  const s = v == null ? '' : String(one(v)).trim();
  if (!s) throw new UserError(`${label} is required.`);
  if (s.length > 80) throw new UserError(`${label} must be 80 characters or fewer.`);
  return s;
}

function cleanEmail(v) {
  const s = v == null ? '' : String(one(v)).trim().toLowerCase();
  if (!s) throw new UserError('Email is required.');
  if (s.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(s)) throw new UserError('Enter a valid email address.');
  return s;
}

// ---------- lookups ----------

const getSettings = (db) => db.prepare('SELECT * FROM settings WHERE id = ?').get('settings');
const getPerson = (db, id) => (id ? db.prepare('SELECT * FROM person WHERE id = ?').get(String(id)) : undefined);
const listPeople = (db) => db.prepare('SELECT * FROM person ORDER BY name COLLATE NOCASE, email').all();
const getClient = (db, id) => (id ? db.prepare('SELECT * FROM client WHERE id = ?').get(String(id)) : undefined);
const listClients = (db) => db.prepare('SELECT * FROM client ORDER BY archived, name COLLATE NOCASE').all();
const getProject = (db, id) => (id ? db.prepare(`SELECT p.*, c.name AS client_name, c.archived AS client_archived
  FROM project p LEFT JOIN client c ON c.id = p.client_id WHERE p.id = ?`).get(String(id)) : undefined);
const listProjects = (db) => db.prepare(`SELECT p.*, c.name AS client_name, c.archived AS client_archived, o.name AS owner_name
  FROM project p LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id
  ORDER BY p.archived, c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE`).all();
const assignedPeople = (db, projectId) => db.prepare(`SELECT pe.* FROM assignment a JOIN person pe ON pe.id = a.person_id
  WHERE a.project_id = ? ORDER BY pe.name COLLATE NOCASE`).all(projectId);

function projectLabel(p) { return `${p.client_name || 'Internal'} · ${p.name}`; }

/** A project is active when neither it nor its client is archived. */
function isProjectActive(p) { return !p.archived && !p.client_archived; }

/** R10 "used": minutes on submitted and approved weeks. */
function usedMinutes(db, projectId) {
  return db.prepare(`SELECT ifnull(sum(e.minutes), 0) AS m FROM entry e JOIN week w ON w.id = e.week_id
    WHERE e.project_id = ? AND w.status IN ('submitted', 'approved')`).get(projectId).m;
}

function logEvent(db, clock, { actorId = null, weekId = null, projectId = null, type, data = {} }) {
  db.prepare('INSERT INTO event (id, actor_id, week_id, project_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('event'), actorId, weekId, projectId, type, JSON.stringify(data), clock.nowIso());
}

// ---------- people ----------

function parseCapacity(input, current) {
  if (input.weekly_capacity_minutes !== undefined && input.capacity_hours === undefined) {
    const s = String(one(input.weekly_capacity_minutes)).trim();
    if (!/^\d+$/.test(s)) throw new UserError('Weekly capacity must be a whole number of minutes.');
    return checkCapacity(Number(s));
  }
  if (input.capacity_hours === undefined) return current;
  const s = String(one(input.capacity_hours)).trim();
  if (s === '') throw new UserError('Weekly capacity is required (hours per week, e.g. 40).');
  if (s.startsWith('-')) throw new UserError("Weekly capacity can't be negative.");
  const m = parseHoursToMinutes(s);
  if (m === null) throw new UserError('Weekly capacity must be a number of hours, e.g. 40 or 37.5.');
  if (Number.isNaN(m)) throw new UserError('Weekly capacity must be a whole number of minutes, e.g. 40 or 37.5 hours.');
  return checkCapacity(m);
}
function checkCapacity(m) {
  if (m > 168 * 60) throw new UserError('Weekly capacity must be between 0 and 168 hours.');
  return m;
}

function validateManager(db, personId, raw, currentManagerId) {
  if (raw === undefined) return currentManagerId ?? null;
  const v = String(one(raw)).trim();
  if (!v) return null;
  if (v === currentManagerId) return v; // unchanged
  if (personId && v === personId) throw new UserError("A person can't be their own manager.");
  const manager = getPerson(db, v);
  if (!manager) throw new UserError('Choose a manager from the list.');
  if (!manager.active) throw new UserError(`${manager.name} is inactive and can't be a manager.`);
  // No loops: walk up from the new manager; we must never reach this person.
  let cur = manager;
  for (let i = 0; cur && i < 10000; i++) {
    if (personId && cur.manager_id === personId) {
      throw new UserError(`${manager.name} can't be this person's manager: that would create a loop (${manager.name} already reports to them, directly or indirectly).`);
    }
    cur = getPerson(db, cur.manager_id);
  }
  return v;
}

function ensureEmailFree(db, email, exceptId) {
  const other = db.prepare('SELECT id, name FROM person WHERE email = ? AND id IS NOT ?').get(email, exceptId || null);
  if (other) throw new UserError(`${other.name} already uses ${email}.`);
}

function createPerson(db, clock, actor, input) {
  return tx(db, () => {
    const name = cleanName(input.name, 'Name');
    const email = cleanEmail(input.email);
    ensureEmailFree(db, email, null);
    const managerId = validateManager(db, null, input.manager_id, null);
    const isAdmin = flag(input.is_admin, 0);
    const active = flag(input.active, 1);
    const capacity = parseCapacity(input, 2400);
    const id = newId('person');
    db.prepare('INSERT INTO person (id, name, email, manager_id, is_admin, active, weekly_capacity_minutes) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, email, managerId, isAdmin, active, capacity);
    return getPerson(db, id);
  });
}

/** R12 blockers for deactivating a person. */
function deactivationBlockers(db, personId) {
  const waiting = db.prepare(`SELECT w.id, w.week_start, w.person_id, p.name FROM week w JOIN person p ON p.id = w.person_id
    WHERE w.status = 'submitted' AND w.approver_id = ? ORDER BY w.week_start, p.name`).all(personId);
  const owned = db.prepare(`SELECT pr.id, pr.name, c.name AS client_name FROM project pr LEFT JOIN client c ON c.id = pr.client_id
    WHERE pr.owner_id = ? AND pr.archived = 0 AND (c.id IS NULL OR c.archived = 0)
    ORDER BY c.name IS NULL, c.name, pr.name`).all(personId);
  return { waiting, owned };
}

function updatePerson(db, clock, actor, id, input) {
  return tx(db, () => {
    const person = getPerson(db, id);
    if (!person) throw new UserError('Not found', 404);
    const name = input.name === undefined ? person.name : cleanName(input.name, 'Name');
    const email = input.email === undefined ? person.email : cleanEmail(input.email);
    if (email !== person.email) ensureEmailFree(db, email, person.id);
    const managerId = validateManager(db, person.id, input.manager_id, person.manager_id);
    const isAdmin = flag(input.is_admin, person.is_admin);
    const active = flag(input.active, person.active);
    const capacity = parseCapacity(input, person.weekly_capacity_minutes);

    if (person.active && !active) {
      const { waiting, owned } = deactivationBlockers(db, person.id);
      if (waiting.length || owned.length) {
        const reasons = [
          ...waiting.map((w) => `approver of ${w.name}'s submitted timesheet for the week of ${fmtDateShort(w.week_start)}`),
          ...owned.map((p) => `owner of the active project ${projectLabel(p)}`),
        ];
        throw new UserError(`Can't deactivate ${person.name} until these are reassigned: ${reasons.join('; ')}.`, 409);
      }
    }
    if (person.is_admin && person.active && (!isAdmin || !active)) {
      const others = db.prepare('SELECT count(*) AS n FROM person WHERE is_admin = 1 AND active = 1 AND id <> ?').get(person.id).n;
      if (!others) throw new UserError('At least one active admin is required. Make someone else an admin first.', 409);
    }
    db.prepare('UPDATE person SET name = ?, email = ?, manager_id = ?, is_admin = ?, active = ?, weekly_capacity_minutes = ? WHERE id = ?')
      .run(name, email, managerId, isAdmin, active, capacity, person.id);
    return getPerson(db, person.id);
  });
}

/** Move submitted weeks waiting for one approver to another (needed before R12 allows deactivation). */
function reassignApprovals(db, clock, actor, personId, input) {
  return tx(db, () => {
    const person = getPerson(db, personId);
    if (!person) throw new UserError('Not found', 404);
    const targetId = String(one(input.new_approver_id) || '').trim();
    const target = getPerson(db, targetId);
    if (!target) throw new UserError('Choose who should approve these timesheets.');
    if (!target.active) throw new UserError(`${target.name} is inactive and can't approve timesheets.`);
    if (target.id === person.id) throw new UserError('Choose a different person.');
    const weeks = db.prepare(`SELECT w.*, p.name FROM week w JOIN person p ON p.id = w.person_id
      WHERE w.status = 'submitted' AND w.approver_id = ?`).all(person.id);
    if (!weeks.length) throw new UserError(`${person.name} has no submitted timesheets waiting for approval.`);
    const own = weeks.find((w) => w.person_id === target.id);
    if (own) throw new UserError(`${target.name} can't approve their own timesheet (week of ${fmtDateShort(own.week_start)}).`);
    const upd = db.prepare('UPDATE week SET approver_id = ?, version = version + 1 WHERE id = ?');
    for (const w of weeks) upd.run(target.id, w.id);
    return weeks.length;
  });
}

// ---------- clients ----------

function ensureClientNameFree(db, name, exceptId) {
  const other = db.prepare('SELECT id, name FROM client WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(name, exceptId || null);
  if (other) throw new UserError(`A client named ${other.name} already exists.`);
}

function createClient(db, clock, actor, input) {
  return tx(db, () => {
    const name = cleanName(input.name, 'Client name');
    ensureClientNameFree(db, name, null);
    const id = newId('client');
    db.prepare('INSERT INTO client (id, name, archived) VALUES (?, ?, 0)').run(id, name);
    return getClient(db, id);
  });
}

function updateClient(db, clock, actor, id, input) {
  return tx(db, () => {
    const client = getClient(db, id);
    if (!client) throw new UserError('Not found', 404);
    const name = input.name === undefined ? client.name : cleanName(input.name, 'Client name');
    if (name !== client.name) ensureClientNameFree(db, name, client.id);
    const archived = flag(input.archived, client.archived);
    db.prepare('UPDATE client SET name = ?, archived = ? WHERE id = ?').run(name, archived, client.id);
    return getClient(db, client.id);
  });
}

// ---------- projects ----------

function parseRate(input) {
  const hasDollars = input.rate !== undefined;
  const hasCents = input.rate_cents !== undefined;
  if (!hasDollars && !hasCents) return undefined;
  const raw = String(one(hasDollars ? input.rate : input.rate_cents)).trim();
  if (raw === '') return null;
  if (raw.startsWith('-')) throw new UserError("Rate can't be negative.");
  let cents;
  if (hasDollars) {
    cents = parseDollarsToCents(raw);
    if (cents === null) throw new UserError('Rate must be a dollar amount per hour, like 150.00.');
  } else {
    if (!/^\d+$/.test(raw)) throw new UserError('rate_cents must be a whole number of cents.');
    cents = Number(raw);
  }
  if (cents > 100000) throw new UserError('Rate must be between $0.00 and $1,000.00 per hour.');
  return cents;
}

function parseBudget(input) {
  const hasHours = input.budget_hours !== undefined;
  const hasMinutes = input.budget_minutes !== undefined;
  if (!hasHours && !hasMinutes) return undefined;
  const raw = String(one(hasHours ? input.budget_hours : input.budget_minutes)).trim();
  if (raw === '') return null;
  if (raw.startsWith('-')) throw new UserError("Budget can't be negative.");
  let minutes;
  if (hasHours) {
    minutes = parseHoursToMinutes(raw);
    if (minutes === null) throw new UserError('Budget must be a number of hours, like 120 or 7.5.');
    if (Number.isNaN(minutes)) throw new UserError('Budget must come to a whole number of minutes, like 120 or 7.5 hours.');
  } else {
    if (!/^\d+$/.test(raw)) throw new UserError('budget_minutes must be a whole number of minutes.');
    minutes = Number(raw);
  }
  if (minutes === 0) throw new UserError('Budget must be more than 0 hours. Leave it empty for no budget.');
  return minutes;
}

function validateProject(db, input, existing) {
  const out = {};
  // client
  if (input.client_id === undefined) {
    out.client_id = existing ? existing.client_id : null;
  } else {
    const v = String(one(input.client_id)).trim();
    out.client_id = v || null;
  }
  const client = out.client_id ? getClient(db, out.client_id) : null;
  if (out.client_id && !client) throw new UserError('Choose a client from the list.');
  if (client && client.archived && (!existing || existing.client_id !== client.id)) {
    throw new UserError(`${client.name} is archived. Unarchive the client first.`);
  }
  // name, unique within the client
  out.name = input.name === undefined ? existing.name : cleanName(input.name, 'Project name');
  const clash = db.prepare(`SELECT id FROM project WHERE ifnull(client_id, '') = ? AND lower(name) = lower(?) AND id IS NOT ?`)
    .get(out.client_id || '', out.name, existing ? existing.id : null);
  if (clash) {
    throw new UserError(client ? `${client.name} already has a project named ${out.name}.` : `There is already an internal project named ${out.name}.`);
  }
  // flags
  out.archived = flag(input.archived, existing ? existing.archived : 0);
  out.billable = flag(input.billable, existing ? existing.billable : 0);
  // owner: an active Person
  const ownerRaw = input.owner_id === undefined ? (existing ? existing.owner_id : '') : String(one(input.owner_id)).trim();
  const owner = getPerson(db, ownerRaw);
  if (!owner) throw new UserError('Choose an owner.');
  if (!owner.active && (!existing || existing.owner_id !== owner.id || !out.archived)) {
    throw new UserError(`${owner.name} is inactive. Choose an active person as the owner.`);
  }
  out.owner_id = owner.id;
  // rate: required when billable (R8); non-billable projects have no rate
  const rate = parseRate(input);
  if (out.billable) {
    out.rate_cents = rate === undefined ? (existing ? existing.rate_cents : null) : rate;
    if (out.rate_cents == null) throw new UserError('A billable project needs a rate.');
  } else {
    out.rate_cents = null;
  }
  // budget
  const budget = parseBudget(input);
  out.budget_minutes = budget === undefined ? (existing ? existing.budget_minutes : null) : budget;
  return out;
}

function createProject(db, clock, actor, input) {
  return tx(db, () => {
    const v = validateProject(db, input, null);
    const toAssign = [...new Set(many(input.assign).map((s) => String(s).trim()).filter(Boolean))];
    const people = toAssign.map((pid) => {
      const p = getPerson(db, pid);
      if (!p) throw new UserError('Choose people to assign from the list.');
      if (!p.active) throw new UserError(`${p.name} is inactive and can't be assigned.`);
      return p;
    });
    const id = newId('project');
    db.prepare(`INSERT INTO project (id, client_id, name, owner_id, billable, rate_cents, budget_minutes, archived)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, v.client_id, v.name, v.owner_id, v.billable, v.rate_cents, v.budget_minutes, v.archived);
    const ins = db.prepare('INSERT INTO assignment (project_id, person_id) VALUES (?, ?)');
    for (const p of people) ins.run(id, p.id);
    logEvent(db, clock, { actorId: actor.id, projectId: id, type: 'project_changed',
      data: { action: 'created', project: v, assigned: people.map((p) => p.id) } });
    return getProject(db, id);
  });
}

const PROJECT_FIELDS = ['client_id', 'name', 'owner_id', 'billable', 'rate_cents', 'budget_minutes', 'archived'];

function updateProject(db, clock, actor, id, input) {
  return tx(db, () => {
    const project = getProject(db, id);
    if (!project) throw new UserError('Not found', 404);
    const v = validateProject(db, input, project);
    const changes = {};
    for (const f of PROJECT_FIELDS) if (v[f] !== project[f]) changes[f] = [project[f], v[f]];
    if (!Object.keys(changes).length) return project;
    // A new budget re-arms warnings whose threshold is no longer reached.
    let warned80 = project.warned_80_at, warned100 = project.warned_100_at;
    if ('budget_minutes' in changes) {
      const used = usedMinutes(db, project.id);
      if (v.budget_minutes == null || used * 100 < v.budget_minutes * 80) warned80 = null;
      if (v.budget_minutes == null || used < v.budget_minutes) warned100 = null;
    }
    db.prepare(`UPDATE project SET client_id = ?, name = ?, owner_id = ?, billable = ?, rate_cents = ?, budget_minutes = ?, archived = ?,
      warned_80_at = ?, warned_100_at = ? WHERE id = ?`)
      .run(v.client_id, v.name, v.owner_id, v.billable, v.rate_cents, v.budget_minutes, v.archived, warned80, warned100, project.id);
    logEvent(db, clock, { actorId: actor.id, projectId: project.id, type: 'project_changed', data: { action: 'updated', changes } });
    return getProject(db, project.id);
  });
}

function addAssignment(db, clock, actor, projectId, input) {
  return tx(db, () => {
    const project = getProject(db, projectId);
    if (!project) throw new UserError('Not found', 404);
    const person = getPerson(db, String(one(input.person_id) || '').trim());
    if (!person) throw new UserError('Choose a person to assign.');
    if (!person.active) throw new UserError(`${person.name} is inactive and can't be assigned.`);
    if (db.prepare('SELECT 1 FROM assignment WHERE project_id = ? AND person_id = ?').get(project.id, person.id)) {
      throw new UserError(`${person.name} is already assigned to ${project.name}.`);
    }
    db.prepare('INSERT INTO assignment (project_id, person_id) VALUES (?, ?)').run(project.id, person.id);
    logEvent(db, clock, { actorId: actor.id, projectId: project.id, type: 'project_changed',
      data: { action: 'assignment_added', person_id: person.id, person_name: person.name } });
    return person;
  });
}

/** R2: removing an assignment does not touch existing entries. */
function removeAssignment(db, clock, actor, projectId, personId) {
  return tx(db, () => {
    const project = getProject(db, projectId);
    if (!project) throw new UserError('Not found', 404);
    const person = getPerson(db, personId);
    if (!person) throw new UserError('Not found', 404);
    const r = db.prepare('DELETE FROM assignment WHERE project_id = ? AND person_id = ?').run(project.id, person.id);
    if (!r.changes) throw new UserError(`${person.name} isn't assigned to ${project.name}.`);
    logEvent(db, clock, { actorId: actor.id, projectId: project.id, type: 'project_changed',
      data: { action: 'assignment_removed', person_id: person.id, person_name: person.name } });
    return person;
  });
}

// ---------- settings ----------

function updateSettings(db, clock, actor, input) {
  return tx(db, () => {
    const s = getSettings(db);
    const company = input.company_name === undefined ? s.company_name : cleanName(input.company_name, 'Company name');
    let tz = s.time_zone;
    if (input.time_zone !== undefined) {
      tz = String(one(input.time_zone)).trim();
      if (!isValidTimeZone(tz)) throw new UserError('Choose a valid time zone, like America/New_York.');
    }
    let weekday = s.reminder_weekday;
    if (input.reminder_weekday !== undefined) {
      const w = String(one(input.reminder_weekday)).trim().toLowerCase();
      weekday = WEEKDAYS.find((d) => d.toLowerCase() === w);
      if (!weekday) throw new UserError('Choose a reminder day from Monday to Sunday.');
    }
    let time = s.reminder_time;
    if (input.reminder_time !== undefined) {
      time = String(one(input.reminder_time)).trim();
      if (/^\d:\d\d$/.test(time)) time = '0' + time;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserError('Reminder time must be a time like 15:00.');
    }
    db.prepare('UPDATE settings SET company_name = ?, time_zone = ?, reminder_weekday = ?, reminder_time = ? WHERE id = ?')
      .run(company, tz, weekday, time, 'settings');
    return getSettings(db);
  });
}

module.exports = {
  UserError, newId, one, many, flag,
  getSettings, getPerson, listPeople, getClient, listClients, getProject, listProjects, assignedPeople,
  projectLabel, isProjectActive, usedMinutes, logEvent, deactivationBlockers,
  createPerson, updatePerson, reassignApprovals, createClient, updateClient,
  createProject, updateProject, addAssignment, removeAssignment, updateSettings, fmtMoney,
};
