// End-to-end checks through the real HTTP server (Phase 1 acceptance checks plus dev-mode gating).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { createApp } from '../src/app.js';

async function start({ dev }) {
  const db = openDb(':memory:');
  const clock = createClock(db);
  const handler = createApp({ db, clock, dev, quiet: true });
  const server = createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, server, base };
}

// A tiny browser: keeps cookies, does not follow redirects.
function browser(base) {
  const jar = new Map();
  async function req(method, path, { form, json, accept } = {}) {
    const headers = {};
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (accept) headers.accept = accept;
    const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v);
    }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text, json: () => JSON.parse(text) };
  }
  return {
    get: (p, o) => req('GET', p, o),
    post: (p, o) => req('POST', p, o),
    signInAs: (email) => req('POST', '/dev/sign-in-as', { form: { person_id: email, back: '/' } }),
  };
}

const grab = (html, re) => [...html.matchAll(re)].map((m) => m[1]);

let app;
before(async () => { app = await start({ dev: true }); });
after(() => app.server.close());

test('signed out: pages redirect to sign-in; unknown emails see "Ask an admin to add you."', async () => {
  const b = browser(app.base);
  const home = await b.get('/');
  assert.equal(home.status, 303);
  assert.equal(home.location, '/sign-in');
  const r = await b.post('/sign-in', { form: { email: 'stranger@gmail.com' } });
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
});

test('sign-in by email link works end to end', async () => {
  const b = browser(app.base);
  const r = await b.post('/sign-in', { form: { email: 'maya@northwind.example' } });
  assert.equal(r.status, 200);
  const link = grab(r.text, /href="([^"]+)" data-dev-signin-link/g)[0].replace(/&amp;/g, '&');
  const v = await b.get(new URL(link).pathname + new URL(link).search);
  assert.equal(v.status, 303);
  const home = await b.get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /maya@northwind\.example/);
});

test('Acceptance: signed in as Dana, Admin: Customers lists four customers and a total of $3,929', async () => {
  const b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  const r = await b.get('/admin/customers');
  assert.equal(r.status, 200);
  assert.deepEqual(grab(r.text, /data-customer="([^"]+)"/g), ['Acme Corp', 'Harbor Studio', 'Olsen &amp; Co', 'Ridgeway']);
  assert.deepEqual(grab(r.text, /data-mrr>([^<]+)</g), ['$2,400', '$490', '$149', '$890']);
  assert.deepEqual(grab(r.text, /data-total-mrr>([^<]+)</g), ['$3,929']);
});

test('Acceptance: signed in as Jo, Admin pages say "Only admins can open this page." and a direct MRR change is refused', async () => {
  const dana = browser(app.base);
  await dana.signInAs('dana@northwind.example');
  const acme = (await dana.get('/admin/customers', { accept: 'application/json' })).json().customers.find((c) => c.name === 'Acme Corp');

  const jo = browser(app.base);
  await jo.signInAs('jo@northwind.example');
  for (const page of ['/admin/customers', '/admin/people', '/admin/settings', '/admin/customers/import', `/admin/customers/${acme.id}`]) {
    const r = await jo.get(page);
    assert.equal(r.status, 403, page);
    assert.match(r.text, /Only admins can open this page\./, page);
  }
  const form = await jo.post(`/admin/customers/${acme.id}`, { form: { mrr: '1' } });
  assert.equal(form.status, 403);
  const api = await jo.post(`/admin/customers/${acme.id}`, { json: { mrr_cents: 100 } });
  assert.equal(api.status, 403);
  assert.equal(api.json().error, 'Only admins can do this.');
  const settings = await jo.post('/admin/settings', { json: { company_name: 'Hacked' } });
  assert.equal(settings.status, 403);
  const people = await jo.post('/admin/people', { json: { name: 'Me Too', email: 'me@northwind.example', is_admin: true } });
  assert.equal(people.status, 403);
  const after = (await dana.get(`/admin/customers/${acme.id}`, { accept: 'application/json' })).json().customer;
  assert.equal(after.mrr_cents, 240000);
});

test('Acceptance: adding a customer with acme.example is refused', async () => {
  const b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  const r = await b.post('/admin/customers', { form: { name: 'Acme West', domains: 'acme.example', mrr: '10' } });
  assert.equal(r.status, 409);
  assert.match(r.text, /acme\.example already belongs to Acme Corp\./);
  const list = (await b.get('/admin/customers', { accept: 'application/json' })).json();
  assert.equal(list.customers.length, 4);
});

