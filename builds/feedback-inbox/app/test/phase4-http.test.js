// Phase 4 acceptance checks (section 15), run in order on the same data from a fresh seed, through the real server.
// Then: the cron endpoint, the development "Run job now" control, downloads, permissions and the phone layout.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { createApp } from '../src/app.js';
import { parseCsv } from '../src/rules.js';
import { start, browser, flash, unescape } from './http-helpers.js';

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
const followUpRows = (themeName) => app.db.prepare(`SELECT fu.*, c.name AS customer FROM follow_up fu JOIN customer c ON c.id = fu.customer_id
  JOIN theme t ON t.id = fu.theme_id WHERE t.name = ? ORDER BY fu.rowid`).all(themeName);
const pendingId = (themeName, customer) => followUpRows(themeName).find((f) => f.customer === customer && f.status === 'pending')?.id;

// Follow-up cards on a page: [{ id, customer, status, done, contacts, canSend, canContact }].
function fuCards(html) {
  return html.split('<article class="card fu"').slice(1).map((chunk) => {
    const body = chunk.slice(0, chunk.indexOf('</article>'));
    const one = (re) => { const m = body.match(re); return m ? unescape(m[1].trim()) : null; };
    return {
      id: one(/data-follow-up="([^"]+)"/),
      customer: one(/data-fu-customer="([^"]+)"/),
      status: one(/data-fu-status="([^"]+)"/),
      done: one(/data-fu-done>([\s\S]*?)<\/div>/)?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() ?? null,
      contacts: [...body.matchAll(/data-contact>([^<]+)</g)].map((m) => m[1]),
      canSend: /data-action="send-update"/.test(body),
      canContact: /data-action="mark-contacted"/.test(body),
    };
  });
}

test('1. Follow-ups lists Ridgeway pending for CSV export; Maya sends the update: one email to Ella from the template; "Emailed by Maya Chen"', async () => {
  await b.signInAs('maya@northwind.example');
  const page = await b.get('/follow-ups');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-theme-name="CSV export"/);
  const cards = fuCards(page.text);
  assert.deepEqual(cards.map((c) => [c.customer, c.status, c.contacts, c.canSend, c.canContact]),
    [['Ridgeway', 'pending', ['ella@ridgeway.example'], true, true]]);
  assert.match(page.text, /data-pending-follow-ups>1</, 'the nav shows the pending count');

  const done = await b.submit(`/follow-ups/${cards[0].id}/send`, { back: '/follow-ups' });
  assert.equal(flash(done.text).type, 'ok');
  assert.match(flash(done.text).message, /Queued 1 email to ella@ridgeway\.example\. Ridgeway is marked Emailed by Maya Chen\./);
  assert.equal(fuCards(done.text).length, 0, 'no longer pending');
  assert.match(done.text, /data-done-list/);
  assert.match(done.text.replace(/<[^>]+>/g, ''), /Emailed by Maya Chen on/);

  const mail = app.db.prepare("SELECT * FROM notification WHERE kind = 'follow_up'").all();
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].to_email, mail[0].subject, mail[0].status], ['ella@ridgeway.example', 'CSV export is here', 'logged']);
  assert.equal(mail[0].body, "Hi Ella, you asked us about CSV export. It's now live. Thanks for telling us, it helped us decide. The Northwind team");

  // The Theme screen shows the follow-up as Emailed by Maya Chen.
  const theme = await b.get(`/themes/${id('theme', 'CSV export')}`);
  const fu = fuCards(theme.text);
  assert.equal(fu.length, 1);
  assert.equal(fu[0].status, 'emailed');
  assert.match(fu[0].done, /^Emailed by Maya Chen on /);
  // Dana (admin) reads it on the Outbox screen.
  await b.signInAs('dana@northwind.example');
  const outbox = await b.get('/admin/outbox');
  assert.match(outbox.text, /CSV export is here/);
  assert.match(outbox.text, /ella@ridgeway\.example/);
});

