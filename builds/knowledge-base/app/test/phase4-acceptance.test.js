// Phase 4 acceptance checks (section 16), in order on the same data from one fresh load of the seed,
// run over HTTP like a person clicking through the app with the development toolbar.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf } from './helpers.js';

let app;
before(async () => {
  app = await startApp({ CRON_SECRET: 'test-cron-secret' });
  const r = await app.client().post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
});
after(async () => { await app.stop(); });

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}
const J = { headers: { accept: 'application/json' } };
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function editorForm(c, n) {
  const r = await c.get(`/cards/${n}/edit`);
  assert.equal(r.status, 200, r.text);
  const h = r.text;
  const input = (name) => decode((new RegExp(`name="${name}" value="([^"]*)"`).exec(h) || [])[1] ?? '');
  const area = (name) => decode((new RegExp(`name="${name}"[^>]*>([\\s\\S]*?)</textarea>`).exec(h) || [])[1] ?? '');
  const interval = /name="review_interval_days">[\s\S]*?<option value="([^"]*)" selected>/.exec(h);
  const form = {
    version: input('version'), title: input('title'), body: area('body'), questions: area('questions'), tags: input('tags'),
    review_interval_days: interval ? interval[1] : '',
  };
  if (/name="notify_followers_shown" value="1"/.test(h)) form.notify_followers_shown = '1';
  if (/name="notify_followers" value="1" checked/.test(h)) form.notify_followers = '1';
  if (/name="verify_now" value="1" checked/.test(h)) form.verify_now = '1';
  return { form, html: h };
}

/** Admin → Outbox, read by Dana, as [recipient, subject, status] (newest first). */
async function outbox() {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.get('/admin/outbox', J);
  assert.equal(r.status, 200);
  return JSON.parse(r.text).notifications;
}
const brief = (rows) => rows.map((n) => [n.person, n.subject, n.status]);

/** The development toolbar's Slack command tester, as a person picks it in the browser. */
async function tester(userId, text, mode = 'signed') {
  const r = await app.client().post('/dev/slack-test', { user_id: userId, text, mode, back: '/' }, J);
  assert.equal(r.status, 200);
  return JSON.parse(r.text);
}

test('1. /api/cron/tick needs the header; the job at the seed clock logs one overdue email to Ben; again adds nothing', async () => {
  const c = app.client();
  const noHeader = await c.get('/api/cron/tick');
  assert.equal(noHeader.status, 401);
  assert.equal(noHeader.text, 'Unauthorized');
  assert.equal((await c.post('/api/cron/tick', {})).status, 401);
  assert.equal(app.db.prepare('SELECT last_daily_run_at FROM settings').get().last_daily_run_at, null);

  // The toolbar has the button; pressing it runs the job and redirects back.
  const home = await (await as('dana@pinecrest.example')).get('/');
  assert.match(home.text, /Run scheduled job now/);
  const run = await app.client().post('/dev/run-job', { back: '/' });
  assert.equal(run.status, 303);
  const rows = await outbox();
  assert.deepEqual(brief(rows), [['Ben Cho', 'KB-103 is overdue for review (due Sun 4 Oct)', 'logged']]);
  assert.equal(rows[0].to_email, 'ben@pinecrest.example');
  assert.equal(rows[0].kind, 'review_overdue');

  // The Outbox screen shows it, and the row opens its body.
  const dana = await as('dana@pinecrest.example');
  const page = await dana.get('/admin/outbox');
  assert.match(textOf(page.text), /Ben Cho ben@pinecrest\.example review_overdue KB-103 is overdue for review \(due Sun 4 Oct\) logged 0/);
  const one = await dana.get(`/admin/outbox/${rows[0].id}`);
  assert.match(textOf(one.text), /\/cards\/103/);
  // The toolbar shows what the job did.
  assert.match(textOf((await dana.get('/')).text), /Scheduled job ran at Wed 14 Oct 2026, 09:00: daily work done: 0 due-soon reminders, 1 overdue notice/);

  await app.client().post('/dev/run-job', { back: '/' });
  assert.equal((await outbox()).length, 1);
});

test('2. At Mon 19 Oct 2026, 09:00 the job adds exactly one email, to Rosa Quinn: KB-107 needs review by Sun 25 Oct', async () => {
  const r = await app.client().post('/dev/clock', { date: '2026-10-19', time: '09:00', back: '/' });
  assert.equal(r.status, 303);
  await app.client().post('/dev/run-job', { back: '/' });
  const rows = await outbox();
  assert.equal(rows.length, 2);
  assert.deepEqual(brief(rows.slice(0, 1)), [['Rosa Quinn', 'KB-107 needs review by Sun 25 Oct', 'logged']]);
  assert.equal(rows[0].kind, 'review_due');
  // The remaining checks run on the same data, with the clock left at Mon 19 Oct.
});

test('3. Slack tester as Jo: "vpn not working" is 200 ephemeral with KB-101 Verified; wrong signature and old timestamp get 401', async () => {
  const home = await (await as('jo@pinecrest.example')).get('/');
  assert.match(home.text, /Slack command tester/);
  assert.match(home.text, /Unlinked Slack user \(U0NOBODY\)/);
  assert.match(home.text, /Timestamp 10 minutes old/);

  const ok = await tester('U0JO', 'vpn not working');
  assert.equal(ok.status, 200);
  assert.equal(ok.reply.response_type, 'ephemeral');
  const lines = ok.reply.text.split('\n');
  assert.equal(lines[0], '1 card matches "vpn not working":');
  assert.match(lines[1], /^KB-101 How do I connect to the VPN\? · Verified · http:\/\/localhost:\d+\/cards\/101$/);

  const wrong = await tester('U0JO', 'payroll date', 'wrong');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.reply, null);
  const old = await tester('U0JO', 'payroll date', 'old');
  assert.equal(old.status, 401);
});

