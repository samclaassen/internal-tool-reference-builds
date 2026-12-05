'use strict';
// Phase 2: Peers screen, peer feedback (R5, section 6 peer rows), peer emails and the Outbox.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, textOf, alertText } = require('../testkit/helpers');

let srv;
test.beforeEach(async () => { srv = await startServer(); });
test.afterEach(async () => { await srv.stop(); });

const KAI_FEEDBACK = {
  q_peer_keep: 'Ivy keeps the billing work moving and explains trade-offs clearly in reviews.',
  q_peer_differently: 'Share design docs earlier so the design team can weigh in before the build.',
};
const LEO_FEEDBACK = {
  q_peer_keep: 'Pairing with me on hard bugs and writing thorough migration plans.',
  q_peer_differently: 'Ask for help sooner when she is stuck on something for a whole day.',
};
const outbox = () => srv.app.db.prepare('SELECT * FROM notifications ORDER BY rowid').all();
const events = (type) => srv.app.db.prepare('SELECT * FROM events WHERE type = ?').all(type);
const prStatus = (id) => srv.app.svc.getPeerRequest(id).status;
async function signedIn(first) { const c = srv.client(); await c.login(first); return c; }

// ---------- Phase 2 acceptance checks ----------

test('acceptance 1: as Sofia, Kai\'s proposed peers are Ivy and Ella; approving Ivy emails her, declining Ella with a reason emails Kai', async () => {
  const sofia = await signedIn('sofia');
  const page = await sofia.get('/peers');
  assert.equal(page.status, 200);
  const t = textOf(page.text);
  assert.ok(t.includes("Kai Moore's peers"));
  assert.ok(t.includes('Approve Ivy Tan') && t.includes('Approve Ella Ford'));
  assert.ok(t.includes('Reason for declining Ella Ford'));
  const before = outbox().length;

  const ok = await sofia.post('/peer-requests/pr_kai_ivy/approve');
  assert.equal(ok.status, 303);
  assert.equal(prStatus('pr_kai_ivy'), 'approved');
  assert.equal(srv.app.svc.getPeerRequest('pr_kai_ivy').decided_by, 'p_sofia');
  const after = textOf((await sofia.get(ok.location)).text);
  assert.ok(after.includes('Approved Ivy Tan for Kai Moore. Ivy Tan was emailed a request.'));
  let mail = outbox().slice(before);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'ivy@pinecrest.example');
  assert.equal(mail[0].subject, 'Kai Moore asked for your feedback (due Thu Oct 29)');
  assert.equal(mail[0].kind, 'peer_approved');
  assert.equal(mail[0].status, 'logged');
  assert.ok(mail[0].body.includes('/reviews/r_h2_kai/peer'));

  const noReason = await sofia.post('/peer-requests/pr_kai_ella/decline', { reason: '   ' });
  assert.equal(noReason.status, 422);
  assert.match(alertText(noReason.text), /Give a reason/);
  assert.equal(prStatus('pr_kai_ella'), 'proposed');

  const reason = 'Ella has not worked with Kai on any project this half.';
  const dec = await sofia.post('/peer-requests/pr_kai_ella/decline', { reason });
  assert.equal(dec.status, 303);
  const pr = srv.app.svc.getPeerRequest('pr_kai_ella');
  assert.deepEqual([pr.status, pr.reason, pr.decided_by], ['declined', reason, 'p_sofia']);
  mail = outbox().slice(before);
  assert.equal(mail.length, 2);
  assert.equal(mail[1].to_email, 'kai@pinecrest.example');
  assert.equal(mail[1].subject, "Ella Ford won't be asked for feedback");
  assert.ok(mail[1].body.includes(reason));
  assert.equal(events('peer.approved').filter((e) => JSON.parse(e.data).peer_request_id === 'pr_kai_ivy').length, 1);
  assert.equal(events('peer.declined').length, 1);

  // Kai sees the decision and the reason; Ivy now has a request waiting.
  const kai = await signedIn('kai');
  const kt = textOf((await kai.get('/peers')).text);
  assert.ok(kt.includes('Ella Ford Declined by your manager ' + reason));
  const ivy = await signedIn('ivy');
  assert.ok(textOf((await ivy.get('/')).text).includes('Kai Moore asked for your feedback (due Thu Oct 29)'));
});

