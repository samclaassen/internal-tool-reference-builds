// Admin: Outbox (section 9, screen 8): admin-only, every notification newest first, body when opened, text never HTML.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, browser, unescape } from './http-helpers.js';
import { setup } from './helpers.js';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { loadSeed } from '../src/seed.js';
import { createServices } from '../src/services.js';
import { HOUR_MS } from '../src/clock.js';

let app;
let b;
before(async () => {
  app = await start();
  b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  await b.post('/dev/reset', { json: {} });
});
after(() => app.server.close());

const id = (table, name) => app.db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name)?.id;

// Rows of the Outbox table: [{ id, to, subject, status, time }].
function outboxRows(html) {
  return html.split('<tr data-notification="').slice(1).map((chunk) => {
    const one = (re) => { const m = chunk.match(re); return m ? unescape(m[1].trim()) : null; };
    return {
      id: chunk.slice(0, chunk.indexOf('"')),
      to: one(/data-to>([^<]+)</),
      subject: one(/data-subject>([^<]+)</),
      status: one(/data-status>([^<]+)</),
      time: one(/data-time>([^<]+)</),
    };
  });
}

test('admin-only: members are refused on the server, signed-out people are sent to sign in, only admins see the nav link', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.post('/sign-in', { form: { email: 'sam@northwind.example' } }); // writes one notification
  const nid = app.db.prepare('SELECT id FROM notification').get().id;

  const dana = await b.get('/admin/outbox');
  assert.equal(dana.status, 200);
  assert.match(dana.text, /href="\/admin\/outbox"[^>]*>Outbox</);

  const jo = browser(app.base);
  await jo.signInAs('jo@northwind.example');
  for (const path of ['/admin/outbox', `/admin/outbox/${nid}`]) {
    const page = await jo.get(path);
    assert.equal(page.status, 403, path);
    assert.match(page.text, /Only admins can open this page\./, path);
    assert.doesNotMatch(page.text, /sign-in link for/, path);
    const api = await jo.get(path, { accept: 'application/json' });
    assert.equal(api.status, 403, path);
    assert.deepEqual(api.json(), { error: 'Only admins can open this page.' });
  }
  assert.doesNotMatch((await jo.get('/')).text, /href="\/admin\/outbox"/, 'members get no Outbox link');

  const anon = browser(app.base);
  const page = await anon.get('/admin/outbox');
  assert.equal(page.status, 303);
  assert.equal(page.location, '/sign-in');
  assert.equal((await anon.get('/admin/outbox', { accept: 'application/json' })).status, 401);

  // The service refuses too, not just the router.
  const { svc, person } = setup();
  assert.throws(() => svc.listOutbox(person('Jo Park')), { status: 403 });
  assert.throws(() => svc.getNotification(person('Jo Park'), nid), { status: 403 });
  assert.throws(() => svc.listOutbox(null), { status: 401 });
  assert.deepEqual(svc.listOutbox(person('Dana Ruiz')), []);
});

