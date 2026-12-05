'use strict';
// Phase 2: quizzes (R3), progress (R2), policies, versions and signatures (section 7, R4), outbox (section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, byTestId, hasTestId, tagOf, attr } = require('./helpers');
const clock = require('../src/clock');
const { addDays, fmtDate } = require('../src/dates');
const m = require('../src/model');
const { QUESTIONS } = require('../src/seed');

const WRONG_BEN = 'Type your full name as it appears in the app: Ben Ortiz.';

// Rows of a table whose <tr> carries data-testid="<id>", with their data-* attributes and inner HTML.
function rows(html, id) {
  const out = [];
  const re = new RegExp(`<tr data-testid="${id}"([^>]*)>([\\s\\S]*?)</tr>`, 'g');
  let mm;
  while ((mm = re.exec(html))) {
    const attrs = {};
    for (const a of mm[1].matchAll(/data-([a-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    out.push({ attrs, html: mm[2] });
  }
  return out;
}

function outboxRows(html) {
  return rows(html, 'outbox-row').map((r) => ({
    ...r.attrs,
    to: byTestId(r.html, 'outbox-to'),
    subject: byTestId(r.html, 'outbox-subject'),
    status: byTestId(r.html, 'outbox-status'),
    body: byTestId(r.html, 'outbox-body'),
  }));
}

// Answer the seeded Espresso basics quiz with `right` correct answers (the rest wrong).
function espressoAnswers(right) {
  return Object.fromEntries(QUESTIONS.map(([, options, correct], i) => [
    `q_q_espresso_${i + 1}`, String(i < right ? correct : (correct + 1) % options.length),
  ]));
}

function statusOf(app, personId, subjectId) {
  const s = m.getSubject(app.ctx, subjectId);
  const pa = m.personAssignment(app.ctx, subjectId, personId);
  return m.progressFor(app.ctx, personId, s, pa ? pa.due_on : null);
}

test('acceptance 1: Dev retakes the quiz, scores 4 of 5 (80%), passes and completes; his 60% attempt stays in history', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_dev');
  let r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-espresso-basics'), 'In progress');

  r = await app.get('/subjects/s_espresso?done=1');
  assert.equal(byTestId(r.text, 'quiz-best-score'), '60%');
  assert.equal(byTestId(r.text, 'take-quiz'), 'Retake the quiz');

  r = await app.get('/subjects/s_espresso/quiz');
  assert.equal(r.status, 200);
  assert.ok(hasTestId(r.text, 'quiz-form'));
  assert.ok(hasTestId(r.text, 'quiz-option-5-2'));

  r = await app.post('/subjects/s_espresso/quiz', espressoAnswers(4));
  assert.equal(r.status, 303);
  assert.match(r.location, /^\/subjects\/s_espresso\/quiz\/attempts\/qa_/);
  r = await app.follow(r);
  assert.equal(byTestId(r.text, 'quiz-score'), '80%');
  assert.equal(byTestId(r.text, 'quiz-result'), 'Passed');
  assert.equal(byTestId(r.text, 'quiz-correct-count'), '4 of 5 correct · pass mark 80%');
  // Passed: the correct answers are now shown.
  assert.equal(byTestId(r.text, 'quiz-correct-answer-1'), '18 g');

  r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-espresso-basics'), 'Completed');
  assert.equal(byTestId(r.text, 'progress-espresso-basics'), '100%');

  r = await app.get('/history?type=quiz');
  const quizRows = rows(r.text, 'history-row').filter((x) => x.attrs.subject === 'espresso-basics');
  assert.deepEqual(quizRows.map((x) => [x.attrs.score, x.attrs.passed]), [['80', '1'], ['60', '0']]);
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM quiz_attempt WHERE person_id = 'p_dev'").get().n, 2);
});

test('R3: correct answers never reach a learner before they pass; failed attempts show only the score', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_eli');
  let r = await app.get('/subjects/s_espresso/quiz');
  assert.ok(!r.text.includes('correct'), 'the quiz form must not mention correct answers');
  r = await app.post('/subjects/s_espresso/quiz', espressoAnswers(2));
  const attemptUrl = r.location;
  r = await app.follow(r);
  assert.equal(byTestId(r.text, 'quiz-score'), '40%');
  assert.equal(byTestId(r.text, 'quiz-result'), 'Not passed');
  assert.ok(hasTestId(r.text, 'quiz-answers-hidden'));
  assert.ok(!hasTestId(r.text, 'quiz-review'));
  assert.ok(!r.text.includes('Correct answer'));
  // Eli has read 2 of 6 steps; a failed attempt keeps him In progress.
  assert.equal(statusOf(app, 'p_eli', 's_espresso').status, 'In progress');
  // Unanswered questions are refused and nothing is recorded.
  const before = app.ctx.db.prepare('SELECT COUNT(*) n FROM quiz_attempt').get().n;
  r = await app.post('/subjects/s_espresso/quiz', { q_q_espresso_1: '1' });
  assert.equal(r.status, 400);
  assert.ok(r.text.includes('Answer every question'));
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM quiz_attempt').get().n, before);
  // Someone else's attempt is not visible; Cara can't open it.
  await app.signInAs('p_cara');
  assert.equal((await app.get(attemptUrl)).status, 404);
  // People who can't see the subject can't take its quiz.
  await app.signInAs('p_fay');
  assert.equal((await app.get('/subjects/s_espresso/quiz')).status, 404);
  assert.equal((await app.post('/subjects/s_espresso/quiz', espressoAnswers(5))).status, 404);
});

test('R3: editing a quiz after people passed keeps their pass; new attempts use the new questions', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  // Only the owner (Ana) or an admin edits the quiz.
  assert.equal((await app.post('/editor/s_espresso/questions', { text: 'x', option_1: 'a', option_2: 'b', correct: '1' })).status, 403);
  await app.signInAs('p_ana');
  let r = await app.post('/editor/s_espresso/questions', {
    text: 'Where does the milk jug go after steaming?', option_1: 'Back in the fridge', option_2: 'Rinsed and upside down on the rack', option_3: '', correct: '2',
  });
  assert.equal(r.status, 303);
  const q = app.ctx.db.prepare("SELECT * FROM question WHERE subject_id = 's_espresso' ORDER BY position DESC").get();
  assert.equal(q.position, 6);
  assert.deepEqual(JSON.parse(q.options), ['Back in the fridge', 'Rinsed and upside down on the rack']);
  assert.equal(q.correct_option, 1);
  // A question needs 2 to 5 options and a filled correct option.
  r = await app.post('/editor/s_espresso/questions', { text: 'Only one?', option_1: 'yes', correct: '1' });
  assert.equal(r.status, 400);
  r = await app.post('/editor/s_espresso/questions', { text: 'Blank correct', option_1: 'a', option_2: 'b', correct: '3' });
  assert.equal(r.status, 400);
  // Edit a question's wording.
  r = await app.post('/editor/s_espresso/questions/q_espresso_1', { text: 'Dose for a double basket?', option_1: '7 g', option_2: '18 g', option_3: '25 g', correct: '2' });
  assert.equal(r.status, 303);
  r = await app.get('/editor/s_espresso');
  assert.ok(hasTestId(r.text, 'question-row-6'));
  assert.equal(attr(tagOf(r.text, 'field-pass-mark'), 'value'), '80');

  assert.equal(statusOf(app, 'p_cara', 's_espresso').status, 'Completed');
  // Dev's new attempt has six questions: 5 of 6 = 83%.
  await app.signInAs('p_dev');
  const answers = { ...espressoAnswers(5), [`q_${q.id}`]: '0' };
  r = await app.follow(await app.post('/subjects/s_espresso/quiz', answers));
  assert.equal(byTestId(r.text, 'quiz-score'), '83%');
  assert.equal(byTestId(r.text, 'quiz-correct-count'), '5 of 6 correct · pass mark 80%');
  assert.equal(statusOf(app, 'p_dev', 's_espresso').status, 'Completed');

  // Without a pass mark, any finished attempt passes.
  await app.signInAs('p_ana');
  r = await app.post('/editor/s_espresso/quiz', { pass_mark: '' });
  assert.equal(m.getSubject(app.ctx, 's_espresso').pass_mark, null);
  await app.signInAs('p_eli');
  r = await app.follow(await app.post('/subjects/s_espresso/quiz', { ...espressoAnswers(0), [`q_${q.id}`]: '0' }));
  assert.equal(byTestId(r.text, 'quiz-result'), 'Passed');
});

test('acceptance 2: Ben signs Cash handling version 3; "Ben O." is refused with the exact message', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  let r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-cash-handling-policy'), 'Needs signature');
  r = await app.get('/subjects/s_cash');
  assert.ok(hasTestId(r.text, 'reader-done')); // everything read: straight to the full text and signature box
  assert.equal(byTestId(r.text, 'reader-status'), 'Needs signature');
  assert.equal(byTestId(r.text, 'policy-version'), 'Version 3');
  assert.ok(byTestId(r.text, 'policy-text-step-2').includes('Refunds and discrepancies'));
  assert.ok(r.text.includes('Only shift leads issue refunds'));
  assert.ok(hasTestId(r.text, 'signature-input'));
  assert.equal(byTestId(r.text, 'signature-submit'), 'Sign version 3');

  // Wrong name: refused with the message (error page without a referer, flash on the form with one).
  r = await app.post('/subjects/s_cash/sign', { typed_name: 'Ben O.' });
  assert.equal(r.status, 400);
  assert.equal(byTestId(r.text, 'error-message'), WRONG_BEN);
  r = await app.post('/subjects/s_cash/sign', { typed_name: 'Ben O.' }, { referer: `${app.base}/subjects/s_cash?done=1` });
  assert.equal(r.status, 303);
  r = await app.follow(r);
  assert.equal(byTestId(r.text, 'flash-error'), WRONG_BEN);
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM signature WHERE person_id = 'p_ben' AND subject_id = 's_cash'").get().n, 1);

  // Case and extra spaces are ignored.
  r = await app.post('/subjects/s_cash/sign', { typed_name: '  ben   ortiz ' });
  assert.equal(r.status, 303);
  r = await app.follow(r);
  assert.equal(byTestId(r.text, 'flash'), 'Signed version 3.');
  assert.ok(byTestId(r.text, 'signature-status').startsWith('Signed version 3'));
  const sig = app.ctx.db.prepare("SELECT * FROM signature WHERE person_id = 'p_ben' AND subject_id = 's_cash' AND version = 3").get();
  assert.equal(sig.typed_name, 'ben ortiz');
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-cash-handling-policy'), 'Completed');
  // Signing again is refused: the signature still counts.
  r = await app.post('/subjects/s_cash/sign', { typed_name: 'Ben Ortiz' });
  assert.equal(r.status, 400);
  // Signatures are never edited or deleted.
  assert.throws(() => app.ctx.db.prepare('DELETE FROM signature WHERE id = ?').run(sig.id), /append-only/);
});

