'use strict';
// Phase 3: the daily job (due soon, overdue, verification, Monday digest; R6, R8, section 10)
// and Team progress (section 9, screen 5).
// Most tests pin the real time to Thursday Oct 15, 2026 (10:00 in New York), the spec's "today",
// so the seed's relative dates land exactly on the spec's calendar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, byTestId, hasTestId, tagOf, attr } = require('./helpers');
const clock = require('../src/clock');
const outbox = require('../src/outbox');
const emails = require('../src/emails');
const job = require('../src/job');
const { addDays } = require('../src/dates');

const SPEC_NOW = Date.parse('2026-10-15T14:00:00Z');
const SECRET = 'test-cron-secret';

function specApp(opts = {}) {
  return startApp({ baseNow: () => SPEC_NOW, cronSecret: SECRET, ...opts });
}

function runJob(app, headers = { 'x-cron-secret': SECRET }) {
  return app.post('/jobs/daily', null, headers);
}

async function jumpTo(app, date) {
  const r = await app.post('/dev/clock', { action: 'jump', date });
  assert.equal(r.status, 303);
  assert.equal(clock.today(app.ctx), date);
}

function mails(app, filter = {}) {
  return outbox.list(app.ctx, filter);
}

function cell(html, person, subject) {
  return attr(tagOf(html, `team-cell-${person}-${subject}`), 'data-status');
}

test('acceptance 1: Ben sees Dev\'s Food safety Overdue and Eli\'s Espresso basics In progress, but not Fay', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  let r = await app.get('/');
  assert.ok(hasTestId(r.text, 'nav-team-progress'));
  r = await app.get('/team');
  assert.equal(r.status, 200);
  assert.equal(cell(r.text, 'dev-shah', 'food-safety-policy'), 'Overdue');
  assert.equal(cell(r.text, 'eli-moss', 'espresso-basics'), 'In progress');
  assert.equal(attr(tagOf(r.text, 'team-cell-eli-moss-espresso-basics'), 'data-percent'), '33');
  assert.equal(cell(r.text, 'cara-lin', 'espresso-basics'), 'Completed');
  assert.equal(cell(r.text, 'dev-shah', 'espresso-basics'), 'In progress');
  // Only his direct reports: no Fay (managed by Ana), no Ana, not himself; no Roasting safety column.
  assert.ok(hasTestId(r.text, 'team-row-cara-lin'));
  assert.ok(!hasTestId(r.text, 'team-row-fay-kim'));
  assert.ok(!hasTestId(r.text, 'team-row-ana-ruiz'));
  assert.ok(!hasTestId(r.text, 'team-row-ben-ortiz'));
  assert.ok(!r.text.includes('team-cell-fay-kim'));
  assert.ok(!hasTestId(r.text, 'team-col-roasting-safety'));

  // Direct requests for Fay's progress or history are refused.
  r = await app.get('/team/p_fay');
  assert.equal(r.status, 403);
  assert.ok(hasTestId(r.text, 'error-403'));
  assert.ok(!r.text.includes('Roasting safety'));
  r = await app.get('/history/p_fay');
  assert.equal(r.status, 404);

  // Each person's history, for his own people.
  r = await app.get('/team/p_dev');
  assert.equal(r.status, 200);
  assert.equal(attr(tagOf(r.text, 'person-progress-row-food-safety-policy'), 'data-status'), 'Overdue');
  assert.ok(r.text.includes('data-type="quiz"'));
  r = await app.get('/history/p_dev');
  assert.equal(r.status, 200);
  assert.ok(hasTestId(r.text, 'history-row'));
});

