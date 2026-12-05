'use strict';
// Screens 1 (My training) and 2 (Subject reader, with the quiz (R3) and policy signing (R4)).
const m = require('../model');
const clock = require('../clock');
const quiz = require('../quiz');
const policy = require('../policy');
const { HttpError, redirect, withMsg } = require('../http');
const { h, slug, statusBadge, layout, fmtDate } = require('../views');
const { fmtTimestamp } = require('../dates');
const { renderMarkdown } = require('../markdown');
const { STATUS } = require('../progress');

const NOT_AVAILABLE = "This subject doesn't exist or isn't available to you.";

function progressCell(p, testid) {
  return `<div class="row" style="gap:.4rem;flex-wrap:nowrap"><span data-testid="${h(testid)}">${p.percent}%</span>
    <div class="progressbar" style="flex:1"><span style="width:${p.percent}%"></span></div></div>
    <div class="muted">${p.readCount} of ${p.stepCount} steps read</div>`;
}

function kindLabel(s) {
  if (s.kind !== 'policy') return 'Process';
  return s.version ? `Policy, version ${s.version}` : 'Policy, not yet published';
}

// The full text of a policy version: every step, in order.
function policyText(steps, testid = 'policy-text') {
  return `<div class="policy-text" data-testid="${testid}">${steps.map((st) => `<section data-testid="${testid}-step-${st.position}">
    <h3>${h(st.title)}</h3><div class="step-body">${renderMarkdown(st.body)}</div></section>`).join('')}</div>`;
}

// The newest signature that counts for the current version, if any.
function currentSignature(ctx, personId, subject) {
  const { requiredSignatureVersion } = require('../progress');
  const min = requiredSignatureVersion(m.policyVersions(ctx, subject.id), subject.version || 1);
  return ctx.db.prepare(`SELECT * FROM signature WHERE person_id = ? AND subject_id = ? AND version >= ? AND version <= ?
    ORDER BY signed_at DESC LIMIT 1`).get(personId, subject.id, min, subject.version || 1);
}

function quizBlock(ctx, subject, progress, questions) {
  if (!questions.length) return '';
  const passMark = subject.pass_mark != null ? `pass mark ${subject.pass_mark}%` : 'no pass mark: any finished attempt passes';
  const best = progress.attemptCount
    ? `Your best score: <strong data-testid="quiz-best-score">${progress.bestScore}%</strong> (${progress.quizPassed ? 'passed' : 'not passed yet'}).`
    : 'You have not taken it yet.';
  return `<div class="card" data-testid="quiz-block"><h3 style="margin-top:0">Quiz</h3>
    <p>${questions.length} question${questions.length === 1 ? '' : 's'}, ${h(passMark)}. ${best}</p>
    ${subject.status === 'published' ? `<a class="button" href="/subjects/${h(subject.id)}/quiz" data-testid="take-quiz">${progress.attemptCount ? 'Retake the quiz' : 'Take the quiz'}</a>` : '<p class="muted">The quiz opens when the subject is published.</p>'}
  </div>`;
}

