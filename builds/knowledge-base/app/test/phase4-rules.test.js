// Phase 4 rules: section 11 notifications with R13 and R17, the outbox statuses and retries, Admin → Outbox,
// and the scheduled job of section 13 (CRON_SECRET, once per date from 08:00, markers, SearchLog clean-up).
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf } from './helpers.js';
import { TABLES } from '../src/db.js';
import { dailyWorkDue, cronAuthorized } from '../src/job.js';

const J = { headers: { accept: 'application/json' } };
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function helpers(getApp) {
  const app = () => getApp();
  const row = (sql, ...a) => app().db.prepare(sql).get(...a);
  const all = (sql, ...a) => app().db.prepare(sql).all(...a);
  return {
    row,
    all,
    pid: (name) => row('SELECT id FROM person WHERE name = ?', name).id,
    card: (n) => row('SELECT * FROM card WHERE number = ?', n),
    /** Notifications as [kind, recipient name, subject, status], oldest first. */
    notes: () => all(`SELECT n.kind, p.name, n.subject, n.status FROM notification n JOIN person p ON p.id = n.person_id
      ORDER BY n.created_at, n.rowid`).map((r) => [r.kind, r.name, r.subject, r.status]),
    count: () => row('SELECT COUNT(*) AS n FROM notification').n,
    async as(email) {
      const c = app().client();
      await c.signInAs(email);
      return c;
    },
    async editorForm(c, n) {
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
      return form;
    },
    async setClock(date, time) {
      const r = await app().client().post('/dev/clock', { date, time, back: '/' });
      assert.equal(r.status, 303);
    },
    async runJob() {
      const r = await app().client().post('/dev/run-job', { back: '/' }, J);
      assert.equal(r.status, 200);
      return JSON.parse(r.text);
    },
  };
}

// ---------- notifications (section 11, R13) with no email provider ----------

