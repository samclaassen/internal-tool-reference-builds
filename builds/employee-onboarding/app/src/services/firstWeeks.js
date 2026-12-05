import { isOverdue } from '../rules.js';
import { taskPermissions } from './onboardings.js';

// My first weeks (screen 5) and R10: what a new hire may see about their own onboarding.
//
// Everything the screen and its JSON API show comes from firstWeeksView(), which reads an
// allowlist of columns. Check-in notes, skip reasons, who skipped or completed other people's
// tasks, due dates of other people's tasks, owners' full names and events are never selected,
// so they cannot leak into the page, the JSON or an error message.

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

/**
 * The person's own onboarding (they are its new hire): the latest one that is not cancelled.
 * Returns { id, status, start_date, title, manager_id, buddy_id, new_hire_id } or null.
 */
export function ownOnboarding(db, person) {
  if (!person) return null;
  return db.prepare(`SELECT id, status, start_date, title, manager_id, buddy_id, new_hire_id
    FROM onboarding WHERE new_hire_id = ? AND status <> 'cancelled'
    ORDER BY start_date DESC, rowid DESC LIMIT 1`).get(person.id) ?? null;
}

/** My first weeks is the home page while the person's own onboarding is upcoming or in progress. */
export function firstWeeksIsHome(db, person) {
  const onb = ownOnboarding(db, person);
  return !!onb && ['upcoming', 'in_progress'].includes(onb.status);
}

/** Whether the person has onboarding work besides their own (people team, a manager, or owns tasks for someone else). */
export function hasOtherOnboardingWork(db, person) {
  if (!person) return false;
  if (person.is_people_team) return true;
  return !!db.prepare(`SELECT 1 FROM onboarding o WHERE o.new_hire_id <> :me AND (o.manager_id = :me
      OR EXISTS (SELECT 1 FROM task t WHERE t.onboarding_id = o.id AND t.owner_id = :me)) LIMIT 1`).get({ me: person.id });
}

/**
 * Screen 5 data (R10). Returns null when the person has no onboarding of their own.
 *
 * {
 *   new_hire: { name, first_name, title, start_date },
 *   status, started (bool),
 *   manager: { name } , buddy: { name } | null,
 *   my_tasks: { overdue: [...], upcoming: [...], done: [...] }  // own tasks: id, title, description, due_date, status, overdue, done_on, can_complete, can_reopen
 *   others: [{ title, owner_first_name, done }]                 // tasks others do for them: only these three fields
 * }
 */
export function firstWeeksView(db, person, today) {
  const onb = ownOnboarding(db, person);
  if (!onb) return null;
  const nameOf = (id) => (id ? db.prepare('SELECT name FROM person WHERE id = ?').get(id)?.name ?? null : null);
  const managerName = nameOf(onb.manager_id);
  const buddyName = nameOf(onb.buddy_id);

  // Own tasks. done_by is read only to work out whether they may reopen it; it is not returned.
  const own = db.prepare(`SELECT id, title, description, owner_role, owner_id, offset_days, due_date, status, done_at, done_by
    FROM task WHERE onboarding_id = ? AND owner_id = ? ORDER BY due_date, rowid`).all(onb.id, person.id);
  const myTasks = { overdue: [], upcoming: [], done: [] };
  for (const t of own) {
    const perms = taskPermissions(person, onb, t);
    const item = {
      id: t.id,
      title: t.title,
      description: t.description ?? null,
      due_date: t.due_date,
      status: t.status,
      overdue: isOverdue(t, onb.status, today),
      done_on: t.status === 'open' ? null : t.done_at,
      can_complete: perms.done,
      can_reopen: perms.reopen,
    };
    if (t.status !== 'open') myTasks.done.push(item);
    else if (item.overdue) myTasks.overdue.push(item);
    else myTasks.upcoming.push(item);
  }

  // What others are doing for you: only the title, the owner's first name and done or not (R10).
  const others = db.prepare(`SELECT t.title, p.name AS owner_name, t.status
    FROM task t JOIN person p ON p.id = t.owner_id
    WHERE t.onboarding_id = ? AND t.owner_id <> ? ORDER BY t.due_date, t.rowid`).all(onb.id, person.id)
    .map((t) => ({ title: t.title, owner_first_name: firstName(t.owner_name), done: t.status !== 'open' }));

  return {
    new_hire: { name: person.name, first_name: firstName(person.name), title: onb.title ?? null, start_date: onb.start_date },
    status: onb.status,
    started: onb.start_date <= today,
    manager: managerName ? { name: managerName } : null,
    buddy: buddyName ? { name: buddyName } : null,
    my_tasks: myTasks,
    others,
  };
}

