// Development tools: sign-in-as switcher, clock, reset; all hidden in production.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, get, post, signInAs, cookieFrom } from './helpers.js';
import { getClockOffset } from '../src/clock.js';
import { zonedToUtc } from '../src/time.js';

test('dev tools block is on every page outside production with the exact hooks', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const owen = await signInAs(app.base, 'tm_owen');
  for (const [p, cookie] of [['/', null], ['/history', null], ['/incidents/INC-0013', null], ['/sign-in', null], ['/admin', owen], ['/admin/components', owen]]) {
    const html = await (await get(app.base, p, cookie)).text();
    assert.match(html, /<\/main>\s*<section id="dev-tools"/, p);
    assert.match(html, /<form method="post" action="\/dev\/sign-in">/);
    assert.match(html, /<select id="dev-sign-in-as" name="member_id">/);
    assert.match(html, /<option value="tm_owen"[^>]*>Owen Price \(responder\)<\/option>/);
    assert.match(html, /<option value="tm_nadia"[^>]*>Nadia Brooks \(admin\)<\/option>/);
    assert.match(html, /<option value=""[^>]*>Sign out/);
    assert.match(html, /<button type="submit">Sign in<\/button>/);
    assert.match(html, /action="\/dev\/clock"[\s\S]*name="date" type="date"[\s\S]*name="time" type="time"[\s\S]*<button type="submit">Set clock<\/button>/);
    assert.match(html, /\+10 minutes[\s\S]*\+1 hour[\s\S]*\+1 day/);
    assert.match(html, /id="dev-clock"/);
    assert.match(html, /<button type="submit">Reset to seed data<\/button>/);
  }
});

test('production hides dev tools and refuses /dev routes', async (t) => {
  const app = await startTestServer({ NODE_ENV: 'production' });
  t.after(app.close);
  const html = await (await get(app.base, '/')).text();
  assert.doesNotMatch(html, /id="dev-tools"/);
  for (const p of ['/dev/sign-in', '/dev/clock', '/dev/clock/advance', '/dev/reset']) {
    assert.equal((await post(app.base, p, { member_id: 'tm_nadia', minutes: '60' })).status, 404, p);
  }
});

test('sign in as and sign out redirect back to the page you were on', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const res = await post(app.base, '/dev/sign-in', { member_id: 'tm_ivy', return_to: '/history' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/history');
  const cookie = cookieFrom(res, 'sp_session');
  const html = await (await get(app.base, '/history', cookie)).text();
  assert.match(html, /<header[\s\S]*Ivy Chen[\s\S]*<\/header>/);
  const out = await post(app.base, '/dev/sign-in', { member_id: '', return_to: '/' }, cookie);
  assert.equal(out.headers.get('location'), '/');
  assert.equal((await get(app.base, '/admin', cookie)).status, 303);
  // Redirects are kept on this site.
  const evil = await post(app.base, '/dev/sign-in', { member_id: 'tm_ivy', return_to: '//evil.example/' });
  assert.equal(evil.headers.get('location'), '/');
});

test('clock: set in the page time zone, move forward, and reset sets it back to real time', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  let res = await post(app.base, '/dev/clock', { date: '2027-01-10', time: '08:30', return_to: '/history' });
  assert.equal(res.headers.get('location'), '/history');
  const target = zonedToUtc(2027, 1, 10, 8, 30, 'America/Chicago');
  assert.ok(Math.abs(Date.now() + getClockOffset(app.db) - target) < 5000);
  let html = await (await get(app.base, '/')).text();
  assert.match(html, /id="dev-clock"[^>]*>Sun, Jan 10, 2027, 08:3\d CST</);

  res = await post(app.base, '/dev/clock/advance', { minutes: '1440', return_to: '/' });
  assert.equal(res.headers.get('location'), '/');
  html = await (await get(app.base, '/')).text();
  assert.match(html, /id="dev-clock"[^>]*>Mon, Jan 11, 2027, 08:3\d CST</);
  await post(app.base, '/dev/clock/advance', { minutes: '60', return_to: '/' });
  await post(app.base, '/dev/clock/advance', { minutes: '10', return_to: '/' });
  html = await (await get(app.base, '/')).text();
  assert.match(html, /id="dev-clock"[^>]*>Mon, Jan 11, 2027, 09:4\d CST</);

  res = await post(app.base, '/dev/reset', { return_to: '/admin/components' });
  assert.equal(res.headers.get('location'), '/admin/components');
  assert.equal(getClockOffset(app.db), 0);
});

test('reset restores the seed after changes and keeps the signed-in seed member', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const nadia = await signInAs(app.base, 'tm_nadia');
  await post(app.base, '/admin/components', { name: 'Mobile app', group_id: 'grp_app' }, nadia);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM components').get().n, 6);
  await post(app.base, '/dev/reset', { return_to: '/' }, nadia);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM components').get().n, 5);
  assert.equal((await get(app.base, '/admin/team', nadia)).status, 200);
});

test('moving the clock changes which days the uptime bars cover', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  // 100 days later INC-0013 (27 days before the seed day) has left the 90-day window.
  await post(app.base, '/dev/clock/advance', { minutes: String(100 * 1440), return_to: '/' });
  const html = await (await get(app.base, '/')).text();
  const uptimes = [...html.matchAll(/data-uptime="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(uptimes, ['100.00%', '100.00%', '100.00%', '100.00%', '100.00%']);
});
