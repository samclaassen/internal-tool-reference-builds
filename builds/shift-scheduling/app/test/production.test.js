// In production the development controls do not exist, and the hourly job
// runs only with the CRON_SECRET header.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client, textOf } from './helpers.js';
import { now } from '../src/clock.js';

let t;
before(async () => {
  t = await startApp({ env: { NODE_ENV: 'production', CRON_SECRET: 's3cret', BOOTSTRAP_MANAGER_EMAIL: 'Owner@Example.com', BOOTSTRAP_MANAGER_NAME: 'Owner One' } });
});
after(async () => {
  await t.stop();
});

test('no development bar or dev routes in production; no seed data; real clock', async () => {
  const c = client(t.base);
  const r = await c.get('/signin');
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes('DEVELOPMENT'));
  assert.ok(!r.text.includes('/dev/'));
  for (const path of ['/dev/reset', '/dev/sign-in-as', '/dev/clock', '/dev/run-job']) {
    assert.equal((await c.post(path, {})).status, 404, path);
  }
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM person').get().n, 1);
  assert.ok(Math.abs(now().getTime() - Date.now()) < 1000);
});

test('the bootstrap manager can sign in; anyone else is told to ask their manager', async () => {
  const owner = client(t.base);
  let r = await owner.signIn('owner@example.com');
  assert.equal(r.status, 200);
  assert.ok(textOf(r.text).includes('Owner One') && textOf(r.text).includes('There is no schedule for the week of'));
  r = await client(t.base).signIn('rosa@harborcafe.example');
  assert.equal(r.status, 403);
  assert.ok(textOf(r.text).includes('Ask your manager to add you.'));
});

test('retry job requires the CRON_SECRET header', async () => {
  const c = client(t.base);
  assert.equal((await c.post('/jobs/retry-notifications', {})).status, 401);
  assert.equal((await c.post('/jobs/retry-notifications', {}, { headers: { 'x-cron-secret': 'wrong' } })).status, 401);
  t.db.prepare("INSERT INTO notification (id, kind, to_email, subject, body, status, error, created_at) VALUES ('n1', 'test', 'a@b.example', 's', 'b', 'failed', 'boom', ?)").run(new Date().toISOString());
  const r = await c.post('/jobs/retry-notifications', {}, { headers: { 'x-cron-secret': 's3cret' } });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { ok: true, tried: 1, sent: 0, logged: 1, failed: 0 });
  assert.equal(t.db.prepare("SELECT status FROM notification WHERE id = 'n1'").get().status, 'logged');
  const bearer = await c.post('/jobs/retry-notifications', {}, { headers: { authorization: 'Bearer s3cret' } });
  assert.equal(bearer.status, 200);
});
