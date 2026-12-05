'use strict';
// Section 7 check-ins: the form, Submit and Edit (R5 to R10) with the blocker
// effects of section 8, and the Today screen. Reads are SELECT-only (R18);
// Submit and Edit each run in one transaction that re-checks the check-in's
// status inside it.

const { tx, newId } = require('./db');
const { toIso, fromIso, dateInZone, timeInZone } = require('./tz');
const { AppError, getStandup, getPerson, findPerson, findStandup, canSee, canManage } = require('./access');
const { listQuestions } = require('./standups');
const { scheduleZoneFor, nextCheckIn } = require('./schedule');
const { effectiveStatus, SUBMITTED } = require('./daystatus');
const { fmtDate } = require('./format');
const { has } = require('./people');
const notify = require('./notify');

const TEXT_MAX = 2000;
const BLOCKER_MAX = 500;

const MSG = {
  onlyPerson: (name) => `Only ${name} can answer this check-in.`,
  alreadySubmitted: 'You already submitted this check-in. Use Edit to change it.',
  notSubmitted: "This check-in hasn't been submitted yet. Use Submit to post your update.",
  closedMissed: 'Missed check-ins can\'t be filled in later.',
  closedEdit: 'Reports can\'t be changed after that.',
  away: (date) => `You're out of office on ${date}, so there's nothing to answer.`,
  notOpenYet: (date, time, zone) => `This check-in opens ${date} at ${time} (${zone}).`,
  answer: (q) => `Answer "${q}" before submitting.`,
  tooLong: (q) => `Answer "${q}" in at most 2,000 characters.`,
  badChoice: (q) => `Pick one of the options for "${q}".`,
  describe: 'Describe the blocker in 1 to 500 characters.',
  alreadyResolved: (name) => `This blocker was already resolved by ${name}. Reload to see the change.`,
  blockerOpenAlready: 'You already have an open blocker in this standup. Reload to see the change.',
  nudgeRefusal: (standup) => `Only managers of ${standup} and admins can nudge.`,
  noOpenToNudge: (name) => `${name} has no open check-in to nudge.`,
  alreadyNudged: (name, time) => `${name} was already nudged at ${time}.`,
};

const ACTIONS_NO_BLOCKER = ['none', 'blocked'];
const ACTIONS_WITH_BLOCKER = ['still_blocked', 'unblocked', 'blocked_other'];
const ACTION_LABELS = {
  none: 'No blockers', blocked: "I'm blocked",
  still_blocked: 'Still blocked', unblocked: 'Unblocked', blocked_other: 'Blocked by something else',
};

// ---------- lookups ----------
function getCheckIn(db, id) {
  return db.prepare('SELECT * FROM check_in WHERE id = ?').get(id) || null;
}

// A check-in is addressed by its id, or by standup + person + report date.
function findCheckIn(db, { id, standup, person, date }) {
  if (id) return getCheckIn(db, id);
  const s = findStandup(db, standup);
  const p = findPerson(db, person);
  if (!s || !p) return null;
  return db.prepare('SELECT * FROM check_in WHERE standup_id = ? AND person_id = ? AND report_date = ?').get(s.id, p.id, date) || null;
}

// R2 first (a members-only standup you can't see does not exist), then the
// check-in itself.
function requireVisibleCheckIn(db, user, ref) {
  const c = findCheckIn(db, ref);
  if (!c) throw new AppError(404, 'Not found');
  const standup = getStandup(db, c.standup_id);
  if (!standup || !canSee(db, user, standup)) throw new AppError(404, 'Not found');
  return { checkIn: c, standup, person: getPerson(db, c.person_id) };
}

function openBlockerFor(db, standupId, personId) {
  return db.prepare("SELECT * FROM blocker WHERE standup_id = ? AND person_id = ? AND status = 'open'").get(standupId, personId) || null;
}

function yearOf(now, zone) { return Number(dateInZone(now, zone).slice(0, 4)); }

// "This check-in closed at 00:00 on Thu 15 Oct (Europe/London). <suffix>"
function closedMessage(checkIn, suffix, year) {
  const ms = fromIso(checkIn.closes_at);
  const zone = checkIn.schedule_zone;
  return `This check-in closed at ${timeInZone(ms, zone)} on ${fmtDate(dateInZone(ms, zone), year)} (${zone}). ${suffix}`;
}

