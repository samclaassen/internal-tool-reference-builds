'use strict';
// Phase 3 pure rules: R4, R6, R7, R8 and reopening.
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../lib/rules');
const { parseLocalDateTime } = require('../lib/time');

const at = (s) => parseLocalDateTime(s);
const cycle = { status: 'active', self_due: '2026-10-22', peer_due: '2026-10-29', manager_due: '2026-11-05', release_on: '2026-11-12' };
const leo = { name: 'Leo Grant', pronouns: 'he' };
const marcus = { id: 'p_marcus', role: 'member', active: 1 };
const review = (o = {}) => ({ id: 'r', employee_id: 'p_leo', manager_id: 'p_marcus', self_status: 'draft', manager_status: 'draft', overall_rating: null, calibrated_rating: null, released_at: null, acknowledged_at: null, ...o });

test('R4 message and order', () => {
  assert.equal(rules.managerOrderMessage(leo, cycle), "Leo hasn't submitted his self review. You can submit after Oct 22.");
  assert.equal(rules.managerOrderState(review(), cycle, leo, at('2026-10-15T10:00')).ok, false);
  assert.equal(rules.managerOrderState(review(), cycle, leo, at('2026-10-22T23:58')).ok, false);
  assert.equal(rules.managerOrderState(review(), cycle, leo, at('2026-10-23T00:00')).ok, true);
  assert.equal(rules.managerOrderState(review({ self_status: 'submitted' }), cycle, leo, at('2026-10-15T10:00')).ok, true);
});

test('manager edit state: only the manager, open cycle, until submitted, never after release or acknowledgement', () => {
  assert.equal(rules.managerEditState(review(), cycle, marcus).ok, true);
  assert.equal(rules.managerEditState(review(), cycle, { id: 'p_hannah', role: 'admin', active: 1 }).ok, false);
  assert.equal(rules.managerEditState(review({ manager_status: 'submitted' }), cycle, marcus).ok, false);
  assert.equal(rules.managerEditState(review({ released_at: 'x' }), cycle, marcus).ok, false);
  assert.equal(rules.managerEditState(review({ acknowledged_at: 'x' }), cycle, marcus).ok, false);
  assert.equal(rules.managerEditState(review(), { ...cycle, status: 'closed' }, marcus).ok, false);
});

test('R6: calibration state and validation', () => {
  assert.equal(rules.calibrationState(review(), cycle, leo).ok, false);
  const sub = review({ manager_status: 'submitted', overall_rating: 4 });
  assert.equal(rules.calibrationState(sub, cycle, leo).ok, true);
  assert.equal(rules.calibrationState({ ...sub, released_at: 'x' }, cycle, leo).ok, false);
  const ok = rules.validateCalibration(sub, leo, { rating: '3', reason: 'A reason long enough.' });
  assert.deepEqual([ok.rating, ok.errors.length], [3, 0]);
  assert.equal(rules.validateCalibration(sub, leo, { rating: '3', reason: '123456789' }).errors.length, 1); // 9 chars
  assert.equal(rules.validateCalibration(sub, leo, { rating: '3', reason: '1234567890' }).errors.length, 0); // 10 chars
  assert.equal(rules.validateCalibration(sub, leo, { rating: '3', reason: 'x'.repeat(500) }).errors.length, 0);
  assert.equal(rules.validateCalibration(sub, leo, { rating: '3', reason: 'x'.repeat(501) }).errors.length, 1);
  assert.equal(rules.validateCalibration(sub, leo, { rating: '4', reason: 'A reason long enough.' }).errors.length, 1); // unchanged
  assert.equal(rules.validateCalibration(sub, leo, { rating: '0', reason: 'A reason long enough.' }).errors.length, 1);
  assert.equal(rules.validateCalibration(sub, leo, { rating: '2.5', reason: 'A reason long enough.' }).errors.length, 1);
});

test('reopen state: self or manager, submitted, before release', () => {
  const r = review({ self_status: 'submitted', manager_status: 'submitted' });
  assert.equal(rules.reopenState(r, cycle, 'self').ok, true);
  assert.equal(rules.reopenState(r, cycle, 'manager').ok, true);
  assert.equal(rules.reopenState(r, cycle, 'peer').ok, false);
  assert.equal(rules.reopenState(review(), cycle, 'self').ok, false);
  assert.equal(rules.reopenState({ ...r, released_at: 'x' }, cycle, 'self').ok, false);
});

test('R7: release on or after release_on, for submitted manager sections, once', () => {
  const sub = review({ manager_status: 'submitted', overall_rating: 4 });
  assert.equal(rules.releaseState(sub, cycle, leo, at('2026-11-11T23:59')).ok, false);
  assert.equal(rules.releaseState(sub, cycle, leo, at('2026-11-12T00:00')).ok, true);
  assert.equal(rules.releaseState(review(), cycle, leo, at('2026-11-12T09:00')).ok, false);
  assert.equal(rules.releaseState({ ...sub, released_at: 'x' }, cycle, leo, at('2026-11-12T09:00')).ok, false);
  assert.equal(rules.releaseState(sub, { ...cycle, status: 'closed' }, leo, at('2026-11-12T09:00')).ok, false);
});

test('R8: acknowledgement state and comment', () => {
  const ivyViewer = { id: 'p_leo' };
  assert.equal(rules.acknowledgeState(review(), ivyViewer, leo).ok, false);
  assert.equal(rules.acknowledgeState(review({ released_at: 'x' }), ivyViewer, leo).ok, true);
  assert.equal(rules.acknowledgeState(review({ released_at: 'x' }), marcus, leo).ok, false);
  assert.equal(rules.acknowledgeState(review({ released_at: 'x', acknowledged_at: 'y' }), ivyViewer, leo).ok, false);
  assert.equal(rules.validateAckComment('').comment, null);
  assert.equal(rules.validateAckComment('x'.repeat(1000)).error, null);
  assert.ok(rules.validateAckComment('x'.repeat(1001)).error);
});

test('R2: the employee never sees calibration, even after release', () => {
  const v = rules.visibility(review({ released_at: 'x', manager_status: 'submitted', overall_rating: 4, calibrated_rating: 3 }), { id: 'p_leo' }, cycle);
  assert.deepEqual([v.calibration, v.managerSection, v.finalRating], [false, true, true]);
  const m = rules.visibility(review({ manager_status: 'draft' }), marcus, cycle);
  assert.deepEqual([m.calibration, m.managerSection], [true, true]);
});
