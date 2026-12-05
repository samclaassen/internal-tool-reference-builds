'use strict';
// End-to-end checks over HTTP, including the Phase 1 acceptance checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, tinyPng } = require('./helpers');
const { auditSections } = require('../src/seed');
const engine = require('../src/engine');

let t;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.stop(); });

async function reset() {
  const c = t.client();
  const r = await c.post('/dev/reset', {}, { accept: 'application/json' });
  assert.equal(r.status, 200);
}

test('sign-in: active people only; anyone else sees "Ask an admin to add you."', async () => {
  const c = t.client();
  let r = await c.get('/');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/login');
  r = await c.login('stranger@northline.example');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  assert.match(r.text, /data-testid="signin-error"/);
  r = await c.login('dana@gmail.com');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  r = await c.login('Dana@Northline.example');
  assert.equal(r.status, 303);
  r = await c.get('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="current-user" data-email="dana@northline.example"/);
});

test('deactivated people are signed out and refused', async () => {
  await reset();
  const dana = t.client(); await dana.login('dana@northline.example');
  const sam = t.client(); await sam.login('sam@northline.example');
  const r = await dana.post('/people/p_sam', { name: 'Sam Patel', email: 'sam@northline.example', role: 'inspector', site_ids: 's_riverside' });
  assert.equal(r.status, 303);
  assert.equal((await sam.get('/')).status, 303);
  const again = await sam.login('sam@northline.example');
  assert.equal(again.status, 403);
  assert.match(again.text, /Ask an admin to add you\./);
});

test('acceptance 1: I-0042 report shows 89% with Fire exit clear and Stockroom tidy first as failed', async () => {
  await reset();
  const c = t.client(); await c.login('dana@northline.example');
  const r = await c.get('/inspections/I-0042/report');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="report-score">89%</);
  const failedStart = r.text.indexOf('data-testid="failed-answers"');
  const otherStart = r.text.indexOf('data-testid="other-answers"');
  const fire = r.text.indexOf('data-testid="report-failed-sf-fire-exit"');
  const tidy = r.text.indexOf('data-testid="report-failed-sr-tidy"');
  assert.ok(failedStart > 0 && fire > failedStart && tidy > failedStart && fire < otherStart && tidy < otherStart);
  assert.ok(fire < tidy, 'high-priority failure first');
  assert.ok(r.text.indexOf('data-testid="report-answer-fs-entrance"') > otherStart);
  assert.match(r.text, /data-testid="action-A-0031"/);
  assert.match(r.text, /data-testid="action-A-0032"/);
  assert.match(r.text, /data-testid="report-signature-name">Luis Ortega</);
  assert.match(r.text, /src="\/photos\/I-0042\/ph_seed_fire_exit"/);
  const j = await c.getJ('/inspections/I-0042/report');
  assert.equal(j.json.inspection.score_percent, 89);
  assert.deepEqual(j.json.failed_question_ids, ['sf-fire-exit', 'sr-tidy']);
});

async function answerAll(c, num, overrides) {
  for (const q of engine.questionsOf(auditSections(3))) {
    if (q.kind === 'signature') continue;
    const choice = overrides[q.id] || (q.kind === 'rating' ? '5' : 'yes');
    const r = await c.postJ(`/inspections/${num}/answer`, { question_id: q.id, choice, s: String(q.sectionIndex) });
    assert.equal(r.status, 200, `${q.id}: ${r.text}`);
  }
}

