import { getSettings } from '../db.js';
import { invalid } from '../errors.js';
import { isValidTimeZone } from '../dates.js';

/** Admin: Settings. R12: IT owner and people owner must be active people. */
export function updateSettings(db, input) {
  const errors = [];
  const company = String(input.company_name ?? '').trim();
  if (!company) errors.push('Enter the company name.');
  else if (company.length > 100) errors.push('The company name can be at most 100 characters.');

  const tz = String(input.time_zone ?? '').trim();
  if (!isValidTimeZone(tz)) errors.push(`"${tz}" is not a time zone. Use a name like America/New_York.`);

  const activePerson = (id) => (id ? db.prepare('SELECT * FROM person WHERE id = ?').get(id) : null);
  const it = activePerson(String(input.it_owner_id ?? ''));
  if (!it) errors.push('Choose the IT owner.');
  else if (!it.active) errors.push(`${it.name} is inactive. The IT owner must be an active person.`);
  const people = activePerson(String(input.people_owner_id ?? ''));
  if (!people) errors.push('Choose the people owner.');
  else if (!people.active) errors.push(`${people.name} is inactive. The people owner must be an active person.`);

  const hourRaw = String(input.digest_hour ?? '').trim();
  const hour = Number(hourRaw);
  if (!/^\d{1,2}$/.test(hourRaw) || hour < 0 || hour > 23) errors.push('The digest hour must be a whole hour from 0 to 23.');

  if (errors.length) throw invalid(errors);
  const canonicalTz = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  db.prepare(`UPDATE settings SET company_name = ?, time_zone = ?, it_owner_id = ?, people_owner_id = ?, digest_hour = ? WHERE id = 1`)
    .run(company, canonicalTz, it.id, people.id, hour);
  return getSettings(db);
}