test('2. Sending the update to Ridgeway again is refused, saying it was already emailed and by whom', async () => {
  await b.signInAs('maya@northwind.example');
  const fuId = followUpRows('CSV export')[0].id;
  const page = await b.submit(`/follow-ups/${fuId}/send`, { back: `/themes/${id('theme', 'CSV export')}` });
  const f = flash(page.text);
  assert.equal(f.type, 'err');
  assert.match(f.message, /^Ridgeway was already emailed on [A-Z][a-z]{2} \d{1,2} by Maya Chen\.$/);
  // The Theme screen still offers Send update on the emailed row, so the refusal is reachable from the screen.
  assert.equal(fuCards(page.text)[0].canSend, true);
  const api = await b.post(`/follow-ups/${fuId}/send`, { json: {} });
  assert.equal(api.status, 409);
  assert.match(api.json().error, /already emailed .* by Maya Chen/);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'follow_up'").get().n, 1, 'still one email');
});

test('3. Sam ships Single sign-on: pending for Acme and Harbor; Acme emails Priya and Tom; Harbor offers only Mark contacted', async () => {
  await b.signInAs('sam@northwind.example');
  const sso = id('theme', 'Single sign-on');
  const shipped = await b.submit(`/themes/${sso}/status`, { status: 'shipped', note: 'Live for every plan', expected_status: 'planned', back: `/themes/${sso}` });
  assert.match(flash(shipped.text).message, /Moved Single sign-on to Shipped\. 2 accounts are on its follow-up list\./);
  const cards = fuCards(shipped.text);
  assert.deepEqual(cards.map((c) => [c.customer, c.status]), [['Acme Corp', 'pending'], ['Harbor Studio', 'pending']]);
  const acme = cards.find((c) => c.customer === 'Acme Corp');
  const harbor = cards.find((c) => c.customer === 'Harbor Studio');
  assert.deepEqual(acme.contacts, ['priya@acme.example', 'tom@acme.example']);
  assert.deepEqual([acme.canSend, acme.canContact], [true, true]);
  assert.deepEqual([harbor.canSend, harbor.canContact], [false, true], 'Harbor only voted: only Mark contacted');
  assert.match(shipped.text, /it only voted/);

  // The Follow-ups screen: CSV export's shipment has nothing pending any more, so Single sign-on is listed.
  const list = await b.get('/follow-ups');
  assert.deepEqual(fuCards(list.text).map((c) => c.customer), ['Acme Corp', 'Harbor Studio']);

  const sent = await b.submit(`/follow-ups/${acme.id}/send`, { back: `/themes/${sso}` });
  assert.match(flash(sent.text).message, /Queued 2 emails to priya@acme\.example, tom@acme\.example\./);
  const mail = app.db.prepare("SELECT to_email, subject, body FROM notification WHERE kind = 'follow_up' AND theme_id = ? ORDER BY to_email").all(sso);
  assert.deepEqual(mail.map((m) => [m.to_email, m.subject]), [['priya@acme.example', 'Single sign-on is here'], ['tom@acme.example', 'Single sign-on is here']]);
  assert.match(mail[0].body, /^Hi Priya,/);
  assert.match(mail[1].body, /^Hi Tom,/);

  // Send update is not offered for Harbor, and a forced request is refused.
  const forced = await b.submit(`/follow-ups/${harbor.id}/send`, { back: `/themes/${sso}` });
  assert.match(flash(forced.text).message, /Harbor Studio has no contact address on Single sign-on \(it only voted\)/);
  const noNote = await b.submit(`/follow-ups/${harbor.id}/contacted`, { note: '', back: `/themes/${sso}` });
  assert.equal(flash(noNote.text).type, 'err');
  const contacted = await b.submit(`/follow-ups/${harbor.id}/contacted`, { note: 'Told Rosa on the weekly call', back: `/themes/${sso}` });
  assert.equal(flash(contacted.text).type, 'ok');
  const h = fuCards(contacted.text).find((c) => c.customer === 'Harbor Studio');
  assert.equal(h.status, 'contacted');
  assert.match(h.done, /^Contacted by Sam Okafor on .*: Told Rosa on the weekly call$/);
});