test('4. Slack tester: discount for Jo, post KB-101 in_channel, Lee can\'t post KB-107, an unlinked user is told', async () => {
  const discount = await tester('U0JO', 'discount');
  assert.deepEqual(discount.reply, { response_type: 'ephemeral', text: 'No cards match "discount".' });

  const post = await tester('U0JO', 'post KB-101');
  assert.equal(post.reply.response_type, 'in_channel');
  const lines = post.reply.text.split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'KB-101 How do I connect to the VPN?');
  assert.match(lines[1], /^Verified by Ben Cho on Tue 13 Oct/);
  assert.equal(lines[2], "Install Tailscale from tailscale.com/download. Sign in with your company Google account. If your laptop isn't listed, message Ben Cho.");
  assert.match(lines[3], /\/cards\/101$/);

  const lee = await tester('U0LEE', 'post KB-107');
  assert.deepEqual(lee.reply, { response_type: 'ephemeral', text: "KB-107 is in a collection not everyone can see, so it can't be posted to a channel." });

  for (const text of ['vpn', 'help', '', 'post KB-101']) {
    const nobody = await tester('U0NOBODY', text);
    assert.equal(nobody.status, 200);
    assert.deepEqual(nobody.reply, { response_type: 'ephemeral', text: "Your Slack account isn't linked to the knowledge base. Ask an admin to link it in Admin → People." });
  }
});

test('5. Tom flags KB-106: Ana is told; Ana verifies it: Tom is told', async () => {
  const tom = await as('tom@pinecrest.example');
  assert.equal((await tom.post('/cards/106/flag', { reason: 'Is this still 20 days after the new policy?' })).status, 303);
  let rows = await outbox();
  assert.deepEqual(brief(rows.slice(0, 1)), [['Ana Lima', 'Tom Bennett flagged KB-106: How many vacation days do I get?', 'logged']]);
  assert.match(rows[0].body, /Is this still 20 days after the new policy\?/);

  const ana = await as('ana@pinecrest.example');
  assert.equal((await ana.post('/cards/106/verify', {})).status, 303);
  rows = await outbox();
  assert.deepEqual(brief(rows.slice(0, 1)), [['Tom Bennett', 'Ana Lima verified KB-106 after your flag', 'logged']]);
  assert.equal(rows.length, 4);
});

test('6. Ben edits KB-101 with Verify now and Notify followers: Jo and Lee are told, Ben is not', async () => {
  const ben = await as('ben@pinecrest.example');
  const { form } = await editorForm(ben, 101);
  assert.equal(form.verify_now, '1');
  assert.equal(form.notify_followers, '1');
  const before = (await outbox()).length;
  const r = await ben.post('/cards/101/edit', { ...form, body: `${form.body}\nOn Linux, install the tailscale package.`, change_note: 'Added the Linux client', action: 'publish' });
  assert.equal(r.status, 303);
  const rows = (await outbox()).slice(0, (await outbox()).length - before);
  assert.deepEqual(brief(rows).sort(), [
    ['Jo Park', 'KB-101 updated: How do I connect to the VPN?', 'logged'],
    ['Lee Park', 'KB-101 updated: How do I connect to the VPN?', 'logged'],
  ]);
  for (const n of rows) {
    assert.equal(n.kind, 'card_updated');
    assert.match(n.body, /Added the Linux client/);
    assert.match(n.body, /\/cards\/101/);
  }
});

test('7. Sam edits KB-102: Ben is asked to verify; Link Slack accounts without a token says Slack isn\'t configured', async () => {
  const sam = await as('sam@pinecrest.example');
  const { form } = await editorForm(sam, 102);
  assert.equal(form.verify_now, undefined);
  const r = await sam.post('/cards/102/edit', { ...form, change_note: 'Added the sign-in screen steps', action: 'publish' });
  assert.equal(r.status, 303);
  const rows = await outbox();
  assert.deepEqual(brief(rows.slice(0, 1)), [['Ben Cho', 'Sam Okafor edited KB-102. Please verify it.', 'logged']]);
  assert.equal(rows[0].kind, 'verify_request');

  const dana = await as('dana@pinecrest.example');
  const people = await dana.get('/admin/people');
  assert.match(people.text, /Link Slack accounts/);
  const link = await dana.post('/admin/people/link-slack', {});
  assert.equal(link.status, 400);
  assert.match(textOf(link.text), /Slack isn't configured\. Set SLACK_BOT_TOKEN first\./);
});

test('8. Insights lists discount with 1 search (from the tester) and payroll date still with 2', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.get('/insights', J);
  const rows = JSON.parse(r.text).no_results.map((x) => [x.query, x.count]);
  assert.deepEqual(rows.find((x) => x[0] === 'discount'), ['discount', 1]);
  assert.deepEqual(rows.find((x) => x[0] === 'payroll date'), ['payroll date', 2]);
  const text = textOf((await dana.get('/insights')).text);
  assert.match(text, /discount/);
});
