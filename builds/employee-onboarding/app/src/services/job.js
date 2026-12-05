import { getSettings, setState, tx } from '../db.js';
import { addDays, formatDate, zonedParts } from '../dates.js';
import { plural } from '../rules.js';
import { addEvent } from './onboardings.js';
import { queueNotification, deliver, retryNotifications, countStatuses } from './notifications.js';

// Section 11: the hourly scheduled job. Each step is idempotent, so running it twice in the
// same hour (or a scheduler retry) sends nothing new:
//   1. Status: upcoming onboardings whose start date is today or earlier become in_progress.
//   2. Pre-start check: once per onboarding (and start date), 3 days before day one.
//   3. Digest: at or after digest_hour, one per person per day (DigestRun).
//   4. Retry failed notifications.
// "Now" comes from app.clock (the one time function), so in development it follows the development clock.

export const PRE_START_DAYS = 3;

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

/** Run the job, one run at a time per process (a second call waits for the first, then runs). */
export function runJob(app, { trigger = 'scheduler' } = {}) {
  const run = (app.jobChain ?? Promise.resolve()).catch(() => {}).then(() => runJobOnce(app, trigger));
  app.jobChain = run;
  return run;
}

async function runJobOnce(app, trigger) {
  const { db, clock } = app;
  const nowMs = clock.now();
  const nowIso = new Date(nowMs).toISOString();
  const settings = getSettings(db);
  const tz = clock.timeZone();
  const local = zonedParts(nowMs, tz);
  const today = local.date;
  const summary = {
    ran_at: nowIso, trigger, today, time: local.time, time_zone: tz,
    status: { started: [] },
    pre_start: { onboardings: [], emails: 0 },
    digest: { digest_hour: settings?.digest_hour ?? null, due: false, emails: 0, people: [] },
    retry: { retried: 0, sent: 0, logged: 0, failed: 0 },
    delivered: { sent: 0, logged: 0, failed: 0 },
  };
  if (!settings) return summary; // Nothing is set up yet (empty production database).

  // 1. Status.
  summary.status.started = tx(db, () => {
    const rows = db.prepare(`SELECT o.id, nh.name AS new_hire_name, o.start_date FROM onboarding o
      JOIN person nh ON nh.id = o.new_hire_id
      WHERE o.status = 'upcoming' AND o.start_date <= ? ORDER BY o.start_date, nh.name`).all(today);
    const upd = db.prepare("UPDATE onboarding SET status = 'in_progress' WHERE id = ? AND status = 'upcoming'");
    for (const r of rows) upd.run(r.id);
    return rows.map((r) => ({ id: r.id, new_hire: r.new_hire_name, start_date: r.start_date }));
  });

  // 2. Pre-start check.
  const preStart = tx(db, () => preStartChecks(app, settings, today, nowIso));
  summary.pre_start.onboardings = preStart.onboardings;
  summary.pre_start.emails = preStart.ids.length;

  // 3. Digest.
  let digestIds = [];
  if (local.hour >= settings.digest_hour) {
    summary.digest.due = true;
    const d = tx(db, () => queueDigests(app, today, nowIso));
    digestIds = d.ids;
    summary.digest.people = d.people;
    summary.digest.emails = d.ids.length;
  }

  // Send what this run queued (outbox first, then send; section 10).
  const queued = [...preStart.ids, ...digestIds];
  await deliver(app, queued);
  const sent = countStatuses(db, queued);
  summary.delivered = { sent: sent.sent, logged: sent.logged, failed: sent.failed };

  // 4. Retry failed notifications from earlier (not the ones this run just tried).
  const r = await retryNotifications(app, { nowMs, exclude: queued });
  summary.retry = { retried: r.ids.length, sent: r.sent, logged: r.logged, failed: r.failed };

  setState(db, 'last_job_run', JSON.stringify(summary));
  return summary;
}

function link(app, path) {
  return `${app.config.appUrl ?? ''}${path}`;
}

/**
 * Step 2. For each upcoming onboarding starting in exactly 3 days with open tasks due before the
 * start date, email the manager and the people owner once (one "reminded" event per start date).
 */
function preStartChecks(app, settings, today, nowIso) {
  const { db } = app;
  const year = today.slice(0, 4);
  const target = addDays(today, PRE_START_DAYS);
  const onbs = db.prepare(`SELECT o.*, nh.name AS new_hire_name FROM onboarding o JOIN person nh ON nh.id = o.new_hire_id
    WHERE o.status = 'upcoming' AND o.start_date = ? ORDER BY nh.name`).all(target);
  const already = db.prepare(`SELECT 1 FROM event WHERE onboarding_id = ? AND type = 'reminded'
    AND json_extract(data, '$.kind') = 'pre_start' AND json_extract(data, '$.start_date') = ? LIMIT 1`);
  const openBefore = db.prepare(`SELECT t.title, t.due_date, p.name AS owner_name FROM task t JOIN person p ON p.id = t.owner_id
    WHERE t.onboarding_id = ? AND t.status = 'open' AND t.due_date < ? ORDER BY t.due_date, t.rowid`);
  const personById = db.prepare('SELECT * FROM person WHERE id = ?');
  const ids = [];
  const done = [];
  for (const onb of onbs) {
    if (already.get(onb.id, onb.start_date)) continue;
    const open = openBefore.all(onb.id, onb.start_date);
    if (!open.length) continue;
    const recipients = [...new Set([onb.manager_id, settings.people_owner_id].filter(Boolean))]
      .map((id) => personById.get(id)).filter((p) => p && p.active);
    if (!recipients.length) continue;
    const start = formatDate(onb.start_date, year);
    const subject = `${onb.new_hire_name} starts in ${PRE_START_DAYS} days: ${plural(open.length, 'task')} still open`;
    const lines = open.map((t) => `- ${t.title}: ${t.owner_name}, due ${formatDate(t.due_date, year)}${t.due_date < today ? ' (overdue)' : ''}`);
    for (const person of recipients) {
      ids.push(queueNotification(db, nowIso, {
        kind: 'pre_start', person, onboardingId: onb.id, subject,
        body: [
          `Hi ${firstName(person.name)},`,
          '',
          `${onb.new_hire_name}${onb.title ? ` (${onb.title})` : ''} starts on ${start}, in ${PRE_START_DAYS} days. ${open.length === 1 ? 'This task' : 'These tasks'} due before day one ${open.length === 1 ? 'is' : 'are'} still open:`,
          '',
          ...lines,
          '',
          `Open the onboarding: ${link(app, `/onboardings/${onb.id}`)}`,
        ].join('\n'),
      }));
    }
    addEvent(db, onb.id, null, 'reminded', {
      kind: 'pre_start', start_date: onb.start_date, open_tasks: open.length, to_names: recipients.map((p) => p.name),
    }, nowIso);
    done.push({ id: onb.id, new_hire: onb.new_hire_name, open_tasks: open.length, to: recipients.map((p) => p.name) });
  }
  return { ids, onboardings: done };
}