test('acceptance 2: Kai\'s peer form on Ivy\'s review asks the two peer questions; after he submits he sees only his own answers', async () => {
  const kai = await signedIn('kai');
  const home = await kai.get('/');
  assert.ok(home.text.includes('href="/reviews/r_h2_ivy/peer"'));
  const form = await kai.get('/reviews/r_h2_ivy/peer');
  assert.equal(form.status, 200);
  const t = textOf(form.text);
  assert.ok(t.includes('What should Ivy keep doing?'));
  assert.ok(t.includes('What could Ivy do differently?'));
  assert.ok(!t.includes('{name}'));
  assert.match(form.text, /<textarea id="q_peer_keep" name="q_peer_keep"/);
  assert.match(form.text, /<textarea id="q_peer_differently" name="q_peer_differently"/);
  assert.ok(t.includes('Submit peer feedback'));
  assert.ok(!t.includes('What went well this half?')); // only peer questions
  assert.ok(!t.includes('billing export end to end')); // nothing of Ivy's self review

  // Leo saves a draft first: Kai must never see it.
  const leo = await signedIn('leo');
  assert.equal((await leo.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'LEO-DRAFT pairing with me on bugs', action: 'save' })).status, 303);

  const sub = await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, action: 'submit' });
  assert.equal(sub.status, 303);
  assert.equal(prStatus('pr_ivy_kai'), 'submitted');
  assert.ok(srv.app.svc.getPeerRequest('pr_ivy_kai').submitted_at);
  assert.equal(sub.location, '/reviews/r_h2_ivy/peer?saved=submitted');
  const after = await kai.get(sub.location);
  const at = textOf(after.text);
  assert.ok(at.includes('Your peer feedback is submitted.'));
  assert.ok(at.includes(KAI_FEEDBACK.q_peer_keep) && at.includes(KAI_FEEDBACK.q_peer_differently));
  assert.ok(at.includes('Read-only'));
  assert.ok(!/<textarea id="q_peer/.test(after.text));
  assert.ok(!after.text.includes('LEO-DRAFT'));
  assert.ok(!at.includes('billing export end to end'));
  // The review page itself stays refused to a peer (section 6 worked example), with a pointer to the peer page.
  const rev = await kai.get('/reviews/r_h2_ivy');
  assert.equal(rev.status, 403);
  assert.ok(!rev.text.includes(KAI_FEEDBACK.q_peer_keep));
  assert.ok(rev.text.includes('href="/reviews/r_h2_ivy/peer"'));
  // Submitted is read-only.
  const again = await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, q_peer_keep: 'Changing my mind after submitting it.', action: 'save' });
  assert.equal(again.status, 403);
  assert.match(alertText(again.text), /submitted and read-only/);
});

test('acceptance 3: Marcus sees Kai\'s peer answers on Ivy\'s review with Kai\'s name', async () => {
  const kai = await signedIn('kai');
  await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, action: 'submit' });
  const leo = await signedIn('leo');
  await leo.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'LEO-DRAFT not submitted yet, still writing', action: 'save' });
  const marcus = await signedIn('marcus');
  const r = await marcus.get('/reviews/r_h2_ivy');
  assert.equal(r.status, 200);
  const t = textOf(r.text);
  assert.ok(t.includes(`Peer feedback Kai Moore Submitted`));
  assert.ok(t.includes(`What should Ivy keep doing? ${KAI_FEEDBACK.q_peer_keep}`));
  assert.ok(t.includes(`What could Ivy do differently? ${KAI_FEEDBACK.q_peer_differently}`));
  assert.match(r.text, /data-testid="peer-feedback-p_kai"><h3>Kai Moore<\/h3>/);
  assert.ok(!r.text.includes('LEO-DRAFT')); // drafts are never shown
  assert.ok(!r.text.includes('data-testid="peer-feedback-p_leo"'));
  // Admins see submitted peer feedback too, with names.
  const hannah = await signedIn('hannah');
  assert.ok(textOf((await hannah.get('/reviews/r_h2_ivy')).text).includes(`Kai Moore Submitted`));
  // Ivy (the employee) sees no peer feedback before release.
  const ivy = await signedIn('ivy');
  const it = await ivy.get('/reviews/r_h2_ivy');
  assert.ok(!it.text.includes(KAI_FEEDBACK.q_peer_keep));
  assert.ok(!textOf(it.text).includes('Kai Moore Submitted'));
});

