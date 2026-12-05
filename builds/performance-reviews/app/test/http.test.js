'use strict';
// End-to-end checks over HTTP, including the Phase 1 acceptance checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, textOf, alertText } = require('../testkit/helpers');

let srv;
test.beforeEach(async () => { srv = await startServer(); });
test.afterEach(async () => { await srv.stop(); });

const LEO_DRAFT_SNIPPET = 'fixed the flaky deploys';
const COMPLETE = {
  q_went_well: 'I took over the search indexing service and fixed the flaky deploys.',
  q_do_better: 'Ask for code review earlier and write more tests up front.',
  q_quality: '4', q_collaboration: '3', q_ownership: '4',
};

test('acceptance 1: as Hannah, H2 2026 has seven reviews; Nate and Dan have none', async () => {
  const c = srv.client();
  await c.login('hannah');
  const r = await c.get('/cycles/c_h2_2026');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="review-count">7</);
  const t = textOf(r.text);
  for (const n of ['Ivy Tan', 'Leo Grant', 'Kai Moore', 'Ella Ford', 'Marcus Webb', 'Hannah Cole', 'Sofia Ruiz']) assert.ok(t.includes(`Open ${n}'s review`), n);
  assert.ok(!t.includes("Open Nate Bell's review"));
  assert.ok(!t.includes("Open Dan Price's review"));
});

test('acceptance 2: as Marcus, Ivy\'s self review is visible and Leo\'s draft is not', async () => {
  const c = srv.client();
  await c.login('marcus');
  const ivy = await c.get('/reviews/r_h2_ivy');
  assert.equal(ivy.status, 200);
  assert.ok(textOf(ivy.text).includes('I shipped the new billing export'));
  const leo = await c.get('/reviews/r_h2_leo');
  assert.equal(leo.status, 200);
  assert.ok(textOf(leo.text).includes("Leo hasn't submitted his self review yet."));
  assert.ok(!leo.text.includes(LEO_DRAFT_SNIPPET));
  // No self-review form for Marcus (since Phase 3 the page has his own manager review form).
  assert.ok(!leo.text.includes('action="/reviews/r_h2_leo/self"'));
  assert.ok(leo.text.includes('action="/reviews/r_h2_leo/manager"'));
});

test('acceptance 3: as Kai, opening Ivy\'s review is refused on screen and by direct request', async () => {
  const c = srv.client();
  await c.login('kai');
  const r = await c.get('/reviews/r_h2_ivy');
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /neither Ivy Tan's manager nor an admin/);
  assert.ok(!r.text.includes('billing export'));
  const post = await c.post('/reviews/r_h2_ivy/self', { q_went_well: 'x'.repeat(30), action: 'save' });
  assert.equal(post.status, 403);
  const json = await c.get('/reviews/r_h2_ivy', { accept: 'application/json' });
  assert.equal(json.status, 403);
  assert.ok(!json.text.includes('billing export'));
});