test('signing needs every step read (and the policy visible to you)', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_eli');
  let r = await app.get('/subjects/s_food?done=1');
  assert.ok(hasTestId(r.text, 'signature-needs-reading'));
  assert.ok(!hasTestId(r.text, 'signature-input'));
  r = await app.post('/subjects/s_food/sign', { typed_name: 'Eli Moss' });
  assert.equal(r.status, 400);
  assert.ok(r.text.includes('Read every step'));
  for (let n = 1; n <= 3; n++) await app.post(`/subjects/s_food/steps/s_food_step${n}/read`, {});
  assert.equal(statusOf(app, 'p_eli', 's_food').status, 'Needs signature');
  r = await app.post('/subjects/s_food/sign', { typed_name: 'Eli Moss' });
  assert.equal(r.status, 303);
  assert.equal(statusOf(app, 'p_eli', 's_food').status, 'Completed');
  // Eli can't sign a policy he can't see.
  r = await app.post('/subjects/s_cash/sign', { typed_name: 'Eli Moss' });
  assert.equal(r.status, 404);
});

test('acceptance 3: Food safety v3 requires re-signing (six emails); Cara signs v3; v4 typo fix keeps her Completed', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  let r = await app.get('/editor/s_food');
  assert.ok(hasTestId(r.text, 'publish-version-form'));
  assert.equal(byTestId(r.text, 'publish-version'), 'Publish version 3');

  r = await app.post('/editor/s_food/versions', { change_note: 'Allergen cards now cover oat milk.', requires_resign: '1' });
  assert.equal(r.status, 303);
  assert.ok(decodeURIComponent(r.location).includes('Published version 3'));
  assert.equal(m.getSubject(app.ctx, 's_food').version, 3);
  const pv = app.ctx.db.prepare("SELECT * FROM policy_version WHERE subject_id = 's_food' AND version = 3").get();
  assert.equal(pv.requires_resign, 1);
  assert.equal(pv.change_note, 'Allergen cards now cover oat milk.');

  for (const p of ['p_ben', 'p_cara', 'p_fay']) {
    assert.equal(statusOf(app, p, 's_food').status, 'Needs signature', p);
    // They must sign again within due_days (14) of publishing.
    assert.equal(m.personAssignment(app.ctx, 's_food', p).due_on, addDays(today, 14), p);
  }
  // Dev and Ana never signed: still Overdue, their due date unchanged. Eli is still Not started.
  assert.equal(statusOf(app, 'p_dev', 's_food').status, 'Overdue');
  assert.equal(m.personAssignment(app.ctx, 's_food', 'p_dev').due_on, addDays(today, -30));
  assert.equal(statusOf(app, 'p_ana', 's_food').status, 'Overdue');
  assert.equal(statusOf(app, 'p_eli', 's_food').status, 'Not started');

  // Each of the six people assigned gets one email.
  r = await app.get('/admin/outbox');
  const mails = outboxRows(r.text);
  assert.equal(mails.length, 6);
  assert.deepEqual(mails.map((x) => x.to).sort(), ['ana', 'ben', 'cara', 'dev', 'eli', 'fay'].map((n) => `${n}@harborcoffee.example`));
  for (const x of mails) {
    assert.equal(x.subject, 'Please read and sign: Food safety policy, version 3');
    assert.equal(x.status, 'logged');
    assert.equal(x.kind, 'resign');
    assert.ok(x.body.includes('Allergen cards now cover oat milk.'));
  }
  assert.ok(mails.find((x) => x.to === 'cara@harborcoffee.example').body.includes(`Please sign it by ${fmtDate(addDays(today, 14), today)}.`));
  assert.ok(mails.find((x) => x.to === 'dev@harborcoffee.example').body.includes('overdue'));

  // Cara signs version 3.
  await app.signInAs('p_cara');
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-food-safety-policy'), 'Needs signature');
  r = await app.get('/subjects/s_food');
  assert.equal(byTestId(r.text, 'policy-version'), 'Version 3');
  assert.ok(r.text.includes('You signed version 2'));
  r = await app.post('/subjects/s_food/sign', { typed_name: 'Cara Lin' });
  assert.equal(r.status, 303);
  assert.equal(statusOf(app, 'p_cara', 's_food').status, 'Completed');

  // Ana publishes version 4 as a typo fix: Cara stays Completed and nobody is emailed.
  await app.signInAs('p_ana');
  await app.post('/editor/s_food/steps/s_food_step1', { title: 'Handwashing', body: 'Wash your hands for **20 seconds** with soap and warm water at the start of a shift, after breaks, after handling waste and after touching raw food.' });
  r = await app.post('/editor/s_food/versions', { change_note: 'Typo fix.' });
  assert.equal(r.status, 303);
  assert.equal(m.getSubject(app.ctx, 's_food').version, 4);
  assert.equal(app.ctx.db.prepare("SELECT requires_resign FROM policy_version WHERE subject_id = 's_food' AND version = 4").get().requires_resign, 0);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 6);
  assert.equal(statusOf(app, 'p_cara', 's_food').status, 'Completed');
  assert.equal(statusOf(app, 'p_ben', 's_food').status, 'Needs signature');
  await app.signInAs('p_cara');
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-food-safety-policy'), 'Completed');
  r = await app.get('/subjects/s_food');
  assert.equal(byTestId(r.text, 'policy-version'), 'Version 4');
  assert.ok(r.text.includes('at the start of a shift'));
  assert.ok(byTestId(r.text, 'signature-status').startsWith('Signed version 3'));
});

