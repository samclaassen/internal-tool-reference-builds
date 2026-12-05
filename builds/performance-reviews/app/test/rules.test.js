'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../lib/rules');
const { TEMPLATE_QUESTIONS } = require('../lib/seed');

const SELF_QS = rules.questionsFor(TEMPLATE_QUESTIONS, 'self');
const long = (s) => s.padEnd(25, '.');

test('rating labels and final rating (section 6)', () => {
  assert.equal(rules.ratingText({ id: 'quality' }, 4), '4, Strong');
  assert.equal(rules.ratingText({ id: 'overall' }, 3), '3, Meets expectations');
  assert.equal(rules.finalRating({ overall_rating: 4, calibrated_rating: 3 }), 3);
  assert.equal(rules.finalRating({ overall_rating: 4, calibrated_rating: null }), 4);
  assert.equal(rules.finalRating({ overall_rating: null, calibrated_rating: null }), null);
});

test('questionsFor picks the right audience per section', () => {
  assert.deepEqual(SELF_QS.map((q) => q.id), ['went_well', 'do_better', 'quality', 'collaboration', 'ownership']);
  assert.deepEqual(rules.questionsFor(TEMPLATE_QUESTIONS, 'manager').map((q) => q.id), ['went_well', 'do_better', 'quality', 'collaboration', 'ownership', 'overall']);
  assert.deepEqual(rules.questionsFor(TEMPLATE_QUESTIONS, 'peer').map((q) => q.id), ['peer_keep', 'peer_differently']);
  assert.equal(rules.peerQuestionText('What should {name} keep doing?', 'Ivy Tan'), 'What should Ivy keep doing?');
});

test('R3: submitting with an empty required answer is refused', () => {
  const { errors } = rules.validateAnswers(SELF_QS, { went_well: long('a'), quality: '4', collaboration: '3', ownership: '4' }, { submit: true });
  assert.deepEqual(errors.map((e) => e.questionId), ['do_better']);
});

test('R3: text answers need 20 to 4,000 characters on submit', () => {
  const base = { do_better: long('b'), quality: '4', collaboration: '3', ownership: '4' };
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, went_well: 'x'.repeat(19) }, { submit: true }).errors.length, 1);
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, went_well: 'x'.repeat(20) }, { submit: true }).errors.length, 0);
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, went_well: 'x'.repeat(4000) }, { submit: true }).errors.length, 0);
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, went_well: 'x'.repeat(4001) }, { submit: true }).errors.length, 1);
  // Whitespace does not count toward the minimum.
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, went_well: '   ' + 'x'.repeat(10) + '            ' }, { submit: true }).errors.length, 1);
});

test('R3: ratings must be whole numbers 1 to 5', () => {
  const base = { went_well: long('a'), do_better: long('b'), collaboration: '3', ownership: '4' };
  for (const bad of ['0', '6', '3.5', 'abc', '-1']) {
    assert.equal(rules.validateAnswers(SELF_QS, { ...base, quality: bad }, { submit: true }).errors.length, 1, bad);
    assert.equal(rules.validateAnswers(SELF_QS, { ...base, quality: bad }, { submit: false }).errors.length, 1, bad);
  }
  assert.equal(rules.validateAnswers(SELF_QS, { ...base, quality: '5' }, { submit: true }).errors.length, 0);
});

test('drafts may be incomplete but not over the limit', () => {
  assert.equal(rules.validateAnswers(SELF_QS, { went_well: 'short' }, { submit: false }).errors.length, 0);
  assert.equal(rules.validateAnswers(SELF_QS, { went_well: 'x'.repeat(4001) }, { submit: false }).errors.length, 1);
});

// ---------- R2 visibility ----------
const people = {
  ivy: { id: 'p_ivy', role: 'member', active: 1 },
  marcus: { id: 'p_marcus', role: 'member', active: 1 },
  hannah: { id: 'p_hannah', role: 'admin', active: 1 },
  kai: { id: 'p_kai', role: 'member', active: 1 },
  dan: { id: 'p_dan', role: 'member', active: 1 },
};
const cycle = { share_peer_feedback: 1, peer_min_for_sharing: 2 };
const review = (o = {}) => ({ employee_id: 'p_ivy', manager_id: 'p_marcus', self_status: 'submitted', manager_status: 'not_started', released_at: null, ...o });

test('R2: the employee always sees their own self review, never calibration', () => {
  const v = rules.visibility(review({ self_status: 'draft' }), people.ivy, cycle);
  assert.equal(v.canOpen, true);
  assert.equal(v.selfSection, true);
  assert.equal(v.calibration, false);
  assert.equal(v.managerSection, false);
  assert.equal(v.finalRating, false);
});

test('R2: manager sees the self review only once submitted', () => {
  assert.equal(rules.visibility(review({ self_status: 'draft' }), people.marcus, cycle).selfSection, false);
  assert.equal(rules.visibility(review({ self_status: 'not_started' }), people.marcus, cycle).selfSection, false);
  assert.equal(rules.visibility(review({ self_status: 'submitted' }), people.marcus, cycle).selfSection, true);
});