test('acceptance 2: Sam at Harbor — Fire exit No without a photo is refused; with a photo it completes; N/A is excluded', async () => {
  await reset();
  const c = t.client(); await c.login('sam@northline.example');
  let r = await c.post('/inspections', { template_id: 't_audit', site_id: 's_harbor' });
  assert.equal(r.status, 303);
  const num = r.location.split('/').pop();
  assert.equal(num, 'I-0073');
  r = await c.get(`/inspections/${num}`);
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="complete-button"/);
  await answerAll(c, num, { 'sf-fire-exit': 'no', 'fs-windows': 'na' });
  r = await c.postJ(`/inspections/${num}/signature`, { name: 'Sam Patel', s: '3' });
  assert.equal(r.status, 200);
  r = await c.getJ(`/inspections/${num}`);
  assert.equal(r.json.failed_count, 1);

  // No photo: refused, with a visible error on the page.
  r = await c.post(`/inspections/${num}/complete`, { s: '2' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="completion-errors"/);
  assert.match(r.text, /data-testid="error-message"><a[^>]*>Photo required: “Fire exit clear” failed/);
  r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 400);
  assert.equal(r.json.errors[0].question_id, 'sf-fire-exit');

  // Not a photo: refused.
  r = await c.upload(`/inspections/${num}/answer`, { op: 'photo', question_id: 'sf-fire-exit', s: '2' }, { data: Buffer.from('not an image at all'), type: 'image/png' });
  assert.equal(r.status, 400);
  // A real photo.
  r = await c.upload(`/inspections/${num}/answer`, { op: 'photo', question_id: 'sf-fire-exit', s: '2' }, { data: tinyPng(), name: 'exit.png' });
  assert.equal(r.status, 200, r.text);
  const detail = await c.getJ(`/inspections/${num}`);
  const fire = detail.json.answers.find((a) => a.question_id === 'sf-fire-exit');
  assert.equal(fire.photos.length, 1);
  const photo = await c.get(`/photos/${num}/${fire.photos[0].id}`);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/png');

  r = await c.post(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 303);
  assert.ok(r.location.startsWith(`/inspections/${num}/report`), r.location);
  r = await c.get(`/inspections/${num}/report`);
  // 19 scorable questions apply (one N/A); 18 earned -> 95%. Counting N/A would give 90%.
  assert.match(r.text, /data-testid="report-score">95%</);

  // Completed inspections are read-only.
  r = await c.postJ(`/inspections/${num}/answer`, { question_id: 'fs-prices', choice: 'no' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /read-only/);
  r = await c.post(`/inspections/${num}/answer`, { question_id: 'fs-prices', choice: 'no' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">[^<]*read-only/);
});

test('incomplete answers block completion; signature is required', async () => {
  await reset();
  const c = t.client(); await c.login('sam@northline.example');
  const num = (await c.post('/inspections', { template_id: 't_audit', site_id: 's_riverside' })).location.split('/').pop();
  let r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 400);
  assert.equal(r.json.errors.length, 21);
  await answerAll(c, num, {});
  r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 400);
  assert.deepEqual(r.json.errors.map((e) => e.question_id), ['so-signature']);
  r = await c.postJ(`/inspections/${num}/answer`, { question_id: 'so-signature', choice: 'na' });
  assert.equal(r.status, 400);
  r = await c.postJ(`/inspections/${num}/signature`, { name: 'Sam Patel', image: 'data:image/png;base64,iVBORw0KGgo=' });
  assert.equal(r.status, 200);
  r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.score_percent, 100);
});