test('4. Moving Single sign-on back to In progress cancels pending follow-ups; shipping again creates a new pending list', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.signInAs('sam@northwind.example');
  const sso = id('theme', 'Single sign-on');
  await b.submit(`/themes/${sso}/status`, { status: 'shipped', note: 'Live for every plan', back: `/themes/${sso}` });
  assert.deepEqual(followUpRows('Single sign-on').map((f) => [f.customer, f.status]), [['Acme Corp', 'pending'], ['Harbor Studio', 'pending']]);
  const backPage = await b.submit(`/themes/${sso}/status`, { status: 'in_progress', note: 'Found a login bug', back: `/themes/${sso}` });
  assert.match(flash(backPage.text).message, /Moved Single sign-on to In progress\. Cancelled 2 pending follow-ups\./);
  assert.deepEqual(followUpRows('Single sign-on').map((f) => f.status), ['cancelled', 'cancelled']);
  assert.equal(fuCards(backPage.text).length, 0, 'no current list while not Shipped');
  assert.match(backPage.text, /Earlier follow-up lists \(1\)/);
  assert.equal((backPage.text.match(/data-fu-status="cancelled"/g) || []).length, 2);
  const list = await b.get('/follow-ups');
  assert.deepEqual(fuCards(list.text).map((c) => c.customer), ['Ridgeway'], 'only CSV export is pending now');

  const again = await b.submit(`/themes/${sso}/status`, { status: 'shipped', note: 'Bug fixed, live again', back: `/themes/${sso}` });
  assert.deepEqual(fuCards(again.text).map((c) => [c.customer, c.status]), [['Acme Corp', 'pending'], ['Harbor Studio', 'pending']]);
  const rows = followUpRows('Single sign-on');
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((r) => r.shipped_change_id)).size, 2, 'two shipments, two lists');
  assert.deepEqual(fuCards((await b.get('/follow-ups')).text).map((c) => c.customer), ['Ridgeway', 'Acme Corp', 'Harbor Studio'], 'oldest shipment first');
});

test('5. Dana deletes Rosa Diaz\'s quote: it disappears everywhere; the feedback_deleted entry has no quote and no email', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.signInAs('dana@northwind.example');
  const rosa = app.db.prepare("SELECT id FROM feedback WHERE from_name = 'Rosa Diaz'").get().id;
  // Jo (member) sees no Delete button and is refused by the server.
  await b.signInAs('jo@northwind.example');
  const joInbox = await b.get('/');
  assert.doesNotMatch(joInbox.text, /data-action="delete"/);
  const refused = await b.post(`/feedback/${rosa}/delete`, { json: {} });
  assert.equal(refused.status, 403);
  assert.equal(refused.json().error, 'Only admins can delete feedback.');
  assert.ok(app.db.prepare('SELECT 1 FROM feedback WHERE id = ?').get(rosa));

  await b.signInAs('dana@northwind.example');
  const inbox = await b.get('/');
  assert.match(inbox.text, new RegExp(`action="/feedback/${rosa}/delete"`));
  const after = await b.submit(`/feedback/${rosa}/delete`, { back: '/' });
  assert.match(flash(after.text).message, /Deleted the feedback from Harbor Studio\./);
  for (const path of ['/', '/?tab=linked', '/?tab=dismissed', '/?tab=needs_customer', '/?q=progress', '/activity', '/export/feedback.csv']) {
    const page = await b.get(path);
    assert.doesNotMatch(page.text, /progress link without logging in/, `${path} has no quote`);
    assert.doesNotMatch(page.text, /rosa@harbor\.example|Rosa Diaz/, `${path} has no sender`);
  }
  const activity = await b.get('/activity');
  const entry = activity.text.split('<li data-event="feedback_deleted">')[1].split('</li>')[0];
  assert.match(entry, /deleted a piece of feedback from Harbor Studio/);
  assert.doesNotMatch(entry, /@|progress link|Rosa/);
  const ev = app.db.prepare("SELECT * FROM event WHERE type = 'feedback_deleted'").get();
  assert.equal(ev.feedback_id, rosa);
  assert.doesNotMatch(ev.data, /@|progress|Rosa/);
});

