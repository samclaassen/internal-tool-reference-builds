'use strict';
// R3: quizzes. Scored as in section 6; attempts are append-only (R9); retakes are unlimited and
// the best score counts. Learners never see correct answers until they have passed.
const clock = require('./clock');
const m = require('./model');
const { tx } = require('./db');
const { HttpError } = require('./http');
const { quizScore, quizPasses } = require('./progress');

// Each attempt keeps a copy of the questions as they were, so later quiz edits don't rewrite history.
function gradeAnswers(questions, chosen) {
  const answers = questions.map((q) => ({
    question_id: q.id, text: q.text, options: q.options, chosen: chosen[q.id], correct_option: q.correct_option,
  }));
  const correct = answers.filter((a) => a.chosen === a.correct_option).length;
  return { answers, correct, total: questions.length, score: quizScore(correct, questions.length) };
}

// form: URLSearchParams with q_<questionId> = option index (0-based).
function submitAttempt(ctx, person, subject, form) {
  if (subject.status !== 'published') throw new HttpError(400, 'Quizzes can only be taken on published subjects.');
  const questions = m.questionsOf(ctx, subject.id);
  if (!questions.length) throw new HttpError(400, 'This subject has no quiz.');
  const chosen = {};
  for (const q of questions) {
    const raw = form.get(`q_${q.id}`);
    const n = raw === null || raw === '' ? NaN : Number(raw);
    if (!Number.isInteger(n) || n < 0 || n >= q.options.length) throw new HttpError(400, 'Answer every question before submitting.');
    chosen[q.id] = n;
  }
  const g = gradeAnswers(questions, chosen);
  const passed = quizPasses(g.score, subject.pass_mark) ? 1 : 0;
  const id = m.newId('qa');
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO quiz_attempt (id, person_id, subject_id, at, answers, score_percent, passed) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, person.id, subject.id, clock.nowIso(ctx), JSON.stringify(g.answers), g.score, passed);
    m.logEvent(ctx, person.id, 'quiz.attempted', { attempt_id: id, subject_id: subject.id, score_percent: g.score, passed, pass_mark: subject.pass_mark });
  });
  return { id, score: g.score, passed, correct: g.correct, total: g.total };
}

function getAttempt(ctx, id) {
  const a = ctx.db.prepare('SELECT * FROM quiz_attempt WHERE id = ?').get(id);
  return a ? { ...a, answers: JSON.parse(a.answers) } : undefined;
}

function attemptsOf(ctx, personId, subjectId) {
  return ctx.db.prepare('SELECT * FROM quiz_attempt WHERE person_id = ? AND subject_id = ? ORDER BY at').all(personId, subjectId);
}

function hasPassed(ctx, personId, subjectId) {
  return !!ctx.db.prepare('SELECT 1 FROM quiz_attempt WHERE person_id = ? AND subject_id = ? AND passed = 1 LIMIT 1').get(personId, subjectId);
}

// Number of correct answers in a stored attempt.
function correctCount(attempt) {
  return attempt.answers.filter((a) => a.chosen === a.correct_option).length;
}

// Editor form: text, option_1..option_5 (blank options are dropped), correct (1-based among the filled options).
function readQuestionForm(form) {
  const text = String(form.get('text') || '').trim();
  if (!text) throw new HttpError(400, 'A question needs some text.');
  const raw = [1, 2, 3, 4, 5].map((i) => String(form.get(`option_${i}`) || '').trim());
  const correctSlot = Number(form.get('correct'));
  if (!Number.isInteger(correctSlot) || correctSlot < 1 || correctSlot > 5 || !raw[correctSlot - 1]) {
    throw new HttpError(400, 'Mark one of the filled-in options as the correct answer.');
  }
  const options = [];
  let correct = -1;
  raw.forEach((o, i) => {
    if (!o) return;
    if (i === correctSlot - 1) correct = options.length;
    options.push(o);
  });
  if (options.length < 2 || options.length > 5) throw new HttpError(400, 'A question needs 2 to 5 options.');
  return { text, options, correct_option: correct };
}

module.exports = { gradeAnswers, submitAttempt, getAttempt, attemptsOf, hasPassed, correctCount, readQuestionForm };
