import { tx, newId, getSettings } from '../db.js';
import { invalid, notFound, forbidden } from '../errors.js';
import { dueDate, parseDate, formatDate, addDays, mondayOfWeek } from '../dates.js';
import { resolveOwner, statusForStart, isOverdue, plural } from '../rules.js';
import { validatePerson, createPerson } from './people.js';

// Onboardings and their tasks: section 7 (creation), R1, R2, R4, R5, R7, R8, R9, R11.
// Every rule is enforced here, on the server; the screens only hide what is not allowed.

export const OWN_ONBOARDING = 'Your own checklist is on My first weeks, your home page.';
export const NEW_HIRE_SKIP = 'Ask your manager or the people team to skip a task that does not apply to you.';
export const NEW_HIRE_REOPEN = 'You can reopen only tasks you marked done yourself.';
const LIVE = ['upcoming', 'in_progress'];

const firstName = (name) => String(name ?? '').split(' ')[0];

// ---------------------------------------------------------------- reading and visibility (R11)

export function getOnboarding(db, id) {
  return db.prepare(`SELECT o.*, nh.name AS new_hire_name, nh.email AS new_hire_email, m.name AS manager_name,
      b.name AS buddy_name, c.name AS created_by_name
    FROM onboarding o
    JOIN person nh ON nh.id = o.new_hire_id
    JOIN person m ON m.id = o.manager_id
    LEFT JOIN person b ON b.id = o.buddy_id
    LEFT JOIN person c ON c.id = o.created_by
    WHERE o.id = ?`).get(String(id)) ?? null;
}

/**
 * R11. 'full': the people team, the onboarding's manager, or someone who owns a task on it.
 * 'own': the new hire on their own onboarding. Their view is My first weeks (R10), never the full screen.
 * 'none': anyone else ("Not found").
 */
export function accessTo(db, person, onb) {
  if (!person || !onb) return 'none';
  if (onb.new_hire_id === person.id) return 'own';
  if (person.is_people_team) return 'full';
  if (onb.manager_id === person.id) return 'full';
  const owns = db.prepare('SELECT 1 FROM task WHERE onboarding_id = ? AND owner_id = ? LIMIT 1').get(onb.id, person.id);
  return owns ? 'full' : 'none';
}

/** Load an onboarding the person may open as the full screen, or throw 404/403. */
export function loadVisibleOnboarding(db, person, id) {
  const onb = getOnboarding(db, id);
  const access = accessTo(db, person, onb);
  if (access === 'none') throw notFound();
  if (access === 'own') throw forbidden(OWN_ONBOARDING);
  return onb;
}

/** R8: check-in notes are visible to the people team and the onboarding's manager (and the note's own author). */
export function canSeeCheckInNote(person, onb, task) {
  if (!person || person.id === onb.new_hire_id) return false;
  if (person.is_people_team || person.id === onb.manager_id) return true;
  return task.done_by === person.id && person.id !== onb.buddy_id;
}

/** Who can see the cancel reason: the people team and the onboarding's manager. */
export function canSeeCancelReason(person, onb) {
  return !!person && person.id !== onb.new_hire_id && (!!person.is_people_team || person.id === onb.manager_id);
}

export function listTasks(db, onboardingId) {
  return db.prepare(`SELECT t.*, p.name AS owner_name, d.name AS done_by_name
    FROM task t JOIN person p ON p.id = t.owner_id LEFT JOIN person d ON d.id = t.done_by
    WHERE t.onboarding_id = ? ORDER BY t.rowid`).all(onboardingId);
}

export function listEvents(db, onboardingId) {
  return db.prepare(`SELECT e.*, p.name AS actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id
    WHERE e.onboarding_id = ? ORDER BY e.created_at, e.rowid`).all(onboardingId);
}

export function progress(tasks, onbStatus, today) {
  const total = tasks.length;
  const resolved = tasks.filter((t) => t.status !== 'open').length;
  const overdue = tasks.filter((t) => isOverdue(t, onbStatus, today)).length;
  return { total, resolved, overdue, done: tasks.filter((t) => t.status === 'done').length, skipped: tasks.filter((t) => t.status === 'skipped').length };
}