test('6. Exporting themes downloads a CSV whose Single sign-on row has 2, 1, 2400.00, 2; the feedback CSV has no email column', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.signInAs('jo@northwind.example');
  const themesPage = await b.get('/themes');
  assert.match(themesPage.text, /href="\/export\/themes\.csv\?sort=evidence"/);
  const res = await b.get('/export/themes.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="themes-\d{4}-\d{2}-\d{2}\.csv"$/);
  const rows = parseCsv(res.text);
  assert.deepEqual(rows[0], ['name', 'status', 'owner', 'evidence', 'accounts', 'mrr', 'votes']);
  const sso = rows.find((r) => r[0] === 'Single sign-on');
  const col = (name) => sso[rows[0].indexOf(name)];
  assert.deepEqual([col('evidence'), col('accounts'), col('mrr'), col('votes')], ['2', '1', '2400.00', '2']);
  assert.deepEqual(sso, ['Single sign-on', 'Planned', 'Sam Okafor', '2', '1', '2400.00', '2']);

  const inbox = await b.get('/');
  assert.match(inbox.text, /href="\/export\/feedback\.csv"/);
  const fb = await b.get('/export/feedback.csv');
  assert.equal(fb.status, 200);
  assert.match(fb.headers.get('content-disposition'), /filename="feedback-\d{4}-\d{2}-\d{2}\.csv"/);
  const fbRows = parseCsv(fb.text);
  assert.deepEqual(fbRows[0], ['customer', 'source', 'received_date', 'theme', 'state']);
  assert.ok(!fbRows[0].some((h) => /email/i.test(h)), 'no email column');
  assert.doesNotMatch(fb.text, /@/);
  assert.equal(fbRows.length, 6);

  // Signed out: no download.
  const anon = browser(app.base);
  const r = await anon.get('/export/themes.csv');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/sign-in');
});

// ---------- the scheduled job ----------

test('cron endpoint: a missing or wrong CRON_SECRET returns 401 and retries nothing; the right one retries failed sends', async () => {
  await b.post('/dev/reset', { json: {} });
  const insert = app.db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, error, created_at)
    VALUES (?, 'test', 'x@example.com', 'Retry me', 'Body', 'failed', 'SMTP down', ?)`);
  insert.run('ntf_retry1', app.clock.nowIso());
  const anon = browser(app.base);
  for (const headers of [{}, { authorization: 'Bearer nope' }, { 'x-cron-secret': 'nope' }]) {
    const r = await anon.post('/api/cron/retry-notifications', { headers });
    assert.equal(r.status, 401);
  }
  assert.equal(app.db.prepare("SELECT status FROM notification WHERE id = 'ntf_retry1'").get().status, 'failed');
  const ok = await anon.post('/api/cron/retry-notifications', { headers: { authorization: 'Bearer dev-cron-secret' } });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.json().found, ok.json().retried, ok.json().logged], [1, 1, 1]);
  assert.equal(app.db.prepare("SELECT status FROM notification WHERE id = 'ntf_retry1'").get().status, 'logged');
  // The X-Cron-Secret header and GET work too (for cron services that only send GET).
  const viaGet = await anon.get('/api/cron/retry-notifications', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
  assert.equal(viaGet.status, 200);
  assert.equal(viaGet.json().found, 0);
});

test('dev control: "Run job now" is in the dev bar and retries failed notifications; production hides it and 404s', async () => {
  await b.signInAs('dana@northwind.example');
  app.db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, error, created_at)
    VALUES ('ntf_retry2', 'test', 'y@example.com', 'Retry me too', 'Body', 'failed', 'SMTP down', ?)`).run(app.clock.nowIso());
  const page = await b.get('/admin/outbox');
  assert.match(page.text, /action="\/dev\/run-job"/);
  assert.match(page.text, />Run job now</);
  const ran = await b.submit('/dev/run-job', { back: '/admin/outbox' });
  assert.match(flash(ran.text).message, /Ran the retry job: retried 1 \(1 delivered, 0 still failing\)\./);
  assert.equal(app.db.prepare("SELECT status FROM notification WHERE id = 'ntf_retry2'").get().status, 'logged');
  const again = await b.submit('/dev/run-job', { back: '/admin/outbox' });
  assert.match(flash(again.text).message, /no failed notifications to retry/);

  // Production: no dev bar, /dev/run-job is 404, and the cron endpoint needs a configured secret.
  const db = openDb(':memory:');
  const clock = createClock(db);
  const prodNoSecret = createApp({ db, clock, dev: false, inboundSecret: 's', quiet: true });
  const server = createServer((req, res) => prodNoSecret(req, res));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await fetch(`${base}/dev/run-job`, { method: 'POST' });
    assert.equal(r.status, 404);
    const cron = await fetch(`${base}/api/cron/retry-notifications`, { method: 'POST', headers: { authorization: 'Bearer dev-cron-secret' } });
    assert.equal(cron.status, 503, 'production has no default secret');
  } finally {
    server.close();
  }
  const prod = createApp({ db, clock, dev: false, inboundSecret: 's', cronSecret: 'prod-secret', quiet: true });
  const server2 = createServer((req, res) => prod(req, res));
  await new Promise((r) => server2.listen(0, r));
  try {
    const base2 = `http://127.0.0.1:${server2.address().port}`;
    assert.equal((await fetch(`${base2}/api/cron/retry-notifications`, { method: 'POST', headers: { authorization: 'Bearer dev-cron-secret' } })).status, 401);
    assert.equal((await fetch(`${base2}/api/cron/retry-notifications`, { method: 'POST', headers: { authorization: 'Bearer prod-secret' } })).status, 200);
  } finally {
    server2.close();
  }
});

