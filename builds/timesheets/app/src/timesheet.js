'use strict';
// Timesheets: entries, and the draft / submit / withdraw lifecycle (section 7).
// Rules R1 to R8 and R14 are enforced here, on the server, for every route.
const { tx } = require('./db');
const A = require('./admin');
const { UserError, one, newId, getPerson, getProject, getSettings, projectLabel, logEvent } = A;
const { queueEmail } = require('./outbox');
const { checkBudgets } = require('./projects');
const { WEEKDAYS, addDays, mondayOf, dateInZone, isDateString, weekdayIndex, fmtDateShort, fmtDateLong } = require('./time');
const { fmtHours, fmtHM } = require('./format');

const NO_APPROVER = 'No one can approve your timesheet. Ask an admin to set your manager.';
const MAX_DAY_MINUTES = 1440;

// ---------- helpers ----------

function today(db, clock) {
  return dateInZone(clock.nowMs(), getSettings(db).time_zone);
}

/** "Mon Oct 12" */
function fmtDay(date) {
  return `${WEEKDAYS[weekdayIndex(date)].slice(0, 3)} ${fmtDateShort(date)}`;
}

function weekDates(monday) {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** "Oct 12 to 18, 2026" or "Sep 28 to Oct 4, 2026" */
function fmtWeekRange(monday) {
  const sunday = addDays(monday, 6);
  const [y1, m1] = monday.split('-');
  const [y2, m2, d2] = sunday.split('-');
  if (y1 !== y2) return `${fmtDateLong(monday)} to ${fmtDateLong(sunday)}`;
  return `${fmtDateShort(monday)} to ${m1 === m2 ? Number(d2) : fmtDateShort(sunday)}, ${y2}`;
}

function cleanMonday(v) {
  const s = String(one(v) ?? '').trim();
  if (!isDateString(s)) throw new UserError('Not found', 404);
  if (weekdayIndex(s) !== 0) throw new UserError('A week starts on a Monday.', 400);
  return s;
}

function cleanDate(v) {
  const s = String(one(v) ?? '').trim();
  if (!s) throw new UserError('Choose a date.');
  if (!isDateString(s)) throw new UserError('Enter the date as YYYY-MM-DD.');
  return s;
}

/** R1: 15 to 1,440 minutes in 15-minute steps. Accepts hours as "1:45" or "1.75", or `minutes` (JSON). */
function parseMinutes(input) {
  let m;
  if (input.hours === undefined && input.minutes !== undefined) {
    const s = String(one(input.minutes)).trim();
    if (!/^-?\d+$/.test(s)) throw new UserError('Minutes must be a whole number.');
    m = Number(s);
  } else {
    const s = String(one(input.hours) ?? '').trim().replace(/\s*h$/i, '');
    if (!s) throw new UserError('Enter the time, like 1:45 or 1.75.');
    let mm;
    if ((mm = /^(\d{1,4}):(\d{1,2})$/.exec(s))) {
      if (Number(mm[2]) > 59) throw new UserError(`${s} isn't a valid time. Use hours and minutes, like 1:45.`);
      m = Number(mm[1]) * 60 + Number(mm[2]);
    } else if (/^\d{0,4}(\.\d+)?$/.test(s) && s !== '.' && s !== '') {
      const exact = Number(s) * 60;
      if (Math.abs(exact - Math.round(exact)) > 1e-6) {
        throw new UserError(`${s} h isn't a whole number of minutes. Use 15-minute steps, like 1:45 or 1.75.`);
      }
      m = Math.round(exact);
    } else {
      throw new UserError(`"${s}" isn't a time. Enter hours and minutes, like 1:45, or decimal hours, like 1.75.`);
    }
  }
  if (m < 15) throw new UserError('An entry must be at least 0:15 (15 minutes).');
  if (m % 15 !== 0) throw new UserError(`${fmtHM(m)} isn't a 15-minute step. Use 0:15 steps, like 1:30 or 1:45.`);
  if (m > MAX_DAY_MINUTES) throw new UserError('An entry can be at most 24:00 (24 hours).');
  return m;
}

/** R8: notes are trimmed, optional, at most 300 characters. */
function cleanNote(v) {
  const s = v == null ? '' : String(one(v)).trim();
  if (s.length > 300) throw new UserError(`Notes can be at most 300 characters (this one has ${s.length}).`);
  return s || null;
}

// ---------- lookups ----------

const getWeek = (db, personId, monday) => db.prepare('SELECT * FROM week WHERE person_id = ? AND week_start = ?').get(personId, monday);
const getWeekById = (db, id) => db.prepare('SELECT * FROM week WHERE id = ?').get(id);
const getEntry = (db, id) => (id ? db.prepare('SELECT * FROM entry WHERE id = ?').get(String(id)) : undefined);

function weekEntries(db, weekId) {
  return db.prepare(`SELECT e.*, p.name AS name, p.name AS project_name, p.billable, p.archived AS project_archived, p.owner_id,
      c.name AS client_name, c.archived AS client_archived
    FROM entry e JOIN project p ON p.id = e.project_id LEFT JOIN client c ON c.id = p.client_id
    WHERE e.week_id = ?
    ORDER BY e.date, c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE, e.rowid`).all(weekId);
}

/** R2/R5: the active projects a person can log time to, for pickers. */
function loggableProjects(db, personId) {
  return db.prepare(`SELECT p.*, c.name AS client_name, c.archived AS client_archived
    FROM assignment a JOIN project p ON p.id = a.project_id LEFT JOIN client c ON c.id = p.client_id
    WHERE a.person_id = ? AND p.archived = 0 AND (c.id IS NULL OR c.archived = 0)
    ORDER BY c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE`).all(personId);
}

function dayTotal(db, personId, date, exceptEntryId = null) {
  return db.prepare('SELECT ifnull(sum(minutes), 0) AS m FROM entry WHERE person_id = ? AND date = ? AND id IS NOT ?')
    .get(personId, date, exceptEntryId).m;
}

function weekTotal(db, weekId) {
  return db.prepare('SELECT ifnull(sum(minutes), 0) AS m, count(*) AS n FROM entry WHERE week_id = ?').get(weekId);
}

/**
 * R7: how `viewer` may see `person`'s timesheets.
 * 'self' | 'admin' | 'manager' (direct report) | 'owner' (only entries on projects the viewer owns) | null.
 */
function viewMode(db, viewer, person) {
  if (!viewer || !person) return null;
  if (viewer.id === person.id) return 'self';
  if (viewer.is_admin) return 'admin';
  if (person.manager_id === viewer.id) return 'manager';
  if (db.prepare('SELECT 1 FROM project WHERE owner_id = ? LIMIT 1').get(viewer.id)) return 'owner';
  return null;
}

/** People whose timesheets the viewer can open from My week (direct reports; admins see everyone). */
function visiblePeople(db, viewer) {
  if (viewer.is_admin) return db.prepare('SELECT * FROM person WHERE id <> ? ORDER BY active DESC, name COLLATE NOCASE').all(viewer.id);
  return db.prepare('SELECT * FROM person WHERE manager_id = ? ORDER BY active DESC, name COLLATE NOCASE').all(viewer.id);
}

// ---------- rule checks ----------

function lockedMessage(week) {
  if (week.status === 'submitted') return 'This timesheet is submitted, so its entries are locked. Withdraw it to make changes.';
  return 'This timesheet is approved, so its entries are locked. An admin can withdraw the approval to unlock it.';
}

/** R3: entries can change only on draft weeks. */
function assertDraft(week) {
  if (week && week.status !== 'draft') throw new UserError(lockedMessage(week), 409);
}

/** R2 and R5: an active project the person is assigned to. */
function resolveProject(db, person, projectId) {
  const id = String(one(projectId) ?? '').trim();
  if (!id) throw new UserError('Choose a project.');
  const project = getProject(db, id);
  if (!project) throw new UserError('Choose a project from the list.');
  const assigned = db.prepare('SELECT 1 FROM assignment WHERE project_id = ? AND person_id = ?').get(project.id, person.id);
  if (!assigned) throw new UserError(`You aren't assigned to ${projectLabel(project)}, so you can't log time to it.`, 403);
  if (project.archived) throw new UserError(`${projectLabel(project)} is archived and accepts no new time.`);
  if (project.client_archived) throw new UserError(`${project.client_name} is archived, so ${project.name} accepts no new time.`);
  return project;
}

/** R1: dates cannot be after today. */
function assertNotFuture(db, clock, date) {
  if (date > today(db, clock)) throw new UserError(`You can't log time for a future date (${fmtDay(date)}).`);
}

/** R1: a person's total for one date cannot exceed 24 hours. */
function assertDayTotal(db, personId, date, minutes, exceptEntryId) {
  const existing = dayTotal(db, personId, date, exceptEntryId);
  if (existing + minutes > MAX_DAY_MINUTES) {
    const left = MAX_DAY_MINUTES - existing;
    throw new UserError(`A day can't have more than 24 hours. ${fmtDay(date)} already has ${fmtHours(existing)}`
      + (left >= 15 ? `, so you can add at most ${fmtHM(left)} more.` : ', so no more time fits on it.'));
  }
}

function ensureWeek(db, personId, monday) {
  const existing = getWeek(db, personId, monday);
  if (existing) return existing;
  const id = newId('week');
  db.prepare("INSERT INTO week (id, person_id, week_start, status, version) VALUES (?, ?, ?, 'draft', 1)").run(id, personId, monday);
  return getWeekById(db, id);
}

const bumpVersion = (db, weekId) => db.prepare('UPDATE week SET version = version + 1 WHERE id = ?').run(weekId);

/** R7 for writes: someone else's entry is "Not found" unless the actor can see it; then it is refused. */
function ownEntry(db, actor, entryId) {
  const entry = getEntry(db, entryId);
  if (!entry) throw new UserError('Not found', 404);
  if (entry.person_id !== actor.id) {
    const owner = getPerson(db, entry.person_id);
    const mode = viewMode(db, actor, owner);
    const project = getProject(db, entry.project_id);
    const visible = mode === 'admin' || mode === 'manager' || (mode === 'owner' && project.owner_id === actor.id);
    if (!visible) throw new UserError('Not found', 404);
    throw new UserError(`Only ${owner.name} can change their own entries.`, 403);
  }
  return entry;
}

// ---------- entries ----------

function addEntry(db, clock, actor, input) {
  return tx(db, () => {
    const date = cleanDate(input.date);
    assertNotFuture(db, clock, date);
    const project = resolveProject(db, actor, input.project_id);
    const minutes = parseMinutes(input);
    const note = cleanNote(input.note);
    const existingWeek = getWeek(db, actor.id, mondayOf(date));
    assertDraft(existingWeek);
    assertDayTotal(db, actor.id, date, minutes, null);
    const week = ensureWeek(db, actor.id, mondayOf(date));
    const id = newId('entry');
    db.prepare('INSERT INTO entry (id, week_id, person_id, project_id, date, minutes, note, rate_cents) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(id, week.id, actor.id, project.id, date, minutes, note);
    bumpVersion(db, week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, projectId: project.id, type: 'entry_added',
      data: { entry_id: id, date, minutes, note } });
    return { entry: getEntry(db, id), week: getWeekById(db, week.id) };
  });
}

function editEntry(db, clock, actor, entryId, input) {
  return tx(db, () => {
    const entry = ownEntry(db, actor, entryId);
    const week = getWeekById(db, entry.week_id);
    assertDraft(week);
    const projectRaw = input.project_id === undefined ? entry.project_id : String(one(input.project_id)).trim();
    // Keeping the same project is allowed even if it was since archived or unassigned (R2: existing entries are untouched);
    // switching to another project must pass R2 and R5.
    const projectId = projectRaw === entry.project_id ? entry.project_id : resolveProject(db, actor, projectRaw).id;
    const date = input.date === undefined ? entry.date : cleanDate(input.date);
    if (date < week.week_start || date > addDays(week.week_start, 6)) {
      throw new UserError(`An entry stays in its own week (${fmtWeekRange(week.week_start)}). To move time to another week, delete it here and add it in that week.`);
    }
    if (date !== entry.date) assertNotFuture(db, clock, date);
    const minutes = input.hours === undefined && input.minutes === undefined ? entry.minutes : parseMinutes(input);
    const note = input.note === undefined ? entry.note : cleanNote(input.note);
    assertDayTotal(db, actor.id, date, minutes, entry.id);
    const changes = {};
    if (projectId !== entry.project_id) changes.project_id = [entry.project_id, projectId];
    if (date !== entry.date) changes.date = [entry.date, date];
    if (minutes !== entry.minutes) changes.minutes = [entry.minutes, minutes];
    if (note !== entry.note) changes.note = [entry.note, note];
    if (!Object.keys(changes).length) return { entry, week, changed: false };
    db.prepare('UPDATE entry SET project_id = ?, date = ?, minutes = ?, note = ? WHERE id = ?').run(projectId, date, minutes, note, entry.id);
    bumpVersion(db, week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, projectId, type: 'entry_edited', data: { entry_id: entry.id, changes } });
    return { entry: getEntry(db, entry.id), week: getWeekById(db, week.id), changed: true };
  });
}