function signatureBlock(ctx, me, subject, progress) {
  const v = subject.version;
  if (subject.status !== 'published' || !v) {
    return '<div class="card" data-testid="signature-block"><p class="muted">Signing opens when the policy is published.</p></div>';
  }
  let inner;
  if (progress.signed) {
    const sig = currentSignature(ctx, me.id, subject);
    inner = `<p data-testid="signature-status">Signed version ${sig ? sig.version : progress.signedVersion}${sig ? ` on ${h(fmtTimestamp(sig.signed_at, clock.timeZone(ctx)))} as “${h(sig.typed_name)}”` : ''}.</p>
      ${sig && sig.version !== v ? `<p class="muted">Version ${v} did not require re-signing, so your signature still counts.</p>` : ''}
      ${sig ? `<p><a href="/signatures/${h(sig.id)}" data-testid="view-signature">View the signed text</a></p>` : ''}`;
  } else if (!progress.allRead) {
    inner = `<p data-testid="signature-needs-reading">Read every step of version ${v} to sign it (${progress.readCount} of ${progress.stepCount} read).</p>`;
  } else if (!progress.quizPassed) {
    inner = '<p data-testid="signature-needs-quiz">Pass the quiz to sign this policy.</p>';
  } else {
    inner = `<form method="post" action="/subjects/${h(subject.id)}/sign" data-testid="signature-box">
      ${progress.signedVersion ? `<p class="muted">You signed version ${progress.signedVersion}; version ${v} changed in a way that needs your signature again.</p>` : ''}
      <p>I have read and understood <strong>${h(subject.title)}</strong>, version ${v}.</p>
      <label for="typed-name">Type your full name to sign</label>
      <input type="text" id="typed-name" name="typed_name" autocomplete="name" required data-testid="signature-input">
      <p><button type="submit" data-testid="signature-submit">Sign version ${v}</button></p>
    </form>`;
  }
  return `<div class="card" data-testid="signature-block"><h3 style="margin-top:0">Signature</h3>${inner}</div>`;
}

function myTrainingPage(ctx, req) {
  const me = req.person;
  const today = clock.today(ctx);
  const { assigned, open } = m.myTraining(ctx, me.id);
  const rows = assigned.map((s) => {
    const k = slug(s.title);
    return `<tr data-testid="training-row-${k}" data-status="${h(s.progress.status)}" data-percent="${s.progress.percent}" data-due="${h(s.due_on)}">
      <td data-label="Subject"><a href="/subjects/${h(s.id)}" data-testid="open-${k}">${h(s.title)}</a><div class="muted">${h(kindLabel(s))}</div></td>
      <td data-label="Status">${statusBadge(s.progress.status, `status-${k}`)}</td>
      <td data-label="Progress">${progressCell(s.progress, `progress-${k}`)}</td>
      <td data-label="Due"><span data-testid="due-${k}">${h(fmtDate(s.due_on, today))}</span></td>
    </tr>`;
  }).join('');
  const openRows = open.map((s) => {
    const k = slug(s.title);
    return `<tr data-testid="open-row-${k}">
      <td data-label="Subject"><a href="/subjects/${h(s.id)}">${h(s.title)}</a><div class="muted">${h(kindLabel(s))}</div></td>
      <td data-label="Progress">${progressCell(s.progress, `open-progress-${k}`)}</td>
    </tr>`;
  }).join('');
  return layout(ctx, req, {
    title: 'My training',
    body: `<h1>My training</h1>
    <div class="card" data-testid="home-search">${require('./search').searchForm('', false)}</div>
    <section data-testid="my-training">
    ${assigned.length ? `<table class="stack" data-testid="assigned-table"><thead><tr><th>Subject</th><th>Status</th><th>Progress</th><th>Due</th></tr></thead>
      <tbody>${rows}</tbody></table>` : '<p class="card" data-testid="no-assigned">Nothing assigned to you right now.</p>'}
    </section>
    <h2>Open to everyone</h2>
    <section data-testid="open-to-everyone">
    ${open.length ? `<table class="stack"><thead><tr><th>Subject</th><th>Progress</th></tr></thead><tbody>${openRows}</tbody></table>`
    : '<p class="muted" data-testid="no-open">No other subjects are open to everyone.</p>'}
    </section>`,
  });
}

function loadReadable(ctx, req, id) {
  const subject = m.getSubject(ctx, id);
  // R7 on the server: a subject the person may not see is answered exactly like a missing one.
  if (!subject || !m.canReadSubject(ctx, req.person, subject)) throw new HttpError(404, NOT_AVAILABLE);
  return subject;
}