test('Acceptance: CSV import preview shows both rows ready, then adds them with $1,200 and $75', async () => {
  const b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  const csv = 'name,domains,mrr\nKestrel,kestrel.example,1200\nBluebird,bluebird.example;bluebird.io,75';
  const preview = await b.post('/admin/customers/import/preview', { form: { csv } });
  assert.equal(preview.status, 200);
  assert.deepEqual(grab(preview.text, /data-import-row="\d+" data-status="(\w+)"/g), ['ready', 'ready']);
  assert.match(preview.text, /Import 2 customers/);
  const imp = await b.post('/admin/customers/import', { form: { csv } });
  assert.equal(imp.status, 303);
  const page = await b.get('/admin/customers');
  assert.match(page.text, /Imported 2 customers: Kestrel, Bluebird\./);
  const names = grab(page.text, /data-customer="([^"]+)"/g);
  const mrrs = grab(page.text, /data-mrr>([^<]+)</g);
  assert.equal(mrrs[names.indexOf('Kestrel')], '$1,200');
  assert.equal(mrrs[names.indexOf('Bluebird')], '$75');
  // Reset for the following tests.
  await b.post('/dev/reset', { form: { back: '/' } });
});

test('dev controls: the clock moves forward and reset restores the seed', async () => {
  const b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  const before = Date.parse((await b.get('/healthz')).json().now);
  const moved = await b.post('/dev/clock', { json: { advance: '7d' } });
  assert.equal(moved.status, 200);
  assert.ok(Date.parse(moved.json().now) - before >= 7 * 86400000 - 1000);
  await b.post('/admin/customers', { form: { name: 'Temp', domains: '', mrr: '5' } });
  const reset = await b.post('/dev/reset', { json: {} });
  assert.equal(reset.status, 200);
  assert.ok(Math.abs(Date.parse(reset.json().now) - Date.now()) < 60_000, 'reset returns to real time');
  const list = (await b.get('/admin/customers', { accept: 'application/json' })).json();
  assert.equal(list.customers.length, 4);
  assert.equal(list.total_mrr_cents, 392900);
  // Still signed in as Dana after the reset.
  assert.equal((await b.get('/admin/customers')).status, 200);
});

test('dev controls are on every page in development; an inactive person sees "Ask an admin to add you."', async () => {
  const dana = browser(app.base);
  await dana.signInAs('dana@northwind.example');
  assert.match((await dana.get('/admin/people')).text, /data-dev-controls/);
  const people = (await dana.get('/admin/people', { accept: 'application/json' })).json().people;
  const ben = people.find((p) => p.name === 'Ben Cho');
  await dana.post(`/admin/people/${ben.id}`, { form: { name: ben.name, email: ben.email, is_admin: '0', active: '0' } });
  const b = browser(app.base);
  await b.signInAs(ben.id);
  const r = await b.get('/');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  await dana.post('/dev/reset', { json: {} });
});

test('quotes and names are rendered as text, never HTML', async () => {
  const b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  await b.post('/admin/customers', { form: { name: '<script>alert(1)</script>', domains: '', mrr: '1' } });
  const page = await b.get('/admin/customers');
  assert.ok(!page.text.includes('<script>alert(1)</script>'));
  assert.ok(page.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  await b.post('/dev/reset', { json: {} });
});

test('production mode hides dev controls and refuses dev endpoints', async () => {
  const prod = await start({ dev: false });
  try {
    const b = browser(prod.base);
    const signIn = await b.get('/sign-in');
    assert.equal(signIn.status, 200);
    assert.ok(!signIn.text.includes('data-dev-controls'));
    for (const p of ['/dev/sign-in-as', '/dev/clock', '/dev/reset']) {
      const r = await b.post(p, { json: { person_id: 'dana@northwind.example', advance: '1d' } });
      assert.equal(r.status, 404, p);
    }
    const r = await b.post('/sign-in', { form: { email: 'dana@northwind.example' } });
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('data-dev-signin-link'), 'the sign-in link is only shown on screen in development');
  } finally {
    prod.server.close();
  }
});
