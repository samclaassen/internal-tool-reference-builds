'use strict';
const L = require('./logic');
// Pure rules for R5, R6 and the digest.

// R5: what should happen to a response's follow-up after its score is recorded or changed.
// Returns 'create' | 'cancel' | 'reopen' | 'none'.
function followUpAction(category, existing) {
  if (category === 'detractor') {
    if (!existing) return 'create';
    if (existing.status === 'cancelled') return 'reopen';
    return 'none';
  }
  if (existing && (existing.status === 'open' || existing.status === 'contacted')) return 'cancel';
  return 'none';
}
function dueOn(firstClickedAt, tz) { return L.addBusinessDays(L.localDate(new Date(firstClickedAt), tz), 2); }
// Owner: the account owner if active, otherwise the (first active) admin.
function ownerFor(accountOwnerId, people) {
  const p = people.find((x) => x.id === accountOwnerId && x.active);
  if (p) return p.id;
  const admin = people.filter((x) => x.role === 'admin' && x.active).sort((a, b) => a.name.localeCompare(b.name))[0];
  return admin ? admin.id : null;
}
function alertSubject(contactName, company, score, due) { return `${contactName} (${company}) scored ${score}: follow up by ${L.shortDate(due)}`; }

const CLOSE_STATUSES = ['contacted', 'resolved', 'no_reply'];
// R6: who may move a follow-up, and to what.
function canUpdate(followUp, person) {
  if (!person || !person.active) return false;
  if (followUp.status === 'cancelled') return false;
  return person.role === 'admin' || followUp.owner_id === person.id;
}
function validateUpdate(status, note) {
  if (!CLOSE_STATUSES.includes(status)) return 'Status must be contacted, resolved or no reply.';
  if (!String(note || '').trim()) return 'A note is required.';
  return null;
}
function isOverdue(f, today) { return (f.status === 'open' || f.status === 'contacted') && f.due_on < today; }

// Last week = the Monday-to-Sunday week before the week containing `today` (local dates).
function lastWeek(today) {
  const dow = L.dayOfWeek(today); const sinceMonday = (dow + 6) % 7;
  const thisMonday = L.addDays(today, -sinceMonday);
  return { from: L.addDays(thisMonday, -7), to: L.addDays(thisMonday, -1) };
}
function digestSubject(result, overdue) {
  const score = result.count ? `${result.nps} (${result.count} response${result.count === 1 ? '' : 's'})` : 'No responses';
  return `NPS last week: ${score}, ${overdue} follow-up${overdue === 1 ? '' : 's'} overdue`;
}
// Digest is due on Mondays from 09:00 local time.
function digestTimeReached(parts) { return parts.weekday === 'Mon' && parts.hh >= 9; }

// R7: theme counts = responses per tag.
function themeCounts(responses, tagNames) {
  const m = new Map();
  for (const r of responses) for (const t of new Set(r.tagIds || [])) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].map(([id, count]) => ({ id, name: tagNames[id] || id, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

module.exports = { followUpAction, dueOn, ownerFor, alertSubject, CLOSE_STATUSES, canUpdate, validateUpdate, isOverdue, lastWeek, digestSubject, digestTimeReached, themeCounts };