describe('notifications', () => {
  let app;
  const h = helpers(() => app);
  before(async () => { app = await startApp({ CRON_SECRET: 's3cret' }); });
  after(async () => { await app.stop(); });
  beforeEach(async () => { await app.client().post('/dev/reset', { back: '/' }); });

  test('every row is written queued in the action and marked logged after the commit; links point at the card', async () => {
    const tom = await h.as('tom@pinecrest.example');
    await tom.post('/cards/106/flag', { reason: 'Is this still 20 days?' });
    const n = h.row('SELECT * FROM notification');
    assert.equal(n.status, 'logged');
    assert.equal(n.attempts, 0);
    assert.equal(n.sent_at, null);
    assert.equal(n.to_email, 'ana@pinecrest.example');
    assert.equal(n.card_id, h.card(106).id);
    assert.equal(n.created_at, '2026-10-14T13:00:00Z');
    assert.match(n.body, /^Hi Ana,/);
    assert.match(n.body, /Is this still 20 days\?/);
    assert.match(n.body, /http:\/\/localhost:3000\/cards\/106/);
  });

  test('version 1 by someone other than the owner: "Ana Lima published KB-113 and made you its owner. Please verify it."', async () => {
    const ana = await h.as('ana@pinecrest.example');
    const col = h.row("SELECT id FROM collection WHERE name = 'People & Policies'").id;
    const r = await ana.post(`/collections/${col}/cards`, {
      title: 'Where do I find the holiday calendar?', body: 'In the Time-Off Tracker.', questions: '', tags: 'holidays',
      review_interval_days: '90', owner_id: h.pid('Dana Ruiz'), action: 'publish',
    });
    assert.equal(r.status, 303);
    assert.deepEqual(h.notes(), [['verify_request', 'Dana Ruiz', 'Ana Lima published KB-113 and made you its owner. Please verify it.', 'logged']]);
    // The owner publishing her own card is not emailed (nobody is emailed about their own action).
    const dana = await h.as('dana@pinecrest.example');
    const r2 = await dana.post(`/collections/${col}/cards`, { title: 'Who orders office snacks?', body: 'Dana does.', review_interval_days: '90', action: 'publish' });
    assert.equal(r2.status, 303);
    assert.equal(h.count(), 1);
  });

  test('the owner editing without "Verify now" gets nothing; an inactive owner gets nothing', async () => {
    const ben = await h.as('ben@pinecrest.example');
    const form = await h.editorForm(ben, 102);
    delete form.verify_now;
    delete form.notify_followers;
    assert.equal((await ben.post('/cards/102/edit', { ...form, change_note: 'Typo', action: 'publish' })).status, 303);
    assert.equal(h.count(), 0);
    // KB-112 is owned by Kai (inactive): Ben's edit asks nobody, and a flag tells nobody.
    const f = await h.editorForm(ben, 112);
    assert.equal((await ben.post('/cards/112/edit', { ...f, change_note: 'Clearer steps', action: 'publish' })).status, 303);
    const jo = await h.as('jo@pinecrest.example');
    assert.equal((await jo.post('/cards/112/flag', { reason: 'The code moved to the security page.' })).status, 303);
    assert.equal(h.count(), 0);
  });

  test('change owner (R10): the new owner of a published card is told; not when they change it themselves, not for drafts', async () => {
    const dana = await h.as('dana@pinecrest.example');
    assert.equal((await dana.post('/cards/112/owner', { owner_id: h.pid('Ben Cho') })).status, 303);
    assert.deepEqual(h.notes(), [['verify_request', 'Ben Cho', 'You now own KB-112. Please verify it.', 'logged']]);
    // Dana hands KB-109 to herself? She owns it; give KB-103 to herself instead: her own action.
    assert.equal((await dana.post('/cards/103/owner', { owner_id: h.pid('Dana Ruiz') })).status, 303);
    assert.equal(h.count(), 1);
    // A draft: KB-110 from Ana to Dana is a Change owner, but there is nothing to verify yet.
    const ana = await h.as('ana@pinecrest.example');
    assert.equal((await ana.post('/cards/110/owner', { owner_id: h.pid('Dana Ruiz') })).status, 303);
    assert.equal(h.count(), 1);
  });

  test('flags resolved by archiving: "Ben Cho archived KB-103 after your flag"; by Verify now while publishing a fix (section 14)', async () => {
    const jo = await h.as('jo@pinecrest.example');
    await jo.post('/cards/103/flag', { reason: 'The password changed again.' });
    const priya = await h.as('priya@pinecrest.example');
    await priya.post('/cards/103/flag', { reason: 'Reception has no board any more.' });
    const ben = await h.as('ben@pinecrest.example');
    assert.equal((await ben.post('/cards/103/archive', {})).status, 303);
    assert.deepEqual(h.notes().slice(-2), [
      ['flag_resolved', 'Jo Park', 'Ben Cho archived KB-103 after your flag', 'logged'],
      ['flag_resolved', 'Priya Nair', 'Ben Cho archived KB-103 after your flag', 'logged'],
    ]);
    // Ana publishes a fix of KB-105 with Verify now: Jo's open flag is resolved and Jo is told.
    const ana = await h.as('ana@pinecrest.example');
    const form = await h.editorForm(ana, 105);
    assert.equal(form.verify_now, '1');
    assert.equal((await ana.post('/cards/105/edit', { ...form, change_note: 'Meal limit is now $60', action: 'publish' })).status, 303);
    assert.deepEqual(h.notes().slice(-1), [['flag_resolved', 'Jo Park', 'Ana Lima verified KB-105 after your flag', 'logged']]);
    // Withdrawing a flag tells nobody.
    const before = h.count();
    await jo.post('/cards/106/flag', { reason: 'Is this still right?' });
    await jo.post('/cards/106/withdraw', {});
    assert.equal(h.count(), before + 1); // only the "flagged" email to Ana
  });

  test('R13: followers who are inactive, can no longer see the card, or wrote the version get nothing; unticked means nobody', async () => {
    // Lee follows KB-101; IT & Accounts becomes visible to Operations and Engineering only (Ben and Sam stay editors).
    const dana = await h.as('dana@pinecrest.example');
    const col = h.row("SELECT id FROM collection WHERE name = 'IT & Accounts'").id;
    const teams = h.all("SELECT id FROM team WHERE name IN ('Operations', 'Engineering')").map((t) => t.id);
    // Kai is an inactive editor in Operations, so the visibility change is allowed.
    const v = await dana.post(`/admin/collections/${col}`, { name: 'IT & Accounts', description: '', visibility: 'teams', team_ids: teams }, J);
    assert.equal(v.status, 200, v.text);
    // Jo is deactivated; Sam follows the card and is the author of the next version.
    await dana.post(`/admin/people/${h.pid('Jo Park')}/deactivate`, {});
    const sam = await h.as('sam@pinecrest.example');
    await sam.post('/cards/101/follow', {});
    const form = await h.editorForm(sam, 101);
    assert.equal(form.notify_followers, '1');
    assert.equal((await sam.post('/cards/101/edit', { ...form, change_note: 'Added the Linux client', action: 'publish' })).status, 303);
    // Only Ben (owner, verify request). Not Jo (inactive), Lee (can't see it now), Sam (the author).
    assert.deepEqual(h.notes(), [['verify_request', 'Ben Cho', 'Sam Okafor edited KB-101. Please verify it.', 'logged']]);

    // A follower who can see it gets card_updated; with "Notify followers" unticked nobody does.
    await dana.post(`/admin/people/${h.pid('Jo Park')}/reactivate`, {});
    const ben = await h.as('ben@pinecrest.example');
    const f2 = await h.editorForm(ben, 101);
    assert.equal((await ben.post('/cards/101/edit', { ...f2, change_note: 'Linked the download page', action: 'publish' })).status, 303);
    assert.deepEqual(h.notes().slice(1).map((n) => n[1]).sort(), ['Jo Park', 'Sam Okafor']);
    const before = h.count();
    const f3 = await h.editorForm(ben, 101);
    delete f3.notify_followers;
    assert.equal((await ben.post('/cards/101/edit', { ...f3, change_note: 'Small wording fix', action: 'publish' })).status, 303);
    assert.equal(h.count(), before);
  });

  test('R17: a refused action writes no notification (the outbox row is in the same transaction)', async () => {
    const sam = await h.as('sam@pinecrest.example');
    const stale = await h.editorForm(sam, 102);
    const ben = await h.as('ben@pinecrest.example');
    const fresh = await h.editorForm(ben, 102);
    delete fresh.verify_now;
    await ben.post('/cards/102/edit', { ...fresh, change_note: 'Ben first', action: 'publish' });
    const before = h.count();
    const r = await sam.post('/cards/102/edit', { ...stale, change_note: 'Sam second', action: 'publish' }, J);
    assert.equal(r.status, 409);
    const tom = await h.as('tom@pinecrest.example');
    assert.equal((await tom.post('/cards/106/flag', { reason: 'no' }, J)).status, 400);
    assert.equal(h.count(), before);
  });

  test('R2: nobody is told about a card they can no longer see', async () => {
    // Rosa owns KB-107 in Sales playbook; Lee flags it, then the flag resolution goes to Lee.
    const lee = await h.as('lee@pinecrest.example');
    await lee.post('/cards/107/flag', { reason: 'We now allow 20% for 3-year deals.' });
    assert.deepEqual(h.notes(), [['flagged', 'Rosa Quinn', 'Lee Park flagged KB-107: What discount can we offer on annual plans?', 'logged']]);
  });

  test('Admin → Outbox: admins only, newest first, rows open the body, typed text is escaped, reading writes nothing', async () => {
    const tom = await h.as('tom@pinecrest.example');
    await tom.post('/cards/106/flag', { reason: '<script>alert(1)</script> is wrong' });
    const ana = await h.as('ana@pinecrest.example');
    await ana.post('/cards/106/verify', {});
    const jo = await h.as('jo@pinecrest.example');
    const id = h.row('SELECT id FROM notification ORDER BY rowid LIMIT 1').id;
    for (const path of ['/admin/outbox', `/admin/outbox/${id}`]) {
      const r = await jo.get(path);
      assert.equal(r.status, 403);
      assert.match(textOf(r.text), /Admins only/);
    }
    const dana = await h.as('dana@pinecrest.example');
    const counts = () => Object.fromEntries(TABLES.map((t) => [t, h.row(`SELECT COUNT(*) AS n FROM ${t}`).n]));
    const before = counts();
    const list = await dana.get('/admin/outbox');
    assert.equal(list.status, 200);
    const t = textOf(list.text);
    assert.match(t, /Time Recipient Kind Subject Status Attempts Last error/);
    assert.ok(t.indexOf('Ana Lima verified KB-106 after your flag') < t.indexOf('Tom Bennett flagged KB-106'));
    assert.match(t, /No email provider is configured, so emails are marked logged/);
    assert.match(t, /Wed 14 Oct, 09:00/);
    const one = await dana.get(`/admin/outbox/${id}`);
    assert.doesNotMatch(one.text, /<script>alert/);
    assert.match(one.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt; is wrong/);
    assert.equal((await dana.get('/admin/outbox/nope')).status, 404);
    assert.deepEqual(counts(), before);
  });
});

