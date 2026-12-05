import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, headerText } from './helpers.js';
import { createApp, loadConfig } from '../src/app.js';

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.close(); });

test('anonymous visitors get the sign-in page (401) with no person in the header', async () => {
  const c = t.client();
  const r = await c.get('/templates');
  assert.equal(r.status, 401);
  assert.match(r.text, /<h1>Sign in<\/h1>/);
  assert.doesNotMatch(headerText(r.text), /Dana Ruiz/);
});

test('development sign-in sets a session cookie and shows the name in the header', async () => {
  const c = t.client();
  const r = await c.signInAs('per_dana');
  assert.equal(r.status, 303);
  assert.ok(c.cookies.sid, 'session cookie set');
  const home = await c.get('/');
  assert.equal(home.status, 200);
  assert.match(headerText(home.text), /Dana Ruiz/);
});

test('a query parameter cannot sign anyone in', async () => {
  const c = t.client();
  const r = await c.get('/?person_id=per_dana');
  assert.equal(r.status, 401);
});

test('signing in as a future new hire is refused with "Your account opens on" her start date', async () => {
  const c = t.client();
  const r = await c.signInAs('per_priya');
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Your account opens on Mon Oct 26.');
  assert.equal(c.cookies.sid, undefined);
  assert.equal((await c.get('/')).status, 401);
});

test('an unknown email is told to ask the people team', async () => {
  const c = t.client();
  const r = await c.post('/dev/sign-in-email', { email: 'stranger@fernway.com' });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask the people team to add you.');
});

test('email sign-in matches case-insensitively', async () => {
  const c = t.client();
  const r = await c.post('/dev/sign-in-email', { email: 'Ben.Cho@Fernway.com' });
  assert.equal(r.status, 303);
  assert.match(headerText((await c.get('/')).text), /Ben Cho/);
});

test('a deactivated person is signed out and refused', async () => {
  const dana = t.client();
  await dana.signInAs('per_dana');
  const add = await dana.post('/admin/people', { name: 'Temp Person', email: 'temp.person@fernway.com' });
  assert.equal(add.status, 303);
  const id = t.db.prepare("SELECT id FROM person WHERE email = 'temp.person@fernway.com'").get().id;
  const temp = t.client();
  assert.equal((await temp.signInAs(id)).status, 303);
  assert.equal((await temp.get('/')).status, 200);
  assert.equal((await dana.post(`/admin/people/${id}/deactivate`, {})).status, 303);
  const r = await temp.get('/');
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask the people team to add you.');
});

test('a new hire can sign in from their start date (development clock)', async () => {
  const c = t.client();
  await c.post('/dev/clock', { date: '2026-10-25', time: '23:59' });
  assert.equal((await c.signInAs('per_priya')).status, 403);
  await c.post('/dev/clock/forward');
  const r = await c.signInAs('per_priya');
  assert.equal(r.status, 303);
  assert.match(headerText((await c.get('/')).text), /Priya Nair/);
  await c.post('/dev/clock', { date: '2026-10-13', time: '08:00' });
});

test('production: trusted email header sign-in limited to the company domain; no dev tools', async () => {
  const p = await startApp({ env: { NODE_ENV: 'production', TRUSTED_EMAIL_HEADER: 'X-Forwarded-Email', ALLOWED_EMAIL_DOMAIN: 'fernway.com', BOOTSTRAP_ADMIN_EMAIL: 'dana.ruiz@fernway.com', BOOTSTRAP_ADMIN_NAME: 'Dana Ruiz', BOOTSTRAP_COMPANY_NAME: 'Fernway' } });
  try {
    const anon = p.client();
    const a = await anon.get('/');
    assert.equal(a.status, 401);
    assert.doesNotMatch(a.text, /id="dev-tools"/);
    assert.equal((await anon.post('/dev/sign-in', { person_id: 'x' })).status, 404);
    assert.equal((await anon.post('/dev/reset')).status, 404);
    assert.equal((await anon.post('/dev/clock', { date: '2027-01-01', time: '08:00' })).status, 404);

    const dana = p.client({ 'x-forwarded-email': 'Dana.Ruiz@fernway.com' });
    const home = await dana.get('/');
    assert.equal(home.status, 200);
    assert.match(headerText(home.text), /Dana Ruiz/);
    assert.doesNotMatch(home.text, /id="dev-tools"/);

    const outsider = p.client({ 'x-forwarded-email': 'dana.ruiz@gmail.com' });
    const o = await outsider.get('/');
    assert.equal(o.status, 403);
    assert.equal(alertText(o.text), 'Ask the people team to add you.');

    // A future new hire gets the same Person check in production.
    await dana.post('/admin/people', { name: 'Future Hire', email: 'future.hire@fernway.com', start_date: '2099-03-02' });
    const f = await p.client({ 'x-forwarded-email': 'future.hire@fernway.com' }).get('/');
    assert.equal(f.status, 403);
    assert.equal(alertText(f.text), 'Your account opens on Mon Mar 2, 2099.');

    // The session cookie path is off in production.
    const sid = p.app.db.prepare('SELECT COUNT(*) AS n FROM session').get().n;
    assert.equal(sid, 0);
  } finally {
    await p.close();
  }
});

test('production refuses to start without a sign-in configuration', () => {
  assert.throws(() => createApp(loadConfig({ NODE_ENV: 'production', DATABASE_PATH: ':memory:' })), /TRUSTED_EMAIL_HEADER/);
});

test('cross-site form posts are refused', async () => {
  const c = t.client();
  await c.signInAs('per_dana');
  const r = await c.post('/admin/settings', { company_name: 'Evil' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});