function readerPage(ctx, req, res, { id }) {
  const me = req.person;
  const subject = loadReadable(ctx, req, id);
  const today = clock.today(ctx);
  const steps = m.subjectSteps(ctx, subject);
  const read = m.readStepIds(ctx, me.id, steps);
  const pa = m.personAssignment(ctx, subject.id, me.id);
  const progress = m.progressFor(ctx, me.id, subject, pa ? pa.due_on : null);
  const questions = m.questionsOf(ctx, subject.id);

  let n = parseInt(req.query.get('step'), 10);
  const done = req.query.get('done') === '1' || (!n && steps.length > 0 && steps.every((s) => read.has(s.id)));
  if (!n || n < 1 || n > steps.length) {
    const firstUnread = steps.findIndex((s) => !read.has(s.id));
    n = firstUnread === -1 ? 1 : firstUnread + 1;
  }
  const step = steps[n - 1];

  const navList = steps.map((s, i) => `<li><a href="/subjects/${h(subject.id)}?step=${i + 1}" data-testid="step-link-${i + 1}"
      class="${read.has(s.id) ? 'read' : ''} ${!done && i + 1 === n ? 'current' : ''}" title="${h(s.title)}">${i + 1}${read.has(s.id) ? ' ✓' : ''}</a></li>`).join('');

  const preview = subject.status !== 'published'
    ? `<div class="flash" data-testid="preview-note">Preview: this subject is ${h(subject.status)} and not visible to learners.</div>` : '';

  const header = `<p><a href="/">← My training</a></p>
    <h1 data-testid="reader-title">${h(subject.title)}</h1>
    <div class="row muted" style="margin-bottom:.8rem">
      <span data-testid="reader-kind">${h(kindLabel(subject))}</span>
      ${pa ? `${statusBadge(progress.status, 'reader-status')} <span data-testid="reader-due">Due ${h(fmtDate(pa.due_on, today))}</span>` : '<span>Not assigned to you</span>'}
      <span data-testid="reader-progress">${progress.readCount} of ${progress.stepCount} steps read · <span data-testid="reader-percent">${progress.percent}%</span></span>
    </div>${preview}
    ${steps.length ? `<ul class="steps-nav" data-testid="steps-nav">${navList}</ul>` : ''}`;

  let main;
  if (!steps.length) {
    main = '<div class="card" data-testid="no-steps">This subject has no steps yet.</div>';
  } else if (done) {
    let policyPart = '';
    if (subject.kind === 'policy') {
      const pv = subject.version ? m.policyVersions(ctx, subject.id).find((x) => x.version === subject.version) : null;
      policyPart = `<div class="card" data-testid="policy-full-text">
        <h3 style="margin-top:0"><span data-testid="policy-version">${subject.version ? `Version ${subject.version}` : 'Draft'}</span> · full text</h3>
        ${pv && pv.change_note ? `<p class="muted" data-testid="policy-change-note">What changed: ${h(pv.change_note)}</p>` : ''}
        ${policyText(steps)}</div>
        ${signatureBlock(ctx, me, subject, progress)}`;
    }
    main = `<div class="card" data-testid="reader-done"><h2 style="margin-top:0">${progress.readCount === progress.stepCount ? 'All steps read' : 'End of subject'}</h2>
      <p>${progress.readCount} of ${progress.stepCount} steps read (${progress.percent}%).${progress.status === STATUS.COMPLETED && pa ? ' <strong data-testid="reader-completed">You have completed this subject.</strong>' : ''}</p>
      <div class="row"><a class="button secondary" href="/subjects/${h(subject.id)}?step=1">Read again from step 1</a><a class="button secondary" href="/">Back to My training</a></div></div>
      ${quizBlock(ctx, subject, progress, questions)}${policyPart}`;
  } else {
    const last = n === steps.length;
    main = `<article class="card" data-testid="reader-step" data-step="${n}">
      <div class="muted" data-testid="step-counter">Step ${n} of ${steps.length}${read.has(step.id) ? ' · read' : ''}</div>
      <h2 style="margin-top:.2rem" data-testid="step-title">${h(step.title)}</h2>
      <div class="step-body" data-testid="step-body">${renderMarkdown(step.body)}</div>
      <form method="post" action="/subjects/${h(subject.id)}/steps/${h(step.id)}/read" class="row" style="margin-top:1rem">
        ${n > 1 ? `<a class="button secondary" href="/subjects/${h(subject.id)}?step=${n - 1}" data-testid="prev-step">Previous</a>` : ''}
        <button type="submit" data-testid="${last ? 'finish' : 'next-step'}">${last ? 'Finish' : 'Next'}</button>
      </form>
    </article>`;
  }

  return layout(ctx, req, { title: subject.title, body: `<section data-testid="reader">${header}${main}</section>` });
}