test('acceptance 3: publishing a change creates version 4; I-0042 still shows version 3', async () => {
  await reset();
  const c = t.client(); await c.login('dana@northline.example');
  let r = await c.post('/templates/t_audit/edit', {});
  assert.equal(r.status, 303);
  assert.equal(r.location, '/templates/t_audit/draft');
  r = await c.get('/templates/t_audit/draft');
  assert.match(r.text, /Publish version 4/);

  // Use the editor form exactly as the page submits it.
  const sections = auditSections(3);
  const form = new URLSearchParams({ name: 'Monthly store audit', sections_count: String(sections.length) });
  sections.forEach((s, i) => {
    form.append(`s${i}_title`, s.title);
    form.append(`s${i}_count`, String(s.questions.length));
    s.questions.forEach((q, j) => {
      const p = `s${i}_q${j}_`;
      form.append(`${p}id`, q.id);
      form.append(`${p}text`, q.id === 'fs-entrance' ? 'Entrance clean, bright and unobstructed' : q.text);
      form.append(`${p}kind`, q.kind);
      form.append(`${p}weight`, String(q.weight));
      form.append(`${p}min`, q.min ?? '');
      form.append(`${p}max`, q.max ?? '');
      if (q.photo_required_on_fail) form.append(`${p}photo`, '1');
      if (q.high_priority) form.append(`${p}high`, '1');
    });
  });
  form.append('op', 'publish');
  r = await c.req('POST', '/templates/t_audit/draft', { body: form.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 303, r.text);
  r = await c.getJ('/templates/t_audit');
  assert.equal(r.json.current_version, 4);
  assert.deepEqual(r.json.versions.map((v) => `${v.version}:${v.status}`), ['4:published', '3:archived', '2:archived', '1:archived']);
  r = await c.get('/templates');
  assert.match(r.text, /data-testid="template-version-t_audit">v4</);

  r = await c.get('/inspections/I-0042/report');
  assert.match(r.text, /data-testid="report-version">Version 3</);
  assert.match(r.text, />Entrance clean and unobstructed /);
  assert.doesNotMatch(r.text, /Entrance clean, bright and unobstructed/);
  assert.match(r.text, /data-testid="report-score">89%</);

  // New inspections use version 4.
  const sam = t.client(); await sam.login('sam@northline.example');
  r = await sam.post('/inspections', { template_id: 't_audit', site_id: 's_harbor' });
  const num = r.location.split('/').pop();
  r = await sam.getJ(`/inspections/${num}`);
  assert.equal(r.json.template.version, 4);
  assert.equal(r.json.template.sections[0].questions[0].text, 'Entrance clean, bright and unobstructed');
});

test('template editor: validation refuses a bad publish; add/remove questions', async () => {
  await reset();
  const c = t.client(); await c.login('dana@northline.example');
  let r = await c.post('/templates', { name: 'Kitchen check' });
  assert.equal(r.status, 303);
  const id = r.location.split('/')[2];
  r = await c.getJ(`/templates/${id}/draft`);
  const q = r.json.draft.sections[0].questions[0];
  r = await c.post(`/templates/${id}/draft`, { name: 'Kitchen check', sections_count: '1', s0_title: 'Kitchen', s0_count: '1', s0_q0_id: q.id, s0_q0_text: '', s0_q0_kind: 'yes_no', s0_q0_weight: '1', op: 'publish' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Section 1, question 1 needs text/);
  r = await c.post(`/templates/${id}/draft`, { name: 'Kitchen check', sections_count: '1', s0_title: 'Kitchen', s0_count: '1', s0_q0_id: q.id, s0_q0_text: 'Hand sink stocked', s0_q0_kind: 'yes_no', s0_q0_weight: '2', op: 'add_question:0' });
  assert.equal(r.status, 303);
  r = await c.getJ(`/templates/${id}/draft`);
  assert.equal(r.json.draft.sections[0].questions.length, 2);
  const q2 = r.json.draft.sections[0].questions[1];
  r = await c.post(`/templates/${id}/draft`, {
    name: 'Kitchen check', sections_count: '1', s0_title: 'Kitchen', s0_count: '2',
    s0_q0_id: q.id, s0_q0_text: 'Hand sink stocked', s0_q0_kind: 'yes_no', s0_q0_weight: '2',
    s0_q1_id: q2.id, s0_q1_text: 'Walk-in temperature', s0_q1_kind: 'number', s0_q1_weight: '1', s0_q1_min: '0', s0_q1_max: '4', s0_q1_high: '1',
    op: 'publish',
  });
  assert.equal(r.status, 303);
  r = await c.getJ(`/templates/${id}`);
  assert.equal(r.json.current_version, 1);
  assert.equal(r.json.versions[0].sections[0].questions[1].high_priority, true);
  assert.equal(r.json.versions[0].sections[0].questions[0].weight, 2);
});

test('acceptance 4: Sam cannot see Hilltop inspections; direct requests are refused', async () => {
  await reset();
  const c = t.client(); await c.login('sam@northline.example');
  let r = await c.get('/inspections');
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /data-site="s_hilltop"/);
  assert.match(r.text, /data-site="s_harbor"/);
  assert.match(r.text, /data-site="s_riverside"/);
  assert.doesNotMatch(r.text, /<option value="s_hilltop">/);
  r = await c.getJ('/inspections');
  assert.ok(r.json.inspections.length > 0);
  assert.ok(r.json.inspections.every((i) => i.site_id !== 's_hilltop'));
  for (const num of ['I-0041', 'I-0072']) {
    r = await c.get(`/inspections/${num}`);
    assert.equal(r.status, 403);
    assert.match(r.text, /data-testid="error-message"/);
    r = await c.get(`/inspections/${num}/report`);
    assert.equal(r.status, 403);
  }
  r = await c.post('/inspections/I-0072/start', {});
  assert.equal(r.status, 403);
  r = await c.post('/inspections', { template_id: 't_daily', site_id: 's_hilltop' });
  assert.equal(r.status, 403);
  assert.match(r.text, /data-testid="error-message">You can&#39;t start inspections at Hilltop/);
  // Photos follow inspection visibility (I-0042 is Luis's Riverside audit).
  r = await c.get('/photos/I-0042/ph_seed_fire_exit');
  assert.equal(r.status, 403);
  const dana = t.client(); await dana.login('dana@northline.example');
  r = await dana.get('/photos/I-0042/ph_seed_fire_exit');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  const amy = t.client(); await amy.login('amy@northline.example');
  assert.equal((await amy.get('/photos/I-0042/ph_seed_fire_exit')).status, 403);
  const luis = t.client(); await luis.login('luis@northline.example');
  assert.equal((await luis.get('/photos/I-0042/ph_seed_fire_exit')).status, 200);
  const anon = t.client();
  assert.equal((await anon.get('/photos/I-0042/ph_seed_fire_exit')).status, 303);
});

test('scheduled inspection: Sam starts today\'s Harbor checklist and fridge 9 fails', async () => {
  await reset();
  const c = t.client(); await c.login('sam@northline.example');
  let r = await c.getJ('/');
  const harborToday = r.json.inspections.find((i) => i.site_id === 's_harbor' && i.status === 'due');
  assert.ok(harborToday);
  r = await c.post(`/inspections/${harborToday.number}/start`, {});
  assert.equal(r.status, 303);
  for (const [qid, choice, value] of [['dl-lights', 'yes'], ['dl-fridge', 'answer', '9'], ['dl-floor', 'yes'], ['dl-cash', 'yes']]) {
    r = await c.postJ(`/inspections/${harborToday.number}/answer`, { question_id: qid, choice, value: value || '' });
    assert.equal(r.status, 200);
  }
  r = await c.getJ(`/inspections/${harborToday.number}`);
  assert.equal(r.json.failed_count, 1);
  r = await c.postJ(`/inspections/${harborToday.number}/complete`, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.score_percent, 75);
  assert.deepEqual(r.json.failed_question_ids, ['dl-fridge']);
});

test('only the inspector edits; managers can view but are refused', async () => {
  await reset();
  const sam = t.client(); await sam.login('sam@northline.example');
  const num = (await sam.post('/inspections', { template_id: 't_daily', site_id: 's_harbor' })).location.split('/').pop();
  const amy = t.client(); await amy.login('amy@northline.example');
  let r = await amy.get(`/inspections/${num}`);
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="read-only-notice"/);
  r = await amy.postJ(`/inspections/${num}/answer`, { question_id: 'dl-lights', choice: 'yes' });
  assert.equal(r.status, 403);
  const luis = t.client(); await luis.login('luis@northline.example');
  r = await luis.get(`/inspections/${num}`);
  assert.equal(r.status, 403);
});

test('admin-only screens are refused for others', async () => {
  await reset();
  const sam = t.client(); await sam.login('sam@northline.example');
  for (const p of ['/templates', '/people', '/settings', '/templates/t_audit/draft']) {
    const r = await sam.get(p);
    assert.equal(r.status, 403, p);
  }
  assert.equal((await sam.post('/templates/t_audit/edit', {})).status, 403);
  assert.equal((await sam.post('/people', { name: 'X', email: 'x@northline.example', role: 'admin' })).status, 403);
  const r = await sam.get('/sites');
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /site-row-s_hilltop/);
});