test('acceptance 4: Cara\'s signature on version 2 still shows the version 2 text', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  // Ana rewrites a step and publishes version 3.
  await app.signInAs('p_ana');
  await app.post('/editor/s_food/steps/s_food_step3', { title: 'Temperatures and storage', body: 'Fridges must read **4 °C or below**, checked three times a day.' });
  let r = await app.get('/editor/s_food');
  assert.ok(hasTestId(r.text, 'policy-unpublished-changes'));
  // Until published, learners still read version 2.
  await app.signInAs('p_cara');
  r = await app.get('/subjects/s_food');
  assert.ok(r.text.includes('5 °C or below'));
  assert.ok(!r.text.includes('4 °C or below'));
  await app.signInAs('p_ana');
  await app.post('/editor/s_food/versions', { change_note: 'Colder fridges.', requires_resign: '1' });
  await app.signInAs('p_cara');
  r = await app.get('/subjects/s_food');
  assert.ok(r.text.includes('4 °C or below'));

  // Her history links to the version 2 signature, which shows the version 2 text.
  r = await app.get('/history?type=signature');
  const sigRow = rows(r.text, 'history-row').find((x) => x.attrs.subject === 'food-safety-policy');
  assert.equal(sigRow.attrs.version, '2');
  const href = /href="([^"]+)"/.exec(sigRow.html)[1];
  assert.equal(href, '/signatures/sig_cara_food2');
  r = await app.get(href);
  assert.equal(r.status, 200);
  assert.equal(byTestId(r.text, 'signature-version'), 'version 2');
  assert.equal(byTestId(r.text, 'signature-typed-name'), 'Cara Lin');
  const text = r.text.slice(r.text.indexOf('data-testid="signature-text"'));
  assert.ok(text.includes('5 °C or below'));
  assert.ok(!text.includes('4 °C or below'));
  assert.ok(text.includes('Use separate jugs for oat, soy and dairy milk.'));
  // Other learners can't open Cara's signature; admins can.
  await app.signInAs('p_dev');
  assert.equal((await app.get(href)).status, 404);
  await app.signInAs('p_ana');
  assert.equal((await app.get(href)).status, 200);
  r = await app.get('/history/p_cara');
  assert.ok(rows(r.text, 'history-row').some((x) => x.attrs.type === 'signature' && x.attrs.version === '2'));
  // Each version's text stays available.
  r = await app.get('/subjects/s_food/versions/1');
  assert.ok(r.text.includes('8 °C or below'));
});

