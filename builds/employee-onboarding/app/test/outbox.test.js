import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, headerText } from './helpers.js';

let t, dana, ben;
before(async () => {
  t = await startApp();
  dana = t.client();
  await dana.signInAs('per_dana');
  ben = t.client();
  await ben.signInAs('per_ben');
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

const laptopId = () => t.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_priya' AND title = 'Order laptop'").get().id;

test('Admin: Outbox is for the people team only', async () => {
  const r = await ben.get('/admin/outbox');
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Only the people team can open this page.');
  assert.doesNotMatch(headerText((await ben.get('/')).text), /Outbox/);
  assert.match(headerText((await dana.get('/')).text), /Outbox/);
});

test('Admin: Outbox lists emails with recipient, subject, body and status (logged without a provider)', async () => {
  let r = await dana.get('/admin/outbox');
  assert.equal(r.status, 200);
  assert.match(r.text, /The outbox is empty/);
  assert.match(r.text, /No email provider is configured, so emails are logged here, not sent/);
  await dana.post(`/tasks/${laptopId()}/reassign`, { owner_id: 'per_sam' });
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer withdrawn' });
  r = await dana.get('/admin/outbox');
  assert.match(r.text, /<td data-label="Subject"><details><summary>New onboarding task: Order laptop for Priya Nair \(due Mon Oct 19\)<\/summary>/);
  assert.match(r.text, /<td data-label="To">Sam Okafor<div class="muted">sam\.okafor@fernway\.com<\/div>/);
  assert.match(r.text, /<td data-label="Status">Logged \(not sent\)/);
  assert.match(r.text, /<pre class="email-body">Hi Sam,/);
  assert.match(r.text, /Onboarding cancelled: Kai Brooks/);
  assert.doesNotMatch(r.text, /Offer withdrawn/);
  const cancelledOnly = await dana.get('/admin/outbox?kind=cancelled');
  assert.doesNotMatch(cancelledOnly.text, /New onboarding task/);
  assert.match(cancelledOnly.text, /Onboarding cancelled: Kai Brooks/);
});

test('R9: cancelling removes the onboarding\'s unsent emails from the outbox', async () => {
  const ins = t.db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, onboarding_id, subject, body, status, error, created_at)
    VALUES (?, 'assigned', 'ben.cho@fernway.com', 'per_ben', ?, 's', 'b', ?, ?, '2026-10-13T12:00:00.000Z')`);
  ins.run('ntf_a', 'onb_kai', 'failed', 'timeout');
  ins.run('ntf_b', 'onb_kai', 'pending', null);
  ins.run('ntf_c', 'onb_kai', 'logged', null);
  ins.run('ntf_d', 'onb_priya', 'failed', 'timeout');
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer withdrawn' });
  const left = t.db.prepare("SELECT id FROM notification WHERE id LIKE 'ntf\\__' ESCAPE '\\' ORDER BY id").all().map((x) => x.id);
  assert.deepEqual(left, ['ntf_c', 'ntf_d']);
});

test('new screens follow the conventions: dev tools, name in the header, data-label cells', async () => {
  for (const path of ['/', '/onboardings', '/onboardings/onb_priya', '/onboardings/new', '/admin/outbox']) {
    const r = await dana.get(path);
    assert.equal(r.status, 200, path);
    assert.match(r.text, /<section id="dev-tools"[\s\S]*<\/section>\s*<\/body>/, path);
    assert.match(headerText(r.text), /Dana Ruiz/, path);
    for (const cell of r.text.match(/<td(?![^>]*data-label)[^>]*>/g) ?? []) assert.fail(`${path}: cell without data-label: ${cell}`);
  }
});