test('acceptance 4: Leo\'s incomplete submit is refused; a complete one submits, is read-only, and Marcus can read it', async () => {
  const leo = srv.client();
  await leo.login('leo');
  const page = await leo.get('/reviews/r_h2_leo');
  assert.ok(page.text.includes(LEO_DRAFT_SNIPPET)); // Leo sees his own draft
  const bad = await leo.post('/reviews/r_h2_leo/self', { ...COMPLETE, q_do_better: '', action: 'submit' });
  assert.equal(bad.status, 422);
  assert.match(alertText(bad.text), /not submitted/);
  assert.match(alertText(bad.text), /What would you like to do better next half\?" is required/);
  const good = await leo.post('/reviews/r_h2_leo/self', { ...COMPLETE, action: 'submit' });
  assert.equal(good.status, 303);
  const after = await leo.get('/reviews/r_h2_leo');
  assert.ok(!/<textarea/.test(after.text));
  assert.ok(textOf(after.text).includes('Read-only'));
  const again = await leo.post('/reviews/r_h2_leo/self', { ...COMPLETE, q_went_well: 'Trying to change it after submitting.', action: 'save' });
  assert.equal(again.status, 403);
  assert.match(alertText(again.text), /read-only/);
  const marcus = srv.client();
  await marcus.login('marcus');
  const m = await marcus.get('/reviews/r_h2_leo');
  assert.ok(textOf(m.text).includes('Ask for code review earlier'));
  assert.ok(textOf(m.text).includes('Collaboration 3, Solid'));
});

test('draft save keeps answers and shows them only to the employee', async () => {
  const ella = srv.client();
  await ella.login('ella');
  const r = await ella.post('/reviews/r_h2_ella/self', { q_went_well: 'Draft about the brand refresh work.', action: 'save' });
  assert.equal(r.status, 303);
  assert.ok((await ella.get('/reviews/r_h2_ella')).text.includes('Draft about the brand refresh work.'));
  const hannah = srv.client();
  await hannah.login('hannah');
  const h = await hannah.get('/reviews/r_h2_ella');
  assert.equal(h.status, 200);
  assert.ok(!h.text.includes('brand refresh'));
  assert.ok(textOf(h.text).includes("Ella hasn't submitted her self review yet."));
});

test('Ivy sees her released H1 2026 review with final rating 4; peers and other managers do not', async () => {
  const ivy = srv.client();
  await ivy.login('ivy');
  const r = await ivy.get('/reviews/r_h1_ivy');
  assert.equal(r.status, 200);
  const t = textOf(r.text);
  assert.ok(t.includes('Final rating 4, Exceeds expectations'));
  assert.ok(t.includes('Ivy delivered the reporting rewrite'));
  assert.ok(t.includes('Acknowledged'));
  assert.ok(!t.includes('Calibration'));
  const home = textOf((await ivy.get('/')).text);
  assert.ok(home.includes('Earlier reviews') && home.includes('H1 2026'));
  const sofia = srv.client();
  await sofia.login('sofia');
  assert.equal((await sofia.get('/reviews/r_h1_ivy')).status, 403);
});

test('skip-level manager (Dan) cannot open Ivy\'s review', async () => {
  const c = srv.client();
  await c.login('dan');
  assert.equal((await c.get('/reviews/r_h2_ivy')).status, 403);
  assert.equal((await c.get('/reviews/r_h2_marcus')).status, 200); // Dan is Marcus's manager
});

test('sign-in: unknown emails see "Ask people operations to add you."', async () => {
  const c = srv.client();
  const r = await c.post('/dev/login', { email: 'stranger@pinecrest.example' });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask people operations to add you.');
  const r2 = await c.post('/dev/login', { email: 'someone@gmail.com' });
  assert.equal(alertText(r2.text), 'Ask people operations to add you.');
  assert.equal((await c.get('/')).status, 303); // still signed out
});

test('sign-in: a deactivated person is signed out', async () => {
  const leo = srv.client();
  await leo.login('leo');
  srv.app.db.prepare("UPDATE persons SET active = 0 WHERE id = 'p_leo'").run();
  const r = await leo.get('/');
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask people operations to add you.');
});

test('signed-out requests are sent to sign in', async () => {
  const c = srv.client();
  const r = await c.get('/reviews/r_h2_ivy');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/login');
  const p = await c.post('/reviews/r_h2_ivy/self', { action: 'save' });
  assert.equal(p.status, 401);
});

test('admin screens are refused to non-admins with 403', async () => {
  const c = srv.client();
  await c.login('marcus');
  for (const p of ['/people', '/templates', '/cycles', '/cycles/c_h2_2026', '/people/new']) {
    const r = await c.get(p);
    assert.equal(r.status, 403, p);
    assert.match(alertText(r.text), /Only people operations/);
  }
  assert.equal((await c.post('/cycles', { name: 'X' })).status, 403);
  assert.equal((await c.post('/people/p_leo', { name: 'X' })).status, 403);
});

test('My reviews shows my review, peer requests waiting for me, and my reports', async () => {
  const c = srv.client();
  await c.login('leo');
  const t = textOf((await c.get('/')).text);
  assert.ok(t.includes('My review · H2 2026'));
  assert.ok(t.includes('Self review Thu Oct 22 Draft'));
  assert.ok(t.includes('Ivy Tan asked for your feedback (due Thu Oct 29)'));
  const m = srv.client();
  await m.login('marcus');
  const mt = textOf((await m.get('/')).text);
  assert.ok(mt.includes("Open Ivy Tan's review") && mt.includes("Open Leo Grant's review"));
});

test('People: Hannah adds a person and errors show in role="alert"', async () => {
  const c = srv.client();
  await c.login('hannah');
  const bad = await c.post('/people', { name: 'Rae Long', email: 'rae@gmail.com', start_date: '2026-10-14', role: 'member', active: '1' });
  assert.equal(bad.status, 422);
  assert.match(alertText(bad.text), /@pinecrest.example/);
  const ok = await c.post('/people', { name: 'Rae Long', email: 'rae@pinecrest.example', title: 'Engineer', team: 'Engineering', manager_id: 'p_marcus', start_date: '2026-10-14', role: 'member', pronouns: 'she', active: '1' });
  assert.equal(ok.status, 303);
  assert.ok(textOf((await c.get('/people')).text).includes('rae@pinecrest.example'));
  const rae = srv.client();
  assert.equal((await rae.login('rae')).status, 303);
});

test('Cycles: create a draft and launch it through the UI (R1)', async () => {
  const c = srv.client();
  await c.login('hannah');
  srv.app.db.prepare("UPDATE cycles SET status = 'closed' WHERE id = 'c_h2_2026'").run();
  const created = await c.post('/cycles', { name: 'H1 2027', template_id: 't_half_year', start_date_cutoff: '2026-09-30', self_due: '2026-10-22', peer_due: '2026-10-29', manager_due: '2026-11-05', release_on: '2026-11-12', share_peer_feedback: '1', peer_min_for_sharing: '2' });
  assert.equal(created.status, 303);
  const id = created.location.split('/')[2].split('?')[0];
  const draft = await c.get(`/cycles/${id}`);
  assert.match(draft.text, /data-testid="cycle-status">draft</);
  const launched = await c.post(`/cycles/${id}/launch`);
  assert.equal(launched.status, 303);
  const page = await c.get(launched.location);
  assert.match(page.text, /data-testid="review-count">7</);
  assert.ok(textOf(page.text).includes('Launched. 7 reviews were created'));
});

test('Cycles: launch with dates out of order is refused on screen', async () => {
  const c = srv.client();
  await c.login('hannah');
  srv.app.db.prepare("UPDATE cycles SET status = 'closed' WHERE id = 'c_h2_2026'").run();
  const created = await c.post('/cycles', { name: 'Bad dates', template_id: 't_half_year', start_date_cutoff: '2026-09-30', self_due: '2026-10-29', peer_due: '2026-10-22', manager_due: '2026-11-05', release_on: '2026-11-12', peer_min_for_sharing: '2' });
  const id = created.location.split('/')[2].split('?')[0];
  const r = await c.post(`/cycles/${id}/launch`);
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Self review due must be before peer feedback due/);
});

