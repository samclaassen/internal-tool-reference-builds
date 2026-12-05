import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, ensureSeeded } from '../src/db.js';
import { createApp } from '../src/app.js';
import { resetClock } from '../src/clock.js';

let server, base, prodServer, prodBase;

async function listen(app) {
  const s = http.createServer(app);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { s, url: `http://127.0.0.1:${s.address().port}` };
}

before(async () => {
  const db = openDb(':memory:');
  ensureSeeded(db);
  ({ s: server, url: base } = await listen(createApp({ db, dev: true })));
  const pdb = openDb(':memory:');
  ensureSeeded(pdb);
  ({ s: prodServer, url: prodBase } = await listen(createApp({ db: pdb, dev: false })));
});

after(() => {
  server.close();
  prodServer.close();
});

beforeEach(async () => {
  await fetch(`${base}/dev/reset`, { method: 'POST', headers: { Accept: 'application/json' } });
  resetClock();
});

// Minimal cookie-keeping client.
function client(root = base) {
  let cookie = '';
  return async (path, { method = 'GET', form, json = false } = {}) => {
    const headers = { Cookie: cookie };
    if (json) headers.Accept = 'application/json';
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(root + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      const jar = Object.fromEntries(cookie.split('; ').filter(Boolean).map((p) => p.split('=')));
      if (value === '') delete jar[name]; else jar[name] = value;
      cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const text = await res.text();
    return { status: res.status, text, location: res.headers.get('location'), json: () => JSON.parse(text) };
  };
}

async function latestSignInLink(c) {
  const r = await c('/dev/outbox', { json: true });
  const row = r.json().outbox.find((n) => n.kind === 'sign_in');
  return new URL(row.body.match(/https?:\/\/\S+\/signin\/verify\?token=\S+/)[0]);
}

test('board HTML lists the six seed posts with testids, sorted by votes', async () => {
  const r = await client()('/ideas');
  assert.equal(r.status, 200);
  const order = [...r.text.matchAll(/data-testid="post-(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6]);
  const counts = [...r.text.matchAll(/data-testid="vote-count">(\d+)</g)].map((m) => Number(m[1]));
  assert.deepEqual(counts, [48, 31, 22, 15, 6, 3]);
  assert.match(r.text, /data-testid="dev-bar"/);
});

test('acceptance: Kim signs in by link, votes Export to Word to 32; link reuse and expiry are refused', async () => {
  const c = client();
  const req = await c('/signin', { method: 'POST', form: { email: 'kim@example.com' } });
  assert.equal(req.status, 200);
  assert.match(req.text, /Check your email/);
  const link = await latestSignInLink(c);
  const use = await c(link.pathname + link.search);
  assert.equal(use.status, 303);
  const vote = await c('/ideas/2/vote', { method: 'POST', json: true });
  assert.equal(vote.status, 200);
  assert.equal(vote.json().votes, 32);
  const board = await c('/ideas');
  assert.match(board.text, /data-testid="post-2"[\s\S]*?data-testid="vote-count">32</);

  const again = await client()(link.pathname + link.search);
  assert.equal(again.status, 410);
  assert.match(again.text, /data-testid="flash"[^>]*>This sign-in link has already been used\. Request a new one\.</);

  const c2 = client();
  await c2('/signin', { method: 'POST', form: { email: 'kim@example.com' } });
  const link2 = await latestSignInLink(c2);
  await c2('/dev/clock', { method: 'POST', form: { minutes: '16' }, json: true });
  const late = await c2(link2.pathname + link2.search);
  assert.equal(late.status, 410);
  assert.match(late.text, /This sign-in link has expired\. Request a new one\./);
});

test('acceptance: voting on Native Linux app is refused on screen and by direct request', async () => {
  const c = client();
  await c('/dev/login-as', { method: 'POST', form: { email: 'kim@example.com' } });
  const direct = await c('/ideas/5/vote', { method: 'POST', json: true });
  assert.equal(direct.status, 409);
  assert.deepEqual(direct.json(), { error: 'This idea is closed to new votes.' });
  const form = await c('/ideas/5/vote', { method: 'POST', form: {} });
  assert.equal(form.status, 409);
  assert.match(form.text, /data-testid="flash"[^>]*>This idea is closed to new votes\.</);
  const anon = await client()('/ideas/5/vote', { method: 'POST', json: true });
  assert.equal(anon.status, 409);
});

test('acceptance: typing "export word" suggests Export to Word', async () => {
  const r = await client()('/ideas/similar?q=export%20word');
  assert.equal(r.json().suggestions[0].title, 'Export to Word');
  const c = client();
  await c('/dev/login-as', { method: 'POST', form: { email: 'kim@example.com' } });
  const page = await c('/ideas/new?title=export%20word');
  assert.match(page.text, /data-testid="suggestion-2"/);
});

test('acceptance: signed out, a post page shows the vote count but no voters or internal comments', async () => {
  const r = await client()('/ideas/2');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="vote-count">31</);
  const main = r.text.slice(r.text.indexOf('<main>'));
  assert.ok(!main.includes('@'), 'no emails in the page body');
  for (const name of ['Ana Lopez', 'Raj Mehta', 'Ben', 'Lee Wong', 'Marco Reed']) {
    assert.ok(!main.includes(name), `no voter name ${name}`);
  }
  assert.match(main, /data-testid="comment"/, 'public comments are shown');
  assert.ok(!main.includes('Internal:'));
  assert.ok(!main.includes('data-testid="voters"'));
  const voters = await client()('/api/posts/2/voters');
  assert.equal(voters.status, 403);
  const internal = await client()('/api/posts/2/internal-comments');
  assert.equal(internal.status, 403);
});

test('team member sees the team panel; customers do not', async () => {
  const nina = client();
  await nina('/dev/login-as', { method: 'POST', form: { email: 'nina@quill.example' } });
  const page = await nina('/ideas/2');
  assert.match(page.text, /data-testid="voters"/);
  assert.match(page.text, /data-testid="internal-comment"/);
  assert.equal((await nina('/api/posts/2/voters')).json().voters.length, 31);
  assert.equal((await nina('/admin')).status, 200);
  const kim = client();
  await kim('/dev/login-as', { method: 'POST', form: { email: 'kim@example.com' } });
  assert.ok(!(await kim('/ideas/2')).text.includes('data-testid="voters"'));
  assert.equal((await kim('/api/posts/2/voters')).status, 403);
  assert.equal((await kim('/admin')).status, 403);
});

test('posting a new idea over HTTP, with refusal shown on screen', async () => {
  const c = client();
  const anon = await c('/ideas', { method: 'POST', json: true, form: { title: 'An idea from nobody' } });
  assert.equal(anon.status, 401);
  await c('/dev/login-as', { method: 'POST', form: { email: 'kim@example.com' } });
  const short = await c('/ideas', { method: 'POST', form: { title: 'short' } });
  assert.equal(short.status, 400);
  assert.match(short.text, /data-testid="flash"[^>]*>Titles must be 8 to 120 characters\.</);
  const ok = await c('/ideas', { method: 'POST', form: { title: 'Focus mode for writing', body: 'Hide everything else.' } });
  assert.equal(ok.status, 303);
  assert.equal(ok.location, '/ideas/7');
  const page = await c('/ideas/7');
  assert.match(page.text, /data-testid="vote-count">1</);
  assert.match(page.text, /aria-pressed="true"/);
});

test('dev controls: clock, login-as and reset', async () => {
  const c = client();
  const clock = await c('/dev/clock', { method: 'POST', form: { minutes: '90' }, json: true });
  assert.equal(clock.json().offset_minutes, 90);
  const who = await c('/dev/login-as', { method: 'POST', form: { email: 'omar@quill.example' }, json: true });
  assert.equal(who.json().viewer.name, 'Omar Ali');
  const bad = await c('/dev/login-as', { method: 'POST', form: { email: 'intruder@quill.example' }, json: true });
  assert.equal(bad.status, 403);
  const reset = await c('/dev/reset', { method: 'POST', json: true });
  assert.equal(reset.status, 200);
  const outbox = await c('/dev/outbox');
  assert.match(outbox.text, /The outbox is empty/);
});

test('production mode hides development controls', async () => {
  const c = client(prodBase);
  const board = await c('/ideas');
  assert.ok(!board.text.includes('data-testid="dev-bar"'));
  for (const p of ['/dev/reset', '/dev/clock', '/dev/login-as']) {
    assert.equal((await c(p, { method: 'POST', form: { email: 'nina@quill.example', minutes: '5' } })).status, 404);
  }
  assert.equal((await c('/dev/outbox')).status, 404);
});
