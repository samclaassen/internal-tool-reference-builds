// In production the development toolbar must not exist or respond, and sign-in uses the trusted email header.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';
import { loadSeed } from '../src/seed.js';
import { makeDevCookieValue, DEV_COOKIE } from '../src/auth.js';

let app;
before(async () => {
  app = await startApp({ NODE_ENV: 'production', ALLOWED_EMAIL_DOMAIN: 'pinecrest.example' });
  loadSeed(app.db); // same data as development, loaded with the seed script
});
after(async () => { await app.stop(); });

const asHeader = (email) => ({ headers: { 'x-forwarded-email': email } });

test('no development toolbar on any page', async () => {
  const c = app.client();
  for (const [path, opts] of [['/', {}], ['/', asHeader('dana@pinecrest.example')], ['/admin/people', asHeader('dana@pinecrest.example')], ['/admin/people', asHeader('jo@pinecrest.example')], ['/', asHeader('nobody@pinecrest.example')]]) {
    const r = await c.get(path, opts);
    assert.doesNotMatch(r.text, /dev-tools/, path);
    assert.doesNotMatch(r.text, /Reset to seed data/, path);
  }
});

test('development endpoints do not respond', async () => {
  const c = app.client();
  for (const path of ['/dev/reset', '/dev/sign-in', '/dev/clock', '/dev/clock/plus-day', '/dev/sign-out']) {
    const r = await c.post(path, { email: 'dana@pinecrest.example', date: '2030-01-01', time: '09:00' });
    assert.equal(r.status, 404, path);
    assert.equal(r.headers.get('set-cookie'), null);
  }
  // Nothing changed: the reset didn't run, the clock is real time.
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM person').get().n, 11);
  assert.notEqual(app.clock.today(), '2026-10-14');
});

test('the development cookie is ignored; the trusted header signs people in', async () => {
  const c = app.client();
  c.cookies.set(DEV_COOKIE, encodeURIComponent(makeDevCookieValue('dana@pinecrest.example', 'dev-session-secret')));
  const r1 = await c.get('/admin/people');
  assert.equal(r1.status, 401);
  const r2 = await app.client().get('/admin/people', asHeader('Dana@Pinecrest.example'));
  assert.equal(r2.status, 200);
  assert.match(r2.text, /data-person="kai@pinecrest.example"/);
  const r3 = await app.client().get('/admin/people', asHeader('jo@pinecrest.example'));
  assert.equal(r3.status, 403);
  assert.match(r3.text, /Admins only/);
  const r4 = await app.client().get('/', asHeader('kai@pinecrest.example'));
  assert.match(r4.text, /Ask an admin to add you\./);
  const r5 = await app.client().get('/', asHeader('dana@other.example'));
  assert.match(r5.text, /Ask an admin to add you\./);
});
