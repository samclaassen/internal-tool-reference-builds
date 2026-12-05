'use strict';
// Standups, settings (R3), questions, members (R4) and the schedule preview.

const { tx, newId } = require('./db');
const { toIso, fromIso, isValidTime, isValidTimeZone, timeInZone, dateInZone } = require('./tz');
const { AppError, getStandup, getPerson, findPerson, activeMembership, canSee, canManage, requireManage, requireAdmin } = require('./access');
const { removeMemberships, deleteOpenUnsubmitted, bool, has } = require('./people');
const { scheduleZoneFor, nextCheckIn } = require('./schedule');

const MSG = {
  nameExists: 'A standup with this name already exists.',
  nameLength: 'Name must be 1 to 60 characters.',
  days: 'Pick at least one day.',
  zone: 'Pick a time zone from the list.',
  timesRange: 'Prompt and due times must be between 04:00 and 22:00.',
  dueAfterPrompt: 'The due time must be later than the prompt time.',
  reminderRange: 'The reminder must be 15 to 480 minutes.',
  reminderBeforeDue: 'The reminder must come before the due time.',
  summaryTime: 'Pick a summary time as HH:MM.',
  visibility: 'Pick a visibility: team or members.',
  timing: 'Pick a timing: local or fixed.',
  questionCount: 'A standup needs 1 to 8 questions.',
  oneBlocker: 'A standup can have only one blocker question.',
  choiceOptions: 'Choice questions need 2 to 6 different options.',
  kindChange: 'Archive this question and add a new one instead.',
  questionText: 'Question text must be 1 to 200 characters.',
  questionKind: 'Pick a question kind: text, choice or blocker.',
  questionArchived: 'This question is archived.',
  alreadyMember: 'is already a member of this standup.',
  inactivePerson: 'is deactivated. Reactivate them in Admin → People first.',
};

function minutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }

function asList(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

// R3 settings validation. Takes the current standup (or defaults) merged with
// the fields present in input; returns the normalized settings or throws.
function normalizeSettings(current, input) {
  const s = { ...current };
  if (has(input, 'name')) s.name = String(input.name).trim();
  if (has(input, 'visibility')) s.visibility = String(input.visibility);
  if (has(input, 'timing')) s.timing = String(input.timing);
  if (has(input, 'time_zone')) s.time_zone = String(input.time_zone).trim();
  if (has(input, 'days')) {
    s.days = asList(input.days).flatMap((d) => String(d).split(',')).map((d) => d.trim()).filter((d) => d !== '').map(Number);
  }
  if (has(input, 'prompt_time')) s.prompt_time = String(input.prompt_time).trim();
  if (has(input, 'due_time')) s.due_time = String(input.due_time).trim();
  if (has(input, 'reminder_minutes')) {
    const r = input.reminder_minutes;
    s.reminder_minutes = r === null || String(r).trim() === '' ? null : String(r).trim();
  }
  if (has(input, 'summary_time')) {
    const t = input.summary_time;
    s.summary_time = t === null || String(t).trim() === '' ? null : String(t).trim();
  }

  if (!s.name || s.name.length > 60) throw new AppError(400, MSG.nameLength);
  if (!['team', 'members'].includes(s.visibility)) throw new AppError(400, MSG.visibility);
  if (!['local', 'fixed'].includes(s.timing)) throw new AppError(400, MSG.timing);
  const days = [...new Set(s.days || [])];
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) throw new AppError(400, MSG.days);
  if (days.length === 0) throw new AppError(400, MSG.days);
  s.days = days.sort((a, b) => a - b);
  if (!isValidTimeZone(s.time_zone)) throw new AppError(400, MSG.zone);
  for (const t of [s.prompt_time, s.due_time]) {
    if (!isValidTime(t) || minutes(t) < minutes('04:00') || minutes(t) > minutes('22:00')) throw new AppError(400, MSG.timesRange);
  }
  if (minutes(s.due_time) <= minutes(s.prompt_time)) throw new AppError(400, MSG.dueAfterPrompt);
  if (s.reminder_minutes !== null && s.reminder_minutes !== undefined) {
    const r = Number(s.reminder_minutes);
    if (!/^\d+$/.test(String(s.reminder_minutes)) || r < 15 || r > 480) throw new AppError(400, MSG.reminderRange);
    s.reminder_minutes = r;
    if (!(minutes(s.prompt_time) + r < minutes(s.due_time))) throw new AppError(400, MSG.reminderBeforeDue);
  } else {
    s.reminder_minutes = null;
  }
  if (s.summary_time !== null && s.summary_time !== undefined) {
    if (!isValidTime(s.summary_time)) throw new AppError(400, MSG.summaryTime);
  } else {
    s.summary_time = null;
  }
  return s;
}

