'use strict';
// Admin → People, Skills and Holidays: server-side actions with R2 (holiday
// dates), R3 (working hours), R8 and R9. Callers check "Admins only." first.

const { randomUUID } = require('node:crypto');
const { transaction } = require('./db');
const notify = require('./notify');
const { AppError } = require('./context');
const dates = require('./dates');

const DAY_KEYS = dates.DAY_KEYS;
const ROLES = ['admin', 'planner', 'member'];
const DEFAULT_DAY_MINUTES = { mon: 480, tue: 480, wed: 480, thu: 480, fri: 480, sat: 0, sun: 0 };

const MSG = {
  hoursPerDay: 'Enter 0 to 24 hours a day, in steps of 0.25.',
  needsWorkingDay: 'Someone on the schedule needs at least one working day.',
  oneAdmin: 'There must be at least one active admin.',
  realDate: 'Enter a real date.',
  alreadyDeleted: 'This was already deleted.',
  name: 'Enter a name of 1 to 80 characters.',
  email: 'Enter a valid email address.',
  title: 'Keep the title to 60 characters or fewer.',
  role: 'Pick a role: admin, planner or member.',
  onSchedule: 'Choose whether this person is on the schedule.',
  unknownSkill: 'One of those skills no longer exists. Reload to see the latest.',
  personGone: 'This person no longer exists. Reload to see the latest.',
  skillName: 'Enter a skill name of 1 to 40 characters.',
  skillGone: 'This skill no longer exists. Reload to see the latest.',
  holidayName: 'Enter a holiday name of 1 to 60 characters.',
};

const charLength = (s) => [...s].length;
const pluralize = (n, one, many) => (n === 1 ? one : many);
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name);

function bad(message, status = 400) {
  return new AppError(status, message);
}

function weeklyMinutes(person) {
  return DAY_KEYS.reduce((sum, d) => sum + person[`${d}_minutes`], 0);
}

function weeklyHoursLabel(person) {
  return `${dates.formatHours(weeklyMinutes(person))} h a week`;
}

// ------------------------------------------------------------------ People

function skillsByPerson(db) {
  const rows = db
    .prepare('SELECT ps.person_id, s.id, s.name FROM person_skill ps JOIN skill s ON s.id = ps.skill_id')
    .all();
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.person_id)) map.set(r.person_id, []);
    map.get(r.person_id).push({ id: r.id, name: r.name });
  }
  for (const list of map.values()) list.sort(byName);
  return map;
}

function presentPerson(person, skills) {
  const hours = {};
  for (const d of DAY_KEYS) hours[d] = Number(dates.formatHours(person[`${d}_minutes`]));
  return {
    id: person.id,
    name: person.name,
    email: person.email,
    title: person.title,
    role: person.role,
    on_schedule: !!person.on_schedule,
    active: !!person.active,
    mon_minutes: person.mon_minutes,
    tue_minutes: person.tue_minutes,
    wed_minutes: person.wed_minutes,
    thu_minutes: person.thu_minutes,
    fri_minutes: person.fri_minutes,
    sat_minutes: person.sat_minutes,
    sun_minutes: person.sun_minutes,
    hours,
    weekly_minutes: weeklyMinutes(person),
    weekly_hours_label: weeklyHoursLabel(person),
    skills: skills || [],
    created_at: person.created_at,
  };
}

function listPeople(ctx) {
  const people = ctx.db.prepare('SELECT * FROM person').all().sort(byName);
  const skills = skillsByPerson(ctx.db);
  return people.map((p) => presentPerson(p, skills.get(p.id)));
}

function getPerson(ctx, id) {
  const p = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(id));
  if (!p) return null;
  return presentPerson(p, skillsByPerson(ctx.db).get(p.id));
}

function parseBoolean(value) {
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes') return true;
  if (value === false || value === 0 || value === '0' || value === 'false' || value === 'off' || value === 'no') return false;
  return null;
}

/** Bookings that run this week or later, on projects that can still change (tentative or confirmed). */
function liveBookingCount(ctx, personId) {
  return ctx.db
    .prepare(
      `SELECT COUNT(*) AS n FROM booking b
       JOIN phase ph ON ph.id = b.phase_id
       JOIN project pr ON pr.id = ph.project_id
       WHERE b.person_id = ? AND b.last_week >= ? AND pr.status IN ('tentative', 'confirmed')`
    )
    .get(personId, ctx.currentWeek()).n;
}

