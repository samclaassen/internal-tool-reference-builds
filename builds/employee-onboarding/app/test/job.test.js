import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, decode } from './helpers.js';

// Section 11: the hourly scheduled job. The seed day is Tue Oct 13, 2026; Priya starts Mon Oct 26,
// Leo started Mon Oct 5, Kai starts Mon Nov 2.

const SECRET = 'test-cron-secret';
let t, dana;
before(async () => {
  t = await startApp({ env: { CRON_SECRET: SECRET } });
  dana = t.client();
  await dana.signInAs('per_dana');
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.mailer = null; t.app.resetToSeed(); });

const notifications = (where = '1 = 1', ...args) => t.db.prepare(`SELECT n.*, p.name AS person_name FROM notification n
  LEFT JOIN person p ON p.id = n.person_id WHERE ${where} ORDER BY n.rowid`).all(...args);
const setClock = (date, time = '08:00') => dana.post('/dev/clock', { date, time });
const runNow = () => dana.post('/dev/run-job');
const noticeText = (html) => decode((/<div class="notice"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
const statusOf = (id) => t.db.prepare('SELECT status FROM onboarding WHERE id = ?').get(id).status;
const taskId = (onb, title) => t.db.prepare('SELECT id FROM task WHERE onboarding_id = ? AND title = ?').get(onb, title).id;

test('the development tools have a "Run scheduled job now" button that reports what it did', async () => {
  let r = await dana.get('/');
  assert.match(r.text, /<section id="dev-tools"[\s\S]*<form method="post" action="\/dev\/run-job"><button type="submit" id="dev-run-job">Run scheduled job now<\/button>[\s\S]*<\/section>\s*<\/body>/);
  assert.match(r.text, /The job has not run since the last reset/);
  r = await dana.post('/dev/run-job', {}, { referer: `${t.base}/admin/outbox` });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin/outbox');
  const page = await dana.get('/admin/outbox');
  assert.match(noticeText(page.text), /^Scheduled job ran at Tue Oct 13 08:00 team time: 0 onboardings moved to in progress; 0 pre-start emails; 2 digests \(Leo Grant, Maya Chen\); 0 failed emails retried\.$/);
  assert.match(page.text, /id="dev-last-job-run">Last run: Scheduled job ran at Tue Oct 13 08:00/);
});

test('acceptance: at 08:00 Leo gets one digest with "Complete security training" overdue, Jo gets none, and a second run sends nothing new', async () => {
  await runNow();
  const digests = notifications("n.kind = 'digest'");
  assert.deepEqual(digests.map((n) => n.person_name).sort(), ['Leo Grant', 'Maya Chen']);
  const leo = digests.find((n) => n.person_id === 'per_leo');
  assert.equal(leo.subject, 'Your onboarding tasks for Tue Oct 13');
  assert.equal(leo.to_email, 'leo.grant@fernway.com');
  assert.equal(leo.status, 'logged');
  assert.match(leo.body, /Overdue \(1\):\n- Complete security training \(your onboarding, due Fri Oct 9\)/);
  assert.doesNotMatch(leo.body, /Set 30-60-90 day goals/, 'only his own tasks');
  assert.match(leo.body, /Open My first weeks: \/my-first-weeks/);
  const maya = digests.find((n) => n.person_id === 'per_maya');
  assert.match(maya.body, /- Set 30-60-90 day goals \(Leo Grant, due Fri Oct 9\)/);
  assert.match(maya.body, /Open My tasks: \/my-tasks/);
  assert.equal(notifications("n.person_id = 'per_jo'").length, 0);
  assert.deepEqual(t.db.prepare('SELECT person_id, date FROM digest_run ORDER BY person_id').all().map((r) => ({ ...r })),
    [{ person_id: 'per_leo', date: '2026-10-13' }, { person_id: 'per_maya', date: '2026-10-13' }]);

  const before = notifications().length;
  await runNow();
  await setClock('2026-10-13', '17:30');
  await runNow();
  assert.equal(notifications().length, before, 'nothing new the same day');
  // The next morning there is a new digest.
  await setClock('2026-10-14', '08:00');
  await runNow();
  assert.equal(notifications("n.kind = 'digest' AND n.person_id = 'per_leo'").length, 2);
});

test('digests wait for digest_hour in the team time zone', async () => {
  await setClock('2026-10-13', '07:59');
  await runNow();
  assert.equal(notifications("n.kind = 'digest'").length, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM digest_run').get().n, 0);
  await dana.post('/admin/settings', {
    company_name: 'Fernway', time_zone: 'America/New_York', it_owner_id: 'per_ben', people_owner_id: 'per_dana', digest_hour: '7',
  });
  assert.equal(t.db.prepare('SELECT digest_hour FROM settings').get().digest_hour, 7);
  await runNow();
  assert.equal(notifications("n.kind = 'digest'").length, 2);
});

test('digests list tasks due today and overdue only, on upcoming or in-progress onboardings', async () => {
  // Fri Oct 23: Dana's "Add to payroll and benefits" for Priya (Wed Oct 21) is overdue, and Kai's
  // "Send welcome email" (Fri Oct 23, Dana is Kai's manager) is due today. Then Kai is cancelled.
  await setClock('2026-10-23', '09:00');
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer withdrawn' });
  await runNow();
  const d = notifications("n.kind = 'digest' AND n.person_id = 'per_dana'");
  assert.equal(d.length, 1);
  assert.equal(d[0].subject, 'Your onboarding tasks for Fri Oct 23');
  assert.match(d[0].body, /Overdue \(1\):\n- Add to payroll and benefits \(Priya Nair, due Wed Oct 21\)/);
  assert.doesNotMatch(d[0].body, /Kai Brooks/, 'cancelled onboardings are not in digests');
  const sam = notifications("n.kind = 'digest' AND n.person_id = 'per_sam'")[0];
  assert.match(sam.body, /Due today \(1\):\n- Pick a buddy and introduce them \(Priya Nair, due Fri Oct 23\)/);
  const ben = notifications("n.kind = 'digest' AND n.person_id = 'per_ben'")[0];
  assert.match(ben.body, /Overdue \(2\):\n- Order laptop \(Priya Nair, due Mon Oct 19\)\n- Create Google Workspace and Slack accounts/);
  assert.match(ben.body, /Due today \(1\):\n- Prepare desk or ship equipment/);
  // Done tasks never appear; check-in notes never appear in any digest.
  assert.doesNotMatch(notifications("n.kind = 'digest'").map((n) => n.body).join('\n'), /Send welcome email and first-week schedule \(Priya/);
});

test('digests skip inactive people and people whose account has not opened yet', async () => {
  // Reassign Ben's "Order laptop" (due Mon Oct 19) to Priya, who starts Mon Oct 26.
  await dana.post(`/tasks/${taskId('onb_priya', 'Order laptop')}/reassign`, { owner_id: 'per_priya' });
  await setClock('2026-10-20', '08:00');
  await runNow();
  assert.equal(notifications("n.kind = 'digest' AND n.person_id = 'per_priya'").length, 0);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM digest_run WHERE person_id = 'per_priya'").get().n, 0);
  // Ana (inactive) is not emailed.
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'per_ana'").run();
  await setClock('2026-10-28', '08:00'); // Priya's "Shadow three sales calls" (Ana, due Wed Oct 28)
  await runNow();
  assert.equal(notifications("n.kind = 'digest' AND n.person_id = 'per_ana'").length, 0);
  assert.equal(notifications("n.kind = 'digest' AND n.person_id = 'per_priya'").length, 1, 'from her start date she gets digests');
});

test('acceptance: 3 days before Priya starts, Sam and Dana get "Priya Nair starts in 3 days" with the open pre-start tasks, once', async () => {
  await setClock('2026-10-22', '08:00');
  await runNow();
  assert.equal(notifications("n.kind = 'pre_start'").length, 0, 'not 4 days before');
  await setClock('2026-10-23', '08:00');
  await runNow();
  const pre = notifications("n.kind = 'pre_start'");
  assert.deepEqual(pre.map((n) => n.person_name), ['Sam Okafor', 'Dana Ruiz']);
  for (const n of pre) {
    assert.equal(n.subject, 'Priya Nair starts in 3 days: 5 tasks still open');
    assert.equal(n.onboarding_id, 'onb_priya');
    assert.equal(n.status, 'logged');
    assert.match(n.body, /Priya Nair \(Account Executive\) starts on Mon Oct 26, in 3 days\. These tasks due before day one are still open:/);
    assert.match(n.body, /- Order laptop: Ben Cho, due Mon Oct 19 \(overdue\)/);
    assert.match(n.body, /- Prepare desk or ship equipment: Ben Cho, due Fri Oct 23\n/);
    assert.doesNotMatch(n.body, /Send welcome email/, 'done tasks are not listed');
    assert.doesNotMatch(n.body, /Welcome meeting and tour/, 'only tasks due before the start date');
    assert.match(n.body, /Open the onboarding: \/onboardings\/onb_priya/);
  }
  // Once: running again that day, or later, sends no more.
  await runNow();
  await setClock('2026-10-23', '15:00');
  await runNow();
  assert.equal(notifications("n.kind = 'pre_start'").length, 2);
  // The activity log records it as a system "reminded" event.
  const ev = t.db.prepare("SELECT * FROM event WHERE onboarding_id = 'onb_priya' AND type = 'reminded'").all();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor_id, null);
  const page = await dana.get('/onboardings/onb_priya');
  assert.match(decode(page.text), /System sent the pre-start check \(5 open tasks before day one\) to Sam Okafor and Dana Ruiz\./);
});

test('the pre-start check is skipped when nothing before day one is open, and one person in two roles gets one email', async () => {
  // Kai (start Mon Nov 2): Dana is both his manager and the people owner.
  await setClock('2026-10-30', '08:00');
  await runNow();
  const kai = notifications("n.kind = 'pre_start' AND n.onboarding_id = 'onb_kai'");
  assert.equal(kai.length, 1);
  assert.equal(kai[0].person_name, 'Dana Ruiz');
  assert.match(kai[0].subject, /^Kai Brooks starts in 3 days: \d+ tasks still open$/);

  t.app.resetToSeed();
  for (const row of t.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_priya' AND status = 'open' AND due_date < '2026-10-26'").all()) {
    const r = await dana.post(`/tasks/${row.id}/done`);
    assert.equal(r.status, 303);
  }
  await setClock('2026-10-23', '08:00');
  await runNow();
  assert.equal(notifications("n.kind = 'pre_start'").length, 0);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE type = 'reminded'").get().n, 0);
});

test('moving the start date after a pre-start check allows one for the new date', async () => {
  await setClock('2026-10-23', '08:00');
  await runNow();
  assert.equal(notifications("n.kind = 'pre_start'").length, 2);
  await dana.post('/onboardings/onb_priya/start-date', { start_date: '2026-11-02' });
  await setClock('2026-10-30', '08:00');
  await runNow();
  const pre = notifications("n.kind = 'pre_start' AND n.onboarding_id = 'onb_priya'");
  assert.equal(pre.length, 4);
  assert.match(pre[3].body, /starts on Mon Nov 2, in 3 days/);
});

test('acceptance: on Priya\'s start date the job sets her onboarding to In progress, and she can sign in', async () => {
  const priya = t.client();
  let r = await priya.signInAs('per_priya');
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /^Your account opens on Mon Oct 26\.$/);
  await setClock('2026-10-25', '23:00');
  await runNow();
  assert.equal(statusOf('onb_priya'), 'upcoming');
  await setClock('2026-10-26', '08:00');
  await runNow();
  assert.equal(statusOf('onb_priya'), 'in_progress');
  assert.equal(statusOf('onb_kai'), 'upcoming');
  let list = await dana.get('/onboardings?status=in_progress');
  assert.match(list.text, /<a href="\/onboardings\/onb_priya">Priya Nair<\/a>[\s\S]*?<td data-label="Status">In progress<\/td>/);
  r = await priya.signInAs('per_priya');
  assert.equal(r.status, 303);
  const home = await priya.get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /My first weeks|Welcome to Fernway, Priya/);
  // A job that missed days still catches up; completed and cancelled onboardings are left alone.
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer withdrawn' });
  await setClock('2026-11-05', '08:00');
  await runNow();
  assert.equal(statusOf('onb_kai'), 'cancelled');
  list = await dana.get('/');
  assert.equal(list.status, 200);
});

test('the job endpoint needs the CRON_SECRET header and returns a JSON summary', async () => {
  const url = `${t.base}/api/jobs/hourly`;
  let r = await fetch(url, { method: 'POST' });
  assert.equal(r.status, 401);
  assert.match((await r.json()).error, /Send the CRON_SECRET/);
  r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer nope' } });
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: 'Wrong CRON_SECRET.' });
  r = await fetch(url, { method: 'POST', headers: { 'x-cron-secret': 'nope' } });
  assert.equal(r.status, 401);
  assert.equal(notifications().length, 0, 'a refused call does nothing');

  r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.equal(s.trigger, 'scheduler');
  assert.equal(s.today, '2026-10-13');
  assert.equal(s.time, '08:00');
  assert.equal(s.digest.emails, 2);
  assert.deepEqual(s.digest.people.map((p) => p.name), ['Leo Grant', 'Maya Chen']);
  assert.deepEqual(s.delivered, { sent: 0, logged: 2, failed: 0 });
  // X-Cron-Secret and GET work too; idempotent.
  r = await fetch(url, { headers: { 'x-cron-secret': SECRET } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).digest.emails, 0);
  assert.equal(notifications().length, 2);
});