function markRead(ctx, req, res, { id, stepId }) {
  const me = req.person;
  const subject = loadReadable(ctx, req, id);
  const steps = m.subjectSteps(ctx, subject);
  const idx = steps.findIndex((s) => s.id === stepId);
  if (idx === -1) throw new HttpError(404, 'That step is not part of this subject.');
  // R9: reads are append-only; the first read of a step is the one that counts.
  const already = ctx.db.prepare('SELECT 1 FROM step_read WHERE person_id = ? AND step_id = ?').get(me.id, stepId);
  if (!already) {
    ctx.db.prepare('INSERT INTO step_read (person_id, step_id, read_at) VALUES (?, ?, ?)').run(me.id, stepId, clock.nowIso(ctx));
    m.logEvent(ctx, me.id, 'step.read', { subject_id: subject.id, step_id: stepId });
  }
  const next = idx + 2;
  redirect(res, next <= steps.length ? `/subjects/${encodeURIComponent(subject.id)}?step=${next}` : `/subjects/${encodeURIComponent(subject.id)}?done=1`);
}

// ---------- R3: quiz ----------
function loadQuizSubject(ctx, req, id) {
  const subject = loadReadable(ctx, req, id);
  if (!m.questionCount(ctx, subject.id)) throw new HttpError(404, 'This subject has no quiz.');
  return subject;
}

function quizPage(ctx, req, res, { id }) {
  const me = req.person;
  const subject = loadQuizSubject(ctx, req, id);
  const questions = m.questionsOf(ctx, subject.id);
  const attempts = quiz.attemptsOf(ctx, me.id, subject.id);
  const best = attempts.length ? Math.max(...attempts.map((a) => a.score_percent)) : null;
  const passed = attempts.some((a) => a.passed);
  // The form never carries the correct answers (R3).
  const fields = questions.map((q, i) => `<fieldset class="quiz-q" data-testid="quiz-question-${i + 1}" data-question-id="${h(q.id)}">
      <legend>${i + 1}. ${h(q.text)}</legend>
      ${q.options.map((o, j) => `<label><input type="radio" name="q_${h(q.id)}" value="${j}" required data-testid="quiz-option-${i + 1}-${j + 1}"> <span>${h(o)}</span></label>`).join('')}
    </fieldset>`).join('');
  return layout(ctx, req, {
    title: `Quiz: ${subject.title}`,
    body: `<p><a href="/subjects/${h(subject.id)}?done=1">← ${h(subject.title)}</a></p>
    <h1 data-testid="quiz-title">Quiz: ${h(subject.title)}</h1>
    <p class="muted" data-testid="quiz-summary">${questions.length} questions · ${subject.pass_mark != null ? `pass mark ${subject.pass_mark}%` : 'no pass mark'}
      ${attempts.length ? ` · ${attempts.length} earlier attempt${attempts.length === 1 ? '' : 's'}, best ${best}%${passed ? ' (passed)' : ''}` : ''}</p>
    ${subject.status === 'published' ? `<form method="post" action="/subjects/${h(subject.id)}/quiz" class="card" data-testid="quiz-form">${fields}
      <button type="submit" data-testid="quiz-submit">Submit answers</button></form>`
    : '<p class="card">The quiz opens when the subject is published.</p>'}`,
  });
}