test('archiving a policy: it leaves My training; signatures stay in history with their text', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.post('/editor/s_food/status', { action: 'archive' });
  assert.equal(r.status, 303);
  await app.signInAs('p_fay');
  r = await app.get('/');
  assert.ok(!hasTestId(r.text, 'training-row-food-safety-policy'));
  assert.equal((await app.get('/subjects/s_food')).status, 404);
  r = await app.get('/history?type=signature');
  const row = rows(r.text, 'history-row').find((x) => x.attrs.subject === 'food-safety-policy');
  assert.ok(row && row.html.includes('Archived'));
  r = await app.get('/signatures/sig_fay_food2');
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('Handwashing'));
  assert.equal((await app.get('/subjects/s_food/versions/2')).status, 200);
});

test('a new policy: draft, publish version 1 emails the people assigned, sign, typo fix', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  let r = await app.post('/editor', { title: 'Uniform policy', kind: 'policy', owner_id: 'p_ben', due_days: '5' });
  const id = r.location.split('/')[2].split('?')[0];
  assert.equal(m.getSubject(app.ctx, id).kind, 'policy');
  assert.equal(m.getSubject(app.ctx, id).version, null);
  await app.signInAs('p_ben');
  // Can't publish an empty policy.
  r = await app.post(`/editor/${id}/status`, { action: 'publish' });
  assert.equal(r.status, 400);
  await app.post(`/editor/${id}/steps`, { title: 'Aprons', body: 'Wear a clean apron on every shift.' });
  await app.post(`/editor/${id}/roles`, { role_id: 'r_barista' });
  // A draft's people are not emailed yet.
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 0);
  r = await app.post(`/editor/${id}/status`, { action: 'publish', change_note: 'First version.' });
  assert.equal(r.status, 303);
  assert.ok(decodeURIComponent(r.location).includes('Published version 1. 3 emails written to the outbox.'));
  const s = m.getSubject(app.ctx, id);
  assert.equal(s.version, 1);
  assert.equal(s.status, 'published');
  const sent = app.ctx.db.prepare("SELECT * FROM notification WHERE kind = 'assigned' ORDER BY to_email").all();
  assert.deepEqual(sent.map((n) => n.to_email), ['cara@harborcoffee.example', 'dev@harborcoffee.example', 'eli@harborcoffee.example']);
  assert.equal(sent[0].subject, `New training: Uniform policy (due ${fmtDate(addDays(today, 5), today)})`);
  assert.ok(sent.every((n) => n.status === 'logged'));

  await app.signInAs('p_eli');
  await app.post(`/subjects/${id}/steps/${m.stepsOf(app.ctx, id)[0].id}/read`, {});
  assert.equal(statusOf(app, 'p_eli', id).status, 'Needs signature');
  await app.post(`/subjects/${id}/sign`, { typed_name: 'Eli Moss' });
  assert.equal(statusOf(app, 'p_eli', id).status, 'Completed');
  // Typo fix: no emails, Eli still Completed.
  await app.signInAs('p_ben');
  r = await app.post(`/editor/${id}/versions`, { change_note: 'Typo.' });
  assert.equal(m.getSubject(app.ctx, id).version, 2);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 3);
  assert.equal(statusOf(app, 'p_eli', id).status, 'Completed');
  // A step added in a new version must still be read.
  await app.post(`/editor/${id}/steps`, { title: 'Name badges', body: 'Wear your name badge.' });
  assert.equal(statusOf(app, 'p_eli', id).status, 'Completed'); // working copy only, not published yet
  await app.post(`/editor/${id}/versions`, { change_note: 'Name badges.', requires_resign: '1' });
  assert.equal(statusOf(app, 'p_eli', id).status, 'In progress');
  assert.equal(statusOf(app, 'p_eli', id).percent, 50);
  // Only the owner or an admin publishes versions.
  await app.signInAs('p_cara');
  assert.equal((await app.post(`/editor/${id}/versions`, { change_note: 'x' })).status, 403);
});