function deleteEntry(db, clock, actor, entryId) {
  return tx(db, () => {
    const entry = ownEntry(db, actor, entryId);
    const week = getWeekById(db, entry.week_id);
    assertDraft(week);
    db.prepare('DELETE FROM entry WHERE id = ?').run(entry.id);
    bumpVersion(db, week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, projectId: entry.project_id, type: 'entry_deleted',
      data: { entry_id: entry.id, date: entry.date, minutes: entry.minutes, note: entry.note } });
    return { entry, week: getWeekById(db, week.id) };
  });
}

// ---------- submit and withdraw (section 7) ----------

/** R6: the person's active manager; otherwise the first active admin by name who is not the person. */
function resolveApprover(db, person) {
  const manager = getPerson(db, person.manager_id);
  if (manager && manager.active && manager.id !== person.id) return manager;
  const admin = db.prepare(`SELECT * FROM person WHERE is_admin = 1 AND active = 1 AND id <> ?
    ORDER BY name COLLATE NOCASE, email LIMIT 1`).get(person.id);
  if (admin) return admin;
  throw new UserError(NO_APPROVER, 409);
}

/** Section 7: a week can be submitted from its Friday onward, or any time after it ends; never in the future. */
function submitBlocker(db, clock, monday) {
  const t = today(db, clock);
  if (monday > t) return "This week hasn't started yet. Weeks in the future can't be submitted.";
  const friday = addDays(monday, 4);
  if (t < friday) return `You can submit this week from Friday, ${fmtDateShort(friday)}.`;
  return null;
}