/** Screen 2: the onboardings this person can open (R11), optionally filtered by status. */
export function listOnboardings(db, person, today, status) {
  const args = { me: person.id, pt: person.is_people_team ? 1 : 0, today };
  let where = `o.new_hire_id <> :me AND (:pt = 1 OR o.manager_id = :me
    OR EXISTS (SELECT 1 FROM task x WHERE x.onboarding_id = o.id AND x.owner_id = :me))`;
  if (status) { where += ' AND o.status = :status'; args.status = status; }
  return db.prepare(`SELECT o.*, nh.name AS new_hire_name, m.name AS manager_name,
      (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id) AS total,
      (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status <> 'open') AS resolved,
      CASE WHEN o.status IN ('upcoming', 'in_progress')
        THEN (SELECT COUNT(*) FROM task t WHERE t.onboarding_id = o.id AND t.status = 'open' AND t.due_date < :today)
        ELSE 0 END AS overdue
    FROM onboarding o JOIN person nh ON nh.id = o.new_hire_id JOIN person m ON m.id = o.manager_id
    WHERE ${where}
    ORDER BY CASE o.status WHEN 'in_progress' THEN 0 WHEN 'upcoming' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, o.start_date, nh.name`).all(args);
}

/** Screen 1: my open tasks on upcoming or in-progress onboardings, grouped Overdue, Today, This week, Later. */
export function myTasks(db, person, today) {
  const rows = db.prepare(`SELECT t.*, o.start_date, o.status AS onboarding_status, o.new_hire_id, o.manager_id,
      nh.name AS new_hire_name
    FROM task t JOIN onboarding o ON o.id = t.onboarding_id JOIN person nh ON nh.id = o.new_hire_id
    WHERE t.owner_id = ? AND t.status = 'open' AND o.status IN ('upcoming', 'in_progress')
    ORDER BY t.due_date, o.start_date, t.rowid`).all(person.id);
  const endOfWeek = addDays(mondayOfWeek(today), 6); // Sunday
  const groups = { overdue: [], today: [], this_week: [], later: [] };
  for (const t of rows) {
    if (t.due_date < today) groups.overdue.push(t);
    else if (t.due_date === today) groups.today.push(t);
    else if (t.due_date <= endOfWeek) groups.this_week.push(t);
    else groups.later.push(t);
  }
  return groups;
}

// ---------------------------------------------------------------- creation (section 7)

/** People who can be picked as an existing new hire: active, with a start date, and no live onboarding. */
export function eligibleNewHires(db) {
  return db.prepare(`SELECT p.*, m.name AS manager_name FROM person p LEFT JOIN person m ON m.id = p.manager_id
    WHERE p.active = 1 AND p.start_date IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM onboarding o WHERE o.new_hire_id = p.id AND o.status IN ('upcoming', 'in_progress'))
    ORDER BY p.start_date, p.name COLLATE NOCASE`).all();
}

export function activeTemplates(db) {
  const templates = db.prepare(`SELECT * FROM template WHERE active = 1 ORDER BY CASE kind WHEN 'base' THEN 0 ELSE 1 END, name COLLATE NOCASE`).all();
  const tasks = db.prepare('SELECT * FROM template_task ORDER BY template_id, position').all();
  for (const t of templates) t.tasks = tasks.filter((x) => x.template_id === t.id);
  return templates;
}

/** Add-on ids from a form: checkboxes named add_on_<id>, or add_on_ids as an array or comma list. */
export function selectedAddOnIds(input) {
  const ids = new Set();
  for (const [k, v] of Object.entries(input ?? {})) {
    if (k.startsWith('add_on_') && k !== 'add_on_ids' && v) ids.add(k.slice('add_on_'.length));
  }
  const raw = input?.add_on_ids;
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  for (const id of list) if (String(id).trim()) ids.add(String(id).trim());
  return [...ids];
}