test('ordering: every notification, newest first, with recipient, subject, status and time', async () => {
  await b.signInAs('dana@northwind.example');
  await b.post('/dev/reset', { json: {} });
  const empty = await b.get('/admin/outbox');
  assert.match(empty.text, /No notifications yet\./);

  await b.post('/sign-in', { form: { email: 'sam@northwind.example' } });
  await b.post('/dev/clock', { form: { advance: '1h' } });
  const slack = id('theme', 'Slack alerts');
  await b.submit(`/themes/${slack}/promote`, { owner_id: id('person', 'Maya Chen'), back: `/themes/${slack}` });
  await b.post('/dev/clock', { form: { advance: '1h' } });
  const sso = id('theme', 'Single sign-on');
  await b.submit(`/themes/${sso}/status`, { status: 'in_progress', note: 'Work started', expected_status: 'planned', back: `/themes/${sso}` });

  const page = await b.get('/admin/outbox');
  assert.equal(page.status, 200);
  const rows = outboxRows(page.text);
  assert.deepEqual(rows.map((r) => [r.to, r.subject, r.status]), [
    ['sam@northwind.example', 'Single sign-on is now In progress', 'Logged'],
    ['maya@northwind.example', 'You own Slack alerts on the roadmap', 'Logged'],
    ['sam@northwind.example', 'Your sign-in link for Northwind Feedback', 'Logged'],
  ]);
  for (const r of rows) assert.match(r.time, /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/);
  assert.match(page.text, /3 notifications\./);
  assert.match(page.text, /Maya Chen/, 'the person behind the address is named');

  // Two notifications written in the same millisecond: the later one is listed first.
  const at = app.clock.nowIso();
  const ins = app.db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, created_at) VALUES (?, 'test', 'x@example.com', ?, 'b', 'logged', ?)`);
  ins.run('ntf_tie_a', 'Tie first written', at);
  ins.run('ntf_tie_b', 'Tie second written', at);
  const tied = outboxRows((await b.get('/admin/outbox')).text).map((r) => r.subject);
  assert.deepEqual(tied.slice(0, 2), ['Tie second written', 'Tie first written']);

  // JSON gives the same order.
  const api = (await b.get('/admin/outbox', { accept: 'application/json' })).json();
  assert.deepEqual(api.notifications.map((n) => n.subject), tied);
  const all = app.db.prepare('SELECT COUNT(*) AS n FROM notification').get().n;
  assert.equal(api.notifications.length, all, 'every notification is listed');
});

test('body shown when opened: the detail page has recipient, status, time, theme and the full plain-text body', async () => {
  const n = app.db.prepare("SELECT * FROM notification WHERE subject = 'You own Slack alerts on the roadmap'").get();
  const list = await b.get('/admin/outbox');
  assert.match(list.text, new RegExp(`href="/admin/outbox/${n.id}" data-subject>You own Slack alerts on the roadmap<`));
  assert.doesNotMatch(list.text, /data-body/, 'bodies stay closed in the list');

  const page = await b.get(`/admin/outbox/${n.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1 data-subject>You own Slack alerts on the roadmap<\/h1>/);
  assert.match(page.text, /data-to>maya@northwind\.example</);
  assert.match(page.text, /data-status>Logged</);
  assert.match(page.text, /href="\/themes\/[^"]+">Slack alerts</);
  const body = unescape(page.text.match(/<pre class="mail" data-body>([^<]*)<\/pre>/)[1]);
  assert.equal(body, n.body);
  assert.match(body, /Dana .* made you the owner of Slack alerts on the Northwind roadmap\./);

  const status = app.db.prepare("SELECT id FROM notification WHERE subject = 'Single sign-on is now In progress'").get();
  const statusPage = await b.get(`/admin/outbox/${status.id}`);
  assert.match(statusPage.text, /Note: Work started/);

  const api = (await b.get(`/admin/outbox/${n.id}`, { accept: 'application/json' })).json();
  assert.equal(api.notification.body, n.body);
  assert.equal((await b.get('/admin/outbox/ntf_missing')).status, 404);
});

