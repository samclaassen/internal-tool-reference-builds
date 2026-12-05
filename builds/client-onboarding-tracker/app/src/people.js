// Phase 3, R16: people who still own work can't be deactivated, and "Reassign all to…" moves
// all of a person's open tasks and the projects they own (active or on hold, not Live) to one
// active person in one transaction, writing one `reassigned` event per affected project (R14)
// and one email to the new owner listing everything moved (section 11).

import { tx } from './db.js';
import { formatShortDate } from './dates.js';
import { getPerson, getSettings, personWorkload, setPersonActive } from './services.js';
import { projectLabel, queueNotification, writeEvent } from './projectService.js';
import { sortTasks } from './projects.js';
import { AppError, text } from './validate.js';

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** The refusal text for R16, or null when the person owns nothing that blocks deactivation. */
export function workloadRefusal(person, workload) {
  if (!workload.openTasks && !workload.projects) return null;
  return `${person.name} still owns ${plural(workload.openTasks, 'open task')} and ${plural(workload.projects, 'project')} that ${workload.projects === 1 ? 'is' : 'are'} active or on hold. Use “Reassign all to…” to move them first.`;
}

/** Deactivate (R16) or reactivate a person. Every HTTP route uses this. */
export function setActive(db, actor, personId, active) {
  return tx(db, () => {
    const person = getPerson(db, personId);
    if (!person) throw new AppError('Person not found.', 404);
    // Deactivating yourself is refused by setPersonActive with its own message, so check that first.
    if (!active && person.active && !(actor && actor.id === person.id)) {
      const refusal = workloadRefusal(person, personWorkload(db, person.id));
      if (refusal) throw new AppError(refusal, 409);
    }
    return setPersonActive(db, actor, person.id, active);
  });
}

/** What "Reassign all" would move for a person: open tasks and owned projects on active or on-hold projects. */
export function reassignableWork(db, personId) {
  const tasks = db.prepare(
    `SELECT t.* FROM task t JOIN project p ON p.id = t.project_id
     WHERE t.owner_id = ? AND t.status = 'open' AND p.status IN ('active', 'on_hold') AND p.stage <> 'live'`,
  ).all(personId).map((r) => ({ ...r }));
  const projects = db.prepare(
    "SELECT * FROM project WHERE owner_id = ? AND status IN ('active', 'on_hold') AND stage <> 'live'",
  ).all(personId).map((r) => ({ ...r }));
  return { tasks, projects };
}

/**
 * "Reassign all to…" (admins only). input.to_person_id must be an active person other than
 * the one whose work is moved. Returns { from, to, tasks, projects, affected }.
 */
export function reassignAll(db, clock, actor, fromId, input = {}) {
  return tx(db, () => {
    if (!actor || !actor.is_admin) throw new AppError('Admins only.', 403);
    const from = getPerson(db, fromId);
    if (!from) throw new AppError('Person not found.', 404);
    const to = getPerson(db, text(input.to_person_id ?? input.to_id));
    if (!to) throw new AppError('Choose who should get the work.', 400, 'to_person_id');
    if (!to.active) throw new AppError(`${to.name} is inactive and can't own projects or tasks.`, 400, 'to_person_id');
    if (to.id === from.id) throw new AppError(`Choose someone other than ${from.name}.`, 400, 'to_person_id');

    const work = reassignableWork(db, from.id);
    if (!work.tasks.length && !work.projects.length) {
      throw new AppError(`${from.name} owns no open tasks or projects to reassign.`, 409);
    }
    const now = clock.nowIso();
    const today = clock.today(getSettings(db).time_zone);

    const byProject = new Map();
    const projectRows = new Map();
    const touch = (projectId) => {
      if (!byProject.has(projectId)) byProject.set(projectId, { tasks: [], owner: false });
      return byProject.get(projectId);
    };
    for (const p of work.projects) {
      touch(p.id).owner = true;
      projectRows.set(p.id, p);
    }
    for (const t of work.tasks) touch(t.project_id).tasks.push(t);
    for (const id of byProject.keys()) {
      if (!projectRows.has(id)) projectRows.set(id, { ...db.prepare('SELECT * FROM project WHERE id = ?').get(id) });
    }

    const updTask = db.prepare("UPDATE task SET owner_id = ?, updated_at = ? WHERE id = ? AND status = 'open'");
    const updProject = db.prepare('UPDATE project SET owner_id = ?, updated_at = ? WHERE id = ?');
    const ordered = [...byProject.entries()].sort(([a], [b]) => projectLabel(projectRows.get(a)).localeCompare(projectLabel(projectRows.get(b))));
    const emailTasks = [];
    const emailProjects = [];
    for (const [projectId, change] of ordered) {
      const project = projectRows.get(projectId);
      const tasks = sortTasks(change.tasks);
      for (const t of tasks) updTask.run(to.id, now, t.id);
      if (change.owner) updProject.run(to.id, now, projectId);
      writeEvent(db, {
        projectId,
        actorId: actor.id,
        type: 'reassigned',
        now,
        data: {
          from_owner_id: from.id,
          to_owner_id: to.id,
          project_owner: change.owner,
          tasks: tasks.map((t) => ({ id: t.id, title: t.title, due_date: t.due_date })),
        },
      });
      for (const t of tasks) emailTasks.push(`${t.title} on ${projectLabel(project)}, due ${formatShortDate(t.due_date, today)}`);
      if (change.owner) emailProjects.push(projectLabel(project));
    }

    if (to.id !== actor.id) {
      const parts = [`${actor.name} reassigned ${from.name}'s work to you.`];
      if (emailTasks.length) parts.push(`Tasks: ${emailTasks.join('; ')}.`);
      if (emailProjects.length) parts.push(`Projects you now own: ${emailProjects.join('; ')}.`);
      const single = byProject.size === 1 ? [...byProject.keys()][0] : null;
      const what = [emailTasks.length ? plural(emailTasks.length, 'task') : null, emailProjects.length ? plural(emailProjects.length, 'project') : null]
        .filter(Boolean).join(' and ');
      queueNotification(db, {
        personId: to.id,
        projectId: single,
        kind: emailTasks.length ? 'task_assigned' : 'owner_changed',
        subject: `${actor.name} assigned you ${what} from ${from.name}`,
        body: parts.join(' '),
        now,
      });
    }
    return { from, to, tasks: work.tasks.length, projects: work.projects.length, affected: byProject.size };
  });
}