test('without CRON_SECRET the endpoint is off (503); in production the dev control is gone and the endpoint uses real time', async () => {
  const off = await startApp();
  try {
    const r = await fetch(`${off.base}/api/jobs/hourly`, { method: 'POST', headers: { authorization: 'Bearer x' } });
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /set CRON_SECRET/);
  } finally { await off.close(); }

  const prod = await startApp({ env: {
    NODE_ENV: 'production', CRON_SECRET: SECRET, TRUSTED_EMAIL_HEADER: 'x-forwarded-email', ALLOWED_EMAIL_DOMAIN: 'fernway.com',
    BOOTSTRAP_ADMIN_EMAIL: 'dana.ruiz@fernway.com', BOOTSTRAP_ADMIN_NAME: 'Dana Ruiz',
  } });
  try {
    const c = prod.client({ 'x-forwarded-email': 'dana.ruiz@fernway.com' });
    const page = await c.get('/');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /Run scheduled job now|id="dev-tools"/);
    assert.equal((await c.post('/dev/run-job')).status, 404);
    const r = await fetch(`${prod.base}/api/jobs/hourly`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(r.status, 200);
    const s = await r.json();
    assert.equal(s.ran_at, '2026-10-13T16:00:00.000Z', 'real time, no development offset');
    assert.equal(s.time, '12:00');
  } finally { await prod.close(); }
});

