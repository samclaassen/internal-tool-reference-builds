'use strict';
// Section 6: a person's status on an assigned subject. Pure functions, no database access.

const STATUS = Object.freeze({
  COMPLETED: 'Completed',
  OVERDUE: 'Overdue',
  NEEDS_SIGNATURE: 'Needs signature',
  IN_PROGRESS: 'In progress',
  NOT_STARTED: 'Not started',
});

// Overdue first, then the rest in the order of section 6.
const STATUS_RANK = {
  [STATUS.OVERDUE]: 0,
  [STATUS.NEEDS_SIGNATURE]: 1,
  [STATUS.IN_PROGRESS]: 2,
  [STATUS.NOT_STARTED]: 3,
  [STATUS.COMPLETED]: 4,
};

// The oldest version a signature may carry and still count: the latest version published
// with requires_resign (version 1 always requires a signature).
function requiredSignatureVersion(policyVersions, currentVersion) {
  let required = 1;
  for (const pv of policyVersions || []) {
    if (pv.requires_resign && pv.version <= currentVersion && pv.version > required) required = pv.version;
  }
  return required;
}

function firstReadMap(reads) {
  const m = new Map();
  for (const r of reads || []) {
    const prev = m.get(r.step_id);
    if (!prev || r.read_at < prev) m.set(r.step_id, r.read_at);
  }
  return m;
}

// R5: steps added to a process after a person completed it don't count against them.
// Steps carry addedAt (ISO) when they were added after the subject was first created, else null.
// The completion moment is the earliest record time at which every step that existed then was
// read (and the quiz, if any, was passed). Steps added after that moment are not required.
function requiredSteps(steps, firstRead, hasQuiz, firstPassAt) {
  if (!steps.some((s) => s.addedAt)) return steps;
  const times = [];
  for (const s of steps) if (firstRead.has(s.id)) times.push(firstRead.get(s.id));
  if (firstPassAt) times.push(firstPassAt);
  times.sort();
  for (const t of times) {
    const existing = steps.filter((s) => !s.addedAt || s.addedAt <= t);
    if (!existing.length) continue;
    const allRead = existing.every((s) => firstRead.has(s.id) && firstRead.get(s.id) <= t);
    const quizOk = !hasQuiz || (firstPassAt && firstPassAt <= t);
    if (allRead && quizOk) return existing;
  }
  return steps;
}

/**
 * input: {
 *   kind: 'process'|'policy', version (policies), steps: [{id, addedAt}], reads: [{step_id, read_at}],
 *   hasQuiz, attempts: [{at, score_percent, passed}], signatures: [{version, signed_at}],
 *   policyVersions: [{version, requires_resign}], dueOn: 'YYYY-MM-DD', today: 'YYYY-MM-DD'
 * }
 */
function computeProgress(input) {
  const steps = input.steps || [];
  const attempts = input.attempts || [];
  const signatures = input.signatures || [];
  const firstRead = firstReadMap(input.reads);

  const readCount = steps.filter((s) => firstRead.has(s.id)).length;
  const stepCount = steps.length;
  const percent = stepCount ? Math.floor((readCount * 100) / stepCount) : 100;

  const passes = attempts.filter((a) => a.passed).map((a) => a.at).sort();
  const firstPassAt = passes[0] || null;
  const quizPassed = !input.hasQuiz || passes.length > 0;
  const bestScore = attempts.length ? Math.max(...attempts.map((a) => a.score_percent)) : null;

  const required = input.kind === 'process'
    ? requiredSteps(steps, firstRead, input.hasQuiz, firstPassAt)
    : steps;
  const allRead = required.every((s) => firstRead.has(s.id));

  let signedOk = true;
  let signedVersion = null;
  let signedAt = null;
  let validSignedAt = null;
  if (input.kind === 'policy') {
    const current = input.version || 1;
    const minVersion = requiredSignatureVersion(input.policyVersions, current);
    const valid = signatures.filter((s) => s.version >= minVersion && s.version <= current);
    signedOk = valid.length > 0;
    validSignedAt = valid.map((s) => s.signed_at).sort()[0] || null;
    for (const s of signatures) {
      if (signedVersion === null || s.version > signedVersion) {
        signedVersion = s.version;
        signedAt = s.signed_at;
      }
    }
  }

  const completed = allRead && quizPassed && signedOk;
  // Completed at (section 12 export): the moment the last requirement was met, i.e. the latest of
  // the first read of each required step, the first quiz pass and the first signature that counts.
  let completedAt = null;
  if (completed) {
    const times = required.map((s) => firstRead.get(s.id));
    if (input.hasQuiz && firstPassAt) times.push(firstPassAt);
    if (input.kind === 'policy' && validSignedAt) times.push(validSignedAt);
    completedAt = times.filter(Boolean).sort().pop() || null;
  }
  let status;
  if (completed) status = STATUS.COMPLETED;
  else if (input.dueOn && input.today > input.dueOn) status = STATUS.OVERDUE;
  else if (input.kind === 'policy' && allRead && quizPassed && !signedOk) status = STATUS.NEEDS_SIGNATURE;
  else if (readCount > 0 || attempts.length > 0) status = STATUS.IN_PROGRESS;
  else status = STATUS.NOT_STARTED;

  return {
    status, completed, completedAt, readCount, stepCount, percent, allRead, quizPassed, bestScore, signedVersion, signedAt,
    signed: input.kind === 'policy' ? signedOk : null,
    attemptCount: attempts.length,
  };
}

// Section 6: quiz score = correct answers / questions, rounded down to a whole percent.
function quizScore(correct, total) {
  return total > 0 ? Math.floor((correct * 100) / total) : 0;
}

// Passing means score >= pass_mark. A quiz without a pass mark is passed by any finished attempt.
function quizPasses(scorePercent, passMark) {
  return passMark === null || passMark === undefined ? true : scorePercent >= passMark;
}

// My training order: overdue first, then by due date, then title.
function compareTraining(a, b) {
  const ao = a.progress.status === STATUS.OVERDUE ? 0 : 1;
  const bo = b.progress.status === STATUS.OVERDUE ? 0 : 1;
  if (ao !== bo) return ao - bo;
  if (a.due_on !== b.due_on) return a.due_on < b.due_on ? -1 : 1;
  return a.title.localeCompare(b.title);
}

module.exports = {
  STATUS, STATUS_RANK, computeProgress, requiredSignatureVersion, requiredSteps, compareTraining, quizScore, quizPasses,
};
