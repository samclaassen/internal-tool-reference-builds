'use strict';
// Phase 3: manager reviews (R4), calibration (R6), release (R7), acknowledgement (R8),
// the Cycle dashboard, and the calibration / reopen / release emails.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, textOf, alertText } = require('../testkit/helpers');

let srv;
test.beforeEach(async () => { srv = await startServer(); });
test.afterEach(async () => { await srv.stop(); });

const MGR = {
  q_went_well: 'Leo stabilised the search indexing service and ended the weekly deploy failures.',
  q_do_better: 'Plan larger changes in writing first and ask for review earlier in the work.',
  q_quality: '4', q_collaboration: '3', q_ownership: '4', q_overall: '4',
};
const IVY_MGR = {
  q_went_well: 'Ivy shipped the billing export end to end and cut the nightly job time sharply.',
  q_do_better: 'Share design docs before building so the team can weigh in earlier.',
  q_quality: '4', q_collaboration: '4', q_ownership: '5', q_overall: '4',
};
const CAL_REASON = 'Calibrated against the engineering bar: strong half, but in line with expectations.';
const outbox = () => srv.app.db.prepare('SELECT * FROM notifications ORDER BY rowid').all();
const events = (type) => srv.app.db.prepare('SELECT * FROM events WHERE type = ?').all(type);
const review = (id) => srv.app.svc.getReview(id);
async function signedIn(first) { const c = srv.client(); await c.login(first); return c; }
async function setClock(to) {
  const c = srv.client();
  const r = await c.post('/dev/clock', { to }, { accept: 'application/json' });
  assert.equal(r.status, 200);
}
// Marcus submits Leo's manager review after Oct 22 (overall 4); Hannah calibrates it to 3.
async function leoSubmittedAndCalibrated() {
  await setClock('2026-10-23T09:00');
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' })).status, 303);
  const hannah = await signedIn('hannah');
  assert.equal((await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: CAL_REASON })).status, 303);
  return { marcus, hannah };
}

// ---------- Phase 3 acceptance checks ----------

test('acceptance 1: Marcus drafts Leo\'s manager review; submitting today is refused (R4); after Oct 22 he submits with overall 4', async () => {
  const marcus = await signedIn('marcus');
  const page = await marcus.get('/reviews/r_h2_leo');
  assert.equal(page.status, 200);
  assert.ok(textOf(page.text).includes("Leo hasn't submitted his self review yet."));
  assert.match(page.text, /<form method="post" action="\/reviews\/r_h2_leo\/manager"/);
  for (const n of ['q_went_well', 'q_do_better', 'q_quality', 'q_collaboration', 'q_ownership', 'q_overall']) assert.match(page.text, new RegExp(`name="${n}"`), n);
  assert.match(page.text, /<option value="4">4, Exceeds expectations<\/option>/);
  assert.ok(textOf(page.text).includes('Submit manager review'));
  assert.match(page.text, /data-testid="r4-hint"/);

  const draft = await marcus.post('/reviews/r_h2_leo/manager', { q_went_well: MGR.q_went_well, q_overall: '4', action: 'save' });
  assert.equal(draft.status, 303);
  assert.equal(review('r_h2_leo').manager_status, 'draft');
  assert.equal(review('r_h2_leo').overall_rating, null); // only set on submit
  const drafted = await marcus.get(draft.location);
  assert.ok(drafted.text.includes(MGR.q_went_well));

  const refused = await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });
  assert.equal(refused.status, 403);
  assert.equal(alertText(refused.text), "Leo hasn't submitted his self review. You can submit after Oct 22.");
  assert.ok(refused.text.includes(MGR.q_do_better)); // what he typed is kept on the form
  assert.equal(review('r_h2_leo').manager_status, 'draft');
  const json = await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' }, { accept: 'application/json' });
  assert.equal(json.status, 403);
  assert.equal(JSON.parse(json.text).error, "Leo hasn't submitted his self review. You can submit after Oct 22.");

  // Still Oct 22 at 23:00: not yet.
  await setClock('2026-10-22T23:00');
  assert.equal((await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' })).status, 403);

  await setClock('2026-10-23T09:00');
  const ok = await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });
  assert.equal(ok.status, 303);
  const r = review('r_h2_leo');
  assert.deepEqual([r.manager_status, r.overall_rating, r.self_status], ['submitted', 4, 'draft']);
  assert.ok(r.manager_submitted_at);
  const after = await marcus.get(ok.location);
  const t = textOf(after.text);
  assert.ok(t.includes('Your manager review is submitted.'));
  assert.ok(t.includes('Overall rating: 4, Exceeds expectations'));
  assert.ok(!after.text.includes('action="/reviews/r_h2_leo/manager"')); // read-only now
  const again = await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, q_overall: '5', action: 'save' });
  assert.equal(again.status, 403);
  assert.match(alertText(again.text), /submitted and read-only/);
  assert.equal(events('manager_review.submitted').length, 1);
  assert.equal(events('manager_review.draft_saved').length, 1);
});