test('R2: admin sees self and manager sections only once submitted', () => {
  const v1 = rules.visibility(review({ self_status: 'draft', manager_status: 'draft' }), people.hannah, cycle);
  assert.equal(v1.canOpen, true);
  assert.equal(v1.selfSection, false);
  assert.equal(v1.managerSection, false);
  const v2 = rules.visibility(review({ manager_status: 'submitted' }), people.hannah, cycle);
  assert.equal(v2.selfSection, true);
  assert.equal(v2.managerSection, true);
  assert.equal(v2.calibration, true);
});

test('R2: other managers, skip-level managers and peers cannot open the review', () => {
  assert.equal(rules.visibility(review(), people.kai, cycle).canOpen, false);
  assert.equal(rules.visibility(review(), people.dan, cycle).canOpen, false); // Dan is Marcus's manager (skip-level for Ivy)
  const asPeer = rules.visibility(review(), people.kai, cycle, { isPeer: true });
  assert.equal(asPeer.canOpen, false);
  assert.equal(asPeer.peerOwn, true);
  assert.equal(asPeer.selfSection, false);
});

test('R2: an admin viewing their own review gets the employee column', () => {
  const v = rules.visibility(review({ employee_id: 'p_hannah', manager_id: 'p_dan', manager_status: 'submitted' }), people.hannah, cycle);
  assert.equal(v.role, 'employee');
  assert.equal(v.managerSection, false);
  assert.equal(v.calibration, false);
});

test('R2: after release the employee sees peer feedback only if shared and enough peers submitted', () => {
  const rel = review({ released_at: '2026-11-12T15:00:00Z', manager_status: 'submitted' });
  assert.equal(rules.visibility(rel, people.ivy, cycle, { peerSubmittedCount: 1 }).peerSharedAnonymous, false);
  assert.equal(rules.visibility(rel, people.ivy, cycle, { peerSubmittedCount: 2 }).peerSharedAnonymous, true);
  assert.equal(rules.visibility(rel, people.ivy, { ...cycle, share_peer_feedback: 0 }, { peerSubmittedCount: 3 }).peerSharedAnonymous, false);
  const v = rules.visibility(rel, people.ivy, cycle, { peerSubmittedCount: 2 });
  assert.equal(v.managerSection, true);
  assert.equal(v.finalRating, true);
  assert.equal(v.calibration, false);
  assert.equal(v.peerAllNamed, false);
});