test('acceptance 2-4 in order: verification email, idempotent rerun, due-soon on Sat Oct 24, digest on Mon Oct 19', async (t) => {
  const app = await specApp();
  t.after(() => app.close());

  // Check 2: running the job today emails Ben that the Opening checklist is due for review.
  let r = await runJob(app);
  assert.equal(r.status, 200);
  const first = JSON.parse(r.text);
  assert.equal(first.ok, true);
  assert.equal(first.date, '2026-10-15');
  const review = mails(app, { kind: 'verification' });
  assert.equal(review.length, 1);
  assert.equal(review[0].to_email, 'ben@harborcoffee.example');
  assert.equal(review[0].subject, 'Time to review: Opening checklist (last verified Apr 10)');
  assert.match(review[0].body, /last verified 188 days ago/);
  assert.equal(review[0].status, 'logged');
  const before = mails(app).length;
  assert.equal(before, first.emails);

  // ... and running it again adds nothing.
  r = await runJob(app);
  assert.equal(JSON.parse(r.text).emails, 0);
  assert.equal(mails(app).length, before);

  // Check 3: Saturday Oct 24, Eli is emailed that Espresso basics and Food safety are due in 2 days.
  await app.signInAs('p_ana');
  await jumpTo(app, '2026-10-24');
  r = await app.post('/dev/run-job', { back: '/' });
  assert.equal(r.status, 303);
  assert.match(decodeURIComponent(r.location), /Daily job ran for 2026-10-24/);
  const eliSoon = mails(app, { to: 'eli@', kind: 'due_soon' }).map((n) => n.subject).sort();
  assert.deepEqual(eliSoon, ['Due in 2 days: Espresso basics', 'Due in 2 days: Food safety policy']);
  const countAfter24 = mails(app).length;
  await app.post('/dev/run-job', {});
  assert.equal(mails(app).length, countAfter24, 'second run the same day adds nothing');

  // Check 4: Monday Oct 19, Ben gets a digest listing Dev's overdue Food safety policy; Ana gets none.
  await jumpTo(app, '2026-10-19');
  await app.post('/dev/run-job', {});
  const digests = mails(app, { kind: 'digest' });
  assert.equal(digests.length, 1);
  assert.equal(digests[0].to_email, 'ben@harborcoffee.example');
  assert.equal(digests[0].subject, 'Team training: 1 overdue');
  assert.match(digests[0].body, /Dev Shah: Food safety policy \(due Sep 15/);
  assert.equal(mails(app, { to: 'ana@', kind: 'digest' }).length, 0);
});

test('acceptance 4 from a fresh seed: only Ben gets a Monday digest', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await jumpTo(app, '2026-10-19');
  const r = await runJob(app);
  assert.equal(JSON.parse(r.text).counts.digest, 1);
  const d = mails(app, { kind: 'digest' });
  assert.deepEqual(d.map((n) => n.to_email), ['ben@harborcoffee.example']);
  assert.match(d[0].body, /Overdue:\n- Dev Shah: Food safety policy/);
  assert.ok(!/Eli Moss/.test(d[0].body), 'Eli\'s Opening checklist is due today, not overdue');
  assert.match(d[0].body, /\/team$/m);
});

test('acceptance 4 on the real calendar: the first Monday on or after today gives Ben a digest and Ana none', async (t) => {
  const app = await startApp({ cronSecret: SECRET });
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  let monday = today;
  while (!job.isMonday(monday)) monday = addDays(monday, 1);
  if (monday !== today) await jumpTo(app, monday);
  await runJob(app);
  const d = mails(app, { kind: 'digest' });
  assert.deepEqual(d.map((n) => n.to_email), ['ben@harborcoffee.example']);
  assert.match(d[0].body, /Dev Shah: Food safety policy/);
});

test('the digest is sent only on Mondays, once, and counts needs-signature items', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await runJob(app); // Thursday
  await jumpTo(app, '2026-10-20'); // Tuesday
  await runJob(app);
  assert.equal(mails(app, { kind: 'digest' }).length, 0);

  // Monday Oct 26 after Ana publishes Food safety v3 requiring re-signing: Cara needs to sign again.
  await jumpTo(app, '2026-10-26');
  await app.signInAs('p_ana');
  let r = await app.post('/editor/s_food/versions', { change_note: 'New allergen list', requires_resign: '1' });
  assert.equal(r.status, 303);
  r = await runJob(app);
  const ben = mails(app, { to: 'ben@', kind: 'digest' });
  assert.equal(ben.length, 1);
  // Overdue on Oct 26: Dev (Food safety, Espresso basics) and Eli (Opening checklist). Cara: needs signature.
  assert.equal(ben[0].subject, 'Team training: 3 overdue, 1 needs signature');
  assert.match(ben[0].body, /Needs signature:\n- Cara Lin: Food safety policy/);
  // Ana's people: Ben's Cash handling (due Oct 21) is overdue now, so she gets one too.
  const ana = mails(app, { to: 'ana@', kind: 'digest' });
  assert.equal(ana.length, 1);
  assert.match(ana[0].subject, /^Team training: 1 overdue, \d needs signature$/);
  assert.match(ana[0].body, /Ben Ortiz: Cash handling policy/);
  r = await runJob(app);
  assert.equal(JSON.parse(r.text).counts.digest, 0, 'once per Monday');
});