test('acceptance 2: Hannah calibrates Leo from 4 to 3 with a reason; Marcus is emailed and sees the reason', async () => {
  await setClock('2026-10-23T09:00');
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });

  const hannah = await signedIn('hannah');
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.equal(dash.status, 200);
  const dt = textOf(dash.text);
  assert.ok(dt.includes('Calibration') && dt.includes('Engineering') && dt.includes('Design'));
  assert.match(dash.text, /<form method="post" action="\/reviews\/r_h2_leo\/calibrate"/);
  assert.ok(dt.includes('Calibrated rating for Leo Grant') && dt.includes('Reason for calibrating Leo Grant') && dt.includes('Calibrate Leo Grant'));
  assert.match(dash.text, /data-testid="final-rating-r_h2_leo">4, Exceeds expectations</);

  const before = outbox().length;
  const noReason = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: '' });
  assert.equal(noReason.status, 422);
  assert.match(alertText(noReason.text), /Give a reason of at least 10 characters/);
  const short = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: 'Too short' });
  assert.equal(short.status, 422);
  assert.equal(review('r_h2_leo').calibrated_rating, null);
  assert.equal(outbox().length, before);

  const ok = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: CAL_REASON });
  assert.equal(ok.status, 303);
  const r = review('r_h2_leo');
  assert.deepEqual([r.overall_rating, r.calibrated_rating, r.calibration_reason], [4, 3, CAL_REASON]);
  const notice = textOf((await hannah.get(ok.location)).text);
  assert.ok(notice.includes("Calibrated Leo Grant's overall rating from 4 to 3. Marcus Webb was emailed the reason."));
  const mail = outbox().slice(before);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].kind, mail[0].to_email, mail[0].subject, mail[0].status], ['calibration', 'marcus@pinecrest.example', "Leo Grant's overall rating was calibrated to 3", 'logged']);
  assert.ok(mail[0].body.includes(CAL_REASON));
  assert.equal(events('review.calibrated').length, 1);

  const page = await marcus.get('/reviews/r_h2_leo');
  const t = textOf(page.text);
  assert.ok(t.includes(`Reason: ${CAL_REASON}`));
  assert.ok(t.includes('Rating before calibration: 4, Exceeds expectations'));
  assert.ok(t.includes('Calibrated rating: 3, Meets expectations'));
  assert.match(page.text, /data-testid="final-rating"><strong>3, Meets expectations</);
});

test('acceptance 3: before release Leo sees no part of Marcus\'s review, including by a direct request', async () => {
  await leoSubmittedAndCalibrated();
  await setClock('2026-11-11T09:00');
  const leo = await signedIn('leo');
  const page = await leo.get('/reviews/r_h2_leo');
  assert.equal(page.status, 200);
  const t = textOf(page.text);
  assert.ok(t.includes("Your manager's review is shared with you when the review is released"));
  assert.ok(!page.text.includes(MGR.q_went_well) && !page.text.includes(MGR.q_do_better));
  assert.ok(!/calibrat/i.test(t));
  assert.ok(!t.includes('Meets expectations') && !t.includes('Exceeds expectations'));
  assert.ok(!page.text.includes('data-testid="final-rating"'));
  const json = await leo.get('/reviews/r_h2_leo', { accept: 'application/json' });
  assert.equal(json.status, 200);
  const j = JSON.parse(json.text);
  assert.equal(j.manager_review, null);
  assert.equal(j.final_rating, null);
  assert.ok(!('overall_rating' in j) && !('calibration' in j) && !('manager_status' in j));
  assert.ok(!json.text.includes(MGR.q_went_well) && !json.text.includes(CAL_REASON));
  // Leo cannot write or submit the manager section, calibrate, release or acknowledge.
  assert.equal((await leo.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'save' })).status, 403);
  assert.equal((await leo.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '5', reason: CAL_REASON })).status, 403);
  assert.equal((await leo.post('/reviews/r_h2_leo/release')).status, 403);
  const ack = await leo.post('/reviews/r_h2_leo/acknowledge', { comment: 'early' });
  assert.equal(ack.status, 403);
  assert.equal(alertText(ack.text), 'You can acknowledge your review once it is released.');
  assert.ok(!ack.text.includes(MGR.q_went_well));
});

