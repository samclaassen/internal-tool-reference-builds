'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeProgress, requiredSignatureVersion, compareTraining, STATUS } = require('../src/progress');

const TODAY = '2026-10-15';
const steps = (n, prefix = 's') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i + 1}`, addedAt: null }));
const reads = (ids, at = '2026-10-10T12:00:00.000Z') => ids.map((step_id) => ({ step_id, read_at: at }));

test('worked example: Cara, Espresso basics is Completed (6/6 read, quiz 80% with pass mark 80%)', () => {
  const st = steps(6);
  const p = computeProgress({
    kind: 'process', steps: st, reads: reads(st.map((s) => s.id)), hasQuiz: true,
    attempts: [{ at: '2026-10-09T12:00:00Z', score_percent: 80, passed: 1 }], dueOn: '2026-10-22', today: TODAY,
  });
  assert.equal(p.status, STATUS.COMPLETED);
  assert.equal(p.percent, 100);
  assert.equal(p.bestScore, 80);
});

test('worked example: Dev, Espresso basics is In progress at 100% read with a failed quiz', () => {
  const st = steps(6);
  const p = computeProgress({
    kind: 'process', steps: st, reads: reads(st.map((s) => s.id)), hasQuiz: true,
    attempts: [{ at: '2026-10-10T12:00:00Z', score_percent: 60, passed: 0 }], dueOn: '2026-10-22', today: TODAY,
  });
  assert.equal(p.status, STATUS.IN_PROGRESS);
  assert.equal(p.percent, 100);
});

test('worked example: Eli, Espresso basics is In progress at 33% (2 of 6)', () => {
  const st = steps(6);
  const p = computeProgress({ kind: 'process', steps: st, reads: reads(['s1', 's2']), hasQuiz: true, attempts: [], dueOn: '2026-10-26', today: TODAY });
  assert.equal(p.status, STATUS.IN_PROGRESS);
  assert.equal(p.percent, 33);
  assert.equal(p.readCount, 2);
});

test('worked example: Ben, Cash handling is Needs signature after v3 requires re-signing', () => {
  const st = steps(2);
  const p = computeProgress({
    kind: 'policy', version: 3, steps: st, reads: reads(['s1', 's2']), hasQuiz: false,
    signatures: [{ version: 2, signed_at: '2026-04-01T12:00:00Z' }],
    policyVersions: [{ version: 1, requires_resign: 1 }, { version: 2, requires_resign: 1 }, { version: 3, requires_resign: 1 }],
    dueOn: '2026-10-21', today: TODAY,
  });
  assert.equal(p.status, STATUS.NEEDS_SIGNATURE);
  assert.equal(p.signedVersion, 2);
});

test('worked example: Dev, Food safety (assigned Sep 1, due 14 days later, nothing read) is Overdue', () => {
  const p = computeProgress({ kind: 'policy', version: 2, steps: steps(3), reads: [], signatures: [], policyVersions: [], dueOn: '2026-09-15', today: TODAY });
  assert.equal(p.status, STATUS.OVERDUE);
  assert.equal(p.percent, 0);
});

test('worked example: Fay, Roasting safety is Completed', () => {
  const st = steps(3);
  const p = computeProgress({ kind: 'process', steps: st, reads: reads(st.map((s) => s.id)), dueOn: '2025-12-15', today: TODAY });
  assert.equal(p.status, STATUS.COMPLETED);
});

test('not started, and due today is not yet overdue', () => {
  const p = computeProgress({ kind: 'process', steps: steps(4), reads: [], dueOn: TODAY, today: TODAY });
  assert.equal(p.status, STATUS.NOT_STARTED);
  const later = computeProgress({ kind: 'process', steps: steps(4), reads: [], dueOn: TODAY, today: '2026-10-16' });
  assert.equal(later.status, STATUS.OVERDUE);
});

test('Overdue takes precedence over Needs signature and In progress', () => {
  const p = computeProgress({
    kind: 'policy', version: 1, steps: steps(1), reads: reads(['s1']), signatures: [], policyVersions: [{ version: 1, requires_resign: 1 }],
    dueOn: '2026-10-01', today: TODAY,
  });
  assert.equal(p.status, STATUS.OVERDUE);
});

test('a typo-fix version (no requires_resign) keeps older signatures valid', () => {
  const pvs = [{ version: 1, requires_resign: 1 }, { version: 2, requires_resign: 1 }, { version: 3, requires_resign: 0 }];
  assert.equal(requiredSignatureVersion(pvs, 3), 2);
  const p = computeProgress({
    kind: 'policy', version: 3, steps: steps(1), reads: reads(['s1']), signatures: [{ version: 2, signed_at: 'x' }], policyVersions: pvs,
    dueOn: '2026-10-20', today: TODAY,
  });
  assert.equal(p.status, STATUS.COMPLETED);
});

test('R5: a step added after someone completed a process does not undo their completion', () => {
  const st = [...steps(2), { id: 'new', addedAt: '2026-10-12T12:00:00.000Z' }];
  const done = computeProgress({ kind: 'process', steps: st, reads: reads(['s1', 's2'], '2026-10-10T12:00:00.000Z'), dueOn: '2026-10-01', today: TODAY });
  assert.equal(done.status, STATUS.COMPLETED);
  assert.equal(done.percent, 66);
  // Someone who had not completed it before the step was added must read the new step too.
  const notDone = computeProgress({ kind: 'process', steps: st, reads: reads(['s1'], '2026-10-10T12:00:00.000Z').concat(reads(['s2'], '2026-10-13T12:00:00.000Z')), dueOn: '2026-10-30', today: TODAY });
  assert.equal(notDone.status, STATUS.IN_PROGRESS);
  assert.equal(notDone.readCount, 2);
});

test('a deleted step no longer counts: progress uses the remaining steps', () => {
  const p = computeProgress({ kind: 'process', steps: steps(2), reads: reads(['s1', 's2', 'deleted-step']), dueOn: '2026-10-30', today: TODAY });
  assert.equal(p.readCount, 2);
  assert.equal(p.percent, 100);
  assert.equal(p.status, STATUS.COMPLETED);
});

test('My training order: overdue first, then by due date', () => {
  const rows = [
    { title: 'B', due_on: '2026-10-26', progress: { status: STATUS.IN_PROGRESS } },
    { title: 'A', due_on: '2026-10-19', progress: { status: STATUS.NOT_STARTED } },
    { title: 'C', due_on: '2026-11-30', progress: { status: STATUS.OVERDUE } },
  ].sort(compareTraining);
  assert.deepEqual(rows.map((r) => r.title), ['C', 'A', 'B']);
});

test('quiz score: correct / questions rounded down to a whole percent; pass means score >= pass mark', () => {
  const { quizScore, quizPasses } = require('../src/progress');
  assert.equal(quizScore(4, 5), 80);
  assert.equal(quizScore(3, 5), 60);
  assert.equal(quizScore(2, 3), 66);
  assert.equal(quizScore(5, 6), 83);
  assert.equal(quizScore(0, 0), 0);
  assert.equal(quizPasses(80, 80), true);
  assert.equal(quizPasses(79, 80), false);
  assert.equal(quizPasses(0, null), true);
});

test('quiz: retakes are unlimited and the best score counts; an earlier pass stands', () => {
  const st = steps(2);
  const p = computeProgress({
    kind: 'process', steps: st, reads: reads(['s1', 's2']), hasQuiz: true, dueOn: '2026-10-30', today: TODAY,
    attempts: [{ at: '2026-10-01T12:00:00Z', score_percent: 60, passed: 0 }, { at: '2026-10-02T12:00:00Z', score_percent: 100, passed: 1 },
      { at: '2026-10-03T12:00:00Z', score_percent: 20, passed: 0 }],
  });
  assert.equal(p.bestScore, 100);
  assert.equal(p.status, STATUS.COMPLETED);
});

test('Needs signature needs everything read; a partly read policy is In progress', () => {
  const pvs = [{ version: 1, requires_resign: 1 }];
  const partly = computeProgress({ kind: 'policy', version: 1, steps: steps(3), reads: reads(['s1']), signatures: [], policyVersions: pvs, dueOn: '2026-10-30', today: TODAY });
  assert.equal(partly.status, STATUS.IN_PROGRESS);
  assert.equal(partly.signed, false);
  const all = computeProgress({ kind: 'policy', version: 1, steps: steps(1), reads: reads(['s1']), signatures: [], policyVersions: pvs, dueOn: '2026-10-30', today: TODAY });
  assert.equal(all.status, STATUS.NEEDS_SIGNATURE);
  // A policy with a quiz must have the quiz passed before it needs a signature.
  const quizFirst = computeProgress({ kind: 'policy', version: 1, steps: steps(1), reads: reads(['s1']), hasQuiz: true, attempts: [], signatures: [], policyVersions: pvs, dueOn: '2026-10-30', today: TODAY });
  assert.equal(quizFirst.status, STATUS.IN_PROGRESS);
});
