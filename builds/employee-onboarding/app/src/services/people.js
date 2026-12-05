import { newId, getSettings } from '../db.js';
import { invalid, notFound } from '../errors.js';
import { parseDate } from '../dates.js';
import { openTasksOwnedBy } from '../rules.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function listPeople(db) {
  return db.prepare(`SELECT p.*, m.name AS manager_name FROM person p LEFT JOIN person m ON m.id = p.manager_id
    ORDER BY p.active DESC, p.name COLLATE NOCASE`).all();
}

export function getPerson(db, id) {
  const p = db.prepare('SELECT p.*, m.name AS manager_name FROM person p LEFT JOIN person m ON m.id = p.manager_id WHERE p.id = ?').get(id);
  if (!p) throw notFound('Not found');
  return p;
}

export function findPersonByEmail(db, email) {
  return db.prepare('SELECT * FROM person WHERE email = ?').get(String(email ?? '').trim().toLowerCase()) ?? null;
}

/** Onboardings (not cancelled or completed) where this person is the new hire. */
function liveOnboardingsAsNewHire(db, personId) {
  return db.prepare(`SELECT * FROM onboarding WHERE new_hire_id = ? AND status IN ('upcoming', 'in_progress')`).all(personId);
}

function clean(db, input, existing) {
  const errors = [];
  const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) errors.push('Enter the person\'s name.');
  else if (name.length > 100) errors.push('Names can be at most 100 characters.');

  const email = String(input.email ?? '').trim().toLowerCase();
  if (!email) errors.push('Enter an email address.');
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.push(`"${email}" is not a valid email address.`);
  else {
    const clash = db.prepare('SELECT name FROM person WHERE email = ? AND id IS NOT ?').get(email, existing?.id ?? null);
    if (clash) errors.push(`${clash.name} already uses ${email}.`);
  }

  const titleRaw = String(input.title ?? '').trim();
  const title = titleRaw || null;
  if (titleRaw.length > 100) errors.push('Titles can be at most 100 characters.');

  const managerId = String(input.manager_id ?? '').trim() || null;
  if (managerId) {
    const m = db.prepare('SELECT * FROM person WHERE id = ?').get(managerId);
    if (!m) errors.push('Choose a manager from the list.');
    else if (existing && m.id === existing.id) errors.push('A person cannot be their own manager.');
    else if (!m.active && managerId !== existing?.manager_id) errors.push(`${m.name} is inactive and cannot be a manager.`);
    else if (existing) {
      // Refuse cycles: walk up from the new manager.
      let cur = m;
      const seen = new Set();
      while (cur && cur.manager_id && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.manager_id === existing.id) { errors.push(`${m.name} reports to ${existing.name}, so ${existing.name} cannot report to them.`); break; }
        cur = db.prepare('SELECT * FROM person WHERE id = ?').get(cur.manager_id);
      }
    }
  }

  const startRaw = String(input.start_date ?? '').trim();
  const startDate = startRaw ? parseDate(startRaw) : null;
  if (startRaw && !startDate) errors.push('Enter the start date as a date (YYYY-MM-DD).');

  const isPeopleTeam = ['1', 'on', 'true'].includes(String(input.is_people_team ?? '')) ? 1 : 0;
  return { value: { name, email, title, manager_id: managerId, start_date: startDate, is_people_team: isPeopleTeam }, errors };
}

/** Validate new-person input without saving it (used by the New onboarding preview). */
export function validatePerson(db, input) {
  return clean(db, input, null);
}

export function createPerson(db, input) {
  const { value, errors } = clean(db, input, null);
  if (errors.length) throw invalid(errors);
  const id = newId('per');
  db.prepare(`INSERT INTO person (id, name, email, title, manager_id, is_people_team, active, start_date) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`)
    .run(id, value.name, value.email, value.title, value.manager_id, value.is_people_team, value.start_date);
  return id;
}

export function updatePerson(db, id, input, actor) {
  const existing = getPerson(db, id);
  const { value, errors } = clean(db, input, existing);
  if (actor && actor.id === id && existing.is_people_team && !value.is_people_team) {
    errors.push('You cannot take yourself off the people team. Ask another people-team member.');
  }
  if ((value.start_date ?? null) !== (existing.start_date ?? null) && liveOnboardingsAsNewHire(db, id).length) {
    errors.push(`${existing.name} has an onboarding, so their start date can only be moved from the onboarding (the people team's Move start date).`);
  }
  if (errors.length) throw invalid(errors);
  db.prepare(`UPDATE person SET name = ?, email = ?, title = ?, manager_id = ?, is_people_team = ?, start_date = ? WHERE id = ?`)
    .run(value.name, value.email, value.title, value.manager_id, value.is_people_team, value.start_date, id);
}

/** R12: refuse deactivation while the person owns open tasks or is a Settings owner. */
export function deactivatePerson(db, id, actor) {
  const p = getPerson(db, id);
  if (!p.active) return;
  const errors = [];
  if (actor && actor.id === id) errors.push('You cannot deactivate yourself.');
  const open = openTasksOwnedBy(db, id);
  if (open.length) {
    const list = open.map((t) => `${t.title} (${t.new_hire_name})`).join('; ');
    errors.push(`Reassign ${p.name}'s ${open.length} open task${open.length === 1 ? '' : 's'} first: ${list}.`);
  }
  const s = getSettings(db);
  if (s?.it_owner_id === id) errors.push(`${p.name} is the IT owner in Admin: Settings. Choose another IT owner first.`);
  if (s?.people_owner_id === id) errors.push(`${p.name} is the people owner in Admin: Settings. Choose another people owner first.`);
  if (errors.length) throw invalid(errors);
  db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(id);
}

export function activatePerson(db, id) {
  getPerson(db, id);
  db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(id);
}