test('acceptance 4: at Nov 12 Hannah releases Leo\'s review: emailed, sees answers and "3, Meets expectations", nothing about calibration, no peer feedback', async () => {
  await leoSubmittedAndCalibrated();
  const hannah = await signedIn('hannah');
  await setClock('2026-11-11T09:00');
  const early = await hannah.post('/reviews/r_h2_leo/release');
  assert.equal(early.status, 403);
  assert.equal(alertText(early.text), 'Reviews can be released on or after Thu Nov 12.');
  assert.equal(review('r_h2_leo').released_at, null);

  await setClock('2026-11-12T09:00');
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.ok(textOf(dash.text).includes("Release Leo Grant's review"));
  assert.ok(textOf(dash.text).includes('Release all ready reviews'));
  const before = outbox().length;
  const rel = await hannah.post('/reviews/r_h2_leo/release');
  assert.equal(rel.status, 303);
  assert.ok(review('r_h2_leo').released_at);
  assert.ok(textOf((await hannah.get(rel.location)).text).includes("Released Leo Grant's review. Leo Grant was emailed."));
  const mail = outbox().slice(before);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].kind, mail[0].to_email, mail[0].subject], ['review_released', 'leo@pinecrest.example', 'Your H2 2026 review is ready']);
  assert.ok(mail[0].body.includes('/reviews/r_h2_leo'));
  assert.ok(!/calibrat/i.test(mail[0].body));
  assert.equal(events('review.released').filter((e) => JSON.parse(e.data).review_id === 'r_h2_leo').length, 1);

  const leo = await signedIn('leo');
  const page = await leo.get('/reviews/r_h2_leo');
  const t = textOf(page.text);
  assert.ok(t.includes(MGR.q_went_well) && t.includes(MGR.q_do_better));
  assert.ok(t.includes('Collaboration 3, Solid'));
  assert.match(page.text, /data-testid="final-rating"><strong>3, Meets expectations<\/strong>/);
  assert.ok(t.includes('Final rating 3, Meets expectations'));
  assert.ok(!/calibrat/i.test(t));
  assert.ok(!t.includes('Exceeds expectations')); // the rating before calibration never shows
  assert.ok(!t.includes(CAL_REASON));
  assert.ok(!page.text.includes('id="peerfb-h"') && !page.text.includes('data-testid="peer-feedback-shared"'));
  assert.match(page.text, /data-testid="released"/);
  assert.match(page.text, /action="\/reviews\/r_h2_leo\/acknowledge"/);
  const j = JSON.parse((await leo.get('/reviews/r_h2_leo', { accept: 'application/json' })).text);
  assert.equal(j.final_rating, 3);
  assert.ok(!('overall_rating' in j) && !('calibration' in j));
  assert.ok(!j.manager_review.some((a) => a.question_id === 'overall'));
  assert.ok(!('peer_feedback' in j));
  // Released is read-only: no more self-review edits for Leo.
  assert.equal((await leo.post('/reviews/r_h2_leo/self', { q_went_well: 'Changing my self review after release.', action: 'save' })).status, 403);
});