test('reminders: due soon once, overdue once, nothing for completed training or inactive people', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  let r = await runJob(app);
  // Today: Dev and Ana are overdue on Food safety; everyone else is completed or not due yet.
  const overdue = mails(app, { kind: 'overdue' }).map((n) => `${n.to_email} ${n.subject}`).sort();
  assert.deepEqual(overdue, ['ana@harborcoffee.example Overdue: Food safety policy', 'dev@harborcoffee.example Overdue: Food safety policy']);
  assert.equal(mails(app, { kind: 'due_soon' }).length, 0);

  // Oct 17: Eli's Opening checklist is due Oct 19 (2 days). Deactivate Eli first: no reminder.
  app.ctx.db.prepare('UPDATE person SET active = 0 WHERE id = ?').run('p_eli');
  await jumpTo(app, '2026-10-17');
  r = await runJob(app);
  assert.equal(JSON.parse(r.text).counts.due_soon, 0);
  app.ctx.db.prepare('UPDATE person SET active = 1 WHERE id = ?').run('p_eli');
  // Oct 18, reactivated: first run on or after the due-soon day sends it ("Due tomorrow").
  await jumpTo(app, '2026-10-18');
  await runJob(app);
  assert.deepEqual(mails(app, { to: 'eli@', kind: 'due_soon' }).map((n) => n.subject), ['Due tomorrow: Opening checklist']);
  await runJob(app);
  assert.equal(mails(app, { to: 'eli@', kind: 'due_soon' }).length, 1);

  // Cara completed Espresso basics (due Oct 22); Dev did not. On Oct 23 only Dev is overdue on it.
  await jumpTo(app, '2026-10-23');
  await runJob(app);
  const esp = mails(app, { kind: 'overdue' }).filter((n) => n.subject === 'Overdue: Espresso basics').map((n) => n.to_email);
  assert.deepEqual(esp, ['dev@harborcoffee.example']);
  // A later run doesn't repeat any overdue email.
  await jumpTo(app, '2026-10-30');
  await runJob(app);
  const subjects = mails(app, { kind: 'overdue' }).map((x) => `${x.to_email} ${x.subject}`);
  assert.equal(new Set(subjects).size, subjects.length, 'no overdue email twice');
});

test('a job that first runs after the due date sends the overdue email, not a late due-soon one', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await jumpTo(app, '2026-10-20'); // Eli's Opening checklist was due Oct 19
  await runJob(app);
  assert.equal(mails(app, { to: 'eli@', kind: 'due_soon' }).length, 0);
  assert.deepEqual(mails(app, { to: 'eli@', kind: 'overdue' }).map((n) => n.subject), ['Overdue: Opening checklist']);
});

test('verification (R6): emailed when due, weekly until verified, then stops; admins see "Needs review"', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.get('/editor');
  assert.ok(hasTestId(r.text, 'needs-review-opening-checklist'));
  assert.ok(!hasTestId(r.text, 'needs-review-espresso-basics'));
  assert.equal(attr(tagOf(r.text, 'subject-row-roasting-safety'), 'data-needs-review'), '0');
  r = await app.get('/editor/s_opening');
  assert.ok(hasTestId(r.text, 'needs-review'));
  // Ben owns it but isn't an admin: no "Needs review" badge for him (he gets the emails).
  await app.signInAs('p_ben');
  r = await app.get('/editor');
  assert.ok(!hasTestId(r.text, 'needs-review-opening-checklist'));

  await runJob(app);
  await jumpTo(app, '2026-10-18');
  await runJob(app);
  assert.equal(mails(app, { kind: 'verification' }).length, 1, 'not again within a week');
  await jumpTo(app, '2026-10-22');
  await runJob(app);
  assert.equal(mails(app, { kind: 'verification' }).length, 2, 'weekly');
  await runJob(app);
  assert.equal(mails(app, { kind: 'verification' }).length, 2);

  // Ben verifies it: no more emails, and the badge goes.
  r = await app.post('/editor/s_opening/verify', {});
  assert.equal(r.status, 303);
  await jumpTo(app, '2026-11-05');
  await runJob(app);
  assert.equal(mails(app, { kind: 'verification' }).length, 2);
  await app.signInAs('p_ana');
  r = await app.get('/editor');
  assert.ok(!hasTestId(r.text, 'needs-review-opening-checklist'));

  // Espresso basics (verified 7 days before Oct 15, every 180 days) falls due on Apr 6, 2027.
  await jumpTo(app, '2027-04-05');
  await runJob(app);
  assert.ok(!mails(app, { kind: 'verification' }).some((n) => n.subject.startsWith('Time to review: Espresso basics')));
  await jumpTo(app, '2027-04-06');
  await runJob(app);
  const esp = mails(app, { kind: 'verification' }).filter((n) => n.subject.startsWith('Time to review: Espresso basics'));
  assert.equal(esp.length, 1);
  assert.equal(esp[0].to_email, 'ana@harborcoffee.example');
  assert.equal(esp[0].subject, 'Time to review: Espresso basics (last verified Oct 8, 2026)');
});