function submitQuiz(ctx, req, res, { id }) {
  const subject = loadQuizSubject(ctx, req, id);
  const r = quiz.submitAttempt(ctx, req.person, subject, req.form);
  redirect(res, `/subjects/${encodeURIComponent(subject.id)}/quiz/attempts/${encodeURIComponent(r.id)}`);
}

function attemptPage(ctx, req, res, { id, attemptId }) {
  const me = req.person;
  const subject = m.getSubject(ctx, id);
  const a = quiz.getAttempt(ctx, attemptId);
  // Your own attempts; admins and the subject's owner may look at anyone's.
  if (!subject || !a || a.subject_id !== subject.id
    || (a.person_id !== me.id && !m.canEditSubject(me, subject))) throw new HttpError(404, 'Attempt not found.');
  const person = m.getPerson(ctx, a.person_id);
  // R3: learners see correct answers only once they have passed.
  const reveal = quiz.hasPassed(ctx, a.person_id, subject.id) || (a.person_id !== me.id && m.canEditSubject(me, subject));
  const correct = quiz.correctCount(a);
  const review = reveal ? `<ol data-testid="quiz-review">${a.answers.map((ans, i) => `<li data-testid="quiz-review-${i + 1}" style="margin-bottom:.6rem">
      <strong>${h(ans.text)}</strong><br>
      <span class="${ans.chosen === ans.correct_option ? 'answer-ok' : 'answer-bad'}">${a.person_id === me.id ? 'Your' : 'Their'} answer: ${h(ans.options[ans.chosen])} ${ans.chosen === ans.correct_option ? '✓' : '✗'}</span><br>
      <span>Correct answer: <span data-testid="quiz-correct-answer-${i + 1}">${h(ans.options[ans.correct_option])}</span></span></li>`).join('')}</ol>`
    : '<p class="muted" data-testid="quiz-answers-hidden">The correct answers are shown once you pass. Retakes are unlimited and your best score counts.</p>';
  return layout(ctx, req, {
    title: `Quiz result: ${subject.title}`,
    body: `<p><a href="/subjects/${h(subject.id)}?done=1">← ${h(subject.title)}</a></p>
    <h1>Quiz result: ${h(subject.title)}</h1>
    <div class="card" data-testid="quiz-attempt" data-score="${a.score_percent}" data-passed="${a.passed}">
      ${person.id !== me.id ? `<p>${h(person.name)}</p>` : ''}
      <p style="font-size:1.4rem;margin:.2rem 0">Score <strong data-testid="quiz-score">${a.score_percent}%</strong>
        ${statusBadge(a.passed ? 'Passed' : 'Not passed', 'quiz-result')}</p>
      <p data-testid="quiz-correct-count">${correct} of ${a.answers.length} correct${subject.pass_mark != null ? ` · pass mark ${subject.pass_mark}%` : ''}</p>
      <p class="muted">Taken ${h(fmtTimestamp(a.at, clock.timeZone(ctx)))}</p>
      ${review}
      <div class="row">${a.person_id === me.id && subject.status === 'published' ? `<a class="button secondary" href="/subjects/${h(subject.id)}/quiz" data-testid="retake-quiz">Retake the quiz</a>` : ''}
        <a class="button" href="/subjects/${h(subject.id)}?done=1" data-testid="back-to-subject">Back to the subject</a></div>
    </div>`,
  });
}

// ---------- R4: signing ----------
function signPolicy(ctx, req, res, { id }) {
  const subject = loadReadable(ctx, req, id);
  const r = policy.sign(ctx, req.person, subject.id, req.form.get('typed_name'));
  redirect(res, withMsg(`/subjects/${encodeURIComponent(subject.id)}?done=1`, `Signed version ${r.version}.`));
}

function canSeeSignature(ctx, me, sig, subject) {
  return sig.person_id === me.id || m.canEditSubject(me, subject);
}