test('acceptance 5: Leo acknowledges with a comment; the review shows Acknowledged and nothing can change, including by direct requests', async () => {
  const { marcus, hannah } = await leoSubmittedAndCalibrated();
  await setClock('2026-11-12T09:00');
  await hannah.post('/reviews/r_h2_leo/release');
  const leo = await signedIn('leo');
  const tooLong = await leo.post('/reviews/r_h2_leo/acknowledge', { comment: 'x'.repeat(1001) });
  assert.equal(tooLong.status, 422);
  assert.match(alertText(tooLong.text), /at most 1,000 characters/);
  assert.equal(review('r_h2_leo').acknowledged_at, null);

  const comment = 'Thanks Marcus. I agree on planning in writing and will try it on the next indexing change.';
  const ack = await leo.post('/reviews/r_h2_leo/acknowledge', { comment });
  assert.equal(ack.status, 303);
  const page = await leo.get(ack.location);
  const t = textOf(page.text);
  assert.ok(t.includes('You acknowledged your review.'));
  assert.ok(t.includes('Acknowledged') && t.includes(comment));
  assert.match(page.text, /data-testid="acknowledged"/);
  assert.ok(!page.text.includes('action="/reviews/r_h2_leo/acknowledge"'));
  const r1 = review('r_h2_leo');
  assert.ok(r1.acknowledged_at);
  assert.equal(r1.acknowledgement_comment, comment);
  assert.equal(events('review.acknowledged').filter((e) => JSON.parse(e.data).review_id === 'r_h2_leo').length, 1);

  // The manager and admins see the acknowledgement and the comment.
  assert.ok(textOf((await marcus.get('/reviews/r_h2_leo')).text).includes(comment));
  assert.ok(textOf((await hannah.get('/reviews/r_h2_leo')).text).includes(comment));

  // Nothing else can change.
  const tries = [
    [leo, '/reviews/r_h2_leo/acknowledge', { comment: 'A different comment.' }],
    [leo, '/reviews/r_h2_leo/self', { q_went_well: 'Trying to edit after acknowledging it.', action: 'save' }],
    [marcus, '/reviews/r_h2_leo/manager', { ...MGR, q_overall: '5', action: 'save' }],
    [marcus, '/reviews/r_h2_leo/manager', { ...MGR, q_overall: '5', action: 'submit' }],
    [hannah, '/reviews/r_h2_leo/calibrate', { calibrated_rating: '2', reason: CAL_REASON }],
    [hannah, '/reviews/r_h2_leo/reopen', { section: 'manager', reason: 'Please revise.' }],
    [hannah, '/reviews/r_h2_leo/reopen', { section: 'self', reason: 'Please revise.' }],
    [hannah, '/reviews/r_h2_leo/release', {}],
  ];
  for (const [c, p, f] of tries) {
    const r = await c.post(p, f);
    assert.equal(r.status, 403, `${p} ${JSON.stringify(f).slice(0, 40)}`);
    assert.ok(alertText(r.text), p);
  }
  const r2 = review('r_h2_leo');
  assert.deepEqual(r2, r1);
  const answers = srv.app.db.prepare("SELECT question_id, text, rating FROM answers WHERE review_id = 'r_h2_leo' AND section = 'manager' ORDER BY question_id").all();
  assert.equal(answers.find((a) => a.question_id === 'overall').rating, 4);
  assert.equal(answers.find((a) => a.question_id === 'went_well').text, MGR.q_went_well);
});

// ---------- manager review rules ----------

test('R4: a manager can submit at once when the self review is submitted; required answers and the overall rating are needed', async () => {
  const marcus = await signedIn('marcus');
  const missing = await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, q_overall: '', action: 'submit' });
  assert.equal(missing.status, 422);
  assert.match(alertText(missing.text), /Your manager review was not submitted/);
  assert.match(alertText(missing.text), /"Overall rating" needs a rating from 1 to 5/);
  const shortText = await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, q_do_better: 'Too short', action: 'submit' });
  assert.equal(shortText.status, 422);
  assert.match(alertText(shortText.text), /needs at least 20 characters/);
  const bad = await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, q_overall: '6', action: 'submit' });
  assert.equal(bad.status, 422);
  const foreign = await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, q_peer_keep: 'x'.repeat(30), action: 'save' });
  assert.equal(foreign.status, 403);
  assert.equal(review('r_h2_ivy').manager_status, 'not_started');
  const ok = await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' });
  assert.equal(ok.status, 303); // Ivy submitted her self review, so R4 holds today (Oct 15)
  assert.equal(review('r_h2_ivy').overall_rating, 4);
});