test('Templates: Hannah creates a template with a peer question', async () => {
  const c = srv.client();
  await c.login('hannah');
  const r = await c.post('/templates', {
    name: 'Quarterly check', question_count: '3',
    q0_text: 'What did you ship?', q0_kind: 'text', q0_audience: 'both', q0_required: '1',
    q1_text: 'Craft', q1_kind: 'rating', q1_audience: 'both', q1_required: '1',
    q2_text: 'What should {name} start doing?', q2_kind: 'text', q2_audience: 'peer', q2_required: '1',
  });
  assert.equal(r.status, 303);
  const t = textOf((await c.get(r.location)).text);
  assert.ok(t.includes('Quarterly check'));
  const tpl = srv.app.svc.listTemplates().find((x) => x.name === 'Quarterly check');
  assert.deepEqual(tpl.questions.map((q) => q.audience), ['both', 'both', 'manager', 'peer']);
  assert.ok(tpl.questions.some((q) => q.id === 'overall'));
});

test('dev endpoints: clock, reset and the sign-in-as switcher', async () => {
  const c = srv.client();
  await c.login('hannah');
  const set = await c.post('/dev/clock', { to: '2026-10-23T09:00' }, { accept: 'application/json' });
  assert.equal(JSON.parse(set.text).today, '2026-10-23');
  const adv = await c.post('/dev/clock', { days: '2' }, { accept: 'application/json' });
  assert.equal(JSON.parse(adv.text).today, '2026-10-25');
  const cyc = textOf((await c.get('/cycles/c_h2_2026')).text);
  assert.ok(cyc.includes('Overdue'));
  await c.post('/dev/login', { email: 'leo@pinecrest.example' });
  await c.post('/reviews/r_h2_leo/self', { ...COMPLETE, action: 'submit' });
  assert.equal(srv.app.svc.getReview('r_h2_leo').self_status, 'submitted');
  const reset = await c.post('/dev/reset', {}, { accept: 'application/json' });
  assert.equal(JSON.parse(reset.text).today, '2026-10-15');
  assert.equal(srv.app.svc.getReview('r_h2_leo').self_status, 'draft');
  const home = await c.get('/');
  assert.equal(home.status, 200); // still signed in as Leo after reset
  assert.match(home.text, /data-testid="signed-in-as">Leo Grant</);
  assert.ok(home.text.includes('Development tools'));
});

test('production mode hides every dev control and endpoint', async () => {
  const prod = await startServer({ NODE_ENV: 'production' });
  try {
    const c = prod.client();
    const login = await c.get('/login');
    assert.ok(!login.text.includes('Development'));
    assert.ok(!login.text.includes('Sign in as'));
    assert.equal((await c.post('/dev/login', { email: 'hannah@pinecrest.example' })).status, 404);
    assert.equal((await c.post('/dev/clock', { days: '1' })).status, 404);
    assert.equal((await c.post('/dev/reset')).status, 404);
  } finally { await prod.stop(); }
});