test('failed sends are retried by the job; a failure never blocks the action', async () => {
  t.app.mailer = async () => { throw new Error('SMTP timeout'); };
  const r = await dana.post(`/tasks/${taskId('onb_priya', 'Order laptop')}/reassign`, { owner_id: 'per_sam' });
  assert.equal(r.status, 303, 'the action succeeds');
  await new Promise((res) => setTimeout(res, 20));
  const [failed] = notifications("n.kind = 'assigned'");
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'SMTP timeout');

  // Still failing: the digests queued in this run fail too, and the old one is retried and fails again.
  let s = await t.app.runJob();
  assert.deepEqual(s.delivered, { sent: 0, logged: 0, failed: 2 });
  assert.deepEqual(s.retry, { retried: 1, sent: 0, logged: 0, failed: 1 });

  const sent = [];
  t.app.mailer = async (m) => { sent.push(m); };
  await setClock('2026-10-13', '09:00');
  s = await t.app.runJob();
  assert.equal(s.digest.emails, 0, 'the DigestRun was written; the failed digests are retried instead');
  assert.deepEqual(s.retry, { retried: 3, sent: 3, logged: 0, failed: 0 });
  assert.equal(sent.length, 3);
  for (const n of notifications()) {
    assert.equal(n.status, 'sent');
    assert.ok(n.sent_at);
    assert.equal(n.error, null);
  }
  assert.ok(sent.some((m) => m.to === 'sam.okafor@fernway.com' && /New onboarding task: Order laptop/.test(m.subject)));
  s = await t.app.runJob();
  assert.equal(s.retry.retried, 0, 'sent emails are not sent again');
});

