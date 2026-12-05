'use strict';
// Notifications (section 11) and the outbox (screen 12).
//
// Every change that notifies runs through `change()`: the change and its
// notifications (status "queued") are written in ONE transaction; after the
// commit each one is sent through the pluggable email provider
// (ctx.emailProvider). With no provider configured it is marked "logged". A
// failed send is marked "failed" (error kept, attempts + 1) and never throws
// back into the change.
//
// The "becomes Over" comparison is a pure function (newlyOver) so it can be
// unit tested without a database; the snapshots it compares come from the same
// section 6 functions as the Schedule (R11).

const { randomUUID } = require('node:crypto');
const { transaction } = require('./db');
const dates = require('./dates');
const calc = require('./calc');
const planner = require('./planner');

const KINDS = ['over_capacity', 'booking_added', 'booking_changed', 'booking_removed', 'project_confirmed', 'time_off_added', 'time_off_removed'];
const MAX_ATTEMPTS = 5;

// ------------------------------------------------------------ Pure helpers

const h = (minutes) => `${dates.formatHours(minutes)} h`;

/** "week of 7 Dec" / "weeks of 16 Nov to 14 Dec" (R13). */
function weeksText(first, last, today) {
  if (first === last) return `week of ${dates.formatWeek(first, today)}`;
  return `weeks of ${dates.formatWeek(first, today)} to ${dates.formatWeek(last, today)}`;
}

/** "20 h a week" with " (tentative)" after the amount for a tentative booking. */
function amountText(b) {
  return `${calc.amountLabel(b.unit, b.minutes)}${b.tentative ? ' (tentative)' : ''}`;
}

/** A booking side counts for notifications when it is confirmed and runs this week or later. */
function confirmedAndCurrent(b, currentWeek) {
  return !!b && !b.tentative && b.last_week >= currentWeek;
}

/**
 * The "becomes Over" comparison (section 11). before/after: a person's weeks
 * ([{week, capacity, confirmed, tentative, booked, status}]) before and after a
 * change. Returns the after-weeks, from the current week on, that are Over now
 * and were not Over before. A week that was already Over, or is only Tentative
 * over, is never returned; weeks before the current week are never returned.
 */
function newlyOver(before, after, currentWeek) {
  const wasOver = new Set((before || []).filter((w) => w.status === 'over').map((w) => w.week));
  return (after || [])
    .filter((w) => w.week >= currentWeek && w.status === 'over' && !wasOver.has(w.week))
    .sort((a, b) => a.week.localeCompare(b.week));
}

/**
 * Who hears that a person's week became Over: every active admin and planner,
 * and the person, except whoever made the change. Inactive people never do.
 * people: Person rows; subjectId: the person whose weeks went Over.
 */
function overRecipients(people, subjectId, actorId) {
  const out = people.filter(
    (p) => p.active && p.id !== actorId && (p.role === 'admin' || p.role === 'planner' || p.id === subjectId)
  );
  return out.sort(planner.byName);
}

/** Subject and body of an over_capacity notification for one person's newly Over weeks. */
function overCapacityMessage(name, weeks, today) {
  const first = weeks[0];
  const subject =
    weeks.length === 1
      ? `Over capacity: ${name}, week of ${dates.formatWeek(first.week, today)} (${h(first.booked)} of ${h(first.capacity)})`
      : `Over capacity: ${name}, ${weeks.length} weeks from ${dates.formatWeek(first.week, today)}`;
  const body = weeks
    .map(
      (w) =>
        `Week of ${dates.formatWeek(w.week, today)}: ${h(w.booked)} booked, ${h(w.capacity)} capacity, ${h(w.booked - w.capacity)} over.`
    )
    .join('\n');
  return { subject, body };
}

/**
 * The over_capacity notices for one change. before/after: Map personId -> weeks
 * (from snapshot()). people: every Person row (after the change).
 */