test('assignment emails: role gained, person assigned directly, new person; none for a draft', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  const dev = m.getPerson(app.ctx, 'p_dev');
  await app.post('/admin/people/p_dev', [
    ['name', dev.name], ['email', dev.email], ['manager_id', dev.manager_id], ['start_date', dev.start_date],
    ['active', '1'], ['role_id', 'r_barista'], ['role_id', 'r_roaster'],
  ]);
  let r = await app.get('/admin/outbox');
  let mails = outboxRows(r.text);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'dev@harborcoffee.example');
  assert.equal(mails[0].subject, `New training: Roasting safety (due ${fmtDate(addDays(today, 14), today)})`);
  assert.equal(mails[0].status, 'logged');
  assert.equal(mails[0].kind, 'assigned');
  assert.ok(mails[0].body.includes('/subjects/s_roast'));

  await app.post('/editor/s_cash/people/add', { person_id: 'p_cara' });
  r = await app.get('/admin/outbox?to=cara');
  mails = outboxRows(r.text);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, `New training: Cash handling policy (due ${fmtDate(addDays(today, 7), today)})`);

  // Saving a person again creates no duplicate emails.
  await app.post('/admin/people/p_dev', [
    ['name', dev.name], ['email', dev.email], ['manager_id', dev.manager_id], ['start_date', dev.start_date],
    ['active', '1'], ['role_id', 'r_barista'], ['role_id', 'r_roaster'],
  ]);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 2);

  // A new barista gets Espresso basics, Opening checklist and Food safety (everyone).
  await app.post('/admin/people', { name: 'Gus Park', email: 'gus@harborcoffee.example', start_date: today, active: '1', role_id: 'r_barista' });
  r = await app.get('/admin/outbox?to=gus');
  assert.deepEqual(outboxRows(r.text).map((x) => x.subject.split(' (')[0]).sort(),
    ['New training: Espresso basics', 'New training: Food safety policy', 'New training: Opening checklist']);
  r = await app.get('/admin/outbox?kind=resign');
  assert.equal(outboxRows(r.text).length, 0);

  // Assigning a draft sends nothing until it is published.
  r = await app.post('/editor', { title: 'Closing checklist', owner_id: 'p_ana', due_days: '10' });
  const id = r.location.split('/')[2].split('?')[0];
  await app.post(`/editor/${id}/people/add`, { person_id: 'p_fay' });
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM notification WHERE to_email = 'fay@harborcoffee.example'").get().n, 0);
  await app.post(`/editor/${id}/status`, { action: 'publish' });
  const fay = app.ctx.db.prepare("SELECT * FROM notification WHERE to_email = 'fay@harborcoffee.example'").all();
  assert.equal(fay.length, 1);
  assert.equal(fay[0].subject, `New training: Closing checklist (due ${fmtDate(addDays(today, 10), today)})`);
  // Every email writes events.
  assert.ok(app.ctx.db.prepare("SELECT COUNT(*) n FROM event WHERE type = 'notification.queued'").get().n >= 6);
  assert.ok(app.ctx.db.prepare("SELECT COUNT(*) n FROM event WHERE type = 'notification.logged'").get().n >= 6);
});