test('the retry gives up on emails written more than 3 days ago, and retries stale pending ones', async () => {
  const ins = t.db.prepare(`INSERT INTO notification (id, kind, to_email, person_id, onboarding_id, subject, body, status, error, created_at)
    VALUES (?, 'assigned', 'ben.cho@fernway.com', 'per_ben', 'onb_priya', 's', 'b', ?, ?, ?)`);
  const now = t.app.clock.now();
  ins.run('ntf_old', 'failed', 'x', new Date(now - 4 * 86400000).toISOString());
  ins.run('ntf_recent', 'failed', 'x', new Date(now - 2 * 86400000).toISOString());
  ins.run('ntf_stuck', 'pending', null, new Date(now - 60 * 60000).toISOString());
  ins.run('ntf_inflight', 'pending', null, new Date(now - 60000).toISOString());
  const s = await t.app.runJob();
  assert.equal(s.retry.retried, 2);
  const st = Object.fromEntries(notifications("n.id LIKE 'ntf\\_%' ESCAPE '\\' AND n.kind = 'assigned'").map((n) => [n.id, n.status]));
  assert.deepEqual(st, { ntf_old: 'failed', ntf_recent: 'logged', ntf_stuck: 'logged', ntf_inflight: 'pending' });
});

test('two job runs at once never double-send', async () => {
  const [a, b] = await Promise.all([t.app.runJob(), t.app.runJob()]);
  assert.equal(a.digest.emails + b.digest.emails, 2);
  assert.equal(notifications("n.kind = 'digest'").length, 2);
});
