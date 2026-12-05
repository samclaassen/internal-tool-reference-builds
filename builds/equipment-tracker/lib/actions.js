'use strict';
// Phase 2 write actions: the section 6 lifecycle (R2, R3, R11, R13), people, and the check-out and
// problem-report emails (section 10). Every action runs in one transaction; its emails are written to the
// outbox in the same transaction and delivered after it commits.
const crypto = require('node:crypto');
const { transaction } = require('./db');
const repo = require('./repo');
const { ACTIONS, statusRefusal, validateActionInput } = require('./lifecycle');
const { itemLabel, collectFirstMessage } = require('./names');
const { queueEmail } = require('./outbox');
const { normalizeEmail, isValidEmail, charLength } = require('./validate');
const { dateInTimeZone, formatDate } = require('./dates');

const { UserError } = repo;
const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

function writeEvent(db, { itemId = null, actorId = null, type, data = null, at }) {
  db.prepare('INSERT INTO event (id, item_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId('evt'), itemId, actorId, type, data == null ? null : JSON.stringify(data), at);
}

function openAssignment(db, itemId) {
  return db.prepare('SELECT * FROM assignment WHERE item_id = ? AND checked_in_at IS NULL').get(itemId);
}

function closeAssignment(db, itemId, { at, actorId, conditionIn }) {
  const a = openAssignment(db, itemId);
  if (!a) return null;
  db.prepare('UPDATE assignment SET checked_in_at = ?, checked_in_by = ?, condition_in = ? WHERE id = ?')
    .run(at, actorId, conditionIn, a.id);
  return { ...a, checked_in_at: at, checked_in_by: actorId, condition_in: conditionIn };
}

// Status change with the R11 version guard in the WHERE clause.
function setStatus(db, item, { status, holderId = null, retireReason, expectedVersion }) {
  const res = retireReason === undefined
    ? db.prepare('UPDATE item SET status = ?, holder_id = ?, version = version + 1 WHERE id = ? AND version = ?')
      .run(status, holderId, item.id, expectedVersion)
    : db.prepare('UPDATE item SET status = ?, holder_id = ?, retire_reason = ?, version = version + 1 WHERE id = ? AND version = ?')
      .run(status, holderId, retireReason, item.id, expectedVersion);
  if (res.changes !== 1) throw new UserError(`${item.tag} changed. Reload to see the latest version.`, { status: 409, stale: true });
}

// ---------- emails (section 10) ----------

const dateOf = (iso, tz) => formatDate(dateInTimeZone(new Date(iso).getTime(), tz));

function checkOutEmail(db, { item, person, actor, conditionOut, at, settings, origin }) {
  const tz = settings.time_zone;
  const held = repo.listHeldItems(db, person.id);
  const lines = held.map((h) => `- ${h.tag} ${h.make} ${h.model}${h.serial_number ? ` (serial ${h.serial_number})` : ''}, since ${dateOf(h.since, tz)}`);
  const body = [
    `Hello ${person.name},`,
    '',
    `${itemLabel(item)} has been checked out to you by ${actor.name} on ${dateOf(at, tz)}${conditionOut ? ` (condition: ${conditionOut})` : ''}.`,
    '',
    `Everything you now hold (${held.length} item${held.length === 1 ? '' : 's'}):`,
    ...lines,
    '',
    `See your equipment and report a problem: ${origin}/my`,
    `Questions? Contact ${settings.it_email}.`,
    '',
    `${settings.company_name} IT`,
  ].join('\n');
  return queueEmail(db, {
    kind: 'check_out', to: person.email, personId: person.id, itemId: item.id,
    subject: `You now have ${itemLabel(item)}`, body, at,
  });
}

function problemEmails(db, { item, reporter, note, at, settings, origin }) {
  const admins = repo.listPeople(db).filter((p) => p.is_it_admin && p.active);
  const subject = `Problem reported with ${item.tag} by ${reporter.name}`;
  const body = [
    `${reporter.name} (${reporter.email}) reported a problem with ${itemLabel(item)} on ${dateOf(at, settings.time_zone)}:`,
    '',
    note,
    '',
    `Item: ${item.tag} ${item.make} ${item.model}${item.serial_number ? `, serial ${item.serial_number}` : ''}`,
    `Warranty end: ${item.warranty_end ? formatDate(item.warranty_end) : 'No warranty date'}`,
    `Open the item: ${origin}/items/${encodeURIComponent(item.tag)}`,
  ].join('\n');
  return admins.map((a) => queueEmail(db, { kind: 'problem_reported', to: a.email, personId: a.id, itemId: item.id, subject, body, at }));
}

// ---------- section 6 ----------

/**
 * Runs one section 6 action on an item.
 * actor: the signed-in Person. raw: form fields. expectedVersion: the version on the page (R11; not used by
 * report_problem, which changes nothing on the item). Returns { item, notificationIds, message }.
 */
function performAction(db, action, tag, raw, { actor, at, settings, origin, expectedVersion }) {
  const def = ACTIONS[action];
  if (!def) throw new UserError('Unknown action.', { status: 404 });
  return transaction(db, () => {
    const item = repo.getItemByTag(db, tag);
    if (!item) throw new UserError(`No item with the tag ${tag}.`, { status: 404 });

    if (def.holderOnly) {
      if (item.status !== 'assigned' || item.holder_id !== actor.id) {
        if (item.status === 'assigned' || !actor.is_it_admin) {
          throw new UserError(`Only the person who holds ${item.tag} can report a problem with it.`, { status: 403 });
        }
      }
    } else {
      if (!actor.is_it_admin) throw new UserError('Only IT can open this page.', { status: 403 });
      // R11 first: a stale page is refused whatever else is wrong with it.
      if (!Number.isInteger(expectedVersion) || expectedVersion !== item.version) {
        throw new UserError(`${item.tag} changed. Reload to see the latest version.`, { status: 409, stale: true });
      }
    }
    const refusal = statusRefusal(action, item);
    if (refusal) throw new UserError(refusal, { status: 409 });

    const { values, errors } = validateActionInput(action, raw);
    if (errors.length) throw new UserError(errors);

    const notificationIds = [];
    const ev = (type, data) => writeEvent(db, { itemId: item.id, actorId: actor.id, type, data, at });
    let message;

    switch (action) {
      case 'check_out': {
        const person = repo.getPerson(db, values.person_id);
        if (!person) throw new UserError('Choose who gets the item.');
        if (!person.active) throw new UserError(`${person.name} is inactive. Only active people can receive items.`); // R3
        setStatus(db, item, { status: 'assigned', holderId: person.id, expectedVersion });
        const asgId = newId('asg');
        db.prepare(`INSERT INTO assignment (id, item_id, person_id, checked_out_at, checked_out_by, condition_out)
          VALUES (?, ?, ?, ?, ?, ?)`).run(asgId, item.id, person.id, at, actor.id, values.condition_out);
        ev('checked_out', { assignment_id: asgId, person_id: person.id, person_name: person.name, condition_out: values.condition_out });
        notificationIds.push(checkOutEmail(db, { item, person, actor, conditionOut: values.condition_out, at, settings, origin }));
        message = `Checked out ${item.tag} to ${person.name}.`;
        break;
      }
      case 'check_in': {
        const a = closeAssignment(db, item.id, { at, actorId: actor.id, conditionIn: values.condition_in });
        setStatus(db, item, { status: 'in_stock', expectedVersion });
        ev('checked_in', { assignment_id: a && a.id, person_id: item.holder_id, person_name: item.holder_name, condition_in: values.condition_in });
        message = `Checked in ${item.tag} from ${item.holder_name}.`;
        break;
      }
      case 'send_to_repair': {
        if (item.status === 'assigned') {
          // "From assigned, checks the item in first (one Assignment closed)"
          const a = closeAssignment(db, item.id, { at, actorId: actor.id, conditionIn: values.note });
          ev('checked_in', { assignment_id: a && a.id, person_id: item.holder_id, person_name: item.holder_name, condition_in: values.note });
        }
        setStatus(db, item, { status: 'in_repair', expectedVersion });
        ev('sent_to_repair', { note: values.note, from_status: item.status });
        message = item.status === 'assigned'
          ? `Checked in ${item.tag} from ${item.holder_name} and sent it to repair.` : `Sent ${item.tag} to repair.`;
        break;
      }
      case 'back_from_repair':
        setStatus(db, item, { status: 'in_stock', expectedVersion });
        ev('back_from_repair', { note: values.note });
        message = `${item.tag} is back from repair and in stock.`;
        break;
      case 'retire':
        setStatus(db, item, { status: 'retired', retireReason: values.reason, expectedVersion });
        ev('retired', { reason: values.reason, from_status: item.status });
        message = `Retired ${item.tag}.`;
        break;
      case 'mark_lost': {
        let a = null;
        if (item.status === 'assigned') a = closeAssignment(db, item.id, { at, actorId: actor.id, conditionIn: 'Lost' });
        setStatus(db, item, { status: 'lost', expectedVersion });
        ev('marked_lost', {
          note: values.note, from_status: item.status,
          ...(a ? { assignment_id: a.id, person_id: item.holder_id, person_name: item.holder_name } : {}),
        });
        message = a ? `Marked ${item.tag} lost and closed ${item.holder_name}'s assignment.` : `Marked ${item.tag} lost.`;
        break;
      }
      case 'found':
        setStatus(db, item, { status: 'in_stock', expectedVersion });
        ev('found', { note: values.note });
        message = `${item.tag} was found and is back in stock.`;
        break;
      case 'report_problem':
        ev('problem_reported', { note: values.note, person_id: actor.id, person_name: actor.name });
        notificationIds.push(...problemEmails(db, { item, reporter: actor, note: values.note, at, settings, origin }));
        message = `Thanks. IT has been told about the problem with ${item.tag}.`;
        break;
      default:
        throw new UserError('Unknown action.', { status: 404 });
    }
    return { item: repo.getItemByTag(db, tag), notificationIds, message };
  });
}

// ---------- people ----------

function validatePersonInput(raw, { allowedDomain }) {
  const errors = [];
  const name = String(raw.name == null ? '' : raw.name).trim();
  if (!name) errors.push('Name is required.');
  else if (charLength(name) > 80) errors.push('Name can be at most 80 characters.');
  const email = normalizeEmail(raw.email);
  if (!email) errors.push('Email is required.');
  else if (!isValidEmail(email)) errors.push('Email must be a valid email address.');
  else if (allowedDomain && !email.endsWith('@' + String(allowedDomain).toLowerCase())) {
    errors.push(`Email must be a ${allowedDomain} address (only company accounts can sign in).`);
  }
  const isItAdmin = raw.is_it_admin === '1' || raw.is_it_admin === 'on' || raw.is_it_admin === 'true';
  return { values: { name, email, is_it_admin: isItAdmin ? 1 : 0 }, errors };
}

function addPerson(db, values) {
  return transaction(db, () => {
    const clash = repo.findPersonByEmail(db, values.email);
    if (clash) throw new UserError(`${values.email} already belongs to ${clash.name}.`);
    const id = newId('person');
    db.prepare('INSERT INTO person (id, name, email, is_it_admin, active) VALUES (?, ?, ?, ?, 1)')
      .run(id, values.name, values.email, values.is_it_admin);
    return repo.getPerson(db, id);
  });
}

/** Deactivate (R3: refused while the person holds items) or reactivate a person. */
function setPersonActive(db, personId, active, { actor }) {
  return transaction(db, () => {
    const person = repo.getPerson(db, personId);
    if (!person) throw new UserError('No such person.', { status: 404 });
    if (active) {
      db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(person.id);
      return { person: repo.getPerson(db, person.id), message: `${person.name} is active again.` };
    }
    if (!person.active) return { person, message: `${person.name} is already inactive.` };
    const held = repo.listHeldItems(db, person.id);
    if (held.length) throw new UserError(collectFirstMessage(person, held), { status: 409 });
    if (actor && actor.id === person.id) throw new UserError("You can't deactivate yourself.", { status: 409 });
    if (person.is_it_admin) {
      const admins = db.prepare('SELECT count(*) AS n FROM person WHERE is_it_admin = 1 AND active = 1').get().n;
      if (admins <= 1) throw new UserError(`${person.name} is the last active IT admin and can't be deactivated.`, { status: 409 });
    }
    db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(person.id);
    return { person: repo.getPerson(db, person.id), message: `${person.name} is deactivated and can no longer sign in.` };
  });
}

module.exports = { performAction, validatePersonInput, addPerson, setPersonActive };
