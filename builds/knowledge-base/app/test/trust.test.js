// Section 6: trust and the verification score, as pure functions. One test per row of the worked examples,
// the time zone example, and the score with the seed data. Today is Wed 14 Oct 2026 in New York.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTrust, verificationScore, verifiedUntilFor, scoreSummary } from '../src/trust.js';
import { zonedToUtcMs, isoZ } from '../src/time.js';
import { openDb } from '../src/db.js';
import { loadSeed } from '../src/seed.js';
import { trustOf } from '../src/card-ops.js';

const TZ = 'America/New_York';
const TODAY = '2026-10-14';
const at = (date, time = '10:00') => isoZ(zonedToUtcMs(date, time, TZ));

const ben = { name: 'Ben Cho', active: true, canOwn: true };

/** A published, verified card; override what the example changes. */
function card(over = {}) {
  return {
    status: 'published',
    owner: ben,
    collectionName: 'IT & Accounts',
    openFlags: [],
    needsVerification: null,
    needsVerificationByName: '',
    needsVerificationAt: null,
    verifiedAt: at('2026-10-13'),
    verifiedByName: 'Ben Cho',
    verifiedUntil: '2027-01-11',
    reviewIntervalDays: 90,
    today: TODAY,
    timeZone: TZ,
    ...over,
  };
}

test('KB-101: verified Tue 13 Oct at 10:00, every 90 days', () => {
  const t = computeTrust(card());
  assert.equal(t.trust, 'verified');
  assert.equal(t.text, 'Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027');
  assert.equal(t.dueSoon, false);
  // verified_until is the verification date in New York plus 90 days.
  assert.equal(verifiedUntilFor(Date.parse(at('2026-10-13')), 90, TZ), '2027-01-11');
});

test('KB-103: verified Fri 4 Sep, every 30 days, so review was due Sun 4 Oct', () => {
  const verifiedAt = at('2026-09-04');
  const until = verifiedUntilFor(Date.parse(verifiedAt), 30, TZ);
  assert.equal(until, '2026-10-04');
  const t = computeTrust(card({ verifiedAt, verifiedUntil: until, reviewIntervalDays: 30 }));
  assert.equal(t.trust, 'unverified');
  assert.equal(t.rule, 4);
  assert.equal(t.text, 'Review was due Sun 4 Oct.');
});

test('KB-104: verified Mon 3 Aug; Sam published version 2 on Tue 13 Oct', () => {
  const t = computeTrust(card({
    verifiedAt: at('2026-08-03'), verifiedUntil: '2026-11-01',
    needsVerification: 'edited', needsVerificationByName: 'Sam Okafor', needsVerificationAt: at('2026-10-13', '11:30'),
  }));
  assert.equal(t.trust, 'unverified');
  assert.equal(t.rule, 3);
  assert.equal(t.text, 'Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.');
});

test('KB-105: verified Mon 14 Sep; Jo\'s flag open since Mon 12 Oct', () => {
  const ana = { name: 'Ana Lima', active: true, canOwn: true };
  const flag = { personName: 'Jo Park', createdAt: at('2026-10-12'), reason: 'The meal limit changed to $60 in October.' };
  const base = card({ owner: ana, collectionName: 'People & Policies', verifiedAt: at('2026-09-14'), verifiedByName: 'Ana Lima', verifiedUntil: '2026-12-13', openFlags: [flag] });
  const t = computeTrust(base);
  assert.equal(t.trust, 'unverified');
  assert.equal(t.rule, 2);
  assert.equal(t.text, 'Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October.');
  // The oldest open flag is shown, with " (+1 more)" when there are others.
  const later = { personName: 'Tom Bennett', createdAt: at('2026-10-14', '08:00'), reason: 'Is this right?' };
  assert.equal(computeTrust({ ...base, openFlags: [later, flag] }).text, 'Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October. (+1 more)');
});

test('KB-109: verified by Dana Mon 2 Mar, doesn\'t expire', () => {
  const t = computeTrust(card({
    owner: { name: 'Dana Ruiz', active: true, canOwn: true }, collectionName: 'People & Policies',
    verifiedAt: at('2026-03-02'), verifiedByName: 'Dana Ruiz', verifiedUntil: null, reviewIntervalDays: null,
  }));
  assert.equal(t.trust, 'verified');
  assert.equal(t.text, 'Verified by Dana Ruiz on Mon 2 Mar · doesn\'t expire');
  assert.equal(t.dueSoon, false);
  assert.equal(verifiedUntilFor(Date.parse(at('2026-03-02')), null, TZ), null);
});

test('KB-112: owner Kai Brooks is inactive and the card is past its review date; rule 1 wins', () => {
  const t = computeTrust(card({
    owner: { name: 'Kai Brooks', active: false, canOwn: true },
    verifiedAt: at('2026-04-06'), verifiedByName: 'Kai Brooks', verifiedUntil: '2026-10-03', reviewIntervalDays: 180,
    openFlags: [{ personName: 'Jo Park', createdAt: at('2026-10-12'), reason: 'Also flagged.' }],
  }));
  assert.equal(t.trust, 'unverified');
  assert.equal(t.rule, 1);
  assert.equal(t.text, 'Needs a new owner: Kai Brooks is inactive.');
});

test('Rule 1 also covers an owner who is no longer an editor (and not an admin)', () => {
  const t = computeTrust(card({ owner: { name: 'Ben Cho', active: true, canOwn: false } }));
  assert.equal(t.text, 'Needs a new owner: Ben Cho is no longer an editor of IT & Accounts.');
});