function bookingsBlockMessage(name, n) {
  return n === 1
    ? `${name} has 1 booking that runs this week or later. End or delete it first.`
    : `${name} has ${n} bookings that run this week or later. End or delete them first.`;
}

function countOtherActiveAdmins(ctx, personId) {
  return ctx.db
    .prepare("SELECT COUNT(*) AS n FROM person WHERE active = 1 AND role = 'admin' AND id != ?")
    .get(personId || '').n;
}

/**
 * Validate person input. `existing` is the stored row for an edit (missing
 * fields keep their stored values) or null for a new person (missing fields
 * take the section 5 defaults).
 */
function normalizePersonInput(ctx, input, existing) {
  input = input || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
  const out = {};

  if (has('name') || !existing) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (charLength(name) < 1 || charLength(name) > 80) throw bad(MSG.name);
    out.name = name;
  } else out.name = existing.name;

  if (has('email') || !existing) {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad(MSG.email);
    out.email = email;
  } else out.email = existing.email;

  if (has('title')) {
    if (input.title !== null && typeof input.title !== 'string') throw bad(MSG.title);
    const title = (input.title || '').trim();
    if (charLength(title) > 60) throw bad(MSG.title);
    out.title = title === '' ? null : title;
  } else out.title = existing ? existing.title : null;

  if (has('role')) {
    if (!ROLES.includes(input.role)) throw bad(MSG.role);
    out.role = input.role;
  } else out.role = existing ? existing.role : 'member';

  if (has('on_schedule')) {
    const v = parseBoolean(input.on_schedule);
    if (v === null) throw bad(MSG.onSchedule);
    out.on_schedule = v ? 1 : 0;
  } else out.on_schedule = existing ? existing.on_schedule : 1;

  // Working hours: accepted as hours per day, either in `hours: {mon: 8, ...}`
  // or as `<day>_hours`. Stored as integer minutes.
  const hoursIn = input.hours && typeof input.hours === 'object' ? input.hours : {};
  for (const d of DAY_KEYS) {
    let raw;
    if (Object.prototype.hasOwnProperty.call(hoursIn, d)) raw = hoursIn[d];
    else if (has(`${d}_hours`)) raw = input[`${d}_hours`];
    if (raw === undefined) {
      out[`${d}_minutes`] = existing ? existing[`${d}_minutes`] : DEFAULT_DAY_MINUTES[d];
      continue;
    }
    const minutes = dates.parseHoursToMinutes(raw, 0, 24);
    if (minutes === null) throw bad(MSG.hoursPerDay);
    out[`${d}_minutes`] = minutes;
  }

  if (has('skill_ids')) {
    if (!Array.isArray(input.skill_ids)) throw bad(MSG.unknownSkill);
    const ids = [...new Set(input.skill_ids.map(String))];
    const check = ctx.db.prepare('SELECT id FROM skill WHERE id = ?');
    for (const id of ids) if (!check.get(id)) throw bad(MSG.unknownSkill);
    out.skill_ids = ids;
  } else out.skill_ids = null; // unchanged (or none, for a new person)

  return out;
}

function checkPersonRules(ctx, data, existing) {
  const id = existing ? existing.id : null;

  const clash = ctx.db.prepare('SELECT id FROM person WHERE email = ? AND id != ?').get(data.email, id || '');
  if (clash) throw bad(`Someone already uses ${data.email}.`, 409);

  if (data.on_schedule && weeklyMinutes(data) === 0) throw bad(MSG.needsWorkingDay);

  const active = existing ? !!existing.active : true;
  const otherAdmins = countOtherActiveAdmins(ctx, id);
  if (otherAdmins + (active && data.role === 'admin' ? 1 : 0) < 1) throw bad(MSG.oneAdmin, 409);

  if (existing && existing.on_schedule && !data.on_schedule) {
    const n = liveBookingCount(ctx, existing.id);
    if (n > 0) throw bad(bookingsBlockMessage(existing.name, n), 409);
  }
}

function writeSkills(ctx, personId, skillIds) {
  if (skillIds === null) return;
  ctx.db.prepare('DELETE FROM person_skill WHERE person_id = ?').run(personId);
  const ins = ctx.db.prepare('INSERT INTO person_skill (person_id, skill_id) VALUES (?, ?)');
  for (const sid of skillIds) ins.run(personId, sid);
}