// The answer window and status for a person opening or posting a check-in.
// Returns one of: 'submit', 'edit', or throws/returns a message.
function windowState(checkIn, now) {
  const s = effectiveStatus(checkIn, now);
  if (s === 'away') return 'away';
  if (s === 'missed') return 'missed';
  if (SUBMITTED.has(s)) return fromIso(checkIn.closes_at) <= now ? 'closed_report' : 'edit';
  if (now < fromIso(checkIn.prompt_at)) return 'not_open';
  return 'submit';
}

function windowMessage(state, checkIn, year) {
  const zone = checkIn.schedule_zone;
  switch (state) {
    case 'away': return MSG.away(fmtDate(checkIn.report_date, year));
    case 'missed': return closedMessage(checkIn, MSG.closedMissed, year);
    case 'closed_report': return closedMessage(checkIn, MSG.closedEdit, year);
    case 'not_open': {
      const ms = fromIso(checkIn.prompt_at);
      return MSG.notOpenYet(fmtDate(dateInZone(ms, zone), year), timeInZone(ms, zone), zone);
    }
    default: return null;
  }
}

// ---------- the form (section 7) ----------
// Answers of one check-in, keyed by question id.
function answersOf(db, checkInId) {
  const out = {};
  for (const a of db.prepare('SELECT * FROM answer WHERE check_in_id = ?').all(checkInId)) out[a.question_id] = a;
  return out;
}

// Shown and exported text of an answer ("" when empty).
function answerDisplay(a) {
  if (!a) return '';
  if (a.kind === 'choice') return a.choice || '';
  return a.text || '';
}

// "Last time (Tue 13 Oct): …" for each question: the person's answer in their
// most recent submitted check-in in this standup with an earlier report date.
function lastTime(db, checkIn) {
  const prev = db.prepare(`SELECT * FROM check_in WHERE standup_id = ? AND person_id = ? AND report_date < ?
    AND status IN ('on_time','late') ORDER BY report_date DESC LIMIT 1`).get(checkIn.standup_id, checkIn.person_id, checkIn.report_date);
  if (!prev) return { date: null, answers: {} };
  const answers = {};
  for (const [qid, a] of Object.entries(answersOf(db, prev.id))) {
    const text = answerDisplay(a);
    if (text) answers[qid] = text;
  }
  return { date: prev.report_date, answers };
}

// Everything the check-in page needs. SELECTs only.
function formData(db, user, checkIn, standup, person, now) {
  const year = yearOf(now, user.time_zone);
  const state = windowState(checkIn, now);
  const questions = listQuestions(db, standup.id);
  const current = answersOf(db, checkIn.id);
  const last = lastTime(db, checkIn);
  const open = openBlockerFor(db, standup.id, person.id);
  return {
    check_in: checkIn,
    standup: { id: standup.id, name: standup.name },
    person: { id: person.id, name: person.name, email: person.email },
    state, // submit | edit | away | missed | closed_report | not_open
    message: windowMessage(state, checkIn, year),
    effective_status: effectiveStatus(checkIn, now),
    is_own: person.id === user.id,
    last_time_date: last.date,
    open_blocker: open ? { id: open.id, text: open.text, opened_on: open.opened_on } : null,
    blocker_actions: open ? ACTIONS_WITH_BLOCKER : ACTIONS_NO_BLOCKER,
    questions: questions.map((q) => ({
      id: q.id, position: q.position, text: q.text, kind: q.kind, required: q.required, options: q.options,
      last_time: last.answers[q.id] || null,
      answer: current[q.id] ? { text: current[q.id].text, choice: current[q.id].choice, blocker_action: current[q.id].blocker_action, blocker_text: current[q.id].blocker_text, display: answerDisplay(current[q.id]) } : null,
    })),
  };
}