function assertNameFree(db, name, exceptId) {
  const lower = name.toLowerCase();
  for (const row of db.prepare('SELECT id, name FROM standup').all()) {
    if (row.id !== exceptId && row.name.toLowerCase() === lower) throw new AppError(409, MSG.nameExists);
  }
}

// Question fields: text, kind, required, options (array, or one per line).
function parseOptions(v) {
  if (v === undefined || v === null) return [];
  const raw = Array.isArray(v) ? v : String(v).split(/\r?\n/);
  return raw.map((o) => String(o).trim()).filter((o) => o !== '');
}
function normalizeQuestion(current, input) {
  const q = { ...current };
  if (has(input, 'text')) q.text = String(input.text).trim();
  if (has(input, 'kind')) q.kind = String(input.kind);
  if (has(input, 'required')) q.required = bool(input.required);
  if (has(input, 'options')) q.options = parseOptions(input.options);
  if (!q.text || q.text.length > 200) throw new AppError(400, MSG.questionText);
  if (!['text', 'choice', 'blocker'].includes(q.kind)) throw new AppError(400, MSG.questionKind);
  if (q.kind === 'blocker') q.required = true;
  q.required = !!q.required;
  if (q.kind === 'choice') {
    const opts = q.options || [];
    const distinct = new Set(opts.map((o) => o.toLowerCase()));
    if (opts.length < 2 || opts.length > 6 || distinct.size !== opts.length || opts.some((o) => o.length < 1 || o.length > 40)) {
      throw new AppError(400, MSG.choiceOptions);
    }
  } else {
    q.options = null;
  }
  return q;
}

function questionRow(r) {
  return { ...r, required: !!r.required, options: r.options ? JSON.parse(r.options) : null };
}
function listQuestions(db, standupId, { archived = false } = {}) {
  const sql = archived
    ? 'SELECT * FROM question WHERE standup_id = ? AND archived_at IS NOT NULL ORDER BY archived_at, position'
    : 'SELECT * FROM question WHERE standup_id = ? AND archived_at IS NULL ORDER BY position';
  return db.prepare(sql).all(standupId).map(questionRow);
}

function listMembers(db, standupId) {
  return db.prepare(`SELECT m.*, p.name, p.email, p.time_zone, p.active AS person_active
    FROM member m JOIN person p ON p.id = m.person_id
    WHERE m.standup_id = ? AND m.removed_at IS NULL ORDER BY p.name COLLATE NOCASE`).all(standupId)
    .map((m) => ({ ...m, reports: !!m.reports, is_manager: !!m.is_manager, email_summary: !!m.email_summary, person_active: !!m.person_active }));
}

function rolesFor(db, user, standup) {
  const roles = [];
  if (user.is_admin) roles.push('Admin');
  const m = activeMembership(db, standup.id, user.id);
  if (m && m.is_manager) roles.push('Manager');
  if (m && m.reports) roles.push('Reporter');
  if (roles.length === 0) roles.push(m ? 'Member' : 'Reader');
  return roles;
}

function listVisibleStandups(db, user) {
  return db.prepare('SELECT * FROM standup ORDER BY name COLLATE NOCASE').all()
    .map((r) => ({ ...r, days: JSON.parse(r.days) }))
    .filter((s) => canSee(db, user, s))
    .map((s) => ({ ...s, roles: rolesFor(db, user, s), can_manage: canManage(db, user, s) }));
}