function overdueWarning(n, startDate, today) {
  if (!n) return null;
  const why = startDate >= today ? 'because the start date is close' : 'because the start date has already passed';
  return `${plural(n, 'task')} ${n === 1 ? 'is' : 'are'} already overdue ${why}.`;
}

/**
 * Validate the New onboarding form and work out every task, owner (R3) and due date (R2)
 * without saving anything. Returns { errors, plan }.
 */
export function planOnboarding(db, input, today) {
  const errors = [];
  const settings = getSettings(db);
  const mode = input.new_hire_mode === 'new' ? 'new' : 'existing';
  const byId = (id) => (id ? db.prepare('SELECT * FROM person WHERE id = ?').get(String(id)) ?? null : null);

  // The new hire.
  let hire = null;
  if (mode === 'existing') {
    const p = byId(String(input.new_hire_id ?? '').trim());
    if (!String(input.new_hire_id ?? '').trim()) errors.push('Choose the new hire, or add a new person.');
    else if (!p) errors.push('Choose the new hire from the list.');
    else if (!p.active) errors.push(`${p.name} is inactive. Activate them in Admin: People first.`);
    else if (!p.start_date) errors.push(`${p.name} has no start date. Set it in Admin: People, or add a new person here.`);
    else if (db.prepare("SELECT 1 FROM onboarding WHERE new_hire_id = ? AND status IN ('upcoming', 'in_progress')").get(p.id)) {
      errors.push(`${p.name} already has an onboarding.`);
    } else hire = p;
  } else {
    const fields = {
      name: input.name, email: input.email, title: input.title, manager_id: input.manager_id,
      start_date: input.start_date, is_people_team: '',
    };
    const { value, errors: personErrors } = validatePerson(db, fields);
    errors.push(...personErrors);
    if (!value.start_date && !personErrors.some((e) => e.includes('start date'))) errors.push('Enter the new hire\'s start date.');
    if (!personErrors.length && value.start_date) hire = { id: null, active: 1, ...value };
  }

  // Templates: exactly one active base template, any active add-ons.
  const baseId = String(input.base_template_id ?? '').trim();
  const base = baseId ? db.prepare('SELECT * FROM template WHERE id = ?').get(baseId) : null;
  if (!baseId) errors.push('Choose a base template.');
  else if (!base) errors.push('Choose a base template from the list.');
  else if (base.kind !== 'base') errors.push(`${base.name} is an add-on, not a base template.`);
  else if (!base.active) errors.push(`${base.name} is inactive and cannot be used for new onboardings.`);
  const addOns = [];
  for (const id of selectedAddOnIds(input)) {
    const t = db.prepare('SELECT * FROM template WHERE id = ?').get(id);
    if (!t) errors.push('Choose add-ons from the list.');
    else if (t.kind !== 'add_on') errors.push(`${t.name} is a base template, not an add-on.`);
    else if (!t.active) errors.push(`${t.name} is inactive and cannot be used for new onboardings.`);
    else addOns.push(t);
  }
  addOns.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

  // The buddy (optional).
  const buddyId = String(input.buddy_id ?? '').trim();
  let buddy = null;
  if (buddyId) {
    buddy = byId(buddyId);
    if (!buddy) errors.push('Choose the buddy from the list.');
    else if (!buddy.active) { errors.push(`${buddy.name} is inactive and cannot be a buddy.`); buddy = null; }
    else if (hire && hire.id && buddy.id === hire.id) { errors.push('The new hire cannot be their own buddy.'); buddy = null; }
  }

  const templates = base && base.kind === 'base' && base.active ? [base, ...addOns] : [];
  const tasks = [];
  const ttStmt = db.prepare('SELECT * FROM template_task WHERE template_id = ? ORDER BY position');
  for (const t of templates) {
    for (const tt of ttStmt.all(t.id)) tasks.push({ ...tt, template_name: t.name });
  }

  let manager = null;
  if (hire) {
    manager = byId(hire.manager_id);
    // R3: refuse when an owner is missing, saying what is missing.
    const count = (role) => tasks.filter((t) => t.owner_role === role).length;
    if (!manager) {
      errors.push(`${hire.name} has no manager. Choose their manager first: ${plural(count('manager'), 'task')} ${count('manager') === 1 ? 'is' : 'are'} for the manager.`);
    } else if (!manager.active) {
      errors.push(`${hire.name}'s manager ${manager.name} is inactive. Choose another manager first.`);
      manager = null;
    }
  }
  const buddyTasks = tasks.filter((t) => t.owner_role === 'buddy').length;
  if (buddyTasks && !buddy && !(buddyId && errors.length)) {
    errors.push(`Choose a buddy: ${plural(buddyTasks, 'task')} ${buddyTasks === 1 ? 'is' : 'are'} for the buddy.`);
  }
  for (const [role, key, label] of [['it', 'it_owner_id', 'IT owner'], ['people', 'people_owner_id', 'people owner']]) {
    const n = tasks.filter((t) => t.owner_role === role).length;
    const owner = byId(settings?.[key]);
    if (n && (!owner || !owner.active)) errors.push(`Choose an active ${label} in Admin: Settings: ${plural(n, 'task')} ${n === 1 ? 'is' : 'are'} for the ${label}.`);
  }

  if (errors.length || !hire) return { errors, plan: null };

  const startDate = hire.start_date;
  const ctx = { newHireId: hire.id ?? '__new_hire__', managerId: manager.id, buddyId: buddy?.id ?? null };
  const names = new Map(db.prepare('SELECT id, name FROM person').all().map((p) => [p.id, p.name]));
  names.set('__new_hire__', hire.name);
  const planned = tasks.map((tt) => {
    const ownerId = resolveOwner(tt.owner_role, ctx, settings);
    const due = dueDate(startDate, tt.offset_days);
    return {
      title: tt.title, description: tt.description, owner_role: tt.owner_role, offset_days: tt.offset_days,
      is_check_in: tt.is_check_in, template_name: tt.template_name,
      owner_id: ownerId, owner_name: names.get(ownerId), due_date: due, overdue: due < today,
    };
  });
  const overdueCount = planned.filter((t) => t.overdue).length;
  return {
    errors: [],
    plan: {
      mode, hire, manager, buddy, startDate, templates, tasks: planned,
      templateNames: templates.map((t) => t.name),
      status: statusForStart(startDate, today),
      overdueCount, warning: overdueWarning(overdueCount, startDate, today),
    },
  };
}

