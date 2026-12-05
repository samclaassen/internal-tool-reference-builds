'use strict';
// Phase 3: asset checks (R10, section 9 screen 6). Start a check, answer it from My equipment, close it.
// Every action runs in one transaction; its emails are written to the outbox in the same transaction and
// delivered after it commits (section 10).
const crypto = require('node:crypto');
const { transaction } = require('./db');
const repo = require('./repo');
const { itemLabel } = require('./names');
const { queueEmail } = require('./outbox');
const { charLength } = require('./validate');
const { addDays, dateInTimeZone, formatDate } = require('./dates');

const { UserError } = repo;
const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

// R10: "Seven days after the check starts, pending people get one reminder." The due date shown to people
// is the same day.
const REMINDER_AFTER_DAYS = 7;
const NOTE_MIN = 5;
const NOTE_MAX = 300;

const ANSWER_TEXT = { pending: 'Not answered', have_it: 'Has it', dont_have_it: "Doesn't have it" };

function writeEvent(db, { itemId = null, actorId = null, type, data = null, at }) {
  db.prepare('INSERT INTO event (id, item_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId('evt'), itemId, actorId, type, data == null ? null : JSON.stringify(data), at);
}

const activeAdmins = (db) => repo.listPeople(db).filter((p) => p.is_it_admin && p.active);
const startDateOf = (check, tz) => dateInTimeZone(new Date(check.started_at).getTime(), tz);
const reminderDateOf = (check, tz) => addDays(startDateOf(check, tz), REMINDER_AFTER_DAYS);

// ---------- reads ----------

const plain = (r) => (r ? { ...r } : r);

function getCheck(db, id) {
  return plain(db.prepare(`SELECT c.*, p.name AS started_by_name FROM asset_check c LEFT JOIN person p ON p.id = c.started_by
    WHERE c.id = ?`).get(id));
}

function getOpenCheck(db) {
  return plain(db.prepare(`SELECT c.*, p.name AS started_by_name FROM asset_check c LEFT JOIN person p ON p.id = c.started_by
    WHERE c.closed_at IS NULL`).get());
}

/** Responses of a check with item and person names, ordered by person then tag. */
function listResponses(db, checkId) {
  return db.prepare(`SELECT r.*, i.tag, i.make, i.model, i.serial_number, i.status AS item_status, i.holder_id AS item_holder_id,
      p.name AS person_name, p.email AS person_email
    FROM check_response r JOIN item i ON i.id = r.item_id JOIN person p ON p.id = r.person_id
    WHERE r.check_id = ? ORDER BY lower(p.name), i.tag`).all(checkId).map(plain);
}

function countAnswers(responses) {
  const c = { total: responses.length, confirmed: 0, disputed: 0, pending: 0 };
  for (const r of responses) {
    if (r.answer === 'have_it') c.confirmed += 1;
    else if (r.answer === 'dont_have_it') c.disputed += 1;
    else c.pending += 1;
  }
  return c;
}

/** Progress of a check by person: [{ person_id, person_name, total, confirmed, disputed, pending, reminded_at }]. */
function progressByPerson(responses) {
  const map = new Map();
  for (const r of responses) {
    if (!map.has(r.person_id)) {
      map.set(r.person_id, { person_id: r.person_id, person_name: r.person_name, total: 0, confirmed: 0, disputed: 0, pending: 0, reminded_at: null });
    }
    const p = map.get(r.person_id);
    p.total += 1;
    if (r.answer === 'have_it') p.confirmed += 1;
    else if (r.answer === 'dont_have_it') p.disputed += 1;
    else p.pending += 1;
    if (r.reminded_at && (!p.reminded_at || r.reminded_at > p.reminded_at)) p.reminded_at = r.reminded_at;
  }
  return [...map.values()];
}

/** Every check, newest first, with its answer counts. */
function listChecks(db) {
  return db.prepare(`SELECT c.*, p.name AS started_by_name,
      (SELECT count(*) FROM check_response r WHERE r.check_id = c.id) AS total,
      (SELECT count(*) FROM check_response r WHERE r.check_id = c.id AND r.answer = 'have_it') AS confirmed,
      (SELECT count(*) FROM check_response r WHERE r.check_id = c.id AND r.answer = 'dont_have_it') AS disputed,
      (SELECT count(*) FROM check_response r WHERE r.check_id = c.id AND r.answer = 'pending') AS pending,
      (SELECT count(DISTINCT r.person_id) FROM check_response r WHERE r.check_id = c.id) AS people
    FROM asset_check c LEFT JOIN person p ON p.id = c.started_by
    ORDER BY c.started_at DESC, c.rowid DESC`).all().map(plain);
}

/** The open check and this person's questions in it (null when no check is open or they have none). */
function myOpenCheck(db, personId) {
  const check = getOpenCheck(db);
  if (!check) return null;
  const responses = listResponses(db, check.id).filter((r) => r.person_id === personId);
  if (!responses.length) return null;
  return { check, responses };
}

/** What starting a check now would include: assigned items grouped by holder. */
function previewStart(db) {
  const rows = db.prepare(`SELECT i.id, i.tag, i.make, i.model, i.serial_number, i.holder_id, p.name AS holder_name, p.email AS holder_email
    FROM item i JOIN person p ON p.id = i.holder_id WHERE i.status = 'assigned' ORDER BY lower(p.name), i.tag`).all().map(plain);
  const people = new Map();
  for (const r of rows) {
    if (!people.has(r.holder_id)) people.set(r.holder_id, { id: r.holder_id, name: r.holder_name, email: r.holder_email, items: [] });
    people.get(r.holder_id).items.push(r);
  }
  return { items: rows, people: [...people.values()] };
}

// ---------- emails (section 10) ----------

function itemLine(r) {
  return `- ${r.tag} ${r.make} ${r.model}${r.serial_number ? ` (serial ${r.serial_number})` : ''}`;
}

function startEmail(db, { person, items, check, at, settings, origin }) {
  const body = [
    `Hello ${person.name},`,
    '',
    `${settings.company_name} IT is checking who has which equipment. Our records show you have ${items.length === 1 ? 'this item' : `these ${items.length} items`}:`,
    ...items.map(itemLine),
    '',
    `Please confirm each one by ${formatDate(check.due_date)}: choose "I have it" or "I don't have it" (with a note) here:`,
    `${origin}/my`,
    '',
    `Questions? Contact ${settings.it_email}.`,
    '',
    `${settings.company_name} IT`,
  ].join('\n');
  return queueEmail(db, { kind: 'check_started', to: person.email, personId: person.id, subject: 'Please confirm the equipment you have', body, at });
}

function reminderEmail(db, { person, pending, check, at, settings, origin }) {
  const body = [
    `Hello ${person.name},`,
    '',
    `The equipment check started on ${formatDate(startDateOf(check, settings.time_zone))} is still waiting for your answer on ${pending.length === 1 ? 'this item' : `these ${pending.length} items`}:`,
    ...pending.map(itemLine),
    '',
    `Please choose "I have it" or "I don't have it" (with a note) for each one here:`,
    `${origin}/my`,
    '',
    `Questions? Contact ${settings.it_email}.`,
    '',
    `${settings.company_name} IT`,
  ].join('\n');
  return queueEmail(db, { kind: 'check_reminder', to: person.email, personId: person.id, subject: 'Reminder: please confirm your equipment', body, at });
}

function disputedEmails(db, { response, item, person, note, at, settings, origin }) {
  const subject = `Disputed: ${itemLabel(item)} (${person.name})`;
  const body = [
    `${person.name} (${person.email}) answered "I don't have it" for ${item.tag} ${item.make} ${item.model} in the asset check, on ${formatDate(dateInTimeZone(new Date(at).getTime(), settings.time_zone))}:`,
    '',
    note,
    '',
    `Item: ${item.tag} ${item.make} ${item.model}${item.serial_number ? `, serial ${item.serial_number}` : ''}`,
    `Open the item: ${origin}/items/${encodeURIComponent(item.tag)}`,
    `Asset check: ${origin}/checks/${encodeURIComponent(response.check_id)}`,
  ].join('\n');
  return activeAdmins(db).map((a) => queueEmail(db, { kind: 'check_disputed', to: a.email, personId: a.id, itemId: item.id, subject, body, at }));
}

// ---------- actions ----------

/** R10: start a check. One pending response per assigned item, addressed to its holder; one email per holder. */
function startCheck(db, { actor, at, settings, origin }) {
  if (!actor || !actor.is_it_admin) throw new UserError('Only IT can open this page.', { status: 403 });
  return transaction(db, () => {
    const tz = settings.time_zone;
    const open = getOpenCheck(db);
    if (open) {
      throw new UserError(`An asset check is already open (started ${formatDate(startDateOf(open, tz))}). Close it before starting another one.`, { status: 409 });
    }
    const { items, people } = previewStart(db);
    if (!items.length) throw new UserError('No items are checked out to anyone, so there is nothing to check.', { status: 409 });
    const startDate = dateInTimeZone(new Date(at).getTime(), tz);
    const check = { id: newId('chk'), started_at: at, started_by: actor.id, due_date: addDays(startDate, REMINDER_AFTER_DAYS), closed_at: null };
    db.prepare('INSERT INTO asset_check (id, started_at, started_by, due_date, closed_at) VALUES (?, ?, ?, ?, NULL)')
      .run(check.id, check.started_at, check.started_by, check.due_date);
    const ins = db.prepare(`INSERT INTO check_response (id, check_id, person_id, item_id, answer, note, answered_at, reminded_at)
      VALUES (?, ?, ?, ?, 'pending', NULL, NULL, NULL)`);
    for (const it of items) ins.run(newId('rsp'), check.id, it.holder_id, it.id);
    const notificationIds = people.map((p) => startEmail(db, { person: p, items: p.items, check, at, settings, origin }));
    writeEvent(db, {
      actorId: actor.id, type: 'check_started', at,
      data: { check_id: check.id, due_date: check.due_date, items: items.length, people: people.length, tags: items.map((i) => i.tag) },
    });
    const message = `Started an asset check: ${items.length} item${items.length === 1 ? '' : 's'} with ${people.length} ${people.length === 1 ? 'person' : 'people'}. Each of them has been emailed.`;
    return { check: getCheck(db, check.id), notificationIds, message };
  });
}

/** Validates an answer. Returns { values: { answer, note }, errors }. */
function validateAnswer(raw, tag) {
  const errors = [];
  const answer = String(raw.answer || '');
  const note = String(raw.note == null ? '' : raw.note).trim();
  if (answer !== 'have_it' && answer !== 'dont_have_it') errors.push('Choose "I have it" or "I don\'t have it".');
  if (answer === 'dont_have_it') {
    const n = charLength(note);
    if (n < NOTE_MIN || n > NOTE_MAX) {
      errors.push(n === 0
        ? `Add a note (${NOTE_MIN} to ${NOTE_MAX} characters) saying what happened to ${tag}.`
        : `The note for ${tag} must be ${NOTE_MIN} to ${NOTE_MAX} characters.`);
    }
  } else if (charLength(note) > NOTE_MAX) errors.push(`The note for ${tag} can be at most ${NOTE_MAX} characters.`);
  return { values: { answer, note: note || null }, errors };
}

/** R10: a person answers one item of the open check. "I don't have it" emails the IT admins. Answers are final. */
function answerCheck(db, responseId, raw, { actor, at, settings, origin }) {
  return transaction(db, () => {
    const r = db.prepare('SELECT * FROM check_response WHERE id = ?').get(responseId);
    if (!r || r.person_id !== actor.id) throw new UserError('You can only answer for equipment the check asked you about.', { status: 403 });
    const item = repo.getItemByTag(db, db.prepare('SELECT tag FROM item WHERE id = ?').get(r.item_id).tag);
    const check = getCheck(db, r.check_id);
    if (check.closed_at) throw new UserError(`This asset check is closed. Contact ${settings.it_email} if something is wrong with ${item.tag}.`, { status: 409 });
    if (r.answer !== 'pending') {
      throw new UserError(`You already answered for ${item.tag} in this check. Contact ${settings.it_email} to change it.`, { status: 409 });
    }
    const { values, errors } = validateAnswer(raw, item.tag);
    if (errors.length) throw new UserError(errors);
    const res = db.prepare(`UPDATE check_response SET answer = ?, note = ?, answered_at = ? WHERE id = ? AND answer = 'pending'`)
      .run(values.answer, values.note, at, r.id);
    if (res.changes !== 1) throw new UserError(`You already answered for ${item.tag} in this check.`, { status: 409 });
    writeEvent(db, {
      itemId: item.id, actorId: actor.id, type: 'check_answered', at,
      data: { check_id: check.id, response_id: r.id, answer: values.answer, note: values.note, person_id: actor.id, person_name: actor.name },
    });
    const notificationIds = values.answer === 'dont_have_it'
      ? disputedEmails(db, { response: r, item, person: actor, note: values.note, at, settings, origin }) : [];
    const message = values.answer === 'have_it'
      ? `Thanks. You confirmed you have ${item.tag}.`
      : `Thanks. IT has been told you don't have ${item.tag}.`;
    return { notificationIds, message, answer: values.answer, tag: item.tag };
  });
}

/** R10: an IT admin closes the open check. Pending answers stay pending and count as unanswered. */
function closeCheck(db, checkId, { actor, at }) {
  if (!actor || !actor.is_it_admin) throw new UserError('Only IT can open this page.', { status: 403 });
  return transaction(db, () => {
    const check = getCheck(db, checkId);
    if (!check) throw new UserError('No such asset check.', { status: 404 });
    if (check.closed_at) throw new UserError('This asset check is already closed.', { status: 409 });
    db.prepare('UPDATE asset_check SET closed_at = ? WHERE id = ? AND closed_at IS NULL').run(at, check.id);
    const c = countAnswers(listResponses(db, check.id));
    writeEvent(db, {
      actorId: actor.id, type: 'check_closed', at,
      data: { check_id: check.id, confirmed: c.confirmed, disputed: c.disputed, unanswered: c.pending },
    });
    return {
      check: getCheck(db, check.id), counts: c,
      message: `Closed the asset check: ${c.confirmed} confirmed, ${c.disputed} disputed, ${c.pending} unanswered.`,
    };
  });
}

/**
 * Scheduled job part (R10): seven days after the open check started, each person with pending answers gets one
 * reminder listing them. reminded_at is set on their pending answers, so they are never reminded twice.
 * Call inside the job's transaction. Returns [{ person_id, person_name, tags, notificationId }].
 */
function sendCheckReminders(db, { at, today, settings, origin }) {
  const check = getOpenCheck(db);
  if (!check) return [];
  if (today < reminderDateOf(check, settings.time_zone)) return [];
  const responses = listResponses(db, check.id);
  const out = [];
  for (const p of progressByPerson(responses)) {
    if (p.pending === 0) continue;
    const mine = responses.filter((r) => r.person_id === p.person_id);
    if (mine.some((r) => r.reminded_at)) continue; // one reminder per person per check
    const pending = mine.filter((r) => r.answer === 'pending');
    const person = repo.getPerson(db, p.person_id);
    const notificationId = reminderEmail(db, { person, pending, check, at, settings, origin });
    const upd = db.prepare("UPDATE check_response SET reminded_at = ? WHERE id = ? AND answer = 'pending'");
    for (const r of pending) upd.run(at, r.id);
    out.push({ person_id: person.id, person_name: person.name, tags: pending.map((r) => r.tag), notificationId });
  }
  return out;
}

module.exports = {
  REMINDER_AFTER_DAYS, ANSWER_TEXT, getCheck, getOpenCheck, listChecks, listResponses, countAnswers, progressByPerson,
  myOpenCheck, previewStart, startCheck, answerCheck, closeCheck, validateAnswer, sendCheckReminders, reminderDateOf, startDateOf,
};