test('acceptance 4: after the clock moves past Oct 29, Leo\'s peer form for Ivy is closed and a direct submission is refused', async () => {
  const leo = await signedIn('leo');
  // Still open late on the due date (due dates end at 23:59 America/Chicago).
  await leo.post('/dev/clock', { to: '2026-10-29T23:58' });
  assert.match((await leo.get('/reviews/r_h2_ivy/peer')).text, /<textarea id="q_peer_keep"/);
  await leo.post('/dev/clock', { to: '2026-10-30T00:01' });
  const page = await leo.get('/reviews/r_h2_ivy/peer');
  assert.equal(page.status, 200);
  const t = textOf(page.text);
  assert.ok(t.includes('Peer feedback closed at the end of Thu Oct 29.'));
  assert.ok(t.includes('This form is closed.'));
  assert.ok(!/<textarea id="q_peer/.test(page.text));
  assert.ok(!t.includes('Submit peer feedback'));
  const post = await leo.post('/reviews/r_h2_ivy/peer', { ...LEO_FEEDBACK, action: 'submit' });
  assert.equal(post.status, 403);
  assert.match(alertText(post.text), /Peer feedback closed at the end of Thu Oct 29/);
  const json = await leo.post('/reviews/r_h2_ivy/peer', { ...LEO_FEEDBACK, action: 'submit' }, { accept: 'application/json' });
  assert.equal(json.status, 403);
  assert.equal(prStatus('pr_ivy_leo'), 'approved');
  assert.equal(srv.app.svc.answersFor('r_h2_ivy', 'peer').length, 0);
  // Declining is closed too.
  assert.equal((await leo.post('/reviews/r_h2_ivy/peer/decline', { reason: 'Too late now.' })).status, 403);
});

// ---------- R5 and section 7 rules ----------

test('R5: only approved peers can open or submit peer feedback', async () => {
  const ella = await signedIn('ella'); // not asked
  const r = await ella.get('/reviews/r_h2_ivy/peer');
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /only peers approved by her manager/);
  assert.equal((await ella.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, action: 'submit' })).status, 403);
  const ivy = await signedIn('ivy'); // proposed by Kai, not approved yet
  assert.equal((await ivy.get('/reviews/r_h2_kai/peer')).status, 403);
  assert.equal((await ivy.post('/reviews/r_h2_kai/peer', { ...KAI_FEEDBACK, action: 'submit' })).status, 403);
  const marcus = await signedIn('marcus'); // the manager is not a peer
  assert.equal((await marcus.get('/reviews/r_h2_ivy/peer')).status, 403);
  assert.equal(srv.app.svc.answersFor('r_h2_ivy', 'peer').length + srv.app.svc.answersFor('r_h2_kai', 'peer').length, 0);
});

test('R5: a peer answers only the peer questions', async () => {
  const kai = await signedIn('kai');
  const r = await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, q_overall: '2', action: 'submit' });
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /Peers answer only the peer questions/);
  const r2 = await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, q_went_well: 'Pretending to write her self review here.', action: 'save' });
  assert.equal(r2.status, 403);
  assert.equal(prStatus('pr_ivy_kai'), 'approved');
  assert.equal(srv.app.svc.answersFor('r_h2_ivy', 'peer').length, 0);
  // The self and manager endpoints stay closed to peers.
  assert.equal((await kai.post('/reviews/r_h2_ivy/self', { q_went_well: 'x'.repeat(30), action: 'save' })).status, 403);
});