test('messages use names and pronouns', () => {
  assert.equal(rules.selfNotSubmittedMessage({ name: 'Leo Grant', pronouns: 'he' }), "Leo hasn't submitted his self review yet.");
  assert.equal(rules.selfNotSubmittedMessage({ name: 'Ella Ford', pronouns: 'she' }), "Ella hasn't submitted her self review yet.");
  assert.equal(rules.selfNotSubmittedMessage({ name: 'Sam Lee', pronouns: 'they' }), "Sam hasn't submitted their self review yet.");
  assert.match(rules.refusalMessage({ name: 'Ivy Tan' }), /neither Ivy Tan's manager nor an admin/);
});

// ---------- R1 launch ----------
test('R1: launch includes active people with a manager who started on or before the cutoff', () => {
  const ps = [
    { id: 'a', active: 1, manager_id: null, start_date: '2020-01-01' },
    { id: 'b', active: 1, manager_id: 'a', start_date: '2026-09-30' },
    { id: 'c', active: 1, manager_id: 'a', start_date: '2026-10-01' },
    { id: 'd', active: 0, manager_id: 'a', start_date: '2020-01-01' },
  ];
  assert.deepEqual(rules.eligibleForLaunch(ps, '2026-09-30').map((p) => p.id), ['b']);
});

test('launch date order: self < peer <= manager < release', () => {
  const ok = { self_due: '2026-10-22', peer_due: '2026-10-29', manager_due: '2026-11-05', release_on: '2026-11-12' };
  assert.deepEqual(rules.validateCycleDateOrder(ok), []);
  assert.deepEqual(rules.validateCycleDateOrder({ ...ok, peer_due: '2026-11-05' }), []); // equal allowed
  assert.equal(rules.validateCycleDateOrder({ ...ok, peer_due: '2026-10-22' }).length, 1);
  assert.equal(rules.validateCycleDateOrder({ ...ok, peer_due: '2026-11-06' }).length, 1);
  assert.equal(rules.validateCycleDateOrder({ ...ok, release_on: '2026-11-05' }).length, 1);
});

test('selfEditState: only the employee, only while open and unsubmitted', () => {
  const c = { status: 'active' };
  assert.equal(rules.selfEditState(review({ self_status: 'draft' }), c, people.ivy).ok, true);
  assert.equal(rules.selfEditState(review({ self_status: 'draft' }), c, people.marcus).ok, false);
  assert.equal(rules.selfEditState(review({ self_status: 'draft' }), c, people.hannah).ok, false);
  assert.equal(rules.selfEditState(review({ self_status: 'submitted' }), c, people.ivy).ok, false);
  assert.equal(rules.selfEditState(review({ self_status: 'draft' }), { status: 'closed' }, people.ivy).ok, false);
  assert.equal(rules.selfEditState(review({ self_status: 'draft', released_at: 'x' }), c, people.ivy).ok, false);
});

test('template validation requires a required manager Overall rating question', () => {
  assert.deepEqual(rules.validateQuestions(TEMPLATE_QUESTIONS), []);
  assert.ok(rules.validateQuestions(TEMPLATE_QUESTIONS.filter((q) => q.id !== 'overall')).length > 0);
  assert.ok(rules.validateQuestions([...TEMPLATE_QUESTIONS, { ...TEMPLATE_QUESTIONS[0] }]).some((e) => /twice/.test(e)));
});

// ---------- Phase 2: peers (R5, section 7) ----------
const { parseLocalDateTime } = require('../lib/time');
const peerCycle = { status: 'active', peer_due: '2026-10-29' };
const at = (s) => parseLocalDateTime(s);

test('R5: the peer window ends at 23:59 on peer_due (America/Chicago)', () => {
  assert.equal(rules.peerWindowState(review(), peerCycle, at('2026-10-29T23:59')).ok, true);
  const closed = rules.peerWindowState(review(), peerCycle, at('2026-10-30T00:00'));
  assert.equal(closed.ok, false);
  assert.equal(closed.closed, true);
  assert.equal(closed.reason, 'Peer feedback closed at the end of Thu Oct 29.');
  assert.equal(rules.peerWindowState(review(), { ...peerCycle, status: 'closed' }, at('2026-10-15T10:00')).ok, false);
  assert.equal(rules.peerWindowState(review({ released_at: 'x' }), peerCycle, at('2026-10-15T10:00')).ok, false);
});

test('R5: only approved peers may write, and not after submitting or declining', () => {
  const now = at('2026-10-20T10:00');
  assert.equal(rules.peerEditState({ status: 'approved' }, review(), peerCycle, now).ok, true);
  for (const s of ['proposed', 'declined']) assert.match(rules.peerEditState({ status: s }, review(), peerCycle, now).reason, /Only approved peers/);
  assert.equal(rules.peerEditState(undefined, review(), peerCycle, now).ok, false);
  assert.match(rules.peerEditState({ status: 'submitted' }, review(), peerCycle, now).reason, /read-only/);
  assert.match(rules.peerEditState({ status: 'peer_declined' }, review(), peerCycle, now).reason, /declined/);
  assert.equal(rules.peerEditState({ status: 'approved' }, review(), peerCycle, at('2026-10-30T08:00')).ok, false);
});

test('propose peers: 1 to 3 active people, not yourself and not your manager', () => {
  const rv = review();
  const P = (id, name, active = 1) => ({ id, name, active });
  const people = [P('p_kai', 'Kai Moore'), P('p_leo', 'Leo Grant'), P('p_ella', 'Ella Ford'), P('p_sofia', 'Sofia Ruiz'), P('p_nate', 'Nate Bell', 0), P('p_ivy', 'Ivy Tan'), P('p_marcus', 'Marcus Webb')];
  const v = (ids, existing = []) => rules.validateProposal({ review: rv, chosenIds: ids, candidates: ids.map((id) => people.find((p) => p.id === id)), existing });
  assert.deepEqual(v(['p_kai']), []);
  assert.deepEqual(v(['p_kai', 'p_leo', 'p_ella']), []);
  assert.match(v([]).join(' '), /at least one/);
  assert.match(v(['p_kai', 'p_leo', 'p_ella', 'p_sofia']).join(' '), /at most 3/);
  assert.match(v(['p_ivy']).join(' '), /yourself/);
  assert.match(v(['p_marcus']).join(' '), /is your manager/);
  assert.match(v(['p_nate']).join(' '), /not active/);
  assert.match(v(['p_kai', 'p_kai']).join(' '), /only once/);
  assert.match(v(['p_ghost']).join(' '), /does not exist/);
  // Existing requests use slots, except those the manager declined.
  const existing = [{ peer_id: 'p_kai', status: 'approved' }, { peer_id: 'p_leo', status: 'peer_declined' }, { peer_id: 'p_ella', status: 'declined' }];
  assert.deepEqual(v(['p_sofia'], existing), []);
  assert.match(v(['p_sofia', 'p_dan'], existing).join(' '), /propose 1 more/);
  assert.match(v(['p_kai'], existing).join(' '), /already one of your peers/);
  assert.match(v(['p_ella'], existing).join(' '), /declined by your manager/);
});

test('decline reasons are required and at most 500 characters', () => {
  assert.equal(rules.validateReason('  ').error, 'Give a reason.');
  assert.equal(rules.validateReason(undefined).error, 'Give a reason.');
  assert.equal(rules.validateReason('Not on the project.').error, null);
  assert.equal(rules.validateReason(' Not on the project. ').reason, 'Not on the project.');
  assert.equal(rules.validateReason('x'.repeat(500)).error, null);
  assert.match(rules.validateReason('x'.repeat(501)).error, /at most 500/);
});