function insertQuestion(db, standupId, q, position) {
  const id = newId();
  db.prepare('INSERT INTO question (id, standup_id, position, text, kind, required, options, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
    .run(id, standupId, position, q.text, q.kind, q.required ? 1 : 0, q.options ? JSON.stringify(q.options) : null);
  return id;
}

// Admins create standups with their settings and 1 to 8 questions.
// input.questions: [{ text, kind, required, options }], or the single-question
// form fields question_text, question_kind, question_required, question_options.
function createStandup(db, clock, actor, input) {
  requireAdmin(actor);
  const defaults = {
    name: '', visibility: 'team', timing: 'local', time_zone: 'America/New_York', days: [1, 2, 3, 4, 5],
    prompt_time: '09:30', due_time: '12:00', reminder_minutes: null, summary_time: null,
  };
  const s = normalizeSettings(defaults, input);
  let qInputs = Array.isArray(input.questions) ? input.questions : [];
  if (!qInputs.length && has(input, 'question_text') && String(input.question_text).trim() !== '') {
    qInputs = [{ text: input.question_text, kind: input.question_kind || 'text', required: input.question_required, options: input.question_options }];
  }
  const qs = qInputs.map((q) => normalizeQuestion({ kind: 'text', required: false, options: null }, q));
  if (qs.length < 1 || qs.length > 8) throw new AppError(400, MSG.questionCount);
  if (qs.filter((q) => q.kind === 'blocker').length > 1) throw new AppError(400, MSG.oneBlocker);
  return tx(db, () => {
    assertNameFree(db, s.name, null);
    const id = newId();
    const nowIso = toIso(clock.now());
    db.prepare(`INSERT INTO standup (id, name, status, paused_at, visibility, timing, time_zone, days, prompt_time, due_time,
      reminder_minutes, summary_time, slack_webhook_url, created_by, created_at) VALUES (?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
      .run(id, s.name, s.visibility, s.timing, s.time_zone, JSON.stringify(s.days), s.prompt_time, s.due_time,
        s.reminder_minutes, s.summary_time, actor.id, nowIso);
    qs.forEach((q, i) => insertQuestion(db, id, q, i + 1));
    return getStandup(db, id);
  });
}

function updateSettings(db, clock, actor, standup, input) {
  requireManage(db, actor, standup);
  const s = normalizeSettings(standup, input);
  return tx(db, () => {
    assertNameFree(db, s.name, standup.id);
    db.prepare(`UPDATE standup SET name = ?, visibility = ?, timing = ?, time_zone = ?, days = ?, prompt_time = ?, due_time = ?,
      reminder_minutes = ?, summary_time = ? WHERE id = ?`)
      .run(s.name, s.visibility, s.timing, s.time_zone, JSON.stringify(s.days), s.prompt_time, s.due_time,
        s.reminder_minutes, s.summary_time, standup.id);
    return getStandup(db, standup.id);
  });
}

function getQuestion(db, standup, questionId) {
  const r = db.prepare('SELECT * FROM question WHERE id = ? AND standup_id = ?').get(questionId, standup.id);
  if (!r) throw new AppError(404, 'Not found');
  return questionRow(r);
}

function addQuestion(db, clock, actor, standup, input) {
  requireManage(db, actor, standup);
  const q = normalizeQuestion({ kind: 'text', required: false, options: null }, input);
  return tx(db, () => {
    const active = listQuestions(db, standup.id);
    if (active.length >= 8) throw new AppError(400, MSG.questionCount);
    if (q.kind === 'blocker' && active.some((a) => a.kind === 'blocker')) throw new AppError(400, MSG.oneBlocker);
    const maxPos = db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM question WHERE standup_id = ?').get(standup.id).p;
    return insertQuestion(db, standup.id, q, maxPos + 1);
  });
}

function updateQuestion(db, clock, actor, standup, questionId, input) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const cur = getQuestion(db, standup, questionId);
    if (cur.archived_at) throw new AppError(400, MSG.questionArchived);
    const q = normalizeQuestion(cur, input);
    if (q.kind !== cur.kind) {
      const answered = db.prepare('SELECT 1 FROM answer WHERE question_id = ? LIMIT 1').get(cur.id);
      if (answered) throw new AppError(400, MSG.kindChange);
      if (q.kind === 'blocker' && listQuestions(db, standup.id).some((a) => a.kind === 'blocker' && a.id !== cur.id)) {
        throw new AppError(400, MSG.oneBlocker);
      }
    }
    db.prepare('UPDATE question SET text = ?, kind = ?, required = ?, options = ? WHERE id = ?')
      .run(q.text, q.kind, q.required ? 1 : 0, q.options ? JSON.stringify(q.options) : null, cur.id);
  });
}

// Moves an active question one place up or down among the active questions.
function moveQuestion(db, clock, actor, standup, questionId, direction) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const cur = getQuestion(db, standup, questionId);
    if (cur.archived_at) throw new AppError(400, MSG.questionArchived);
    const active = listQuestions(db, standup.id);
    const i = active.findIndex((q) => q.id === cur.id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (direction !== 'up' && direction !== 'down') throw new AppError(400, 'Move a question up or down.');
    if (j < 0 || j >= active.length) return;
    [active[i], active[j]] = [active[j], active[i]];
    // Renumber the active questions after any archived positions.
    const upd = db.prepare('UPDATE question SET position = ? WHERE id = ?');
    const base = Math.min(...active.map((q) => q.position));
    active.forEach((q, k) => upd.run(base + k, q.id));
  });
}

function archiveQuestion(db, clock, actor, standup, questionId) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const cur = getQuestion(db, standup, questionId);
    if (cur.archived_at) return;
    if (listQuestions(db, standup.id).length <= 1) throw new AppError(400, MSG.questionCount);
    db.prepare('UPDATE question SET archived_at = ? WHERE id = ?').run(toIso(clock.now()), cur.id);
  });
}

// R4 members. input: person (id or email), reports, is_manager, email_summary.
function addMember(db, clock, actor, standup, input) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const person = findPerson(db, input.person_id || input.person || input.email || '');
    if (!person) throw new AppError(404, 'Not found');
    if (!person.active) throw new AppError(400, `${person.name} ${MSG.inactivePerson}`);
    const existing = db.prepare('SELECT * FROM member WHERE standup_id = ? AND person_id = ?').get(standup.id, person.id);
    if (existing && !existing.removed_at) throw new AppError(409, `${person.name} ${MSG.alreadyMember}`);
    const nowIso = toIso(clock.now());
    const flags = [bool(input.reports) ? 1 : 0, bool(input.is_manager) ? 1 : 0, bool(input.email_summary) ? 1 : 0];
    if (existing) {
      db.prepare('UPDATE member SET reports = ?, is_manager = ?, email_summary = ?, joined_at = ?, removed_at = NULL WHERE id = ?')
        .run(...flags, nowIso, existing.id);
      return existing.id;
    }
    const id = newId();
    db.prepare('INSERT INTO member (id, standup_id, person_id, reports, is_manager, email_summary, joined_at, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(id, standup.id, person.id, ...flags, nowIso);
    return id;
  });
}

function findMember(db, standup, idOrEmail) {
  let m = db.prepare('SELECT * FROM member WHERE id = ? AND standup_id = ? AND removed_at IS NULL').get(idOrEmail, standup.id);
  if (!m) {
    const person = findPerson(db, idOrEmail);
    if (person) m = activeMembership(db, standup.id, person.id);
  }
  if (!m) throw new AppError(404, 'Not found');
  return m;
}

// Partial update of a member's flags. Unticking reports deletes their open
// check-ins that have no submission (R4).
function updateMember(db, clock, actor, standup, memberIdOrEmail, input) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const m = findMember(db, standup, memberIdOrEmail);
    const reports = has(input, 'reports') ? bool(input.reports) : !!m.reports;
    const isManager = has(input, 'is_manager') ? bool(input.is_manager) : !!m.is_manager;
    const emailSummary = has(input, 'email_summary') ? bool(input.email_summary) : !!m.email_summary;
    db.prepare('UPDATE member SET reports = ?, is_manager = ?, email_summary = ? WHERE id = ?')
      .run(reports ? 1 : 0, isManager ? 1 : 0, emailSummary ? 1 : 0, m.id);
    if (m.reports && !reports) deleteOpenUnsubmitted(db, standup.id, m.person_id);
  });
}

function removeMember(db, clock, actor, standup, memberIdOrEmail) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const m = findMember(db, standup, memberIdOrEmail);
    removeMemberships(db, m.person_id, toIso(clock.now()), standup.id);
  });
}

// Section 12 Slack incoming webhook. The URL is a secret: it is stored
// server-side only and never returned or shown in full again.
const SLACK_PREFIX = 'https://hooks.slack.com/services/';
const SLACK_MSG = `Use a Slack incoming webhook URL that starts with ${SLACK_PREFIX}.`;
function saveSlackWebhook(db, clock, actor, standup, input) {
  requireManage(db, actor, standup);
  const url = String(Array.isArray(input.slack_webhook_url) ? input.slack_webhook_url[input.slack_webhook_url.length - 1] : input.slack_webhook_url ?? '').trim();
  if (!url.startsWith(SLACK_PREFIX) || url.length <= SLACK_PREFIX.length || /\s/.test(url)) throw new AppError(400, SLACK_MSG);
  return tx(db, () => {
    db.prepare('UPDATE standup SET slack_webhook_url = ? WHERE id = ?').run(url, standup.id);
    return { slack_webhook_saved: true, slack_webhook_ending: url.slice(-4) };
  });
}
function removeSlackWebhook(db, clock, actor, standup) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    db.prepare('UPDATE standup SET slack_webhook_url = NULL WHERE id = ?').run(standup.id);
    return { slack_webhook_saved: false };
  });
}

// R15 Pause and Resume. Pausing keeps open check-ins as they are (they can
// still be answered and nudged, and close as usual); the scheduled job skips
// paused standups for new check-ins, reminders and summaries. Resuming clears
// paused_at; check-ins follow section 6 from the next job run.
const PAUSE_MSG = {
  alreadyPaused: (name) => `${name} is already paused.`,
  notPaused: (name) => `${name} isn't paused.`,
};
function pauseStandup(db, clock, actor, standup) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const nowIso = toIso(clock.now());
    const r = db.prepare("UPDATE standup SET status = 'paused', paused_at = ? WHERE id = ? AND status = 'active'").run(nowIso, standup.id);
    if (r.changes !== 1) throw new AppError(409, PAUSE_MSG.alreadyPaused(standup.name));
    return { status: 'paused', paused_at: nowIso };
  });
}
function resumeStandup(db, clock, actor, standup) {
  requireManage(db, actor, standup);
  return tx(db, () => {
    const r = db.prepare("UPDATE standup SET status = 'active', paused_at = NULL WHERE id = ? AND status = 'paused'").run(standup.id);
    if (r.changes !== 1) throw new AppError(409, PAUSE_MSG.notPaused(standup.name));
    return { status: 'active', paused_at: null };
  });
}

// Schedule preview (section 6 "Next check-in", screen 6): one row per member
// who reports. Reads only.
function schedulePreview(db, standup, now) {
  const rows = [];
  for (const m of listMembers(db, standup.id)) {
    if (!m.reports || !m.person_active) continue;
    const person = getPerson(db, m.person_id);
    const zone = scheduleZoneFor(standup, person);
    const existingDates = new Set(db.prepare('SELECT report_date FROM check_in WHERE standup_id = ? AND person_id = ?')
      .all(standup.id, person.id).map((r) => r.report_date));
    const outOfOffice = db.prepare('SELECT start_date, end_date FROM out_of_office WHERE person_id = ? ORDER BY start_date').all(person.id);
    const next = nextCheckIn({ standup, scheduleZone: zone, joinedAt: m.joined_at, existingDates, outOfOffice, now });
    const row = {
      person_id: person.id, name: person.name, email: person.email, time_zone: person.time_zone,
      schedule_zone: zone, kind: next.kind, away_until: next.away_until || null,
    };
    if (next.kind === 'next') {
      const promptMs = fromIso(next.prompt_at);
      const dueMs = fromIso(next.due_at);
      Object.assign(row, {
        report_date: next.report_date,
        prompt_at: next.prompt_at, due_at: next.due_at, closes_at: next.closes_at,
        prompt_local: timeInZone(promptMs, person.time_zone),
        prompt_local_date: dateInZone(promptMs, person.time_zone),
        due_local: timeInZone(dueMs, person.time_zone),
        due_local_date: dateInZone(dueMs, person.time_zone),
        prompt_utc: timeInZone(promptMs, 'UTC'),
        prompt_utc_date: dateInZone(promptMs, 'UTC'),
      });
    }
    rows.push(row);
  }
  const rank = (r) => (r.kind === 'next' ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (a.prompt_at || '').localeCompare(b.prompt_at || '') || a.name.localeCompare(b.name));
  return rows;
}

module.exports = {
  MSG, normalizeSettings, normalizeQuestion, listQuestions, listMembers, listVisibleStandups, rolesFor,
  createStandup, updateSettings, addQuestion, updateQuestion, moveQuestion, archiveQuestion,
  addMember, updateMember, removeMember, schedulePreview, saveSlackWebhook, removeSlackWebhook, SLACK_MSG,
  pauseStandup, resumeStandup, PAUSE_MSG,
};
