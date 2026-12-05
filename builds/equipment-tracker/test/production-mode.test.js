'use strict';
// Production mode: no development controls; sign-in comes from an authenticating proxy header.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

let app;
let base;
let dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-prod-'));
  app = createApp({ dbPath: path.join(dir, 'app.db'), dev: false, authEmailHeader: 'X-Auth-Email', cronSecret: '' });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
});

test.after(() => {
  app.server.close();
  app.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (p, email) => fetch(base + p, { redirect: 'manual', headers: email ? { 'x-auth-email': email } : {} });

test('production: development controls are hidden and refused', async () => {
  const page = await (await get('/items', 'ben@fernway.example')).text();
  assert.doesNotMatch(page, /data-testid="dev-bar"/);
  for (const p of ['/dev/reset', '/dev/clock', '/dev/sign-in-as', '/dev/sign-in-email', '/dev/run-job']) {
    const r = await fetch(base + p, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ person_id: 'person-ben', days: '5' }) });
    assert.equal(r.status, 404, p);
  }
  assert.equal(app.clock.offsetDays(), 0);
});

test('production: proxy email must match an active person in the company domain', async () => {
  const ok = await get('/items', 'Ben@Fernway.example');
  assert.equal(ok.status, 200);
  for (const email of ['nobody@fernway.example', 'ben@elsewhere.example']) {
    const r = await get('/items', email);
    assert.equal(r.status, 403);
    assert.match(await r.text(), /Ask IT to add you\./);
  }
  const anon = await get('/items');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/signin');
});

test('production: the cron endpoint is refused until CRON_SECRET is configured', async () => {
  const r = await fetch(base + '/cron/hourly', { method: 'POST', headers: { 'x-cron-secret': '' } });
  assert.equal(r.status, 503);
  assert.match(await r.text(), /CRON_SECRET is not configured/);
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM notification").get().n, 0);
});