/** Section 7: create the onboarding (and the new person if asked). Returns { id, warning, drafts }. */
export function createOnboarding(app, input, actor) {
  const { db, clock } = app;
  if (!actor?.is_people_team) throw forbidden('Only the people team can create onboardings.');
  const today = clock.today();
  const { errors, plan } = planOnboarding(db, input, today);
  if (errors.length) throw invalid(errors);
  const nowIso = clock.nowIso();
  const id = newId('onb');

  tx(db, () => {
    let hireId = plan.hire.id;
    if (!hireId) {
      hireId = createPerson(db, {
        name: plan.hire.name, email: plan.hire.email, title: plan.hire.title ?? '',
        manager_id: plan.hire.manager_id, start_date: plan.hire.start_date, is_people_team: '',
      });
    }
    db.prepare(`INSERT INTO onboarding (id, new_hire_id, manager_id, buddy_id, start_date, title, template_names, status, cancel_reason, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
      .run(id, hireId, plan.manager.id, plan.buddy?.id ?? null, plan.startDate, plan.hire.title ?? null,
        JSON.stringify(plan.templateNames), plan.status, actor.id, nowIso);
    const ins = db.prepare(`INSERT INTO task (id, onboarding_id, title, description, owner_role, owner_id, offset_days, due_date, is_check_in, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`);
    for (const t of plan.tasks) {
      const ownerId = t.owner_id === '__new_hire__' ? hireId : t.owner_id;
      ins.run(newId('tsk'), id, t.title, t.description ?? null, t.owner_role, ownerId, t.offset_days, t.due_date, t.is_check_in ? 1 : 0);
    }
    addEvent(db, id, actor.id, 'created', {
      start_date: plan.startDate, template_names: plan.templateNames, buddy_id: plan.buddy?.id ?? null,
      tasks: plan.tasks.length, overdue_at_creation: plan.overdueCount,
    }, nowIso);
  });

  return { id, warning: plan.warning, drafts: creationEmails(app, id) };
}

// ---------------------------------------------------------------- emails (section 10)

function link(app, onboardingId) {
  return `${app.config.appUrl ?? ''}/onboardings/${onboardingId}`;
}

function taskLines(tasks, year) {
  return tasks.map((t) => `- ${t.title} (due ${formatDate(t.due_date, year)})`).join('\n');
}

/** Onboarding created: the manager, IT owner, people owner and buddy each get a summary of their tasks. */
export function creationEmails(app, onboardingId) {
  const { db, clock } = app;
  const onb = getOnboarding(db, onboardingId);
  const settings = getSettings(db);
  const year = clock.today().slice(0, 4);
  const tasks = listTasks(db, onboardingId);
  const recipients = [...new Set([onb.manager_id, settings.it_owner_id, settings.people_owner_id, onb.buddy_id].filter(Boolean))];
  const drafts = [];
  for (const pid of recipients) {
    const person = db.prepare('SELECT * FROM person WHERE id = ?').get(pid);
    const mine = tasks.filter((t) => t.owner_id === pid);
    if (!person || !mine.length) continue;
    const roles = [];
    if (pid === onb.manager_id) roles.push('manager');
    if (pid === onb.buddy_id) roles.push('buddy');
    const start = formatDate(onb.start_date, year);
    drafts.push({
      kind: 'assigned', person, onboardingId,
      subject: `${onb.new_hire_name} starts ${start}: you have ${plural(mine.length, 'task')}`,
      body: [
        `Hi ${firstName(person.name)},`,
        '',
        `${onb.new_hire_name}${onb.title ? ` (${onb.title})` : ''} starts on ${start}.${roles.length ? ` You are their ${roles.join(' and ')}.` : ''}`,
        `You have ${plural(mine.length, 'onboarding task')}:`,
        '',
        taskLines(mine, year),
        '',
        `Open the onboarding: ${link(app, onboardingId)}`,
      ].join('\n'),
    });
  }
  return drafts;
}

function reassignmentEmail(app, onb, task, newOwner) {
  const year = app.clock.today().slice(0, 4);
  const due = formatDate(task.due_date, year);
  return {
    kind: 'assigned', person: newOwner, onboardingId: onb.id,
    subject: `New onboarding task: ${task.title} for ${onb.new_hire_name} (due ${due})`,
    body: [
      `Hi ${firstName(newOwner.name)},`,
      '',
      newOwner.id === onb.new_hire_id
        ? 'You have a new onboarding task:'
        : `You now own this onboarding task for ${onb.new_hire_name}, who starts on ${formatDate(onb.start_date, year)}:`,
      '',
      `- ${task.title} (due ${due})`,
      ...(task.description ? ['', task.description] : []),
      '',
      // The new hire cannot open the onboarding screen (R10); their checklist is on My first weeks.
      newOwner.id === onb.new_hire_id
        ? `Open My first weeks: ${app.config.appUrl ?? ''}/`
        : `Open the onboarding: ${link(app, onb.id)}`,
    ].join('\n'),
  };
}

/** Cancelled: everyone with open tasks on it (not the new hire). Never includes the reason. */
function cancellationEmails(app, onb, openTasks) {
  const { db } = app;
  const ids = [...new Set(openTasks.map((t) => t.owner_id))].filter((id) => id !== onb.new_hire_id);
  return ids.map((pid) => {
    const person = db.prepare('SELECT * FROM person WHERE id = ?').get(pid);
    const n = openTasks.filter((t) => t.owner_id === pid).length;
    return {
      kind: 'cancelled', person, onboardingId: onb.id,
      subject: `Onboarding cancelled: ${onb.new_hire_name}`,
      body: [
        `Hi ${firstName(person.name)},`,
        '',
        `The onboarding for ${onb.new_hire_name} has been cancelled. You no longer need to do your ${plural(n, 'open task')} for it, and they will not appear in your reminders.`,
      ].join('\n'),
    };
  });
}

// ---------------------------------------------------------------- events (R13)

export function addEvent(db, onboardingId, actorId, type, data, createdAt) {
  db.prepare('INSERT INTO event (id, onboarding_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId('evt'), onboardingId, actorId ?? null, type, data == null ? null : JSON.stringify(data), createdAt);
}

// ---------------------------------------------------------------- R5 moving the start date

export function moveStartDate(app, onboardingId, input, actor) {
  const { db, clock } = app;
  const onb = loadVisibleOnboarding(db, actor, onboardingId);
  if (!actor.is_people_team) throw forbidden('Only the people team can move a start date.');
  if (onb.status === 'cancelled') throw invalid('This onboarding is cancelled and read-only.');
  if (onb.status === 'completed') throw invalid('This onboarding is completed: every task is done or skipped, so there is nothing to move.');
  const raw = String(input.start_date ?? '').trim();
  const to = parseDate(raw);
  const today = clock.today();
  const year = today.slice(0, 4);
  if (!to) throw invalid('Enter the new start date as a date (YYYY-MM-DD).');
  if (to < today) throw invalid(`The start date cannot move to a past date. Today is ${formatDate(today, year)}.`);
  if (to === onb.start_date) throw invalid(`The start date is already ${formatDate(to, year)}.`);
  const nowIso = clock.nowIso();
  let moved = 0;
  tx(db, () => {
    const open = db.prepare("SELECT id, offset_days FROM task WHERE onboarding_id = ? AND status = 'open'").all(onb.id);
    const upd = db.prepare('UPDATE task SET due_date = ? WHERE id = ?');
    for (const t of open) upd.run(dueDate(to, t.offset_days), t.id);
    moved = open.length;
    db.prepare('UPDATE onboarding SET start_date = ?, status = ? WHERE id = ?').run(to, statusForStart(to, today), onb.id);
    db.prepare('UPDATE person SET start_date = ? WHERE id = ?').run(to, onb.new_hire_id);
    addEvent(db, onb.id, actor.id, 'start_date_moved', { from: onb.start_date, to, open_tasks_moved: moved }, nowIso);
  });
  return { from: onb.start_date, to, moved };
}

// ---------------------------------------------------------------- R9 cancelling

export function cancelOnboarding(app, onboardingId, input, actor) {
  const { db, clock } = app;
  const onb = loadVisibleOnboarding(db, actor, onboardingId);
  if (!actor.is_people_team) throw forbidden('Only the people team can cancel an onboarding.');
  if (onb.status === 'cancelled') throw invalid('This onboarding is already cancelled.');
  if (onb.status === 'completed') throw invalid('This onboarding is completed and cannot be cancelled.');
  const reason = String(input.reason ?? '').trim().replace(/\s+/g, ' ');
  if (reason.length < 3 || reason.length > 200) throw invalid('Give a reason for cancelling (3 to 200 characters).');
  const nowIso = clock.nowIso();
  let drafts = [];
  tx(db, () => {
    const open = db.prepare("SELECT * FROM task WHERE onboarding_id = ? AND status = 'open'").all(onb.id);
    // R9: cancel the open tasks' emails that have not gone out yet.
    db.prepare("DELETE FROM notification WHERE onboarding_id = ? AND status IN ('pending', 'failed')").run(onb.id);
    db.prepare("UPDATE onboarding SET status = 'cancelled', cancel_reason = ? WHERE id = ?").run(reason, onb.id);
    addEvent(db, onb.id, actor.id, 'cancelled', { open_tasks: open.length }, nowIso);
    drafts = cancellationEmails(app, onb, open);
  });
  return { drafts };
}

// ---------------------------------------------------------------- R4, R7, R8 task actions

function loadTaskForAction(db, actor, taskId) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(String(taskId));
  if (!task) throw notFound();
  const onb = getOnboarding(db, task.onboarding_id);
  const access = accessTo(db, actor, onb);
  // The new hire may act only on their own tasks; anyone who cannot see the onboarding gets Not found.
  if (access === 'none' || (access === 'own' && task.owner_id !== actor.id)) throw notFound();
  return { task, onb };
}

/** What this person may do with this task (R4, R7). Used by the screens and the server. */
export function taskPermissions(actor, onb, task) {
  const none = { done: false, skip: false, reopen: false, reassign: false };
  if (!actor || onb.status === 'cancelled') return none;
  const isOwner = task.owner_id === actor.id;
  if (actor.id === onb.new_hire_id) {
    // The new hire (section 4): complete their own tasks, and undo their own completion.
    // No skipping (it needs a reason they could never read, R10) and no reassigning.
    return {
      done: isOwner && task.status === 'open',
      skip: false,
      reopen: isOwner && task.status === 'done' && task.done_by === actor.id,
      reassign: false,
    };
  }
  const peopleTeam = !!actor.is_people_team && actor.id !== onb.new_hire_id;
  const managerOfRole = onb.manager_id === actor.id && task.owner_role === 'manager';
  const resolve = task.status === 'open' && (isOwner || peopleTeam || managerOfRole);
  return {
    done: resolve,
    skip: resolve,
    reopen: task.status !== 'open' && (isOwner || peopleTeam),
    reassign: task.status === 'open' && (peopleTeam || (isOwner && onb.manager_id === actor.id)),
  };
}

function guard(onb, task, action, allowed, actor) {
  if (onb.status === 'cancelled') throw invalid('This onboarding is cancelled, so its tasks cannot change.');
  if (action !== 'reopen' && task.status !== 'open') {
    throw invalid(`"${task.title}" is already ${task.status === 'done' ? 'done' : 'skipped'}.`);
  }
  if (action === 'reopen' && task.status === 'open') throw invalid(`"${task.title}" is already open.`);
  if (!allowed && actor?.id === onb.new_hire_id && (action === 'skip' || action === 'reopen')) {
    throw forbidden(action === 'skip' ? NEW_HIRE_SKIP : NEW_HIRE_REOPEN);
  }
  if (!allowed) {
    const msg = {
      done: 'Only the task owner or the people team can complete this task.',
      skip: 'Only the task owner or the people team can skip this task.',
      reopen: 'Only the task owner or the people team can reopen this task.',
      reassign: 'Only the people team, or a manager for their own tasks, can reassign this task.',
    }[action];
    throw forbidden(msg);
  }
}

/** R9: completed when every task is done or skipped; back to upcoming/in progress if one reopens. */
function updateCompletion(db, onb, actorId, today, nowIso) {
  const open = db.prepare("SELECT COUNT(*) AS n FROM task WHERE onboarding_id = ? AND status = 'open'").get(onb.id).n;
  const status = db.prepare('SELECT status, start_date FROM onboarding WHERE id = ?').get(onb.id);
  if (open === 0 && LIVE.includes(status.status)) {
    db.prepare("UPDATE onboarding SET status = 'completed' WHERE id = ?").run(onb.id);
    addEvent(db, onb.id, actorId, 'completed', null, nowIso);
    return 'completed';
  }
  if (open > 0 && status.status === 'completed') {
    const s = statusForStart(status.start_date, today);
    db.prepare('UPDATE onboarding SET status = ? WHERE id = ?').run(s, onb.id);
    return s;
  }
  return status.status;
}

export function completeTask(app, taskId, input, actor) {
  const { db, clock } = app;
  const { task, onb } = loadTaskForAction(db, actor, taskId);
  guard(onb, task, 'done', taskPermissions(actor, onb, task).done, actor);
  let note = null;
  if (task.is_check_in) {
    note = String(input.note ?? '').trim();
    if (note.length < 5 || note.length > 2000) {
      throw invalid('A check-in needs a note of 5 to 2,000 characters. Only the manager and the people team can read it.');
    }
  }
  const nowIso = clock.nowIso();
  return tx(db, () => {
    db.prepare(`UPDATE task SET status = 'done', done_at = ?, done_by = ?, skip_reason = NULL,
      check_in_note = CASE WHEN is_check_in = 1 THEN ? ELSE check_in_note END WHERE id = ?`).run(nowIso, actor.id, note, task.id);
    addEvent(db, onb.id, actor.id, 'task_done', { task_id: task.id, title: task.title }, nowIso);
    return { task, onb, status: updateCompletion(db, onb, actor.id, clock.today(), nowIso) };
  });
}

export function skipTask(app, taskId, input, actor) {
  const { db, clock } = app;
  const { task, onb } = loadTaskForAction(db, actor, taskId);
  guard(onb, task, 'skip', taskPermissions(actor, onb, task).skip, actor);
  const reason = String(input.reason ?? '').trim().replace(/\s+/g, ' ');
  if (reason.length < 3 || reason.length > 200) throw invalid('Give a reason for skipping (3 to 200 characters).');
  const nowIso = clock.nowIso();
  return tx(db, () => {
    db.prepare(`UPDATE task SET status = 'skipped', skip_reason = ?, done_at = ?, done_by = ? WHERE id = ?`).run(reason, nowIso, actor.id, task.id);
    addEvent(db, onb.id, actor.id, 'task_skipped', { task_id: task.id, title: task.title, reason }, nowIso);
    return { task, onb, status: updateCompletion(db, onb, actor.id, clock.today(), nowIso) };
  });
}

export function reopenTask(app, taskId, actor) {
  const { db, clock } = app;
  const { task, onb } = loadTaskForAction(db, actor, taskId);
  guard(onb, task, 'reopen', taskPermissions(actor, onb, task).reopen, actor);
  const nowIso = clock.nowIso();
  return tx(db, () => {
    // An open task always follows the current start date (R2), so its due date is recalculated.
    const fresh = db.prepare('SELECT start_date FROM onboarding WHERE id = ?').get(onb.id);
    db.prepare(`UPDATE task SET status = 'open', done_at = NULL, done_by = NULL, skip_reason = NULL, due_date = ? WHERE id = ?`)
      .run(dueDate(fresh.start_date, task.offset_days), task.id);
    addEvent(db, onb.id, actor.id, 'task_reopened', { task_id: task.id, title: task.title, was: task.status }, nowIso);
    return { task, onb, status: updateCompletion(db, onb, actor.id, clock.today(), nowIso) };
  });
}

export function reassignTask(app, taskId, input, actor) {
  const { db, clock } = app;
  const { task, onb } = loadTaskForAction(db, actor, taskId);
  guard(onb, task, 'reassign', taskPermissions(actor, onb, task).reassign, actor);
  const toId = String(input.owner_id ?? '').trim();
  const to = toId ? db.prepare('SELECT * FROM person WHERE id = ?').get(toId) : null;
  if (!to) throw invalid('Choose the person to reassign the task to.');
  if (!to.active) throw invalid(`${to.name} is inactive. Choose an active person.`);
  if (to.id === task.owner_id) throw invalid(`${to.name} already owns "${task.title}".`);
  if (task.is_check_in) {
    const settings = getSettings(db);
    if (to.id === onb.new_hire_id || to.id === onb.buddy_id || to.id === settings?.it_owner_id) {
      throw invalid('Check-in notes are private to the manager and the people team, so a check-in cannot go to the new hire, the buddy or IT.');
    }
  }
  const from = db.prepare('SELECT id, name FROM person WHERE id = ?').get(task.owner_id);
  const nowIso = clock.nowIso();
  tx(db, () => {
    db.prepare('UPDATE task SET owner_id = ? WHERE id = ?').run(to.id, task.id);
    addEvent(db, onb.id, actor.id, 'task_reassigned', { task_id: task.id, title: task.title, from: from.id, from_name: from.name, to: to.id, to_name: to.name }, nowIso);
  });
  return { task, onb, to, drafts: [reassignmentEmail(app, onb, task, to)] };
}