test('outbox screen: admins only, with to/subject/status/body on every row', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  assert.equal((await app.get('/admin/outbox')).status, 403);
  await app.signInAs('p_ana');
  let r = await app.get('/admin/outbox');
  assert.equal(r.status, 200);
  assert.ok(hasTestId(r.text, 'outbox-empty'));
  assert.ok(byTestId(r.text, 'outbox-provider').includes('No email provider is configured'));
  assert.ok(hasTestId(r.text, 'nav-outbox'));
  await app.post('/editor/s_roast/people/add', { person_id: 'p_eli' });
  r = await app.get('/admin/outbox');
  const [row] = outboxRows(r.text);
  assert.equal(row.to, 'eli@harborcoffee.example');
  assert.match(row.subject, /^New training: Roasting safety \(due [A-Z][a-z]{2} \d{1,2}\)$/);
  assert.equal(row.status, 'logged');
  assert.ok(row.body.startsWith('Hi Eli,'));
  r = await app.get('/admin/outbox?status=failed');
  assert.equal(outboxRows(r.text).length, 0);
});

test('outbox: with a provider configured, emails are sent, and failures are recorded', async (t) => {
  const delivered = [];
  const transport = async (msg) => {
    if (msg.to.startsWith('dev@')) throw new Error('Mailbox unavailable');
    delivered.push(msg);
  };
  transport.providerName = 'test';
  const app = await startApp({ emailTransport: transport });
  t.after(() => app.close());
  await app.signInAs('p_ana');
  await app.post('/editor/s_cash/versions', { change_note: 'Clarified.', requires_resign: '1' });
  await app.post('/editor/s_roast/people/add', { person_id: 'p_dev' });
  const all = app.ctx.db.prepare('SELECT * FROM notification ORDER BY rowid').all();
  assert.equal(all.length, 2);
  assert.equal(all[0].to_email, 'ben@harborcoffee.example');
  assert.equal(all[0].status, 'sent');
  assert.equal(all[1].status, 'failed');
  assert.equal(all[1].error, 'Mailbox unavailable');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].subject, 'Please read and sign: Cash handling policy, version 4');
  const r = await app.get('/admin/outbox');
  assert.equal(byTestId(r.text, 'outbox-error'), 'Error: Mailbox unavailable');
});

test('reset clears the outbox and Phase 2 records back to the seed', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  await app.post('/subjects/s_cash/sign', { typed_name: 'Ben Ortiz' });
  await app.signInAs('p_ana');
  await app.post('/editor/s_food/versions', { requires_resign: '1' });
  assert.ok(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n > 0);
  await app.post('/dev/reset', {});
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 0);
  assert.equal(m.getSubject(app.ctx, 's_food').version, 2);
  assert.equal(statusOf(app, 'p_ben', 's_cash').status, 'Needs signature');
  assert.ok(m.policySnapshot(app.ctx, 's_cash', 2));
});