test('the job endpoint requires CRON_SECRET; GET and POST work without a session', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  let r = await runJob(app, {});
  assert.equal(r.status, 401);
  r = await runJob(app, { 'x-cron-secret': 'wrong' });
  assert.equal(r.status, 401);
  r = await runJob(app, { authorization: 'Bearer wrong' });
  assert.equal(r.status, 401);
  assert.equal(mails(app).length, 0);
  r = await runJob(app, { authorization: `Bearer ${SECRET}` });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).emails, 3);
  r = await app.get('/jobs/daily');
  assert.equal(r.status, 401);
  const res = await fetch(`${app.base}/jobs/daily`, { headers: { 'x-cron-secret': SECRET } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).emails, 0);
  // Every run writes an event (R10).
  const runs = app.ctx.db.prepare("SELECT COUNT(*) AS n FROM event WHERE type = 'job.daily_run'").get().n;
  assert.equal(runs, 2);

  const unset = await startApp({ baseNow: () => SPEC_NOW, cronSecret: '' });
  t.after(() => unset.close());
  r = await unset.post('/jobs/daily', null, { 'x-cron-secret': '' });
  assert.equal(r.status, 503);
});

test('two overlapping job runs send each email once', async (t) => {
  const sent = [];
  const app = await specApp({ emailTransport: async (msg) => { await new Promise((res) => setTimeout(res, 5)); sent.push(msg); } });
  t.after(() => app.close());
  const [a, b] = await Promise.all([runJob(app), runJob(app)]);
  assert.equal(JSON.parse(a.text).emails + JSON.parse(b.text).emails, 3);
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent.map((x) => `${x.to}|${x.subject}`)).size, 3);
  assert.ok(mails(app).every((n) => n.status === 'sent'));
});

test('production: no dev run-job control, but the protected endpoint still runs', async (t) => {
  const app = await specApp({ dev: false });
  t.after(() => app.close());
  let r = await app.post('/dev/run-job', {});
  assert.equal(r.status, 404);
  r = await runJob(app);
  assert.equal(r.status, 200);
});

test('dev bar shows "Run daily job now"; the outbox labels the new kinds', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.get('/');
  assert.ok(hasTestId(r.text, 'dev-run-job'));
  r = await app.post('/dev/run-job', { back: '/admin/outbox' });
  r = await app.follow(r);
  assert.match(byTestId(r.text, 'flash'), /3 emails \(2 overdue, 1 verification\)/);
  assert.ok(r.text.includes('Verification due'));
  r = await app.get('/admin/outbox?kind=overdue');
  assert.equal((r.text.match(/data-testid="outbox-row"/g) || []).length, 2);
});