test('R8: sites with open actions cannot be removed; managers need a replacement first', async () => {
  await reset();
  const c = t.client(); await c.login('dana@northline.example');
  let r = await c.post('/sites/s_riverside/remove', {});
  assert.equal(r.status, 400);
  assert.match(r.text, /Riverside has 1 open action/);
  r = await c.post('/people/p_luis', { name: 'Luis Ortega', email: 'luis@northline.example', role: 'manager', site_ids: 's_riverside' });
  assert.equal(r.status, 400);
  assert.match(r.text, /Assign another manager/);
  // Give Riverside to Amy: A-0032 follows the new manager; then Luis can be deactivated.
  r = await c.post('/sites/s_riverside', { name: 'Riverside', address: '120 River Road', manager_id: 'p_amy' });
  assert.equal(r.status, 303);
  assert.equal(t.app.db.get("SELECT assignee_id FROM action WHERE number = 'A-0032'").assignee_id, 'p_amy');
  r = await c.post('/people/p_luis', { name: 'Luis Ortega', email: 'luis@northline.example', role: 'manager' });
  assert.equal(r.status, 303);
  // Hilltop has no open actions, so it can be removed.
  r = await c.post('/sites/s_hilltop/remove', {});
  assert.equal(r.status, 303);
});

test('people: email must be on the company domain and unique', async () => {
  await reset();
  const c = t.client(); await c.login('dana@northline.example');
  let r = await c.post('/people', { name: 'Pat', email: 'pat@gmail.com', role: 'inspector', active: '1' });
  assert.equal(r.status, 400);
  assert.match(r.text, /@northline\.example/);
  r = await c.post('/people', { name: 'Pat Lee', email: 'pat@northline.example', role: 'inspector', site_ids: 's_hilltop', active: '1' });
  assert.equal(r.status, 303);
  const pat = t.client();
  assert.equal((await pat.login('pat@northline.example')).status, 303);
  r = await c.post('/people', { name: 'Pat 2', email: 'pat@northline.example', role: 'inspector', active: '1' });
  assert.equal(r.status, 400);
});

