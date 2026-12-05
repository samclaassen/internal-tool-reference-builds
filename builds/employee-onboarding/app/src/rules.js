// Shared business vocabulary and rules used by the seed and the screens.

export const ROLES = ['manager', 'it', 'people', 'buddy', 'new_hire'];
export const ROLE_LABELS = {
  manager: 'Manager',
  it: 'IT',
  people: 'People team',
  buddy: 'Buddy',
  new_hire: 'New hire',
};
export const KIND_LABELS = { base: 'Base template', add_on: 'Add-on' };
export const STATUS_LABELS = { upcoming: 'Upcoming', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };

/** R3: resolve a task owner from its role. Returns a Person id or null when missing. */
export function resolveOwner(role, { newHireId, managerId, buddyId }, settings) {
  switch (role) {
    case 'manager': return managerId ?? null;
    case 'it': return settings?.it_owner_id ?? null;
    case 'people': return settings?.people_owner_id ?? null;
    case 'buddy': return buddyId ?? null;
    case 'new_hire': return newHireId ?? null;
    default: return null;
  }
}

/** R9: the status of a not-cancelled, not-completed onboarding on a given day. */
export function statusForStart(startDate, today) {
  return startDate > today ? 'upcoming' : 'in_progress';
}

/** R1: open, on an upcoming or in-progress onboarding, and due before today (due today is not overdue). */
export function isOverdue(task, onboardingStatus, today) {
  return task.status === 'open' && ['upcoming', 'in_progress'].includes(onboardingStatus) && task.due_date < today;
}

/** Screen 3 groups, by offset from the start date. */
export const TASK_GROUPS = [
  { key: 'before', label: 'Before day one' },
  { key: 'day_one', label: 'Day one' },
  { key: 'first_week', label: 'First week' },
  { key: 'first_90', label: 'First 90 days' },
];
export function taskGroup(offsetDays) {
  const n = Number(offsetDays);
  if (n < 0) return 'before';
  if (n === 0) return 'day_one';
  if (n <= 6) return 'first_week';
  return 'first_90';
}

export const TASK_STATUS_LABELS = { open: 'Open', done: 'Done', skipped: 'Skipped' };

export const plural = (n, word, pluralWord = word + 's') => `${n} ${n === 1 ? word : pluralWord}`;

/** "-10 days", "0 (start date)", "+4 days" */
export function formatOffset(n) {
  n = Number(n);
  if (n === 0) return '0 (start date)';
  const abs = Math.abs(n);
  return `${n < 0 ? '-' : '+'}${abs} day${abs === 1 ? '' : 's'}`;
}

/** Open tasks that block deactivation (R12): open tasks on upcoming or in-progress onboardings. */
export function openTasksOwnedBy(db, personId) {
  return db.prepare(`
    SELECT t.id, t.title, t.due_date, p.name AS new_hire_name
    FROM task t JOIN onboarding o ON o.id = t.onboarding_id JOIN person p ON p.id = o.new_hire_id
    WHERE t.owner_id = ? AND t.status = 'open' AND o.status IN ('upcoming', 'in_progress')
    ORDER BY t.due_date, t.rowid`).all(personId);
}