function projectLines(db, weekId) {
  return db.prepare(`SELECT p.name, c.name AS client_name, sum(e.minutes) AS m FROM entry e
    JOIN project p ON p.id = e.project_id LEFT JOIN client c ON c.id = p.client_id
    WHERE e.week_id = ? GROUP BY p.id ORDER BY c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE`).all(weekId)
    .map((r) => `- ${projectLabel(r)}: ${fmtHours(r.m)}`);
}

function signature(db) { return `${getSettings(db).company_name} Timesheets`; }
const firstName = (p) => p.name.split(/\s+/)[0];

function submitWeek(db, clock, actor, mondayRaw, input = {}) {
  return tx(db, () => {
    const monday = cleanMonday(mondayRaw);
    const blocker = submitBlocker(db, clock, monday);
    if (blocker) throw new UserError(blocker, 409);
    const existing = getWeek(db, actor.id, monday);
    if (existing && existing.status === 'submitted') {
      throw new UserError(`This timesheet is already submitted to ${getPerson(db, existing.approver_id)?.name || 'its approver'}.`, 409);
    }
    if (existing && existing.status === 'approved') throw new UserError('This timesheet is already approved.', 409);
    const totals = existing ? weekTotal(db, existing.id) : { m: 0, n: 0 };
    let emptyNote = null;
    if (!totals.n) {
      emptyNote = input.empty_note == null ? '' : String(one(input.empty_note)).trim();
      if (!emptyNote) {
        throw new UserError('This week has no hours. Add your time, or write a note of 5 to 200 characters (for example "On leave") to submit it without hours.');
      }
      if (emptyNote.length < 5) throw new UserError('The note for a week with no hours must be at least 5 characters, for example "On leave".');
      if (emptyNote.length > 200) throw new UserError(`The note for a week with no hours can be at most 200 characters (this one has ${emptyNote.length}).`);
    }
    const approver = resolveApprover(db, actor);
    const week = ensureWeek(db, actor.id, monday);
    const now = clock.nowIso();
    db.prepare(`UPDATE week SET status = 'submitted', submitted_at = ?, approver_id = ?, approved_at = NULL, approved_by = NULL,
      empty_note = ?, version = version + 1 WHERE id = ?`).run(now, approver.id, emptyNote, week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, type: 'submitted',
      data: { total_minutes: totals.m, approver_id: approver.id, empty_note: emptyNote } });

    const weekOf = fmtDateShort(monday);
    const lines = totals.n ? projectLines(db, week.id) : [];
    queueEmail(db, clock, {
      kind: 'submitted',
      person: approver,
      subject: `Timesheet to approve: ${actor.name}, week of ${weekOf} (${fmtHours(totals.m)})`,
      body: [
        `Hi ${firstName(approver)},`, '',
        `${actor.name} submitted their timesheet for the week of ${fmtWeekRange(monday)}: ${fmtHours(totals.m)}.`,
        ...(lines.length ? ['', ...lines] : ['', `No hours this week. Their note: "${emptyNote}"`]),
        '', 'You are their approver. Please review and approve it, or reject it with a comment.', '', signature(db),
      ].join('\n'),
    });
    // R10: budgets are checked right after every submit.
    const projectIds = db.prepare('SELECT DISTINCT project_id FROM entry WHERE week_id = ?').all(week.id).map((r) => r.project_id);
    const warnings = checkBudgets(db, clock, projectIds);
    return { week: getWeekById(db, week.id), approver, warnings };
  });
}