test('Team progress: admins see everyone, filters for overdue and needs signature, learners refused', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.get('/team');
  for (const p of ['ana-ruiz', 'ben-ortiz', 'cara-lin', 'dev-shah', 'eli-moss', 'fay-kim']) assert.ok(hasTestId(r.text, `team-row-${p}`), p);
  assert.equal(cell(r.text, 'fay-kim', 'roasting-safety'), 'Completed');
  assert.equal(cell(r.text, 'ben-ortiz', 'cash-handling-policy'), 'Needs signature');
  assert.equal(cell(r.text, 'fay-kim', 'espresso-basics'), 'Not assigned');
  assert.match(byTestId(r.text, 'team-filter-overdue'), /Overdue \(2\)/);

  r = await app.get('/team?status=overdue');
  const items = [...r.text.matchAll(/data-testid="team-item" data-person="([^"]+)" data-subject="([^"]+)" data-status="([^"]+)"/g)]
    .map((x) => `${x[1]} ${x[2]} ${x[3]}`).sort();
  assert.deepEqual(items, ['p_ana s_food Overdue', 'p_dev s_food Overdue']);
  assert.ok(!hasTestId(r.text, 'team-row-fay-kim'), 'filtered to people with overdue items');
  assert.ok(tagOf(r.text, 'team-filter-overdue').includes('class="on"'));

  r = await app.get('/team?status=needs-signature');
  const ns = [...r.text.matchAll(/data-testid="team-item" data-person="([^"]+)" data-subject="([^"]+)"/g)].map((x) => `${x[1]} ${x[2]}`);
  assert.deepEqual(ns, ['p_ben s_cash']);

  // Deactivated people drop out of the grid.
  app.ctx.db.prepare('UPDATE person SET active = 0 WHERE id = ?').run('p_fay');
  r = await app.get('/team');
  assert.ok(!hasTestId(r.text, 'team-row-fay-kim'));
  r = await app.get('/team/p_fay');
  assert.equal(r.status, 200, 'admins can still open an inactive person\'s records');

  // Learners (and editors who manage nobody) are refused, and have no nav link.
  for (const who of ['p_eli', 'p_cara']) {
    await app.signInAs(who);
    r = await app.get('/');
    assert.ok(!hasTestId(r.text, 'nav-team-progress'));
    r = await app.get('/team');
    assert.equal(r.status, 403);
    r = await app.get('/team/p_dev');
    assert.equal(r.status, 403);
  }
  app.ctx.db.prepare('UPDATE person SET active = 1 WHERE id = ?').run('p_fay');
  await app.signInAs('p_fay'); // owns Roasting safety, manages nobody
  r = await app.get('/team');
  assert.equal(r.status, 403);
  r = await app.get('/team/p_fay');
  assert.equal(r.status, 200, 'anyone can see their own progress page');
});

test('email texts (section 10)', () => {
  const person = { name: 'Eli Moss' };
  const subject = { id: 's_espresso', title: 'Espresso basics', kind: 'process', verify_every_days: 180 };
  const base = { person, subject, company: 'Harbor Coffee Roasters', baseUrl: 'http://x' };
  assert.equal(emails.dueSoon({ ...base, dueOn: '2026-10-26', today: '2026-10-24' }).subject, 'Due in 2 days: Espresso basics');
  assert.equal(emails.dueSoon({ ...base, dueOn: '2026-10-26', today: '2026-10-25' }).subject, 'Due tomorrow: Espresso basics');
  assert.equal(emails.dueSoon({ ...base, dueOn: '2026-10-26', today: '2026-10-26' }).subject, 'Due today: Espresso basics');
  assert.equal(emails.overdue({ ...base, subject: { ...subject, title: 'Food safety policy', kind: 'policy' }, dueOn: '2026-09-15', today: '2026-10-15' }).subject,
    'Overdue: Food safety policy');
  const v = emails.verificationDue({ owner: { name: 'Ben Ortiz' }, subject: { ...subject, title: 'Opening checklist' }, verifiedOn: '2026-04-10', dueOn: '2026-10-07', today: '2026-10-15', baseUrl: 'http://x' });
  assert.equal(v.subject, 'Time to review: Opening checklist (last verified Apr 10)');
  assert.match(v.body, /188 days ago/);
  const item = (n) => ({ person: { name: n }, subject, dueOn: '2026-10-10' });
  assert.equal(emails.digest({ manager: { name: 'Ben Ortiz' }, overdueItems: [item('A'), item('B')], signatureItems: [item('C')], today: '2026-10-19', baseUrl: 'http://x' }).subject,
    'Team training: 2 overdue, 1 needs signature');
  assert.equal(job.isMonday('2026-10-19'), true);
  assert.equal(job.isMonday('2026-10-24'), false);
});