function createPerson(ctx, actor, input) {
  return transaction(ctx.db, () => {
    const data = normalizePersonInput(ctx, input, null);
    checkPersonRules(ctx, data, null);
    const id = randomUUID();
    ctx.db
      .prepare(
        `INSERT INTO person (id, name, email, title, role, on_schedule, mon_minutes, tue_minutes, wed_minutes,
         thu_minutes, fri_minutes, sat_minutes, sun_minutes, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        id, data.name, data.email, data.title, data.role, data.on_schedule,
        ...DAY_KEYS.map((d) => data[`${d}_minutes`]), ctx.nowIso()
      );
    writeSkills(ctx, id, data.skill_ids || []);
    return getPerson(ctx, id);
  });
}

function updatePerson(ctx, actor, id, input) {
  return notify.change(ctx, (notices) => {
    const existing = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(id));
    if (!existing) throw bad(MSG.personGone, 404);
    const data = normalizePersonInput(ctx, input, existing);
    checkPersonRules(ctx, data, existing);
    const write = () => {
      ctx.db
        .prepare(
          `UPDATE person SET name = ?, email = ?, title = ?, role = ?, on_schedule = ?, mon_minutes = ?, tue_minutes = ?,
           wed_minutes = ?, thu_minutes = ?, fri_minutes = ?, sat_minutes = ?, sun_minutes = ? WHERE id = ?`
        )
        .run(
          data.name, data.email, data.title, data.role, data.on_schedule,
          ...DAY_KEYS.map((d) => data[`${d}_minutes`]), existing.id
        );
      writeSkills(ctx, existing.id, data.skill_ids);
    };
    // Section 11: changed working hours can make the person's weeks Over.
    const hoursChanged = DAY_KEYS.some((d) => data[`${d}_minutes`] !== existing[`${d}_minutes`]);
    if (hoursChanged) notices.push(...notify.compareOver(ctx, actor, [existing.id], write).notices);
    else write();
    return getPerson(ctx, existing.id);
  });
}

function deactivatePerson(ctx, actor, id) {
  return transaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(id));
    if (!existing) throw bad(MSG.personGone, 404);
    if (!existing.active) return getPerson(ctx, existing.id); // already inactive: nothing to do
    if (existing.role === 'admin' && countOtherActiveAdmins(ctx, existing.id) < 1) throw bad(MSG.oneAdmin, 409);
    const n = liveBookingCount(ctx, existing.id);
    if (n > 0) throw bad(bookingsBlockMessage(existing.name, n), 409);
    ctx.db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(existing.id);
    return getPerson(ctx, existing.id);
  });
}

function reactivatePerson(ctx, actor, id) {
  return transaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(String(id));
    if (!existing) throw bad(MSG.personGone, 404);
    const clash = ctx.db.prepare('SELECT id FROM person WHERE email = ? AND id != ?').get(existing.email, existing.id);
    if (clash) throw bad(`Someone already uses ${existing.email}.`, 409);
    ctx.db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(existing.id);
    return getPerson(ctx, existing.id);
  });
}

// ------------------------------------------------------------------ Skills

function listSkills(ctx) {
  return ctx.db
    .prepare(
      `SELECT s.id, s.name,
         (SELECT COUNT(*) FROM person_skill ps JOIN person p ON p.id = ps.person_id WHERE ps.skill_id = s.id AND p.active = 1) AS active_people,
         (SELECT COUNT(*) FROM person_skill ps WHERE ps.skill_id = s.id) AS all_people
       FROM skill s`
    )
    .all()
    .map((r) => ({ id: r.id, name: r.name, active_people: r.active_people, all_people: r.all_people }))
    .sort(byName);
}

function normalizeSkillName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (charLength(name) < 1 || charLength(name) > 40) throw bad(MSG.skillName);
  return name;
}

function findSkillClash(ctx, name, exceptId) {
  const lower = name.toLowerCase();
  return ctx.db
    .prepare('SELECT id, name FROM skill WHERE id != ?')
    .all(exceptId || '')
    .find((s) => s.name.toLowerCase() === lower);
}

function createSkill(ctx, actor, input) {
  return transaction(ctx.db, () => {
    const name = normalizeSkillName(input && input.name);
    const clash = findSkillClash(ctx, name, null);
    if (clash) throw bad(`There's already a skill called ${clash.name}.`, 409);
    const id = randomUUID();
    ctx.db.prepare('INSERT INTO skill (id, name) VALUES (?, ?)').run(id, name);
    return { id, name };
  });
}

function renameSkill(ctx, actor, id, input) {
  return transaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM skill WHERE id = ?').get(String(id));
    if (!existing) throw bad(MSG.skillGone, 404);
    const name = normalizeSkillName(input && input.name);
    const clash = findSkillClash(ctx, name, existing.id);
    if (clash) throw bad(`There's already a skill called ${clash.name}.`, 409);
    ctx.db.prepare('UPDATE skill SET name = ? WHERE id = ?').run(name, existing.id);
    return { id: existing.id, name };
  });
}