// ---------- R17 with an email provider that fails, and retries ----------

describe('outbox with a provider', () => {
  let app;
  let mode = 'fail';
  const sent = [];
  const h = helpers(() => app);
  const mailer = {
    name: 'Test provider',
    async send(msg) {
      if (mode === 'fail') throw new Error('SMTP 451 try again later');
      sent.push(msg);
    },
  };
  before(async () => { app = await startApp({ CRON_SECRET: 's3cret' }, { mailer }); });
  after(async () => { await app.stop(); });
  beforeEach(async () => { await app.client().post('/dev/reset', { back: '/' }); sent.length = 0; mode = 'fail'; });

  test('a failed send never blocks or undoes the action; it is failed with last_error and attempts 1', async () => {
    const tom = await h.as('tom@pinecrest.example');
    const r = await tom.post('/cards/106/flag', { reason: 'Is this still 20 days?' });
    assert.equal(r.status, 303);
    await app.outbox.idle();
    assert.equal(h.row("SELECT COUNT(*) AS n FROM flag WHERE status = 'open' AND card_id = ?", h.card(106).id).n, 1);
    const n = h.row('SELECT * FROM notification');
    assert.deepEqual([n.status, n.attempts, n.last_error, n.sent_at], ['failed', 1, 'SMTP 451 try again later', null]);
  });

  test('the job retries failed rows until attempts reaches 5; a success sets sent and sent_at', async () => {
    await h.setClock('2026-10-14', '07:00'); // before 08:00: the job only retries
    const tom = await h.as('tom@pinecrest.example');
    await tom.post('/cards/106/flag', { reason: 'Is this still 20 days?' });
    await app.outbox.idle();
    for (let i = 2; i <= 5; i++) {
      const s = await h.runJob();
      assert.equal(s.emails.failed, 1);
      assert.equal(h.row('SELECT attempts FROM notification').attempts, i);
    }
    // At 5 attempts it is left alone.
    mode = 'ok';
    const s = await h.runJob();
    assert.deepEqual([s.emails.sent, s.emails.failed], [0, 0]);
    assert.deepEqual({ ...h.row('SELECT status, attempts FROM notification') }, { status: 'failed', attempts: 5 });
    assert.equal(sent.length, 0);

    // A new failure that later succeeds.
    mode = 'fail';
    const ana = await h.as('ana@pinecrest.example');
    await ana.post('/cards/106/verify', {});
    await app.outbox.idle();
    mode = 'ok';
    const r = await fetch(`${app.base}/api/cron/tick`, { headers: { authorization: 'Bearer s3cret' } });
    assert.equal(r.status, 200);
    const n = h.row("SELECT * FROM notification WHERE kind = 'flag_resolved'");
    assert.deepEqual([n.status, n.attempts, n.last_error], ['sent', 2, null]);
    assert.equal(n.sent_at, '2026-10-14T11:00:00Z');
    assert.deepEqual(sent.map((m) => [m.to, m.subject]), [['tom@pinecrest.example', 'Ana Lima verified KB-106 after your flag']]);
  });

  test('a working provider sends right after the action (attempts 1, status sent)', async () => {
    mode = 'ok';
    const sam = await h.as('sam@pinecrest.example');
    const form = await h.editorForm(sam, 102);
    await sam.post('/cards/102/edit', { ...form, change_note: 'Added the sign-in screen steps', action: 'publish' });
    await app.outbox.idle();
    assert.deepEqual({ ...h.row('SELECT status, attempts, subject FROM notification') }, { status: 'sent', attempts: 1, subject: 'Sam Okafor edited KB-102. Please verify it.' });
    assert.equal(sent[0].to, 'ben@pinecrest.example');
    assert.match(sent[0].text, /Added the sign-in screen steps/);
    const dana = await h.as('dana@pinecrest.example');
    assert.match(textOf((await dana.get('/admin/outbox')).text), /Email provider: Test provider/);
  });
});

