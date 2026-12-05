// Trust and the verification score (section 6). Pure functions: no database, no clock.
// The caller passes in everything, including today's date and the team time zone (R12: computed every
// time it is shown, never stored).
import { addDays, formatDate, localDate } from './time.js';

/**
 * The review date set when a card is verified: the date of verified_at in the team time zone plus the
 * interval, or null when the card doesn't expire.
 * Section 6: 03:30 UTC on Wed 14 Oct is Tue 13 Oct in New York, so 30 days later is Thu 12 Nov.
 */
export function verifiedUntilFor(verifiedAtMs, reviewIntervalDays, timeZone) {
  if (!reviewIntervalDays) return null;
  return addDays(localDate(verifiedAtMs, timeZone), reviewIntervalDays);
}

/**
 * Trust of one card (section 6). The first rule that matches gives Unverified and its reason.
 *
 * input:
 *   status                      'draft' | 'published' | 'archived'
 *   owner                       { name, active, canOwn } (canOwn: an editor of the collection or an admin) or null
 *   collectionName
 *   openFlags                   [{ personName, createdAt (UTC ISO), reason }] (any order; the oldest is used)
 *   needsVerification           null | 'not_verified' | 'edited' | 'restored'
 *   needsVerificationByName     who edited / restored (for "Edited by …")
 *   needsVerificationAt         UTC ISO
 *   verifiedAt (UTC ISO), verifiedByName, verifiedUntil ('YYYY-MM-DD' | null), reviewIntervalDays (number | null)
 *   today ('YYYY-MM-DD' in the team zone), timeZone
 *
 * returns { trust: 'verified' | 'unverified' | null, rule: 1..4 | null, text, dueSoon, dueSoonFrom }
 * Drafts and archived cards have no trust (trust null, text '').
 */
export function computeTrust(input) {
  const { status, owner, collectionName, today, timeZone } = input;
  const none = { trust: null, rule: null, text: '', dueSoon: false, dueSoonFrom: null };
  if (status !== 'published') return none;

  const day = (iso) => formatDate(localDate(Date.parse(iso), timeZone), today);
  const unverified = (rule, text) => ({ trust: 'unverified', rule, text, dueSoon: false, dueSoonFrom: null });
  const ownerName = owner ? owner.name : 'its owner';

  // Rule 1: the owner is inactive, or no longer an editor of the collection (and not an admin).
  if (!owner) return unverified(1, 'Needs a new owner: it has no owner.');
  if (!owner.active) return unverified(1, `Needs a new owner: ${owner.name} is inactive.`);
  if (!owner.canOwn) return unverified(1, `Needs a new owner: ${owner.name} is no longer an editor of ${collectionName}.`);

  // Rule 2: an open flag (the oldest; " (+1 more)" when there are others).
  const flags = [...(input.openFlags || [])].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  if (flags.length) {
    const f = flags[0];
    const more = flags.length > 1 ? ` (+${flags.length - 1} more)` : '';
    return unverified(2, `Flagged by ${f.personName} on ${day(f.createdAt)}: ${f.reason}${more}`);
  }

  // Rule 3: needs_verification is set.
  switch (input.needsVerification) {
    case 'edited':
      return unverified(3, `Edited by ${input.needsVerificationByName} on ${day(input.needsVerificationAt)}. Waiting for ${ownerName} to verify.`);
    case 'not_verified':
      return unverified(3, `Not verified yet. Waiting for ${ownerName}.`);
    case 'restored':
      return unverified(3, `Restored on ${day(input.needsVerificationAt)}. Waiting for ${ownerName} to verify.`);
    default:
      break;
  }
  // A published card that was never verified (not reachable through the app's actions) counts as not verified yet.
  if (!input.verifiedAt) return unverified(3, `Not verified yet. Waiting for ${ownerName}.`);

  // Rule 4: the card has an interval and today is after verified_until.
  const interval = input.reviewIntervalDays || null;
  if (interval && input.verifiedUntil && today > input.verifiedUntil) {
    return unverified(4, `Review was due ${formatDate(input.verifiedUntil, today)}.`);
  }

  // Verified.
  let text = `Verified by ${input.verifiedByName} on ${day(input.verifiedAt)}`;
  if (!interval) text += ' · doesn\'t expire';
  else if (input.verifiedUntil) text += ` · next review by ${formatDate(input.verifiedUntil, today)}`;
  const dueSoonFrom = interval && input.verifiedUntil ? addDays(input.verifiedUntil, -7) : null;
  return { trust: 'verified', rule: null, text, dueSoon: !!dueSoonFrom && today >= dueSoonFrom, dueSoonFrom };
}

/**
 * Verification score of a set of published cards: verified ÷ all, as a whole percentage rounded half up,
 * floor((200 × verified + total) ÷ (2 × total)). With no cards the percentage is null and shown as "–".
 */
export function verificationScore(verified, total) {
  if (!total) return { verified: 0, total: 0, percent: null, percentText: '–' };
  const percent = Math.floor((200 * verified + total) / (2 * total));
  return { verified, total, percent, percentText: `${percent}%` };
}

/** "5 cards · 2 verified (40%)" (section 10, screen 3). */
export function scoreSummary({ verified, total, percentText }) {
  return `${total} ${total === 1 ? 'card' : 'cards'} · ${verified} verified (${percentText})`;
}