test('KB-107: verified Mon 27 Jul, every 90 days, so verified_until is Sun 25 Oct; due soon from Sun 18 Oct', () => {
  const verifiedAt = at('2026-07-27');
  const until = verifiedUntilFor(Date.parse(verifiedAt), 90, TZ);
  assert.equal(until, '2026-10-25');
  const input = card({ owner: { name: 'Rosa Quinn', active: true, canOwn: true }, collectionName: 'Sales playbook', verifiedAt, verifiedByName: 'Rosa Quinn', verifiedUntil: until });
  const t = computeTrust(input);
  assert.equal(t.trust, 'verified');
  assert.equal(t.text, 'Verified by Rosa Quinn on Mon 27 Jul · next review by Sun 25 Oct');
  assert.equal(t.dueSoonFrom, '2026-10-18');
  assert.equal(t.dueSoon, false); // Wed 14 Oct
  assert.equal(computeTrust({ ...input, today: '2026-10-17' }).dueSoon, false);
  assert.equal(computeTrust({ ...input, today: '2026-10-18' }).dueSoon, true);
  assert.equal(computeTrust({ ...input, today: '2026-10-25' }).trust, 'verified'); // due on the day itself
  assert.equal(computeTrust({ ...input, today: '2026-10-26' }).text, 'Review was due Sun 25 Oct.');
});

test('Time zone: a verification at 03:30 UTC on Wed 14 Oct is on Tue 13 Oct in New York; 30 days gives Thu 12 Nov', () => {
  const ms = Date.parse('2026-10-14T03:30:00Z');
  assert.equal(verifiedUntilFor(ms, 30, TZ), '2026-11-12');
  const t = computeTrust(card({ verifiedAt: '2026-10-14T03:30:00Z', verifiedUntil: '2026-11-12', reviewIntervalDays: 30 }));
  assert.equal(t.text, 'Verified by Ben Cho on Tue 13 Oct · next review by Thu 12 Nov');
});

test('The other rule 3 texts: not verified yet, and restored', () => {
  assert.equal(computeTrust(card({ needsVerification: 'not_verified' })).text, 'Not verified yet. Waiting for Ben Cho.');
  assert.equal(computeTrust(card({ needsVerification: 'restored', needsVerificationAt: at('2026-10-14') })).text, 'Restored on Wed 14 Oct. Waiting for Ben Cho to verify.');
  // A restored card stays Unverified even with a review date in the future (section 14).
  assert.equal(computeTrust(card({ needsVerification: 'restored', needsVerificationAt: at('2026-10-14') })).trust, 'unverified');
});

test('Drafts and archived cards have no trust', () => {
  assert.equal(computeTrust(card({ status: 'draft' })).trust, null);
  assert.equal(computeTrust(card({ status: 'archived' })).trust, null);
});

test('Score: whole percentage rounded half up; "–" with no cards', () => {
  assert.deepEqual(verificationScore(6, 10), { verified: 6, total: 10, percent: 60, percentText: '60%' });
  assert.equal(verificationScore(2, 5).percentText, '40%');
  assert.equal(verificationScore(2, 3).percentText, '67%');
  assert.equal(verificationScore(1, 1).percentText, '100%');
  assert.equal(verificationScore(1, 8).percentText, '13%'); // 12.5 rounds half up
  assert.equal(verificationScore(1, 3).percentText, '33%');
  assert.equal(verificationScore(0, 0).percentText, '–');
  assert.equal(scoreSummary(verificationScore(2, 5)), '5 cards · 2 verified (40%)');
  assert.equal(scoreSummary(verificationScore(1, 1)), '1 card · 1 verified (100%)');
});

test('Seed data: every card\'s trust and the score, overall and by collection', () => {
  const db = openDb(':memory:');
  loadSeed(db);
  const expected = {
    101: 'Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027',
    102: 'Verified by Ben Cho on Mon 20 Jul · next review by Sat 16 Jan 2027',
    103: 'Review was due Sun 4 Oct.',
    104: 'Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.',
    105: 'Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October.',
    106: 'Verified by Ana Lima on Thu 8 Jan · next review by Fri 8 Jan 2027',
    107: 'Verified by Rosa Quinn on Mon 27 Jul · next review by Sun 25 Oct',
    108: 'Verified by Ana Lima on Mon 5 Oct · next review by Sat 3 Apr 2027',
    109: 'Verified by Dana Ruiz on Mon 2 Mar · doesn\'t expire',
    110: '',
    111: '',
    112: 'Needs a new owner: Kai Brooks is inactive.',
  };
  const opts = { today: TODAY, timeZone: TZ };
  for (const c of db.prepare('SELECT * FROM card ORDER BY number').all()) {
    assert.equal(trustOf(db, c, opts).text, expected[c.number], `KB-${c.number}`);
  }
  const published = db.prepare("SELECT c.*, col.name AS coll FROM card c JOIN collection col ON col.id = c.collection_id WHERE c.status = 'published'").all();
  const verified = published.filter((c) => trustOf(db, c, opts).trust === 'verified');
  assert.equal(verificationScore(verified.length, published.length).percentText, '60%');
  assert.equal(`${verified.length} of ${published.length}`, '6 of 10');
  const by = (name) => {
    const all = published.filter((c) => c.coll === name);
    return verificationScore(all.filter((c) => trustOf(db, c, opts).trust === 'verified').length, all.length);
  };
  assert.deepEqual([by('IT & Accounts'), by('People & Policies'), by('Sales playbook'), by('Finance')].map((s) => `${s.verified} of ${s.total} (${s.percentText})`),
    ['2 of 5 (40%)', '2 of 3 (67%)', '1 of 1 (100%)', '1 of 1 (100%)']);
  db.close();
});