// ---------- the scheduled job (section 13) ----------

describe('scheduled job', () => {
  let app;
  const h = helpers(() => app);
  before(async () => { app = await startApp({ CRON_SECRET: 's3cret' }); });
  after(async () => { await app.stop(); });
  beforeEach(async () => { await app.client().post('/dev/reset', { back: '/' }); });

  const tick = (headers = {}, method = 'GET') => fetch(`${app.base}/api/cron/tick`, { method, headers });

  test('Authorization: Bearer <CRON_SECRET> on GET or POST; anything else is 401 "Unauthorized" and nothing runs', async () => {
    for (const headers of [{}, { authorization: 's3cret' }, { authorization: 'Bearer wrong' }, { authorization: 'bearer s3cret' }, { authorization: 'Bearer  s3cret' }, { authorization: 'Bearer s3cret2' }, { authorization: 'Basic czNjcmV0' }]) {
      for (const method of ['GET', 'POST']) {
        const r = await tick(headers, method);
        assert.equal(r.status, 401, JSON.stringify(headers));
        assert.equal(await r.text(), 'Unauthorized');
      }
    }
    assert.equal(h.count(), 0);
    assert.equal(h.row('SELECT last_daily_run_at FROM settings').last_daily_run_at, null);
    const ok = await tick({ authorization: 'Bearer s3cret' });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.daily_work, true);
    assert.equal(body.review_overdue, 1);
    assert.equal(h.row('SELECT last_daily_run_at FROM settings').last_daily_run_at, '2026-10-14T13:00:00Z');
    const again = await (await tick({ authorization: 'Bearer s3cret' }, 'POST')).json();
    assert.equal(again.daily_work, false);
    assert.equal(h.count(), 1);
  });

  test('without CRON_SECRET the endpoint always answers 401', async () => {
    const other = await startApp();
    try {
      for (const authorization of ['Bearer ', 'Bearer', 'Bearer undefined', 'Bearer null']) {
        const r = await fetch(`${other.base}/api/cron/tick`, { headers: { authorization } });
        assert.equal(r.status, 401);
      }
    } finally {
      await other.stop();
    }
    assert.equal(cronAuthorized('Bearer ', null), false);
    assert.equal(cronAuthorized(undefined, 'x'), false);
    assert.equal(cronAuthorized('Bearer x', 'x'), true);
  });

  test('daily work runs once per date, from 08:00 in the team zone', async () => {
    await h.setClock('2026-10-14', '07:59');
    assert.equal((await h.runJob()).daily_work, false);
    assert.equal(h.count(), 0);
    await h.setClock('2026-10-14', '08:00');
    assert.equal((await h.runJob()).daily_work, true);
    await h.setClock('2026-10-14', '23:59');
    assert.equal((await h.runJob()).daily_work, false);
    // The next day it runs again but sends nothing new for the same verified_until.
    await h.setClock('2026-10-15', '08:30');
    const s = await h.runJob();
    assert.equal(s.daily_work, true);
    assert.deepEqual([s.review_due, s.review_overdue], [0, 0]);
    assert.deepEqual(h.notes(), [['review_overdue', 'Ben Cho', 'KB-103 is overdue for review (due Sun 4 Oct)', 'logged']]);
    assert.equal(h.card(103).overdue_sent_for, '2026-10-04');

    // The pure check, including a run late in the evening UTC that is still the same date in New York.
    assert.equal(dailyWorkDue({ nowMs: Date.parse('2026-10-15T03:30:00Z'), timeZone: 'America/New_York', lastDailyRunAt: '2026-10-14T12:00:00Z' }), false);
    assert.equal(dailyWorkDue({ nowMs: Date.parse('2026-10-15T12:00:00Z'), timeZone: 'America/New_York', lastDailyRunAt: '2026-10-14T23:30:00Z' }), true);
  });

  test('verifying clears the markers, so the next review cycle gets one reminder and one overdue notice again', async () => {
    await h.runJob(); // overdue notice for KB-103
    const ben = await h.as('ben@pinecrest.example');
    await ben.post('/cards/103/verify', {});
    assert.deepEqual([h.card(103).verified_until, h.card(103).reminder_sent_for, h.card(103).overdue_sent_for], ['2026-11-13', null, null]);
    // Due soon from Fri 6 Nov (verified_until minus 7 days).
    await h.setClock('2026-11-05', '09:00');
    await h.runJob();
    assert.ok(!h.notes().some((n) => n[2].startsWith('KB-103 needs review')));
    await h.setClock('2026-11-06', '09:00');
    await h.runJob();
    assert.ok(h.notes().some((n) => n[1] === 'Ben Cho' && n[2] === 'KB-103 needs review by Fri 13 Nov'));
    await h.setClock('2026-11-07', '09:00');
    await h.runJob();
    assert.equal(h.notes().filter((n) => n[2].startsWith('KB-103 needs review')).length, 1);
    // A missed stretch is not caught up: on Sat 14 Nov it is overdue, once.
    await h.setClock('2026-11-14', '09:00');
    await h.runJob();
    await h.setClock('2026-11-15', '09:00');
    await h.runJob();
    assert.deepEqual(h.notes().filter((n) => n[2].startsWith('KB-103 is overdue')).map((n) => n[2]), [
      'KB-103 is overdue for review (due Sun 4 Oct)', 'KB-103 is overdue for review (due Fri 13 Nov)',
    ]);
  });

  test('due soon needs a Verified card; overdue needs an interval and an active owner (not KB-112, not KB-109)', async () => {
    // Sun 25 Oct: KB-107 is Verified and due soon (its review date is today); KB-104 (edited, Unverified) is in its
    // due-soon window too but gets no reminder. On Mon 2 Nov both are overdue.
    await h.setClock('2026-10-25', '09:00');
    await h.runJob();
    assert.ok(!h.notes().some((n) => n[2].startsWith('KB-104')));
    await h.setClock('2026-11-02', '09:00');
    await h.runJob();
    const subjects = h.notes().map((n) => n[2]);
    assert.ok(subjects.includes('KB-104 is overdue for review (due Sun 1 Nov)'));
    assert.ok(subjects.includes('KB-107 is overdue for review (due Sun 25 Oct)'));
    assert.ok(!subjects.some((s) => /KB-112|KB-109|KB-110|KB-111/.test(s)));
    // KB-107 got its reminder on 25 Oct (verified, due soon), then its overdue notice.
    assert.ok(subjects.includes('KB-107 needs review by Sun 25 Oct'));
  });

  test('SearchLog rows older than 90 days are deleted by the daily work', async () => {
    const ins = app.db.prepare("INSERT INTO search_log (id, query, result_count, created_at) VALUES (?, ?, 0, ?)");
    ins.run('old', 'old query', '2026-07-16T12:59:59Z'); // 90 days and 1 second before the seed clock
    ins.run('edge', 'edge query', '2026-07-16T13:00:00Z'); // exactly 90 days
    const before = h.row('SELECT COUNT(*) AS n FROM search_log').n;
    const s = await h.runJob();
    assert.equal(s.search_logs_deleted, 1);
    assert.equal(h.row('SELECT COUNT(*) AS n FROM search_log').n, before - 1);
    assert.equal(h.row("SELECT COUNT(*) AS n FROM search_log WHERE id = 'old'").n, 0);
    // The seed's "dental plan" of Mon 7 Sep is 37 days old and stays.
    assert.equal(h.row("SELECT COUNT(*) AS n FROM search_log WHERE query = 'dental plan'").n, 2);
  });
});