/** R9: the question asked before deleting: "Remove Illustration from 1 person?" */
function skillDeleteQuestion(ctx, id) {
  const skill = ctx.db.prepare('SELECT * FROM skill WHERE id = ?').get(String(id));
  if (!skill) throw bad(MSG.alreadyDeleted, 404);
  const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM person_skill WHERE skill_id = ?').get(skill.id).n;
  return { id: skill.id, name: skill.name, people: n, question: `Remove ${skill.name} from ${n} ${pluralize(n, 'person', 'people')}?` };
}

function deleteSkill(ctx, actor, id) {
  return transaction(ctx.db, () => {
    const skill = ctx.db.prepare('SELECT * FROM skill WHERE id = ?').get(String(id));
    if (!skill) throw bad(MSG.alreadyDeleted, 404);
    const removed = ctx.db.prepare('DELETE FROM person_skill WHERE skill_id = ?').run(skill.id).changes;
    ctx.db.prepare('DELETE FROM skill WHERE id = ?').run(skill.id);
    return { id: skill.id, name: skill.name, removed_from: removed };
  });
}

// ---------------------------------------------------------------- Holidays

function presentHoliday(ctx, h, today) {
  return { id: h.id, date: h.date, name: h.name, label: dates.formatDate(h.date, today) };
}

function listHolidays(ctx, year) {
  const today = ctx.today();
  const rows = year
    ? ctx.db.prepare('SELECT * FROM holiday WHERE substr(date, 1, 4) = ? ORDER BY date').all(String(year))
    : ctx.db.prepare('SELECT * FROM holiday ORDER BY date').all();
  return rows.map((h) => presentHoliday(ctx, h, today));
}

/** Years offered by the year picker: every year with a holiday, plus last, this and next year. */
function holidayYears(ctx) {
  const current = Number(ctx.today().slice(0, 4));
  const years = new Set([current - 1, current, current + 1]);
  for (const r of ctx.db.prepare('SELECT DISTINCT substr(date, 1, 4) AS y FROM holiday').all()) years.add(Number(r.y));
  return [...years].sort((a, b) => a - b);
}

function createHoliday(ctx, actor, input) {
  input = input || {};
  return notify.change(ctx, (notices) => {
    const date = typeof input.date === 'string' ? input.date.trim() : '';
    if (!dates.isRealDate(date)) throw bad(MSG.realDate);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (charLength(name) < 1 || charLength(name) > 60) throw bad(MSG.holidayName);
    if (ctx.db.prepare('SELECT id FROM holiday WHERE date = ?').get(date)) {
      throw bad(`There's already a holiday on ${dates.formatDate(date, ctx.today())}.`, 409);
    }
    const id = randomUUID();
    // Section 11: a holiday can make anyone on the schedule Over.
    notices.push(
      ...notify.compareOver(ctx, actor, notify.scheduledIds(ctx), () => {
        ctx.db.prepare('INSERT INTO holiday (id, date, name) VALUES (?, ?, ?)').run(id, date, name);
      }).notices
    );
    return presentHoliday(ctx, { id, date, name }, ctx.today());
  });
}

function deleteHoliday(ctx, actor, id) {
  return transaction(ctx.db, () => {
    const h = ctx.db.prepare('SELECT * FROM holiday WHERE id = ?').get(String(id));
    if (!h) throw bad(MSG.alreadyDeleted, 404);
    ctx.db.prepare('DELETE FROM holiday WHERE id = ?').run(h.id);
    return { id: h.id, date: h.date, name: h.name };
  });
}

module.exports = {
  MSG,
  ROLES,
  weeklyMinutes,
  weeklyHoursLabel,
  listPeople,
  getPerson,
  createPerson,
  updatePerson,
  deactivatePerson,
  reactivatePerson,
  liveBookingCount,
  listSkills,
  createSkill,
  renameSkill,
  skillDeleteQuestion,
  deleteSkill,
  listHolidays,
  holidayYears,
  createHoliday,
  deleteHoliday,
};