test('HTML is escaped in the list and the detail page; the page works at phone width', async () => {
  app.db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, error, created_at)
    VALUES ('ntf_evil', 'test', '<i>x</i>@example.com', '<script>alert(1)</script>', ?, 'failed', '<b>boom</b>', ?)`)
    .run('Hello <img src=x onerror=alert(1)>\n& "quotes"', new Date(app.clock.now().getTime() + HOUR_MS).toISOString());
  const list = await b.get('/admin/outbox');
  assert.doesNotMatch(list.text, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(list.text, /<i>x<\/i>/);
  assert.match(list.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const top = outboxRows(list.text)[0];
  assert.deepEqual([top.subject, top.to, top.status], ['<script>alert(1)</script>', '<i>x</i>@example.com', 'Failed']);

  const page = await b.get('/admin/outbox/ntf_evil');
  assert.doesNotMatch(page.text, /<img src=x/);
  assert.doesNotMatch(page.text, /<b>boom<\/b>/);
  assert.match(page.text, /Hello &lt;img src=x onerror=alert\(1\)&gt;\n&amp; &quot;quotes&quot;/);
  assert.match(page.text, /data-error>&lt;b&gt;boom&lt;\/b&gt;</);

  // Phone width: viewport meta, the table turns into labelled cards, long addresses and bodies wrap.
  assert.match(list.text, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(list.text, /<table class="stack">/);
  for (const label of ['Time', 'Recipient', 'Subject', 'Status']) assert.match(list.text, new RegExp(`data-label="${label}"`));
  assert.match(list.text, /table\.stack td\[data-label\]::before/);
  assert.match(list.text, /td\.wrap\{overflow-wrap:anywhere\}/);
  assert.match(page.text, /pre\.mail\{white-space:pre-wrap;overflow-wrap:anywhere/);
});

test('sign-in links are hidden: the list, the detail page and their JSON show "(sign-in link hidden)", never the link', async () => {
  await b.signInAs('dana@northwind.example');
  await b.post('/dev/reset', { json: {} });
  // Dana asks for Sam's sign-in link (anyone can type someone else's address on the sign-in page).
  const asked = await b.post('/sign-in', { form: { email: 'sam@northwind.example' } });
  const devLink = unescape(asked.text.match(/<a href="([^"]+)" data-dev-signin-link>Open the sign-in link<\/a>/)[1]);
  const token = new URL(devLink).searchParams.get('token');
  const n = app.db.prepare("SELECT * FROM notification WHERE kind = 'sign_in_link'").get();
  assert.ok(n.body.includes(devLink), 'the stored email keeps the real link for sending');

  const list = await b.get('/admin/outbox');
  const listJson = await b.get('/admin/outbox', { accept: 'application/json' });
  const page = await b.get(`/admin/outbox/${n.id}`);
  const pageJson = await b.get(`/admin/outbox/${n.id}`, { accept: 'application/json' });
  for (const r of [list, listJson, page, pageJson]) {
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(token), 'the token never reaches an admin');
    assert.doesNotMatch(r.text, /auth\/verify/);
  }
  const body = unescape(page.text.match(/<pre class="mail" data-body>([^<]*)<\/pre>/)[1]);
  assert.equal(body, n.body.replace(devLink, '(sign-in link hidden)'));
  assert.match(body, /Use this link to sign in\./);
  assert.equal(pageJson.json().notification.body, body);
  assert.equal(listJson.json().notifications.find((x) => x.id === n.id).body, body);

  // The development shortcut on the sign-in page still works: it signs in as Sam, once.
  const sam = browser(app.base);
  const verified = await sam.get(new URL(devLink).pathname + new URL(devLink).search);
  assert.equal(verified.status, 303);
  assert.equal(verified.location, '/');
  assert.equal((await sam.get('/admin/outbox')).status, 403, 'signed in as Sam, a member');
  assert.match((await sam.get('/')).text, /Sam Okafor/);
});

test('sign-in links are hidden only in the Outbox: a configured provider (and its retries) still gets the real link', () => {
  const db = openDb(':memory:');
  const clock = createClock(db, { realNow: () => Date.parse('2026-10-28T14:00:00Z') });
  loadSeed(db, clock);
  const mail = { fail: true, sent: [] };
  const mailer = (m) => { if (mail.fail) throw new Error('SMTP 451 temporary failure'); mail.sent.push(m); return 'sent'; };
  const svc = createServices(db, clock, { quiet: true, mailer });
  const dana = svc.listPeople().find((p) => p.name === 'Dana Ruiz');

  const { link } = svc.requestSignIn('maya@northwind.example', 'http://app');
  const [failed] = svc.listOutbox(dana);
  assert.equal(failed.status, 'failed');
  assert.ok(!failed.body.includes(link));
  assert.match(failed.body, /\(sign-in link hidden\)/);

  mail.fail = false;
  svc.runRetryJob();
  assert.equal(mail.sent.length, 1);
  assert.ok(mail.sent[0].body.includes(link), 'the person is sent the real link');
  const shown = svc.getNotification(dana, failed.id);
  assert.equal(shown.status, 'sent');
  assert.equal(shown.body, mail.sent[0].body.replace(link, '(sign-in link hidden)'));
});