test('R3 for peers: required answers of 20 to 4,000 characters; drafts may be partial', async () => {
  const kai = await signedIn('kai');
  const bad = await kai.post('/reviews/r_h2_ivy/peer', { q_peer_keep: KAI_FEEDBACK.q_peer_keep, q_peer_differently: 'Too short.', action: 'submit' });
  assert.equal(bad.status, 422);
  assert.match(alertText(bad.text), /not submitted/);
  assert.match(alertText(bad.text), /What could Ivy do differently\?" needs at least 20 characters/);
  assert.ok(bad.text.includes(KAI_FEEDBACK.q_peer_keep)); // values kept in the form
  assert.equal(prStatus('pr_ivy_kai'), 'approved');
  const draft = await kai.post('/reviews/r_h2_ivy/peer', { q_peer_keep: 'Partial thoughts', action: 'save' });
  assert.equal(draft.status, 303);
  const page = await kai.get(draft.location);
  assert.ok(textOf(page.text).includes('Draft saved.'));
  assert.ok(page.text.includes('Partial thoughts'));
  assert.equal(prStatus('pr_ivy_kai'), 'approved');
  assert.equal(events('peer_feedback.draft_saved').length, 1);
});

test('a peer may decline with a reason; the manager sees it, the employee does not', async () => {
  const leo = await signedIn('leo');
  const noReason = await leo.post('/reviews/r_h2_ivy/peer/decline', { reason: '' });
  assert.equal(noReason.status, 422);
  assert.match(alertText(noReason.text), /Give a reason/);
  const ok = await leo.post('/reviews/r_h2_ivy/peer/decline', { reason: 'I only worked with Ivy for one week this half.' });
  assert.equal(ok.status, 303);
  const pr = srv.app.svc.getPeerRequest('pr_ivy_leo');
  assert.deepEqual([pr.status, pr.reason], ['peer_declined', 'I only worked with Ivy for one week this half.']);
  const page = textOf((await leo.get('/reviews/r_h2_ivy/peer')).text);
  assert.ok(page.includes('You declined to give feedback. Reason: I only worked with Ivy'));
  assert.equal((await leo.post('/reviews/r_h2_ivy/peer', { ...LEO_FEEDBACK, action: 'submit' })).status, 403);
  const marcus = await signedIn('marcus');
  const mt = textOf((await marcus.get('/reviews/r_h2_ivy')).text);
  assert.ok(mt.includes('Leo Grant The peer declined to give feedback I only worked with Ivy for one week this half.'));
  const ivy = await signedIn('ivy');
  const it = textOf((await ivy.get('/reviews/r_h2_ivy')).text);
  assert.ok(it.includes('Leo Grant: Approved'));
  assert.ok(!it.includes('one week this half'));
  assert.equal(events('peer.peer_declined').length, 1);
});

test('propose peers: 1 to 3 active people, not yourself and not your manager', async () => {
  const leo = await signedIn('leo');
  const page = await leo.get('/peers');
  assert.equal(page.status, 200);
  assert.match(page.text, /<label for="peer_1">Peer 1<\/label><select id="peer_1" name="peer_1">/);
  assert.match(page.text, /name="peer_3"/);
  assert.ok(!/<option value="p_marcus"/.test(page.text)); // his manager is not offered
  assert.ok(!/<option value="p_leo"/.test(page.text)); // nor himself
  const none = await leo.post('/reviews/r_h2_leo/peers', {});
  assert.equal(none.status, 422);
  assert.match(alertText(none.text), /Choose at least one peer/);
  const mgr = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_marcus' });
  assert.equal(mgr.status, 422);
  assert.match(alertText(mgr.text), /Marcus Webb is your manager/);
  const self = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_leo' });
  assert.match(alertText(self.text), /cannot propose yourself/);
  const four = await leo.post('/reviews/r_h2_leo/peers', { peer_id: 'p_ivy,p_kai,p_ella,p_sofia' }, { accept: 'application/json' });
  assert.equal(four.status, 422);
  assert.match(four.text, /at most 3 peers/);
  const dup = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ivy', peer_2: 'p_ivy' });
  assert.match(alertText(dup.text), /only once/);
  srv.app.db.prepare("UPDATE persons SET active = 0 WHERE id = 'p_nate'").run();
  const inactive = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_nate' });
  assert.match(alertText(inactive.text), /Nate Bell is not active/);
  assert.equal(srv.app.svc.peerRequestsForReview('r_h2_leo').length, 0);

  const ok = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ivy', peer_2: 'p_kai' });
  assert.equal(ok.status, 303);
  assert.ok(textOf((await leo.get(ok.location)).text).includes('Proposed Ivy Tan and Kai Moore.'));
  const reqs = srv.app.svc.peerRequestsForReview('r_h2_leo');
  assert.deepEqual(reqs.map((r) => [r.peer_name, r.status]), [['Ivy Tan', 'proposed'], ['Kai Moore', 'proposed']]);
  assert.equal(events('peer.proposed').filter((e) => JSON.parse(e.data).review_id === 'r_h2_leo').length, 2);
  // Only one more slot; Ivy cannot be proposed twice.
  assert.match((await leo.get('/peers')).text, /You can propose 1 more/);
  assert.match(alertText((await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ella', peer_2: 'p_sofia' })).text), /You can propose 1 more/);
  assert.match(alertText((await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ivy' })).text), /already one of your peers/);
  // Proposing does not email anyone (section 10 has no such email).
  assert.equal(outbox().filter((n) => n.kind.startsWith('peer')).length, 2); // the two seeded approvals

  // Marcus now sees them to approve.
  const marcus = await signedIn('marcus');
  const mt = textOf((await marcus.get('/peers')).text);
  assert.ok(mt.includes("Leo Grant's peers"));
  assert.ok(mt.includes('Approve Ivy Tan') && mt.includes('Decline Kai Moore'));
  assert.ok(textOf((await marcus.get('/')).text).includes('2 to approve'));
});

test('propose peers: only the employee, and only before the end of peer_due', async () => {
  const marcus = await signedIn('marcus');
  const r = await marcus.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ivy' });
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /Only the employee can propose peers/);
  const leo = await signedIn('leo');
  await leo.post('/dev/clock', { to: '2026-10-30T09:00' });
  const late = await leo.post('/reviews/r_h2_leo/peers', { peer_1: 'p_ivy' });
  assert.equal(late.status, 403);
  assert.match(alertText(late.text), /can't propose peers any more/);
  assert.ok(textOf((await leo.get('/peers')).text).includes("You can't propose peers any more."));
  assert.equal(srv.app.svc.peerRequestsForReview('r_h2_leo').length, 0);
});

test('a manager declined peer frees the slot but cannot be proposed again', async () => {
  const sofia = await signedIn('sofia');
  await sofia.post('/peer-requests/pr_kai_ella/decline', { reason: 'Not on the same project.' });
  const kai = await signedIn('kai');
  assert.match((await kai.get('/peers')).text, /You can propose 2 more/);
  assert.match(alertText((await kai.post('/reviews/r_h2_kai/peers', { peer_1: 'p_ella' })).text), /Ella Ford was declined by your manager/);
  assert.equal((await kai.post('/reviews/r_h2_kai/peers', { peer_1: 'p_nate' })).status, 303);
});

test('approve or decline: only the review\'s manager, only proposed requests, approval only before peer_due ends', async () => {
  const marcus = await signedIn('marcus');
  const r = await marcus.post('/peer-requests/pr_kai_ivy/approve');
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /Only Kai Moore's manager can approve or decline his peers/);
  const hannah = await signedIn('hannah'); // admins don't decide peers either
  assert.equal((await hannah.post('/peer-requests/pr_kai_ivy/approve')).status, 403);
  const kai = await signedIn('kai'); // nor the employee
  assert.equal((await kai.post('/peer-requests/pr_kai_ivy/approve')).status, 403);
  assert.equal(prStatus('pr_kai_ivy'), 'proposed');
  // Already-approved requests cannot be decided again.
  const twice = await marcus.post('/peer-requests/pr_ivy_kai/decline', { reason: 'Changing my mind.' });
  assert.equal(twice.status, 409);
  assert.equal(prStatus('pr_ivy_kai'), 'approved');
  // After peer_due, approving is refused (the peer could no longer answer).
  const sofia = await signedIn('sofia');
  await sofia.post('/dev/clock', { to: '2026-10-30T09:00' });
  const late = await sofia.post('/peer-requests/pr_kai_ivy/approve');
  assert.equal(late.status, 403);
  assert.match(alertText(late.text), /can't approve peers any more/);
  assert.equal(prStatus('pr_kai_ivy'), 'proposed');
  assert.ok(!(await sofia.get('/peers')).text.includes('Approve Ivy Tan'));
});

// ---------- section 6 peer rows at release ----------

test('section 6: at release the employee sees peer feedback without names only if shared and at least 2 peers submitted', async () => {
  const kai = await signedIn('kai');
  await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, action: 'submit' });
  const release = () => srv.app.db.prepare("UPDATE reviews SET manager_status = 'submitted', overall_rating = 4, released_at = '2026-11-12T15:00:00.000Z' WHERE id = 'r_h2_ivy'").run();
  const unrelease = () => srv.app.db.prepare("UPDATE reviews SET released_at = NULL WHERE id = 'r_h2_ivy'").run();
  // Only Kai submitted: at release Ivy sees no peer feedback.
  release();
  const ivy = await signedIn('ivy');
  let page = await ivy.get('/reviews/r_h2_ivy');
  assert.ok(!page.text.includes(KAI_FEEDBACK.q_peer_keep));
  assert.ok(!textOf(page.text).includes('Peer feedback Shared without names'));
  unrelease();
  const leo = await signedIn('leo');
  await leo.post('/reviews/r_h2_ivy/peer', { ...LEO_FEEDBACK, action: 'submit' });
  release();
  page = await ivy.get('/reviews/r_h2_ivy');
  const t = textOf(page.text);
  assert.ok(t.includes('Shared without names, in random order.'));
  assert.ok(t.includes(KAI_FEEDBACK.q_peer_keep) && t.includes(LEO_FEEDBACK.q_peer_keep));
  assert.ok(t.includes('Peer 1') && t.includes('Peer 2'));
  assert.ok(!page.text.includes('data-testid="peer-feedback-p_kai"'));
  const fb = t.slice(t.indexOf('Shared without names'), t.indexOf('Development tools'));
  assert.ok(!fb.includes('Kai Moore') && !fb.includes('Leo Grant'));
  // Not shared when the cycle turns sharing off.
  srv.app.db.prepare("UPDATE cycles SET share_peer_feedback = 0 WHERE id = 'c_h2_2026'").run();
  assert.ok(!(await ivy.get('/reviews/r_h2_ivy')).text.includes(KAI_FEEDBACK.q_peer_keep));
  // A peer still sees only their own answers.
  const kp = await kai.get('/reviews/r_h2_ivy/peer');
  assert.ok(kp.text.includes(KAI_FEEDBACK.q_peer_keep));
  assert.ok(!kp.text.includes(LEO_FEEDBACK.q_peer_keep));
});

// ---------- section 13 ----------

test('section 13: a peer deactivated after approval has their request cancelled and the employee is told', async () => {
  const hannah = await signedIn('hannah');
  const leo = srv.app.svc.getPerson('p_leo');
  const before = outbox().length;
  const r = await hannah.post('/people/p_leo', { ...leo, active: '' });
  assert.equal(r.status, 303);
  const pr = srv.app.svc.getPeerRequest('pr_ivy_leo');
  assert.deepEqual([pr.status, pr.reason], ['declined', 'Leo Grant is no longer active.']);
  const mail = outbox().slice(before);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].to_email, mail[0].subject], ['ivy@pinecrest.example', "Leo Grant won't be asked for feedback"]);
  assert.equal(events('peer.cancelled').length, 1);
  assert.equal(prStatus('pr_ivy_kai'), 'approved');
});

// ---------- Outbox ----------

test('Outbox: admins see every email with kind, recipient, subject, status and body; filter by recipient', async () => {
  const sofia = await signedIn('sofia');
  await sofia.post('/peer-requests/pr_kai_ivy/approve');
  await sofia.post('/peer-requests/pr_kai_ella/decline', { reason: 'Not on the same project.' });
  const marcus = await signedIn('marcus');
  const refused = await marcus.get('/outbox');
  assert.equal(refused.status, 403);
  assert.match(alertText(refused.text), /Only people operations/);
  assert.ok(!(await marcus.get('/')).text.includes('href="/outbox"'));

  const hannah = await signedIn('hannah');
  const page = await hannah.get('/outbox');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('href="/outbox"'));
  assert.match(page.text, /<th>#<\/th><th>Kind<\/th><th>To<\/th><th>Subject<\/th><th>Status<\/th><th>Body<\/th><th>Error<\/th>/);
  assert.match(page.text, /data-testid="outbox-count">11</); // 7 launch + 2 seeded approvals + 2 new
  const t = textOf(page.text);
  assert.ok(t.includes("kai@pinecrest.example Ella Ford won't be asked for feedback logged"));
  assert.ok(t.includes('ivy@pinecrest.example Kai Moore asked for your feedback (due Thu Oct 29) logged'));
  assert.ok(t.includes('Not on the same project.')); // the body
  // Newest first.
  assert.ok(t.indexOf("Ella Ford won't be asked") < t.indexOf('Kai Moore asked for your feedback'));
  const filtered = await hannah.get('/outbox?to=kai%40pinecrest.example');
  assert.match(filtered.text, /data-testid="outbox-count">3</); // launch, Ivy's request approved for Kai, Ella declined
  const byKind = await hannah.get('/outbox?kind=peer_declined');
  assert.match(byKind.text, /data-testid="outbox-count">1</);
  const json = JSON.parse((await hannah.get('/outbox', { accept: 'application/json' })).text);
  assert.equal(json.emails.length, 11);
  assert.ok(json.emails.every((n) => n.status === 'logged'));
});

test('a failing mailer marks the email failed and never blocks the approval', async () => {
  // Swap in a mailer that throws, using the same service wiring.
  const { createService } = require('../lib/service');
  const svc = createService(srv.app.db, srv.app.clock, { mailer: { send() { throw new Error('SMTP down'); } } });
  const sofia = svc.getPerson('p_sofia');
  const r = svc.decidePeer(sofia, 'pr_kai_ivy', { approve: true });
  assert.equal(r.request.status, 'approved');
  const last = outbox().at(-1);
  assert.deepEqual([last.status, last.error, last.to_email], ['failed', 'SMTP down', 'ivy@pinecrest.example']);
  const hannah = await signedIn('hannah');
  assert.ok(textOf((await hannah.get('/outbox')).text).includes('failed Show body'));
});

test('My reviews: peer requests link to the peer form; done ones are listed separately', async () => {
  const kai = await signedIn('kai');
  let t = textOf((await kai.get('/')).text);
  assert.ok(t.includes('Ivy Tan asked for your feedback (due Thu Oct 29)'));
  assert.ok(t.includes('Peer feedback for Ivy Tan'));
  assert.ok(t.includes('2 waiting for your manager'));
  await kai.post('/reviews/r_h2_ivy/peer', { ...KAI_FEEDBACK, action: 'submit' });
  t = textOf((await kai.get('/')).text);
  assert.ok(t.includes('Ivy Tan: you submitted your feedback'));
  assert.ok(!t.includes('Ivy Tan asked for your feedback'));
});