// ---------- reading posted answers ----------
// Form fields: q_<question id> (or q<n>, n = 1-based order among active
// questions); blocker: blocker_action, blocker_text, blocker_id.
// JSON may also send answers: { <question id | n | question text>: value }.
function rawAnswer(input, q, n) {
  const keys = [`q_${q.id}`, `q${n}`];
  for (const k of keys) if (has(input, k)) return { present: true, value: input[k] };
  const a = input.answers;
  if (a && typeof a === 'object') {
    for (const k of [q.id, String(n), q.text]) if (has(a, k)) return { present: true, value: a[k] };
  }
  return { present: false, value: undefined };
}
function scalar(v) {
  if (Array.isArray(v)) v = v[v.length - 1];
  if (v === null || v === undefined) return '';
  return String(v);
}
function cleanText(v) {
  return scalar(v).replace(/\r\n?/g, '\n').trim();
}

// Validates one non-blocker answer (R8). n is the question's 1-based order
// among the active questions. keepMissing: for Edit, a field the request
// leaves out keeps its current value.
function readOne(q, n, input, { current = {}, keepMissing = false } = {}) {
  const { present, value } = rawAnswer(input, q, n);
  let v;
  if (!present && keepMissing && current[q.id]) v = q.kind === 'choice' ? (current[q.id].choice || '') : (current[q.id].text || '');
  else v = cleanText(value);
  if (q.kind === 'text') {
    if (q.required && v.length === 0) throw new AppError(400, MSG.answer(q.text));
    if (v.length > TEXT_MAX) throw new AppError(400, MSG.tooLong(q.text));
    return { text: v || null, choice: null };
  }
  if (q.required && v.length === 0) throw new AppError(400, MSG.answer(q.text));
  if (v && !(q.options || []).includes(v)) throw new AppError(400, MSG.badChoice(q.text));
  return { text: null, choice: v || null };
}