function overCapacityNotices({ before, after, people, actorId, currentWeek, today }) {
  const notices = [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const subjects = [...after.keys()]
    .map((id) => byId.get(id))
    .filter((p) => p && p.active && p.on_schedule)
    .sort(planner.byName);
  for (const person of subjects) {
    const weeks = newlyOver(before.get(person.id) || [], after.get(person.id) || [], currentWeek);
    if (weeks.length === 0) continue;
    const { subject, body } = overCapacityMessage(person.name, weeks, today);
    for (const r of overRecipients(people, person.id, actorId)) {
      notices.push({ recipient_id: r.id, kind: 'over_capacity', subject, body });
    }
  }
  return notices;
}

// ------------------------------------------------------- Database snapshots

/**
 * Each listed person's weeks from the current week on, with the section 6
 * totals and status. Weeks after the person's last booking that counts on the
 * schedule can't be Over (nothing is booked), so they are left out.
 */
function snapshot(ctx, personIds) {
  const world = planner.loadWorld(ctx);
  const out = new Map();
  for (const id of new Set(personIds)) {
    if (!id || !world.peopleById.has(id)) continue;
    let last = null;
    for (const b of world.bookings) {
      if (b.person_id === id && calc.countsOnSchedule(b.project_status) && (!last || b.last_week > last)) last = b.last_week;
    }
    const weeks = [];
    if (last && last >= world.currentWeek) {
      for (const w of planner.mondaysBetween(world.currentWeek, last)) {
        const t = planner.personWeek(world, id, w);
        weeks.push({ week: w, capacity: t.capacity, confirmed: t.confirmed, tentative: t.tentative, booked: t.booked, status: t.status });
      }
    }
    out.set(id, weeks);
  }
  return out;
}

/** Everyone the "becomes Over" check covers for a holiday: active people on the schedule. */
function scheduledIds(ctx) {
  return ctx.db.prepare('SELECT id FROM person WHERE active = 1 AND on_schedule = 1').all().map((r) => r.id);
}

/**
 * Run fn inside a capacity comparison: snapshot the people before, run fn,
 * snapshot again, and return fn's result plus the over_capacity notices.
 * Must be called inside the change's transaction.
 */
function compareOver(ctx, actor, personIds, fn) {
  const before = snapshot(ctx, personIds);
  const result = fn();
  const after = snapshot(ctx, personIds);
  const people = ctx.db.prepare('SELECT * FROM person').all();
  const notices = overCapacityNotices({
    before,
    after,
    people,
    actorId: actor.id,
    currentWeek: ctx.currentWeek(),
    today: ctx.today(),
  });
  return { result, notices };
}

// -------------------------------------------------- Booking and other notices

function personRow(ctx, id) {
  return ctx.db.prepare('SELECT * FROM person WHERE id = ?').get(id) || null;
}

function bookingLabel(b) {
  return `${b.project_name} (${b.phase_name})`;
}

/** "Before: 24 h a week, weeks of 16 Nov to 14 Dec." part (the project and phase too when the phase changed). */
function sideText(b, today, withPhase) {
  return `${withPhase ? `${bookingLabel(b)}, ` : ''}${amountText(b)}, ${weeksText(b.first_week, b.last_week, today)}`;
}

/**
 * Booking notices for a change. before/after: the booking (with project_name,
 * phase_name) before and after, or null for an add / a delete. Sent only when a
 * side is confirmed and runs this week or later, only to an active person who
 * didn't make the change. Changing only the note sends nothing.
 */
function bookingNotices(ctx, actor, before, after) {
  const currentWeek = ctx.currentWeek();
  const today = ctx.today();
  const notices = [];
  const notify = (personId) => {
    const p = personRow(ctx, personId);
    return p && p.active && p.id !== actor.id ? p : null;
  };
  const added = (b) => {
    if (!confirmedAndCurrent(b, currentWeek) || !notify(b.person_id)) return;
    notices.push({
      recipient_id: b.person_id,
      kind: 'booking_added',
      subject: `New booking: ${bookingLabel(b)}`,
      body: `${actor.name} booked you on ${bookingLabel(b)}: ${amountText(b)}, ${weeksText(b.first_week, b.last_week, today)}.`,
    });
  };
  const removed = (b) => {
    if (!confirmedAndCurrent(b, currentWeek) || !notify(b.person_id)) return;
    notices.push({
      recipient_id: b.person_id,
      kind: 'booking_removed',
      subject: `Booking removed: ${bookingLabel(b)}`,
      body: `${actor.name} removed your booking on ${bookingLabel(b)}: ${amountText(b)}, ${weeksText(b.first_week, b.last_week, today)}.`,
    });
  };

  if (!before && after) added(after);
  else if (before && !after) removed(before);
  else if (before && after) {
    if (before.person_id !== after.person_id) {
      removed(before);
      added(after);
    } else {
      const fields = ['phase_id', 'first_week', 'last_week', 'unit', 'minutes', 'tentative'];
      const changed = fields.some((f) => String(before[f]) !== String(after[f]));
      if (!changed) return notices; // only the note (or nothing) changed
      if (!confirmedAndCurrent(before, currentWeek) && !confirmedAndCurrent(after, currentWeek)) return notices;
      if (!notify(after.person_id)) return notices;
      const phaseChanged = before.phase_id !== after.phase_id;
      notices.push({
        recipient_id: after.person_id,
        kind: 'booking_changed',
        subject: `Booking changed: ${bookingLabel(after)}`,
        body:
          `${actor.name} changed your booking on ${bookingLabel(after)}. ` +
          `Before: ${sideText(before, today, phaseChanged)}. Now: ${sideText(after, today, phaseChanged)}.`,
      });
    }
  }
  return notices;
}

/** "Mon 30 Nov – Tue 1 Dec" and "(full days)" / "(4 h a day)". */
function timeOffParts(t, today) {
  const range = dates.formatDateRange(t.start_date, t.end_date, today);
  const amount = t.part_day_minutes == null ? '(full days)' : `(${h(t.part_day_minutes)} a day)`;
  return { range, amount };
}

function timeOffNotice(ctx, actor, t, kind) {
  if (t.person_id === actor.id) return [];
  const p = personRow(ctx, t.person_id);
  if (!p || !p.active) return [];
  const { range, amount } = timeOffParts(t, ctx.today());
  if (kind === 'time_off_added') {
    return [{ recipient_id: p.id, kind, subject: `Time off added: ${range}`, body: `${actor.name} added time off for you: ${range} ${amount}.` }];
  }
  return [{ recipient_id: p.id, kind, subject: `Time off removed: ${range}`, body: `${actor.name} removed your time off: ${range} ${amount}.` }];
}

/**
 * Project confirmed: each active person (except whoever confirmed) with a
 * booking on the project that runs this week or later, listing those bookings.
 * bookings: the project's bookings ({person_id, phase_name, phase_position,
 * first_week, last_week, unit, minutes, created_at}).
 */
function projectConfirmedNotices(ctx, actor, project, bookings) {
  const currentWeek = ctx.currentWeek();
  const today = ctx.today();
  const byPerson = new Map();
  for (const b of bookings) {
    if (b.last_week < currentWeek) continue;
    if (!byPerson.has(b.person_id)) byPerson.set(b.person_id, []);
    byPerson.get(b.person_id).push(b);
  }
  const people = [...byPerson.keys()]
    .map((id) => personRow(ctx, id))
    .filter((p) => p && p.active && p.id !== actor.id)
    .sort(planner.byName);
  return people.map((p) => {
    const lines = byPerson
      .get(p.id)
      .sort(
        (a, b) =>
          a.first_week.localeCompare(b.first_week) ||
          a.phase_position - b.phase_position ||
          a.created_at.localeCompare(b.created_at)
      )
      .map((b) => `${b.phase_name}, ${calc.amountLabel(b.unit, b.minutes)}, ${weeksText(b.first_week, b.last_week, today)}`);
    return {
      recipient_id: p.id,
      kind: 'project_confirmed',
      subject: `Confirmed: ${project.name}`,
      body: `${actor.name} confirmed ${project.name}. Your bookings are now confirmed:\n${lines.join('\n')}`,
    };
  });
}

// ----------------------------------------------------------- Outbox writes

/** Write notices to the outbox as "queued" (call inside the change's transaction). Returns their ids. */
function queue(ctx, notices) {
  const ins = ctx.db.prepare(
    `INSERT INTO notification (id, recipient_id, kind, subject, body, status, attempts, error, created_at, sent_at)
     VALUES (?, ?, ?, ?, ?, 'queued', 0, NULL, ?, NULL)`
  );
  const now = ctx.nowIso();
  return notices.map((n) => {
    const id = randomUUID();
    ins.run(id, n.recipient_id, n.kind, n.subject, n.body, now);
    return id;
  });
}

/**
 * Run a change and its notifications in one transaction, then send them after
 * the commit. fn(notices) does the change and pushes notices onto the array.
 */
function change(ctx, fn) {
  let ids = [];
  const result = transaction(ctx.db, () => {
    const notices = [];
    const r = fn(notices);
    ids = queue(ctx, notices);
    return r;
  });
  sendAfterCommit(ctx, ids);
  return result;
}

function markFailed(ctx, id, err) {
  const message = (err && err.message) || String(err || 'Send failed.');
  ctx.db
    .prepare("UPDATE notification SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ?")
    .run(message.slice(0, 500), id);
}

function markDone(ctx, id, status) {
  ctx.db
    .prepare('UPDATE notification SET status = ?, attempts = attempts + 1, error = NULL, sent_at = ? WHERE id = ?')
    .run(status, ctx.nowIso(), id);
}

/**
 * Send one notification. No provider: "logged" (written to the server log).
 * Returns a promise when the provider is asynchronous, otherwise undefined.
 * Never throws.
 */
function sendOne(ctx, id) {
  try {
    const n = ctx.db
      .prepare('SELECT n.*, p.email AS recipient_email, p.name AS recipient_name FROM notification n JOIN person p ON p.id = n.recipient_id WHERE n.id = ?')
      .get(id);
    if (!n || n.status === 'sent' || n.status === 'logged') return undefined;
    const provider = ctx.emailProvider;
    const message = { notification_id: n.id, to: n.recipient_email, to_name: n.recipient_name, kind: n.kind, subject: n.subject, body: n.body };
    if (!provider || typeof provider.send !== 'function') {
      if (typeof ctx.notificationLog === 'function') ctx.notificationLog(message);
      markDone(ctx, id, 'logged');
      return undefined;
    }
    let result;
    try {
      result = provider.send(message);
    } catch (err) {
      markFailed(ctx, id, err);
      return undefined;
    }
    if (result && typeof result.then === 'function') {
      return Promise.resolve(result).then(
        () => safe(() => markDone(ctx, id, 'sent')),
        (err) => safe(() => markFailed(ctx, id, err))
      );
    }
    markDone(ctx, id, 'sent');
  } catch (err) {
    console.error('Notification send failed:', err);
  }
  return undefined;
}

function safe(fn) {
  try {
    fn();
  } catch (err) {
    console.error('Notification update failed:', err);
  }
}

/**
 * Send notifications (after the change has committed). Synchronous providers
 * (and "logged") finish before this returns; asynchronous ones are tracked in
 * ctx.pendingSends and their promise is returned. Never throws.
 */
function sendAfterCommit(ctx, ids) {
  const pending = [];
  for (const id of ids || []) {
    const p = sendOne(ctx, id);
    if (p) pending.push(p);
  }
  if (pending.length === 0) return null;
  if (!ctx.pendingSends) ctx.pendingSends = new Set();
  const all = Promise.all(pending);
  ctx.pendingSends.add(all);
  all.finally(() => ctx.pendingSends.delete(all));
  return all;
}

/** Wait for asynchronous sends still running (tests). */
async function idle(ctx) {
  while (ctx.pendingSends && ctx.pendingSends.size) await Promise.all([...ctx.pendingSends]);
}

// ----------------------------------------------------------------- Outbox

function presentNotification(n, today, timeZone) {
  const local = dates.zonedParts(new Date(n.created_at), timeZone);
  return {
    id: n.id,
    created_at: n.created_at,
    time_text: `${dates.formatDate(local.date, today)} ${local.time}`,
    recipient_id: n.recipient_id,
    recipient_name: n.recipient_name,
    recipient_email: n.recipient_email,
    kind: n.kind,
    subject: n.subject,
    body: n.body,
    status: n.status,
    attempts: n.attempts,
    error: n.error,
    sent_at: n.sent_at,
  };
}

const OUTBOX_SELECT = `SELECT n.*, p.name AS recipient_name, p.email AS recipient_email
  FROM notification n JOIN person p ON p.id = n.recipient_id`;

/** Every notification, newest first (insertion order breaks ties when the clock stands still). */
function listOutbox(ctx) {
  const today = ctx.today();
  const rows = ctx.db.prepare(`${OUTBOX_SELECT} ORDER BY n.created_at DESC, n.rowid DESC`).all();
  const items = rows.map((n) => presentNotification(n, today, ctx.timeZone));
  return {
    notifications: items,
    total: items.length,
    failed: items.filter((n) => n.status === 'failed').length,
    retryable: items.filter((n) => n.status === 'failed' && n.attempts < MAX_ATTEMPTS).length,
  };
}

function getNotification(ctx, id) {
  const n = ctx.db.prepare(`${OUTBOX_SELECT} WHERE n.id = ?`).get(String(id));
  return n ? presentNotification(n, ctx.today(), ctx.timeZone) : null;
}

/** "Retry failed": send again every failed notification with fewer than 5 attempts. */
async function retryFailed(ctx) {
  const ids = ctx.db
    .prepare("SELECT id FROM notification WHERE status = 'failed' AND attempts < ? ORDER BY created_at, rowid")
    .all(MAX_ATTEMPTS)
    .map((r) => r.id);
  const pending = sendAfterCommit(ctx, ids);
  if (pending) await pending;
  const results = ids.map((id) => getNotification(ctx, id)).filter(Boolean);
  return {
    retried: ids.length,
    sent: results.filter((n) => n.status === 'sent').length,
    logged: results.filter((n) => n.status === 'logged').length,
    failed: results.filter((n) => n.status === 'failed').length,
    notifications: results,
  };
}

// ------------------------------------------------ Development email modes

/** A sender that always fails (development and tests). */
function failingProvider(message = 'Simulated send failure.') {
  return {
    name: 'fail',
    send() {
      throw new Error(message);
    },
  };
}

/** A sender that "sends" by remembering the message (development and tests). */
function recordingProvider() {
  const sent = [];
  return {
    name: 'send',
    sent,
    send(message) {
      sent.push(message);
    },
  };
}

module.exports = {
  KINDS,
  MAX_ATTEMPTS,
  weeksText,
  amountText,
  confirmedAndCurrent,
  newlyOver,
  overRecipients,
  overCapacityMessage,
  overCapacityNotices,
  snapshot,
  scheduledIds,
  compareOver,
  bookingNotices,
  timeOffNotice,
  projectConfirmedNotices,
  queue,
  change,
  sendAfterCommit,
  idle,
  listOutbox,
  getNotification,
  retryFailed,
  failingProvider,
  recordingProvider,
};