test('manager review: only the manager on the review writes it; admins see it only once submitted', async () => {
  const hannah = await signedIn('hannah');
  const kai = await signedIn('kai');
  const dan = await signedIn('dan');
  assert.equal((await hannah.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'save' })).status, 403);
  assert.equal((await kai.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'save' })).status, 403);
  assert.equal((await dan.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'save' })).status, 403); // skip-level
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'save' });
  let h = await hannah.get('/reviews/r_h2_ivy');
  assert.ok(!h.text.includes(IVY_MGR.q_went_well));
  assert.ok(textOf(h.text).includes("Marcus Webb's review is shown here once it is submitted."));
  assert.ok(!JSON.parse((await hannah.get('/reviews/r_h2_ivy', { accept: 'application/json' })).text).manager_review);
  await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' });
  h = await hannah.get('/reviews/r_h2_ivy');
  assert.ok(h.text.includes(IVY_MGR.q_went_well));
  assert.ok(textOf(h.text).includes('Overall rating: 4, Exceeds expectations'));
  // The employee does not see it before release.
  const ivy = await signedIn('ivy');
  assert.ok(!(await ivy.get('/reviews/r_h2_ivy')).text.includes(IVY_MGR.q_went_well));
});

// ---------- calibration (R6) ----------

test('R6: calibration only by admins, only once the manager review is submitted, with a different rating, never on your own review', async () => {
  const hannah = await signedIn('hannah');
  const early = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: CAL_REASON });
  assert.equal(early.status, 403);
  assert.match(alertText(early.text), /manager review isn't submitted yet/);
  await setClock('2026-10-23T09:00');
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });
  assert.equal((await marcus.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: CAL_REASON })).status, 403);
  const same = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '4', reason: CAL_REASON });
  assert.equal(same.status, 422);
  assert.match(alertText(same.text), /already 4, Exceeds expectations/);
  const none = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '', reason: CAL_REASON });
  assert.equal(none.status, 422);
  const long = await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: 'x'.repeat(501) });
  assert.equal(long.status, 422);
  assert.match(alertText(long.text), /at most 500 characters/);
  // Re-calibration is allowed (with a new reason and email).
  assert.equal((await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: CAL_REASON })).status, 303);
  assert.equal((await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '2', reason: 'Second look after the calibration meeting.' })).status, 303);
  assert.equal(review('r_h2_leo').calibrated_rating, 2);
  assert.equal(outbox().filter((n) => n.kind === 'calibration').length, 2);

  // Hannah's own review: Dan writes it; Hannah cannot calibrate it and doesn't see its ratings on the dashboard.
  const dan = await signedIn('dan');
  assert.equal((await dan.post('/reviews/r_h2_hannah/manager', { ...MGR, q_overall: '5', action: 'submit' })).status, 303);
  const own = await hannah.post('/reviews/r_h2_hannah/calibrate', { calibrated_rating: '4', reason: CAL_REASON });
  assert.equal(own.status, 403);
  assert.match(alertText(own.text), /can't calibrate your own review/);
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.ok(textOf(dash.text).includes('Your own review: its ratings are hidden from you'));
  assert.ok(!dash.text.includes('action="/reviews/r_h2_hannah/calibrate"'));
  assert.ok(!dash.text.includes('data-testid="final-rating-r_h2_hannah"'));
});

// ---------- reopen ----------

test('reopen: an admin reopens a submitted self review with a reason; the author is emailed and can edit again', async () => {
  const hannah = await signedIn('hannah');
  const page = await hannah.get('/reviews/r_h2_ivy');
  assert.ok(textOf(page.text).includes('Reason for reopening the self review') && textOf(page.text).includes('Reopen self review'));
  const noReason = await hannah.post('/reviews/r_h2_ivy/reopen', { section: 'self', reason: '' });
  assert.equal(noReason.status, 422);
  assert.match(alertText(noReason.text), /Give a reason/);
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.post('/reviews/r_h2_ivy/reopen', { section: 'self', reason: 'Please add more.' })).status, 403);
  assert.equal((await hannah.post('/reviews/r_h2_leo/reopen', { section: 'self', reason: 'Nothing to reopen.' })).status, 403); // Leo's is a draft
  assert.equal((await hannah.post('/reviews/r_h2_ivy/reopen', { section: 'peer', reason: 'Not a section.' })).status, 403);

  const before = outbox().length;
  const reason = 'Please add the migration plan work to what went well.';
  const ok = await hannah.post('/reviews/r_h2_ivy/reopen', { section: 'self', reason });
  assert.equal(ok.status, 303);
  assert.ok(textOf((await hannah.get(ok.location)).text).includes('The self review was reopened. Ivy Tan was emailed the reason.'));
  const r = review('r_h2_ivy');
  assert.deepEqual([r.self_status, r.self_submitted_at], ['draft', null]);
  const mail = outbox().slice(before);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].kind, mail[0].to_email, mail[0].subject], ['section_reopened', 'ivy@pinecrest.example', 'Your self review was reopened']);
  assert.ok(mail[0].body.includes(reason));
  assert.equal(events('review.section_reopened').length, 1);
  // Ivy can edit again; Marcus no longer sees it until she resubmits.
  const ivy = await signedIn('ivy');
  assert.match((await ivy.get('/reviews/r_h2_ivy')).text, /action="\/reviews\/r_h2_ivy\/self"/);
  assert.ok(textOf((await marcus.get('/reviews/r_h2_ivy')).text).includes("Ivy hasn't submitted her self review yet."));
});

