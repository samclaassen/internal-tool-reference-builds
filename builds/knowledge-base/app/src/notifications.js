// Notifications (section 11): every email is written to the outbox (the notification table) as "queued",
// inside the same transaction as the action that causes it (R17). src/outbox.js sends them after the commit.
//
// Recipient rules, applied to every notification:
// - the recipient is an active person (R15: a deactivated person gets no email);
// - the recipient can still see the card (R2, R13): its collection is visible to them;
// - nobody is emailed about their own action (section 11).
import { randomUUID } from 'node:crypto';
import { canSeeCollection, collectionTeamIds, getCollection, getPerson } from './admin-ops.js';

const settingsByDb = new WeakMap();

/** The app's public address, for the card links in emails (set once by createApp). */
export function configureNotifications(db, { appUrl }) {
  settingsByDb.set(db, { appUrl: String(appUrl || '').replace(/\/+$/, '') });
}

export function appUrlFor(db) {
  return (settingsByDb.get(db) || {}).appUrl || 'http://localhost:3000';
}

export function cardLink(db, number) {
  return `${appUrlFor(db)}/cards/${number}`;
}

const kb = (n) => `KB-${n}`;

/** Can this person receive a notification about this card? (active, can see it, not the actor) */
export function canNotify(db, person, card, actor = null) {
  if (!person || !person.active) return false;
  if (actor && actor.id === person.id) return false;
  if (card.status === 'draft') return false; // drafts never notify anyone
  const collection = getCollection(db, card.collection_id);
  if (!collection) return false;
  return canSeeCollection({ person, visibility: collection.visibility, teamIds: collectionTeamIds(db, collection.id) });
}

/**
 * Write one queued notification, or nothing when the recipient rules say no. Must run inside the action's
 * transaction. Returns the new row's id, or null.
 */
export function queueNotification(db, clock, { kind, to, actor = null, card, subject, body }) {
  const person = typeof to === 'string' ? getPerson(db, to) : to;
  if (!canNotify(db, person, card, actor)) return null;
  const id = randomUUID();
  db.prepare(`INSERT INTO notification (id, kind, person_id, to_email, card_id, subject, body, status, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?)`)
    .run(id, kind, person.id, person.email, card.id, subject, body, clock.nowIso());
  return id;
}

const firstName = (name) => String(name || '').split(/\s+/)[0] || 'there';
const quoted = (card) => `${kb(card.number)} "${card.title}"`;

function letter(db, person, card, paragraphs) {
  return [`Hi ${firstName(person.name)},`, ...paragraphs, `Open the card: ${cardLink(db, card.number)}`].join('\n\n');
}

// ---------- the notifications of section 11 ----------

/** Someone other than the owner published (version 1) or edited (version 2+) a card. */
export function notifyVerifyRequestAfterPublish(db, clock, { actor, owner, card, version, changeNote }) {
  if (!owner) return null;
  const first = version === 1;
  const subject = first
    ? `${actor.name} published ${kb(card.number)} and made you its owner. Please verify it.`
    : `${actor.name} edited ${kb(card.number)}. Please verify it.`;
  const what = first
    ? `${actor.name} published ${quoted(card)} and made you its owner.`
    : `${actor.name} published version ${version} of ${quoted(card)}. What changed: ${changeNote}`;
  return queueNotification(db, clock, {
    kind: 'verify_request', to: owner, actor, card, subject,
    body: letter(db, owner, card, [what, 'The card shows as Unverified until you check it. Open it and click Verify if the answer is right, or edit it.']),
  });
}

/** The owner was changed (R10): the new owner is asked to verify the card. */
export function notifyVerifyRequestAfterOwnerChange(db, clock, { actor, newOwner, card }) {
  return queueNotification(db, clock, {
    kind: 'verify_request', to: newOwner, actor, card,
    subject: `You now own ${kb(card.number)}. Please verify it.`,
    body: letter(db, newOwner, card, [
      `${actor.name} made you the owner of ${quoted(card)}.`,
      'The card shows as Unverified until you check it. Open it and click Verify if the answer is right, or edit it.',
    ]),
  });
}

/** A new version with "Notify followers" ticked: followers except the author (R13). */
export function notifyFollowers(db, clock, { actor, card, version, changeNote }) {
  const followers = db.prepare(`SELECT p.* FROM follow f JOIN person p ON p.id = f.person_id
    WHERE f.card_id = ? ORDER BY f.created_at, p.name`).all(card.id);
  const ids = [];
  for (const person of followers) {
    const id = queueNotification(db, clock, {
      kind: 'card_updated', to: person, actor, card,
      subject: `${kb(card.number)} updated: ${card.title}`,
      body: letter(db, person, card, [
        `${actor.name} published version ${version} of ${quoted(card)}.`,
        `What changed: ${changeNote}`,
        'You get this email because you follow this card. Open it and click Unfollow to stop.',
      ]),
    });
    if (id) ids.push(id);
  }
  return ids;
}

/** A card was flagged: the owner, if active. */
export function notifyFlagged(db, clock, { actor, owner, card, reason }) {
  if (!owner) return null;
  return queueNotification(db, clock, {
    kind: 'flagged', to: owner, actor, card,
    subject: `${actor.name} flagged ${kb(card.number)}: ${card.title}`,
    body: letter(db, owner, card, [
      `${actor.name} flagged ${quoted(card)} as wrong or out of date:`,
      reason,
      'The card shows as Unverified until you deal with it. Edit it to fix the answer, or verify it if it is still right. Either way the flag is resolved.',
    ]),
  });
}

/** Flags resolved by verifying or archiving: each person who flagged. */
export function notifyFlagsResolved(db, clock, { actor, card, flags, how }) {
  const ids = [];
  for (const flag of flags) {
    const person = getPerson(db, flag.person_id);
    if (!person) continue;
    const verb = how === 'archived' ? 'archived' : 'verified';
    const next = how === 'archived'
      ? 'The card is archived, so it no longer appears in search.'
      : 'If it is still wrong, you can flag it again.';
    const id = queueNotification(db, clock, {
      kind: 'flag_resolved', to: person, actor, card,
      subject: `${actor.name} ${verb} ${kb(card.number)} after your flag`,
      body: letter(db, person, card, [
        `${actor.name} ${verb} ${quoted(card)} after your flag:`,
        flag.reason,
        next,
      ]),
    });
    if (id) ids.push(id);
  }
  return ids;
}

/** The scheduled job (section 13): review due soon. */
export function notifyReviewDue(db, clock, { owner, card, dueText }) {
  return queueNotification(db, clock, {
    kind: 'review_due', to: owner, card,
    subject: `${kb(card.number)} needs review by ${dueText}`,
    body: letter(db, owner, card, [
      `${quoted(card)} needs review by ${dueText}.`,
      'Open it and check the answer. Click Verify if it is still right, or edit it.',
    ]),
  });
}

/** The scheduled job (section 13): review overdue. */
export function notifyReviewOverdue(db, clock, { owner, card, dueText }) {
  return queueNotification(db, clock, {
    kind: 'review_overdue', to: owner, card,
    subject: `${kb(card.number)} is overdue for review (due ${dueText})`,
    body: letter(db, owner, card, [
      `${quoted(card)} was due for review on ${dueText}, so it shows as Unverified.`,
      'Open it and check the answer. Click Verify if it is still right, or edit it.',
    ]),
  });
}
