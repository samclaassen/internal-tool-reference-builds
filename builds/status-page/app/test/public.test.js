// Public screens 1 to 3 and R11 (no drafts, team member names, subscriber data or notes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, get, signInAs } from './helpers.js';
import { toIso } from '../src/time.js';
import { setComponentStatus } from '../src/model.js';

test('status page: banner, five components in two groups, uptime and bars', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const res = await get(app.base, '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<h1>All systems operational<\/h1>/);
  assert.match(html, /data-group="App"[\s\S]*data-component="Dashboard"[\s\S]*data-component="API"[\s\S]*data-component="Webhooks"[\s\S]*data-group="Delivery"[\s\S]*data-component="Email delivery"[\s\S]*data-component="Payments"/);
  const uptimes = [...html.matchAll(/data-uptime="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(uptimes, ['100.00%', '99.96%', '100.00%', '99.93%', '100.00%']);
  assert.equal([...html.matchAll(/class="bar /g)].length, 450);
  assert.match(html, /<a class="bar s-major_outage"[^>]*href="\/incidents\/INC-0013"/);
  assert.match(html, /<a class="bar s-partial_outage"[^>]*href="\/incidents\/INC-0014"/);
  assert.match(html, /Processed by Stripe/);
  assert.match(html, /Upcoming maintenance[\s\S]*Database upgrade/);
  // Everything except dev tools is inside <main>; no script is needed to read it.
  assert.match(html, /<main>[\s\S]*All systems operational[\s\S]*<\/main>/);
});

test('banner follows the worst visible component status (R1)', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  setComponentStatus(app.db, { componentId: 'cmp_webhooks', status: 'degraded_performance', at: Date.now(), actor: 'tm_owen' });
  assert.match(await (await get(app.base, '/')).text(), /<h1>Degraded performance<\/h1>/);
  setComponentStatus(app.db, { componentId: 'cmp_payments', status: 'major_outage', at: Date.now(), actor: 'tm_owen' });
  assert.match(await (await get(app.base, '/')).text(), /<h1>Major outage<\/h1>/);
  // Hidden components are not on the public page and don't drive the banner.
  app.db.prepare("UPDATE components SET hidden = 1 WHERE id = 'cmp_payments'").run();
  const html = await (await get(app.base, '/')).text();
  assert.match(html, /<h1>Degraded performance<\/h1>/);
  assert.doesNotMatch(html, /data-component="Payments"/);
});

test('incident page shows title, affected components and every update, newest first, signed with the company', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const res = await get(app.base, '/incidents/INC-0013');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<h1>API errors for some requests<\/h1>/);
  assert.match(html, /class="affected-components">API</);
  const order = [...html.matchAll(/<li class="update" data-status="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['resolved', 'monitoring', 'identified', 'investigating']);
  assert.match(html, /09:00 CDT|09:00 CST/);
  assert.match(html, /· Larkspur</);
  assert.equal((await get(app.base, '/incidents/INC-9999')).status, 404);
});

test('history lists INC-0014 then INC-0013 with every update, and upcoming maintenance', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const html = await (await get(app.base, '/history')).text();
  const i14 = html.indexOf('data-number="INC-0014"');
  const i13 = html.indexOf('data-number="INC-0013"');
  assert.ok(i14 > 0 && i13 > i14, 'INC-0014 listed before INC-0013');
  for (const msg of [
    "We&#39;re seeing errors on a share of API requests and are investigating.",
    'A database connection limit was reached after a configuration change.',
    'The change is rolled back and error rates are back to normal.',
    'Our email provider is working through a backlog; invoice emails are queued, not lost.',
  ]) {
    assert.ok(html.includes(msg), msg);
  }
  assert.equal([...html.matchAll(/<li class="update"/g)].length, 8);
  assert.match(html, /Upcoming maintenance[\s\S]*Database upgrade/);
  assert.match(html, /<section class="month" data-month="\d{4}-\d{2}"><h2>\w+ \d{4}<\/h2>/);
});

test('R11: drafts, team member names, subscriber data and tokens never appear publicly', async (t) => {
  const app = await startTestServer({ NODE_ENV: 'production' });
  t.after(app.close);
  const db = app.db;
  db.prepare(
    "INSERT INTO incidents (id, number, title, status, impact, started_at, created_by) VALUES ('d1', 'INC-0015', 'Secret draft about Payments', 'draft', 'major', ?, 'tm_owen')",
  ).run(toIso(Date.now()));
  db.prepare(
    "INSERT INTO incident_updates (id, incident_id, status, message, component_statuses, notify, published_at, author_id) VALUES ('du1', 'd1', 'investigating', 'Draft message not yet public', '[{\"component_id\":\"cmp_payments\",\"status\":\"major_outage\"}]', 1, NULL, 'tm_owen')",
  ).run();
  const pages = ['/', '/history', '/incidents/INC-0013', '/incidents/INC-0014'];
  const tokens = db.prepare('SELECT automation_token FROM components').all().map((r) => r.automation_token);
  for (const p of pages) {
    const html = await (await get(app.base, p)).text();
    for (const secret of ['Secret draft', 'Draft message', 'INC-0015', 'Nadia', 'Owen', 'Ivy', '@clientco', '@agency', '@studio', '@freelance', '@pending', ...tokens]) {
      assert.ok(!html.includes(secret), `${p} leaks ${secret}`);
    }
  }
  assert.equal((await get(app.base, '/incidents/INC-0015')).status, 404);
});

test('public pages are cacheable for at most 30 seconds in production, never for team members', async (t) => {
  const app = await startTestServer({ NODE_ENV: 'production' });
  t.after(app.close);
  const res = await get(app.base, '/');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=30');
  const dev = await startTestServer();
  t.after(dev.close);
  const owen = await signInAs(dev.base, 'tm_owen');
  assert.equal((await get(dev.base, '/', owen)).headers.get('cache-control'), 'no-store');
});