test('reopen: reopening the manager review clears its submitted rating and calibration; the manager is emailed', async () => {
  const { marcus, hannah } = await leoSubmittedAndCalibrated();
  const page = await hannah.get('/reviews/r_h2_leo');
  assert.ok(textOf(page.text).includes('Reopen manager review'));
  const before = outbox().length;
  const ok = await hannah.post('/reviews/r_h2_leo/reopen', { section: 'manager', reason: 'Please add an example for the ownership rating.' });
  assert.equal(ok.status, 303);
  const r = review('r_h2_leo');
  assert.deepEqual([r.manager_status, r.overall_rating, r.calibrated_rating, r.calibration_reason], ['draft', null, null, null]);
  const mail = outbox().slice(before);
  assert.deepEqual([mail.length, mail[0].to_email, mail[0].subject], [1, 'marcus@pinecrest.example', 'Your manager review of Leo Grant was reopened']);
  const m = await marcus.get('/reviews/r_h2_leo');
  assert.match(m.text, /action="\/reviews\/r_h2_leo\/manager"/);
  assert.ok(m.text.includes(MGR.q_went_well)); // the draft keeps the answers
  assert.equal((await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' })).status, 303);
  assert.equal(review('r_h2_leo').overall_rating, 4);
});

// ---------- release (R7) ----------

test('R7: release all at once releases only reviews with a submitted manager section and emails each employee', async () => {
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' });
  await setClock('2026-10-23T09:00');
  await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });
  const hannah = await signedIn('hannah');
  const early = await hannah.post('/cycles/c_h2_2026/release');
  assert.equal(early.status, 403);
  assert.equal(alertText(early.text), 'Reviews can be released on or after Thu Nov 12.');
  assert.equal((await hannah.post('/reviews/r_h2_kai/release')).status, 403);
  assert.equal((await marcus.post('/cycles/c_h2_2026/release')).status, 403); // not an admin

  await setClock('2026-11-12T09:00');
  const notReady = await hannah.post('/reviews/r_h2_kai/release');
  assert.equal(notReady.status, 403);
  assert.match(alertText(notReady.text), /Kai Moore's manager review isn't submitted/);
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.match(dash.text, /data-testid="release-ready-count">2</);
  const before = outbox().length;
  const all = await hannah.post('/cycles/c_h2_2026/release');
  assert.equal(all.status, 303);
  assert.ok(textOf((await hannah.get(all.location)).text).includes('Released 2 reviews; each employee was emailed. 5 reviews are not released'));
  const mail = outbox().slice(before);
  assert.deepEqual(mail.map((n) => n.to_email).sort(), ['ivy@pinecrest.example', 'leo@pinecrest.example']);
  assert.ok(mail.every((n) => n.subject === 'Your H2 2026 review is ready' && n.kind === 'review_released'));
  assert.ok(review('r_h2_ivy').released_at && review('r_h2_leo').released_at);
  assert.equal(review('r_h2_kai').released_at, null);
  const again = await hannah.post('/cycles/c_h2_2026/release');
  assert.equal(again.status, 409);
  assert.match(alertText(again.text), /No reviews are ready to release/);
  assert.equal((await hannah.post('/reviews/r_h2_ivy/release')).status, 403); // already released
  // After release nothing can be calibrated or reopened.
  assert.equal((await hannah.post('/reviews/r_h2_ivy/calibrate', { calibrated_rating: '3', reason: CAL_REASON })).status, 403);
  assert.equal((await hannah.post('/reviews/r_h2_ivy/reopen', { section: 'self', reason: 'Too late now.' })).status, 403);
});

