// Section 13: the daily digest, as pure functions (no database, no clock).
//
// Only active projects count (on hold, cancelled and Live are left out, R18). Each task appears
// at most once per digest, in the first section that claims it:
//   Overdue              your open tasks in their project's current stage, due before today
//   Due today            your open tasks in their project's current stage, due today
//   On your projects     other overdue tasks (any stage) on projects you own, with their owner
//   Late across the team (admins only) tasks 3+ days overdue on any project, not listed above

import { diffDays, formatLongDate } from './dates.js';
import { stageIndex } from './projects.js';

export const LATE_DAYS = 3;
export const SECTIONS = [
  ['overdue', 'Overdue'],
  ['dueToday', 'Due today'],
  ['onYourProjects', 'On your projects'],
  ['lateAcrossTeam', 'Late across the team'],
];

const firstName = (name) => String(name || '').split(' ')[0];

/**
 * input: { people (all), projects (all), tasks (all), today }
 * Returns one entry per active person, in the order of `people`:
 *   { person, overdue, dueToday, onYourProjects, lateAcrossTeam, count }
 * Each item: { task_id, project_id, title, client_name, project_name, label, owner_id, owner_name, days_overdue }.
 */
export function buildDigests({ people, projects, tasks, today }) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const live = projects.filter((p) => p.status === 'active' && p.stage !== 'live');
  const projectById = new Map(live.map((p) => [p.id, p]));
  // "Title · Client" as in section 13; add the project name when a client has more than one project.
  const perClient = new Map();
  for (const p of projects.filter((x) => x.status !== 'cancelled')) {
    const k = p.client_name.toLowerCase();
    perClient.set(k, (perClient.get(k) || 0) + 1);
  }
  const where = (p) => (perClient.get(p.client_name.toLowerCase()) > 1 ? `${p.client_name} · ${p.name}` : p.client_name);

  const open = tasks
    .filter((t) => t.status === 'open' && projectById.has(t.project_id))
    .map((t) => {
      const p = projectById.get(t.project_id);
      return {
        task: t,
        project: p,
        current: t.stage === p.stage,
        days: diffDays(today, t.due_date),
        item: {
          task_id: t.id,
          project_id: p.id,
          title: t.title,
          client_name: p.client_name,
          project_name: p.name,
          label: `${t.title} · ${where(p)}`,
          owner_id: t.owner_id,
          owner_name: byId.get(t.owner_id)?.name ?? 'Unknown',
          days_overdue: Math.max(0, diffDays(today, t.due_date)),
        },
      };
    })
    .sort((a, b) => a.task.due_date.localeCompare(b.task.due_date)
      || a.project.client_name.localeCompare(b.project.client_name, 'en', { sensitivity: 'base' })
      || a.project.name.localeCompare(b.project.name, 'en', { sensitivity: 'base' })
      || stageIndex(a.task.stage) - stageIndex(b.task.stage)
      || a.task.position - b.task.position);
  const overdueAll = open.filter((o) => o.days > 0);

  return people.filter((p) => p.active).map((person) => {
    const listed = new Set();
    const take = (rows) => rows.filter((o) => !listed.has(o.task.id)).map((o) => {
      listed.add(o.task.id);
      return o.item;
    });
    const overdue = take(open.filter((o) => o.task.owner_id === person.id && o.current && o.days > 0));
    const dueToday = take(open.filter((o) => o.task.owner_id === person.id && o.current && o.days === 0));
    const onYourProjects = take(overdueAll.filter((o) => o.project.owner_id === person.id));
    const lateAcrossTeam = person.is_admin ? take(overdueAll.filter((o) => o.days >= LATE_DAYS)) : [];
    return {
      person,
      overdue,
      dueToday,
      onYourProjects,
      lateAcrossTeam,
      count: overdue.length + dueToday.length + onYourProjects.length + lateAcrossTeam.length,
    };
  });
}

function days(n) {
  return `${n} ${n === 1 ? 'day' : 'days'}`;
}

/** One line per item, in the section 13 wording. */
export function itemLine(section, item) {
  if (section === 'overdue') return `${item.label} (${days(item.days_overdue)})`;
  if (section === 'dueToday') return item.label;
  return `${item.label} (${firstName(item.owner_name)}, ${days(item.days_overdue)})`;
}

/** Subject and plain-text body of one digest. Empty sections are left out. */
export function formatDigest(digest, today) {
  const counts = [];
  if (digest.overdue.length) counts.push(`${digest.overdue.length} overdue`);
  if (digest.dueToday.length) counts.push(`${digest.dueToday.length} due today`);
  const others = digest.onYourProjects.length + digest.lateAcrossTeam.length;
  if (others) counts.push(`${others} to watch`);
  const lines = [`Hi ${firstName(digest.person.name)}, here is your onboarding digest for ${formatLongDate(today)}.`];
  for (const [key, title] of SECTIONS) {
    if (!digest[key].length) continue;
    lines.push('', title, ...digest[key].map((it) => `- ${itemLine(key, it)}`));
  }
  return { subject: `Daily digest for ${formatLongDate(today)}: ${counts.join(', ')}`, body: lines.join('\n') };
}