// ---------- permissions, layout and escaping ----------

test('follow-ups: members see the list but not the actions; forced requests are refused (R13)', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.signInAs('jo@northwind.example');
  const page = await b.get('/follow-ups');
  assert.equal(page.status, 200);
  const cards = fuCards(page.text);
  assert.deepEqual(cards.map((c) => [c.customer, c.canSend, c.canContact]), [['Ridgeway', false, false]]);
  assert.match(page.text, /Only Maya Chen \(the owner\) or an admin can work this list\./);
  const forced = await b.post(`/follow-ups/${pendingId('CSV export', 'Ridgeway')}/send`, { json: {} });
  assert.equal(forced.status, 403);
  const formForced = await b.submit(`/follow-ups/${pendingId('CSV export', 'Ridgeway')}/contacted`, { note: 'Phoned Ella', back: '/follow-ups' });
  assert.equal(flash(formForced.text).type, 'err');
  assert.equal(followUpRows('CSV export')[0].status, 'pending');
  const json = (await b.get('/follow-ups', { accept: 'application/json' })).json();
  assert.deepEqual(json.pending.map((f) => f.customer_name), ['Ridgeway']);
  const anon = browser(app.base);
  assert.equal((await anon.post(`/follow-ups/${pendingId('CSV export', 'Ridgeway')}/send`, { form: {} })).status, 401);
  assert.equal((await anon.get('/follow-ups')).status, 303);
});

test('phone width and escaping: the Follow-ups screen has the viewport tag, stacking CSS, and shows names as text', async () => {
  await b.post('/dev/reset', { json: {} });
  await b.signInAs('dana@northwind.example');
  // A customer name with HTML in it, voting on the shipped CSV export theme, joins its list.
  const evil = (await b.post('/admin/customers', { json: { name: '<b>Evil</b> & Co', domains: 'evil.example', mrr: '10' } })).json().customer;
  await b.post(`/themes/${id('theme', 'CSV export')}/votes`, { json: { customer_id: evil.id } });
  const page = await b.get('/follow-ups');
  assert.match(page.text, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(page.text, /@media \(max-width:640px\)/);
  assert.match(page.text, /details\.act\{display:block\}/);
  assert.match(page.text, /&lt;b&gt;Evil&lt;\/b&gt; &amp; Co/);
  assert.doesNotMatch(page.text, /<b>Evil<\/b>/);
  assert.deepEqual(fuCards(page.text).map((c) => c.customer), ['<b>Evil</b> & Co', 'Ridgeway']);
});