// Every signature shows the exact text of the version signed (section 7).
function signaturePage(ctx, req, res, { sigId }) {
  const me = req.person;
  const sig = policy.getSignature(ctx, sigId);
  const subject = sig && m.getSubject(ctx, sig.subject_id);
  if (!sig || !subject || !canSeeSignature(ctx, me, sig, subject)) throw new HttpError(404, 'Signature not found.');
  const person = m.getPerson(ctx, sig.person_id);
  const snap = m.policySnapshot(ctx, subject.id, sig.version);
  const tz = clock.timeZone(ctx);
  return layout(ctx, req, {
    title: `Signature: ${subject.title}`,
    body: `<p><a href="/history${sig.person_id === me.id ? '' : `/${h(sig.person_id)}`}">← History</a></p>
    <h1 data-testid="signature-title">${h(snap && snap.title ? snap.title : subject.title)}</h1>
    <div class="card" data-testid="signature-record">
      <p><strong data-testid="signature-person">${h(person.name)}</strong> signed
        <strong data-testid="signature-version">version ${sig.version}</strong>
        on <span data-testid="signature-signed-at">${h(fmtTimestamp(sig.signed_at, tz))}</span>
        by typing “<span data-testid="signature-typed-name">${h(sig.typed_name)}</span>”.</p>
      ${subject.version && subject.version !== sig.version ? `<p class="muted" data-testid="signature-current-version">The policy is now at version ${subject.version}${subject.status === 'archived' ? ' (archived)' : ''}.</p>` : ''}
      ${subject.status === 'archived' && subject.version === sig.version ? '<p class="muted">This policy is archived.</p>' : ''}
    </div>
    <h2>Text of version ${sig.version}, as signed</h2>
    <div class="card">${snap ? policyText(snap.steps, 'signature-text') : '<p data-testid="signature-text">The text of this version was not recorded.</p>'}</div>`,
  });
}

// The text of any published version of a policy.
function versionPage(ctx, req, res, { id, version }) {
  const me = req.person;
  const subject = m.getSubject(ctx, id);
  const signedIt = subject && ctx.db.prepare('SELECT 1 FROM signature WHERE person_id = ? AND subject_id = ? LIMIT 1').get(me.id, subject.id);
  if (!subject || subject.kind !== 'policy' || !(m.canReadSubject(ctx, me, subject) || signedIt)) throw new HttpError(404, NOT_AVAILABLE);
  const pv = m.policyVersions(ctx, subject.id).find((x) => String(x.version) === String(version));
  const snap = pv && m.policySnapshot(ctx, subject.id, pv.version);
  if (!pv || !snap) throw new HttpError(404, 'That version does not exist.');
  return layout(ctx, req, {
    title: `${subject.title}, version ${pv.version}`,
    body: `<p><a href="/subjects/${h(subject.id)}">← ${h(subject.title)}</a></p>
    <h1 data-testid="version-title">${h(snap.title || subject.title)}</h1>
    <p><strong data-testid="policy-version">Version ${pv.version}</strong> · published ${h(fmtTimestamp(pv.published_at, clock.timeZone(ctx)))}
      · ${pv.requires_resign ? 'required signing' : 'typo fix, no re-signing'}${pv.version === subject.version ? ' · current version' : ''}</p>
    ${pv.change_note ? `<p class="muted" data-testid="policy-change-note">${h(pv.change_note)}</p>` : ''}
    <div class="card">${policyText(snap.steps)}</div>`,
  });
}

function register(r) {
  r.get('/', myTrainingPage);
  r.get('/subjects/:id', readerPage);
  r.post('/subjects/:id/steps/:stepId/read', markRead);
  r.get('/subjects/:id/quiz', quizPage);
  r.post('/subjects/:id/quiz', submitQuiz);
  r.get('/subjects/:id/quiz/attempts/:attemptId', attemptPage);
  r.post('/subjects/:id/sign', signPolicy);
  r.get('/subjects/:id/versions/:version', versionPage);
  r.get('/signatures/:sigId', signaturePage);
}

module.exports = { register };