test('release with peer feedback: Ivy sees both peers\' answers without names after release; the manager still sees names', async () => {
  const kai = await signedIn('kai');
  const leo = await signedIn('leo');
  await kai.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'Ivy explains trade-offs clearly in every design review.', q_peer_differently: 'Share early drafts with design before building.', action: 'submit' });
  await leo.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'Pairing with me on hard bugs and writing migration plans.', q_peer_differently: 'Ask for help sooner when she is stuck for a day.', action: 'submit' });
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' });
  await setClock('2026-11-12T09:00');
  const hannah = await signedIn('hannah');
  assert.equal((await hannah.post('/reviews/r_h2_ivy/release')).status, 303);
  const ivy = await signedIn('ivy');
  const page = await ivy.get('/reviews/r_h2_ivy');
  const t = textOf(page.text);
  assert.match(page.text, /data-testid="peer-feedback-shared"/);
  assert.ok(t.includes('Ivy explains trade-offs') && t.includes('Pairing with me on hard bugs'));
  const fb = t.slice(t.indexOf('Shared without names'), t.indexOf('Manager review Status'));
  assert.ok(!fb.includes('Kai Moore') && !fb.includes('Leo Grant'));
  assert.ok(t.includes('Final rating 4, Exceeds expectations'));
  assert.match((await marcus.get('/reviews/r_h2_ivy')).text, /data-testid="peer-feedback-p_kai"/);
});

// ---------- acknowledgement (R8) ----------

test('R8: only the employee acknowledges, after release; the comment is optional', async () => {
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' });
  await setClock('2026-11-12T09:00');
  const hannah = await signedIn('hannah');
  await hannah.post('/reviews/r_h2_ivy/release');
  assert.equal((await marcus.post('/reviews/r_h2_ivy/acknowledge', { comment: 'Not mine.' })).status, 403);
  assert.equal((await hannah.post('/reviews/r_h2_ivy/acknowledge', {})).status, 403);
  const kai = await signedIn('kai');
  assert.equal((await kai.post('/reviews/r_h2_ivy/acknowledge', {})).status, 403);
  const ivy = await signedIn('ivy');
  assert.equal((await ivy.post('/reviews/r_h2_ivy/acknowledge', { comment: '   ' })).status, 303);
  const r = review('r_h2_ivy');
  assert.ok(r.acknowledged_at);
  assert.equal(r.acknowledgement_comment, null);
  assert.ok(textOf((await ivy.get('/')).text).includes('Acknowledged'));
  // Peer feedback can't change after release either.
  assert.equal((await kai.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'x'.repeat(30), action: 'save' })).status, 403);
});

// ---------- dashboard ----------

test('Cycle dashboard: each step\'s status, calibration by team, release controls; admins only', async () => {
  const hannah = await signedIn('hannah');
  const dash = await hannah.get('/cycles/c_h2_2026');
  const t = textOf(dash.text);
  assert.match(dash.text, /data-testid="review-row-r_h2_ivy"/);
  assert.ok(t.includes('Peers') && t.includes('Acknowledged'));
  assert.ok(t.includes('2 approved, 0 submitted'));
  assert.ok(t.includes('0 approved, 0 submitted, 2 to approve'));
  for (const team of ['Design', 'Engineering', 'People']) assert.ok(t.includes(team), team);
  assert.match(dash.text, /data-testid="calibration-row-r_h2_leo"/);
  assert.ok(t.includes('Waiting for the manager review'));
  assert.match(dash.text, /data-testid="release-not-yet"/);
  assert.match(dash.text, /data-testid="release-ready-count">0</);
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.get('/cycles/c_h2_2026')).status, 403);
  // The closed H1 cycle shows its calibration table read-only and no release controls.
  const h1 = await hannah.get('/cycles/c_h1_2026');
  assert.ok(textOf(h1.text).includes('Cycle closed'));
  assert.ok(!h1.text.includes('action="/cycles/c_h1_2026/release"'));
});