// ---------- Submit (section 7, R5 to R8, R10, section 8) ----------
function submitCheckIn(db, clock, user, ref, input) {
  const { checkIn: c0, standup, person } = requireVisibleCheckIn(db, user, ref);
  if (c0.person_id !== user.id) throw new AppError(403, MSG.onlyPerson(person.name));
  return tx(db, () => {
    const now = clock.now();
    const year = yearOf(now, user.time_zone);
    // Status check inside the transaction.
    const c = getCheckIn(db, c0.id);
    if (!c) throw new AppError(404, 'Not found');
    if (c.submitted_at || SUBMITTED.has(c.status)) throw new AppError(409, MSG.alreadySubmitted);
    const state = windowState(c, now);
    if (state !== 'submit') throw new AppError(409, windowMessage(state, c, year));

    const questions = listQuestions(db, standup.id);
    // R8 in position order: required text/choice/blocker questions.
    const blockerQ = questions.find((q) => q.kind === 'blocker') || null;
    let blockerInput = null;
    const answers = {};
    questions.forEach((q, i) => {
      if (q.kind !== 'blocker') {
        answers[q.id] = readOne(q, i + 1, input);
        return;
      }
      let action = scalar(input.blocker_action).trim();
      if (!action) {
        const { present, value } = rawAnswer(input, q, i + 1);
        if (present) action = scalar(value).trim();
      }
      if (!action) throw new AppError(400, MSG.answer(q.text));
      blockerInput = { action, text: cleanText(input.blocker_text), blockerId: scalar(input.blocker_id).trim() };
    });

    const submittedAt = toIso(now);
    const status = fromIso(submittedAt) <= fromIso(c.due_at) ? 'on_time' : 'late';
    let blockerAnswer = null;
    if (blockerQ) blockerAnswer = applyBlocker(db, { c, standup, person, q: blockerQ, input: blockerInput, submittedAt });

    const ins = db.prepare(`INSERT INTO answer (id, check_in_id, question_id, question_text, kind, text, choice, blocker_action, blocker_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const q of questions) {
      if (q.kind === 'blocker') {
        ins.run(newId(), c.id, q.id, q.text, q.kind, blockerAnswer.text, null, blockerAnswer.action, blockerAnswer.blocker_text);
      } else {
        const a = answers[q.id];
        ins.run(newId(), c.id, q.id, q.text, q.kind, a.text, a.choice, null, null);
      }
    }
    const upd = db.prepare("UPDATE check_in SET status = ?, submitted_at = ? WHERE id = ? AND status = 'open' AND submitted_at IS NULL")
      .run(status, submittedAt, c.id);
    if (upd.changes !== 1) throw new AppError(409, MSG.alreadySubmitted);

    // Section 12, in the same transaction (R17): the Slack report post when a
    // webhook is saved, and "New blocker" emails to the managers.
    const now2 = fromIso(submittedAt);
    const notifications = [];
    const posted = questions.map((q) => {
      if (q.kind === 'blocker') return { question: q.text, answer: blockerAnswer.text };
      const a = answers[q.id];
      return { question: q.text, answer: q.kind === 'choice' ? (a.choice || '') : (a.text || '') };
    });
    const post = notify.queueReportPost(db, { standup, person, checkIn: c, status, answers: posted, now: now2 });
    if (post) notifications.push(post);
    if (blockerAnswer && (blockerAnswer.action === 'blocked' || blockerAnswer.action === 'blocked_other')) {
      notifications.push(...notify.queueBlockerOpened(db, {
        standup, reporter: person, text: blockerAnswer.blocker_text, reportDate: c.report_date, checkInId: c.id, now: now2,
      }));
    }
    return { check_in_id: c.id, status, submitted_at: submittedAt, report_date: c.report_date, standup_id: standup.id, notifications };
  });
}

// Section 8: validates the blocker answer against the person's open blocker
// (R10, checked inside the transaction) and applies its effect.
// Returns { action, text, blocker_text } for the Answer row.
function applyBlocker(db, { c, standup, person, q, input, submittedAt }) {
  const open = openBlockerFor(db, standup.id, person.id);
  const { action } = input;
  const valid = open ? ACTIONS_WITH_BLOCKER : ACTIONS_NO_BLOCKER;
  if (!valid.includes(action)) {
    // The form offered a different set of options than the blocker state now
    // allows: either the blocker was resolved since (R10) or the action is
    // not an option at all (R8).
    if (!open && ACTIONS_WITH_BLOCKER.includes(action)) throw new AppError(409, alreadyResolvedMessage(db, standup, person, input.blockerId));
    if (open && ACTIONS_NO_BLOCKER.includes(action)) throw new AppError(409, MSG.blockerOpenAlready);
    throw new AppError(400, MSG.answer(q.text));
  }
  // The form names the blocker it showed; if that one was resolved and a new
  // one opened since, refuse too (R10).
  if (open && input.blockerId && input.blockerId !== open.id) {
    throw new AppError(409, alreadyResolvedMessage(db, standup, person, input.blockerId));
  }
  const needsText = action === 'blocked' || action === 'blocked_other';
  if (needsText && (input.text.length < 1 || input.text.length > BLOCKER_MAX)) throw new AppError(400, MSG.describe);

  const resolve = () => {
    const r = db.prepare(`UPDATE blocker SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolved_check_in_id = ?
      WHERE id = ? AND status = 'open'`).run(submittedAt, person.id, c.id, open.id);
    if (r.changes !== 1) throw new AppError(409, alreadyResolvedMessage(db, standup, person, open.id));
  };
  const openNew = (text) => {
    try {
      db.prepare(`INSERT INTO blocker (id, standup_id, person_id, text, opened_check_in_id, opened_on, opened_at, last_reported_on, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')`).run(newId(), standup.id, person.id, text, c.id, c.report_date, submittedAt, c.report_date);
    } catch (err) {
      if (/UNIQUE/i.test(String(err.message))) throw new AppError(409, MSG.blockerOpenAlready);
      throw err;
    }
  };

  switch (action) {
    case 'none':
      return { action, text: 'No blockers', blocker_text: null };
    case 'blocked':
      openNew(input.text);
      return { action, text: `Blocked: ${input.text}`, blocker_text: input.text };
    case 'still_blocked':
      db.prepare('UPDATE blocker SET last_reported_on = ? WHERE id = ? AND last_reported_on < ?').run(c.report_date, open.id, c.report_date);
      return { action, text: `Still blocked: ${open.text}`, blocker_text: null };
    case 'unblocked':
      resolve();
      return { action, text: `Unblocked: ${open.text}`, blocker_text: null };
    case 'blocked_other':
      resolve();
      openNew(input.text);
      return { action, text: `Unblocked: ${open.text}. Blocked: ${input.text}`, blocker_text: input.text };
    default:
      throw new AppError(400, MSG.answer(q.text));
  }
}

function alreadyResolvedMessage(db, standup, person, blockerId) {
  let b = blockerId ? db.prepare("SELECT * FROM blocker WHERE id = ? AND status = 'resolved'").get(blockerId) : null;
  if (!b) {
    b = db.prepare(`SELECT * FROM blocker WHERE standup_id = ? AND person_id = ? AND status = 'resolved'
      ORDER BY resolved_at DESC LIMIT 1`).get(standup.id, person.id);
  }
  const by = b && b.resolved_by ? getPerson(db, b.resolved_by) : null;
  return MSG.alreadyResolved(by ? by.name : 'someone');
}

// ---------- Edit (R9) ----------
function editCheckIn(db, clock, user, ref, input) {
  const { checkIn: c0, standup, person } = requireVisibleCheckIn(db, user, ref);
  if (c0.person_id !== user.id) throw new AppError(403, MSG.onlyPerson(person.name));
  return tx(db, () => {
    const now = clock.now();
    const year = yearOf(now, user.time_zone);
    const c = getCheckIn(db, c0.id);
    if (!c) throw new AppError(404, 'Not found');
    const state = windowState(c, now);
    if (state === 'submit' || state === 'not_open') throw new AppError(409, MSG.notSubmitted);
    if (state !== 'edit') throw new AppError(409, windowMessage(state, c, year));

    const all = listQuestions(db, standup.id);
    const questions = all.filter((q) => q.kind !== 'blocker');
    const current = answersOf(db, c.id);
    const answers = {};
    all.forEach((q, i) => { if (q.kind !== 'blocker') answers[q.id] = readOne(q, i + 1, input, { current, keepMissing: true }); });
    const upd = db.prepare('UPDATE answer SET question_text = ?, kind = ?, text = ?, choice = ? WHERE id = ?');
    const ins = db.prepare(`INSERT INTO answer (id, check_in_id, question_id, question_text, kind, text, choice, blocker_action, blocker_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`);
    for (const q of questions) {
      const a = answers[q.id];
      if (current[q.id]) upd.run(q.text, q.kind, a.text, a.choice, current[q.id].id);
      else ins.run(newId(), c.id, q.id, q.text, q.kind, a.text, a.choice);
    }
    const editedAt = toIso(now);
    db.prepare("UPDATE check_in SET edited_at = ? WHERE id = ? AND status IN ('on_time','late')").run(editedAt, c.id);
    return { check_in_id: c.id, status: c.status, edited_at: editedAt, report_date: c.report_date, standup_id: standup.id };
  });
}

// ---------- Nudge (R14) ----------
// target: { checkInId } or { standup, person, date? } (standup id/slug,
// person id/email, optional report date). Managers of the standup and admins.
function nudge(db, clock, user, target) {
  let standup; let person; let checkInId = null; let date = null;
  if (target.checkInId) {
    const found = requireVisibleCheckIn(db, user, { id: target.checkInId });
    ({ standup, person } = found);
    checkInId = found.checkIn.id;
  } else {
    standup = findStandup(db, target.standup);
    if (!standup || !canSee(db, user, standup)) throw new AppError(404, 'Not found');
    person = findPerson(db, String(target.person || '').trim());
    if (!person) throw new AppError(404, 'Not found');
    if (target.date) date = String(target.date);
  }
  if (!canManage(db, user, standup)) throw new AppError(403, MSG.nudgeRefusal(standup.name));
  return tx(db, () => {
    const now = clock.now();
    const nowIso = toIso(now);
    // The check-in to nudge: open and still inside its window.
    let c;
    if (checkInId) c = getCheckIn(db, checkInId);
    else {
      c = db.prepare(`SELECT * FROM check_in WHERE standup_id = ? AND person_id = ? AND status = 'open' AND closes_at > ?
        ${date ? 'AND report_date = ?' : ''} ORDER BY report_date DESC LIMIT 1`).get(standup.id, person.id, nowIso, ...(date ? [date] : []));
    }
    if (!c || c.status !== 'open' || fromIso(c.closes_at) <= now) throw new AppError(409, MSG.noOpenToNudge(person.name));
    if (c.nudged_at) throw new AppError(409, MSG.alreadyNudged(person.name, timeInZone(fromIso(c.nudged_at), user.time_zone)));
    const upd = db.prepare("UPDATE check_in SET nudged_at = ?, nudged_by = ? WHERE id = ? AND status = 'open' AND nudged_at IS NULL")
      .run(nowIso, user.id, c.id);
    if (upd.changes !== 1) throw new AppError(409, MSG.noOpenToNudge(person.name));
    const id = notify.queueNudge(db, { standup, person, checkIn: c, actor: user, now });
    return { check_in_id: c.id, standup_id: standup.id, report_date: c.report_date, nudged_at: nowIso, notifications: [id] };
  });
}

// ---------- Today (screen 1) ----------
// SELECTs only.
function todayData(db, user, now) {
  const year = yearOf(now, user.time_zone);
  const todayLocal = dateInZone(now, user.time_zone);
  const oooRows = db.prepare('SELECT * FROM out_of_office WHERE person_id = ? ORDER BY start_date').all(user.id);
  const covering = oooRows.find((p) => p.start_date <= todayLocal && todayLocal <= p.end_date);
  const memberships = db.prepare(`SELECT m.*, s.name AS standup_name FROM member m JOIN standup s ON s.id = m.standup_id
    WHERE m.person_id = ? AND m.removed_at IS NULL AND m.reports = 1 ORDER BY s.name COLLATE NOCASE`).all(user.id);
  const cards = [];
  for (const m of memberships) {
    const standup = getStandup(db, m.standup_id);
    if (!canSee(db, user, standup)) continue;
    const checkIns = db.prepare('SELECT * FROM check_in WHERE standup_id = ? AND person_id = ? ORDER BY report_date DESC').all(standup.id, user.id);
    const live = checkIns.filter((c) => fromIso(c.closes_at) > now && fromIso(c.prompt_at) <= now);
    const open = live.find((c) => c.status === 'open');
    const card = { standup_id: standup.id, standup_name: standup.name };
    if (open) {
      const zone = open.schedule_zone;
      Object.assign(card, {
        kind: 'open', check_in_id: open.id, report_date: open.report_date,
        heading: `${standup.name} · ${fmtDate(open.report_date, year)} · due ${timeInZone(fromIso(open.due_at), zone)} (${zone})`,
        past_due: now > fromIso(open.due_at),
      });
      cards.push(card);
      continue;
    }
    const posted = live.find((c) => SUBMITTED.has(c.status));
    if (posted) {
      Object.assign(card, {
        kind: 'posted', check_in_id: posted.id, report_date: posted.report_date,
        heading: `${standup.name} · ${fmtDate(posted.report_date, year)}`,
        posted_time: timeInZone(fromIso(posted.submitted_at), user.time_zone),
        status_label: posted.status === 'late' ? 'Late' : 'On time',
        edited: !!posted.edited_at,
      });
      cards.push(card);
      continue;
    }
    if (standup.status === 'paused') {
      Object.assign(card, { kind: 'paused', line: `${standup.name} is paused.` });
      cards.push(card);
      continue;
    }
    const zone = scheduleZoneFor(standup, user);
    const next = nextCheckIn({
      standup, scheduleZone: zone, joinedAt: m.joined_at,
      existingDates: new Set(checkIns.map((c) => c.report_date)), outOfOffice: oooRows, now,
    });
    if (next.kind === 'next') {
      const ms = fromIso(next.prompt_at);
      Object.assign(card, {
        kind: 'next', report_date: next.report_date,
        line: `Your next ${standup.name} check-in opens ${fmtDate(dateInZone(ms, zone), year)} at ${timeInZone(ms, zone)} (${zone}).`,
        away_until: next.away_until || null,
      });
    } else {
      Object.assign(card, { kind: 'none', line: `Your next ${standup.name} check-in: none in the next 60 days.`, away_until: next.away_until || null });
    }
    cards.push(card);
  }
  return {
    out_of_office_until: covering ? covering.end_date : null,
    out_of_office_line: covering ? `You're out of office until ${fmtDate(covering.end_date, year)}.` : null,
    cards,
    empty: memberships.length === 0,
  };
}

module.exports = {
  MSG, ACTION_LABELS, getCheckIn, findCheckIn, requireVisibleCheckIn, formData, submitCheckIn, editCheckIn, nudge,
  todayData, answerDisplay, answersOf, openBlockerFor, windowState, closedMessage,
};