function withdrawWeek(db, clock, actor, mondayRaw) {
  return tx(db, () => {
    const monday = cleanMonday(mondayRaw);
    const week = getWeek(db, actor.id, monday);
    if (!week || week.status === 'draft') throw new UserError("This timesheet hasn't been submitted, so there is nothing to withdraw.", 409);
    if (week.status === 'approved') {
      throw new UserError('This timesheet is already approved, so it can no longer be withdrawn. Ask an admin to withdraw the approval.', 409);
    }
    const approver = getPerson(db, week.approver_id);
    db.prepare("UPDATE week SET status = 'draft', submitted_at = NULL, approver_id = NULL, version = version + 1 WHERE id = ?").run(week.id);
    logEvent(db, clock, { actorId: actor.id, weekId: week.id, type: 'withdrawn',
      data: { approver_id: week.approver_id, submitted_at: week.submitted_at } });
    if (approver) {
      queueEmail(db, clock, {
        kind: 'withdrawn',
        person: approver,
        subject: `Withdrawn: ${actor.name}'s timesheet for the week of ${fmtDateShort(monday)}`,
        body: [
          `Hi ${firstName(approver)},`, '',
          `${actor.name} withdrew their timesheet for the week of ${fmtWeekRange(monday)} to make changes.`,
          "It's back in draft, so there is nothing for you to approve until they submit it again.", '', signature(db),
        ].join('\n'),
      });
    }
    return { week: getWeekById(db, week.id), approver };
  });
}

module.exports = {
  NO_APPROVER, today, fmtDay, fmtWeekRange, weekDates, cleanMonday, parseMinutes, cleanNote,
  getWeek, getWeekById, getEntry, weekEntries, loggableProjects, dayTotal, weekTotal, viewMode, visiblePeople,
  resolveApprover, submitBlocker, addEntry, editEntry, deleteEntry, submitWeek, withdrawWeek,
};