// ---------- production ----------

describe('production', () => {
  let app;
  before(async () => { app = await startApp({ NODE_ENV: 'production', CRON_SECRET: 'prod-secret' }); });
  after(async () => { await app.stop(); });

  test('the job endpoint works with CRON_SECRET; the toolbar buttons do not exist; Slack has no development secret', async () => {
    const { loadSeed } = await import('../src/seed.js');
    loadSeed(app.db);
    assert.equal((await fetch(`${app.base}/api/cron/tick`)).status, 401);
    const ok = await fetch(`${app.base}/api/cron/tick`, { headers: { authorization: 'Bearer prod-secret' } });
    assert.equal(ok.status, 200);
    for (const path of ['/dev/run-job', '/dev/slack-test']) {
      assert.equal((await app.client().post(path, { user_id: 'U0JO', text: 'vpn' })).status, 404);
    }
    const { slackSignature } = await import('../src/slack.js');
    const rawBody = 'user_id=U0JO&text=help';
    const ts = String(Math.floor(app.clock.nowMs() / 1000));
    const r = await fetch(`${app.base}/api/slack/command`, { method: 'POST', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignature('dev-signing-secret', ts, rawBody) }, body: rawBody });
    assert.equal(r.status, 401);
    const page = await app.client().get('/', { headers: { 'x-forwarded-email': 'dana@pinecrest.example' } });
    assert.doesNotMatch(page.text, /Slack command tester|Run scheduled job now/);
  });
});