test('dev clock endpoints move and set the clock', async () => {
  const c = t.client();
  let r = await c.post('/dev/clock', { set: '2026-10-15T21:01' }, { accept: 'application/json' });
  assert.equal(r.status, 200);
  assert.equal(r.json.now_local, 'Thu, Oct 15, 2026, 21:01');
  r = await c.post('/dev/clock', { advance: '1d' }, { accept: 'application/json' });
  assert.equal(r.json.today, '2026-10-16');
  r = await c.post('/dev/clock', { advance: 'soon' }, { accept: 'application/json' });
  assert.equal(r.status, 400);
  r = await c.post('/dev/reset', { at: '2026-10-15T10:00' }, { accept: 'application/json' });
  assert.equal(r.json.seeded_today, '2026-10-15');
  r = await c.getJ('/dev/clock');
  assert.equal(r.json.today, '2026-10-15');
});

test('cross-site posts are refused', async () => {
  const c = t.client(); await c.login('dana@northline.example');
  const r = await c.req('POST', '/settings', { form: { company_name: 'Evil' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('production mode hides development controls', async () => {
  const p = await startApp({ production: true });
  try {
    const c = p.client();
    let r = await c.post('/dev/reset', {});
    assert.equal(r.status, 404);
    r = await c.post('/dev/login', { email: 'dana@northline.example' });
    assert.equal(r.status, 404);
    r = await c.get('/login');
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /data-testid="dev-bar"/);
    assert.match(r.text, /google-not-configured/);
  } finally { await p.stop(); }
});