/**
 * Step 3. One digest per active person with open tasks due today or overdue on upcoming or
 * in-progress onboardings, and no DigestRun for today. People who cannot sign in yet (a start
 * date after today) are left out.
 */
function queueDigests(app, today, nowIso) {
  const { db } = app;
  const year = today.slice(0, 4);
  const rows = db.prepare(`SELECT t.id, t.title, t.due_date, t.owner_id, t.onboarding_id, o.new_hire_id, nh.name AS new_hire_name
    FROM task t
    JOIN onboarding o ON o.id = t.onboarding_id
    JOIN person p ON p.id = t.owner_id
    JOIN person nh ON nh.id = o.new_hire_id
    WHERE t.status = 'open' AND o.status IN ('upcoming', 'in_progress') AND t.due_date <= :today
      AND p.active = 1 AND (p.start_date IS NULL OR p.start_date <= :today)
      AND NOT EXISTS (SELECT 1 FROM digest_run d WHERE d.person_id = t.owner_id AND d.date = :today)
    ORDER BY p.name COLLATE NOCASE, t.due_date, nh.name, t.rowid`).all({ today });
  const byPerson = new Map();
  for (const r of rows) {
    if (!byPerson.has(r.owner_id)) byPerson.set(r.owner_id, []);
    byPerson.get(r.owner_id).push(r);
  }
  const personById = db.prepare('SELECT * FROM person WHERE id = ?');
  const insRun = db.prepare('INSERT OR IGNORE INTO digest_run (person_id, date) VALUES (?, ?)');
  const ids = [];
  const people = [];
  for (const [personId, tasks] of byPerson) {
    const person = personById.get(personId);
    const line = (t) => `- ${t.title} (${t.new_hire_id === personId ? 'your onboarding' : t.new_hire_name}, due ${formatDate(t.due_date, year)})`;
    const overdue = tasks.filter((t) => t.due_date < today);
    const dueToday = tasks.filter((t) => t.due_date === today);
    const onlyOwn = tasks.every((t) => t.new_hire_id === personId);
    const body = [
      `Hi ${firstName(person.name)},`,
      '',
      `You have ${plural(tasks.length, 'onboarding task')} due today or overdue.`,
      ...(overdue.length ? ['', `Overdue (${overdue.length}):`, ...overdue.map(line)] : []),
      ...(dueToday.length ? ['', `Due today (${dueToday.length}):`, ...dueToday.map(line)] : []),
      '',
      onlyOwn ? `Open My first weeks: ${link(app, '/my-first-weeks')}` : `Open My tasks: ${link(app, '/my-tasks')}`,
    ].join('\n');
    // The digest and its DigestRun are written in one transaction; the unique (person_id, date)
    // key means a person never gets two digests on the same day.
    if (insRun.run(personId, today).changes !== 1) continue;
    const id = queueNotification(db, nowIso, {
      kind: 'digest', person, onboardingId: null, subject: `Your onboarding tasks for ${formatDate(today, year)}`, body,
    });
    ids.push(id);
    people.push({ id: personId, name: person.name, overdue: overdue.length, due_today: dueToday.length });
  }
  return { ids, people };
}

/** One line for the flash message and the development tools. */
export function describeRun(s) {
  const time = `${formatDate(s.today, s.today.slice(0, 4))} ${s.time}`;
  const parts = [
    `${plural(s.status.started.length, 'onboarding')} moved to in progress${s.status.started.length ? ` (${s.status.started.map((x) => x.new_hire).join(', ')})` : ''}`,
    `${plural(s.pre_start.emails, 'pre-start email')}${s.pre_start.onboardings.length ? ` (${s.pre_start.onboardings.map((x) => x.new_hire).join(', ')})` : ''}`,
    s.digest.due
      ? `${plural(s.digest.emails, 'digest')}${s.digest.people.length ? ` (${s.digest.people.map((x) => x.name).join(', ')})` : ''}`
      : `no digests before ${String(s.digest.digest_hour).padStart(2, '0')}:00`,
    `${plural(s.retry.retried, 'failed email')} retried`,
  ];
  return `Scheduled job ran at ${time} team time: ${parts.join('; ')}.`;
}
