'use strict';
// Phase 4: the hourly job (section 11), reminders (R11), the CRON_SECRET endpoint and "run job now".
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { addDays, fmtDateShort } = require('../src/time');

let t;
let monday; // current week (seed: clock is Tuesday 09:00)
let lastMonday;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.close(); });
test.beforeEach(async () => {
  const r = await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(r.status, 303);
  monday = t.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
  lastMonday = addDays(monday, -7);
});

const setClock = (date, time = '09:00') => t.request('POST', '/dev/clock', { json: { at: `${date}T${time}` } });
const runJob = () => t.request('POST', '/dev/run-job', { json: {} }).then((r) => { assert.equal(r.status, 200, r.text); return r.json(); });
const reminders = (weekStart) => t.db.prepare('SELECT * FROM notification WHERE subject = ? ORDER BY to_email')
  .all(`Please submit your timesheet for the week of ${fmtDateShort(weekStart)}`);
const remindedEvents = () => t.db.prepare("SELECT * FROM event WHERE type = 'reminded'").all();
const ALL = ['ben@fernway.example', 'dana@fernway.example', 'jo@fernway.example', 'lee@fernway.example', 'maya@fernway.example', 'sam@fernway.example'];

// ---------- Phase 4 acceptance checks ----------

test('acceptance 1: Friday 15:00 reminds everyone whose current week is a draft, once; running again sends nothing new', async () => {
  const friday = addDays(monday, 4);
  await setClock(friday, '14:59');
  assert.equal((await runJob()).reminders.length, 0, 'not before reminder_time');
  assert.equal(reminders(monday).length, 0);

  await setClock(friday, '15:00');
  // Through the development "run job now" control (form post, redirect back with a summary).
  const dana = await t.login('person_dana');
  const form = await t.request('POST', '/dev/run-job', { cookie: dana, form: { return_to: '/admin/outbox' } });
  assert.equal(form.status, 303);
  assert.match(form.location, /^\/admin\/outbox\?notice=job_ran&jr=6&jb=0&jf=0$/);
  const page = await t.request('GET', form.location, { cookie: dana });
  assert.match(page.text, /The hourly job ran: 6 reminders sent, 0 budget warnings, 0 failed emails retried/);
  assert.match(page.text, /Please submit your timesheet for the week of/);

  const sent = reminders(monday);
  assert.deepEqual(sent.map((n) => n.to_email), ALL, 'everyone (all six current weeks are drafts) gets one');
  assert.ok(sent.every((n) => n.status === 'logged' && n.kind === 'reminder'));
  const lee = sent.find((n) => n.to_email === 'lee@fernway.example');
  assert.match(lee.body, /So far you have entered 6\.00 h, which is below your weekly capacity of 40\.00 h\./);
  // reminded_on is recorded on every week (rows are created for people who had none yet).
  const weeks = t.db.prepare('SELECT * FROM week WHERE week_start = ?').all(monday);
  assert.equal(weeks.length, 6);
  assert.ok(weeks.every((w) => w.reminded_on === friday && w.status === 'draft'));
  assert.equal(t.db.prepare("SELECT version FROM week WHERE id = 'week_lee_c'").get().version, 1, 'a reminder is not a change to the timesheet');
  const ev = remindedEvents();
  assert.equal(ev.length, 6);
  assert.ok(ev.every((e) => e.actor_id === null));
  assert.equal(JSON.parse(ev.find((e) => e.week_id === 'week_lee_c').data).below_capacity, true);

  // Running again (same hour and later the same day, and through the cron endpoint) sends nothing new.
  assert.equal((await runJob()).reminders.length, 0);
  await setClock(friday, '22:00');
  const cron = await t.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
  assert.equal(cron.status, 200);
  assert.equal(cron.json().reminders.length, 0);
  assert.equal(reminders(monday).length, 6);
  assert.equal(remindedEvents().length, 6);
  // Saturday is not a reminder day.
  await setClock(addDays(friday, 1), '15:00');
  assert.equal((await runJob()).reminders.length, 0);
});

test('acceptance 2: the next Monday 10:00 reminds people whose previous week is still a draft', async () => {
  // Jo submits the current week on Friday morning, before the reminder.
  await setClock(addDays(monday, 4), '10:00');
  const jo = await t.login('person_jo');
  const sub = await t.request('POST', `/week/${monday}/submit`, { cookie: jo, form: {} });
  assert.equal(sub.status, 303);
  await setClock(addDays(monday, 4), '15:00');
  const friday = await runJob();
  assert.deepEqual(friday.reminders.map((r) => r.name).sort(), ['Ben Cho', 'Dana Ruiz', 'Lee Park', 'Maya Chen', 'Sam Okafor']);

  const nextMonday = addDays(monday, 7);
  await setClock(nextMonday, '09:59');
  assert.equal((await runJob()).reminders.length, 0, 'not before 10:00');
  await setClock(nextMonday, '10:00');
  const r = await runJob();
  assert.equal(r.reminders.length, 5);
  assert.ok(r.reminders.every((x) => x.kind === 'overdue' && x.week_start === monday));
  const sent = reminders(monday);
  assert.equal(sent.length, 10, '5 on Friday and 5 on Monday');
  assert.equal(sent.filter((n) => n.to_email === 'jo@fernway.example').length, 0, 'Jo submitted, so no reminder');
  const leeMonday = sent.filter((n) => n.to_email === 'lee@fernway.example').at(-1);
  assert.match(leeMonday.body, /Your timesheet for last week .* is still a draft/);
  assert.equal(t.db.prepare("SELECT reminded_on FROM week WHERE id = 'week_lee_c'").get().reminded_on, nextMonday);
  // Again on Monday: nothing new.
  await setClock(nextMonday, '11:00');
  assert.equal((await runJob()).reminders.length, 0);
  assert.equal(reminders(nextMonday).length, 0, 'the new week is not reminded on Monday');
});

// ---------- more R11 ----------

test('R11: Monday 10:00 of the seed week reminds only previous-week drafts (Ben, and people with no timesheet yet)', async () => {
  await setClock(monday, '10:00');
  const r = await runJob();
  assert.deepEqual(r.reminders.map((x) => x.name).sort(), ['Ben Cho', 'Dana Ruiz', 'Maya Chen', 'Sam Okafor'],
    'Lee (approved) and Jo (submitted) are not reminded');
  assert.equal(t.db.prepare("SELECT reminded_on FROM week WHERE id = 'week_ben_p'").get().reminded_on, monday);
  const ben = reminders(lastMonday).find((n) => n.to_email === 'ben@fernway.example');
  assert.match(ben.body, /entered 0\.00 h, which is below your weekly capacity of 40\.00 h/);
});

test('R11: inactive people are not reminded; at or above capacity the email does not say "below"', async () => {
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'person_ben'").run();
  t.db.prepare("UPDATE person SET weekly_capacity_minutes = 360 WHERE id = 'person_lee'").run(); // 6 h, Lee has 6 h
  await setClock(addDays(monday, 4), '15:00');
  const r = await runJob();
  assert.equal(r.reminders.length, 5);
  assert.ok(!r.reminders.some((x) => x.name === 'Ben Cho'));
  const lee = reminders(monday).find((n) => n.to_email === 'lee@fernway.example');
  assert.match(lee.body, /You have entered 6\.00 h \(your weekly capacity is 6\.00 h\)/);
  assert.doesNotMatch(lee.body, /below/);
});

test('R11: reminder_weekday and reminder_time come from Settings', async () => {
  const dana = await t.login('person_dana');
  const s = await t.request('POST', '/admin/settings', { cookie: dana,
    form: { company_name: 'Fernway', time_zone: 'America/New_York', reminder_weekday: 'Wednesday', reminder_time: '11:30' } });
  assert.equal(s.status, 303);
  await setClock(addDays(monday, 4), '15:00');
  assert.equal((await runJob()).reminders.length, 0, 'Friday is no longer the reminder day');
  // Wednesday of the next week at 11:30.
  await setClock(addDays(monday, 9), '11:29');
  assert.equal((await runJob()).reminders.length, 0);
  await setClock(addDays(monday, 9), '11:30');
  const r = await runJob();
  assert.equal(r.reminders.length, 6);
  const mail = reminders(addDays(monday, 7)).find((n) => n.to_email === 'lee@fernway.example');
  assert.match(mail.body, new RegExp(`You can submit it from Friday, ${fmtDateShort(addDays(monday, 11))}\\.`));
});

test('R11: on a Monday that is also the reminder day, the two weeks each get one reminder', async () => {
  t.db.prepare("UPDATE settings SET reminder_weekday = 'Monday', reminder_time = '09:00'").run();
  const nextMonday = addDays(monday, 7);
  await setClock(nextMonday, '10:00');
  const r = await runJob();
  assert.equal(r.reminders.filter((x) => x.kind === 'weekly').length, 6);
  assert.equal(r.reminders.filter((x) => x.kind === 'overdue').length, 6);
  assert.equal((await runJob()).reminders.length, 0);
});

// ---------- R10 and retries in the job ----------

test('job: checks budgets (a lowered budget sends the 100% warning once)', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/projects/project_website', { cookie: dana, json: { budget_hours: '96' } });
  assert.equal(r.status, 200, r.text);
  const res = await runJob();
  assert.deepEqual(res.budget_warnings, [{ project_id: 'project_website', threshold: 100 }]);
  const mails = t.db.prepare("SELECT * FROM notification WHERE subject LIKE 'Website redesign has used 100%%'").all();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to_email, 'maya@fernway.example');
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM notification WHERE subject LIKE 'Website redesign has used 80%%'").get().n, 1, 'no second 80% warning');
  assert.deepEqual((await runJob()).budget_warnings, []);
});

test('job: retries failed notifications; a failure never blocks the job', async () => {
  let failing = true;
  const sent = [];
  const p = await startApp({ sendEmail: async (msg) => { if (failing) throw new Error('Provider down'); sent.push(msg.subject); } });
  try {
    await p.request('POST', '/dev/reset', { form: {} });
    const m = p.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
    await p.request('POST', '/dev/clock', { json: { at: `${addDays(m, 4)}T15:00` } });
    const first = await p.request('POST', '/cron/hourly', { headers: { authorization: 'Bearer dev-cron-secret' } });
    assert.equal(first.status, 200);
    assert.equal(first.json().reminders.length, 6);
    assert.equal(first.json().failed_after_retry, 6);
    assert.equal(p.db.prepare("SELECT count(*) AS n FROM notification WHERE status = 'failed' AND error = 'Provider down'").get().n, 6);

    failing = false;
    const second = await p.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
    assert.equal(second.json().retried, 6);
    assert.equal(second.json().reminders.length, 0, 'no new reminders: the retry resends the same emails');
    assert.equal(second.json().failed_after_retry, 0);
    assert.equal(sent.length, 6);
    const rows = p.db.prepare("SELECT * FROM notification WHERE kind = 'reminder'").all();
    assert.ok(rows.every((n) => n.status === 'sent' && n.sent_at && n.error === null));
  } finally {
    await p.close();
  }
});

// ---------- the endpoint and the control ----------

test('cron endpoint: protected by the CRON_SECRET header (development default "dev-cron-secret")', async () => {
  const none = await t.request('POST', '/cron/hourly');
  assert.equal(none.status, 401);
  assert.match(none.json().error, /CRON_SECRET/);
  const wrong = await t.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'nope' } });
  assert.equal(wrong.status, 401);
  // A signed-in admin without the secret is refused too.
  const dana = await t.login('person_dana');
  assert.equal((await t.request('POST', '/cron/hourly', { cookie: dana })).status, 401);
  assert.equal((await t.request('GET', '/cron/hourly', { cookie: dana })).status, 401);
  const ok = await t.request('GET', '/cron/hourly', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
  assert.equal(ok.status, 200);
  const body = ok.json();
  assert.equal(body.ok, true);
  assert.ok(body.ran_at);
  assert.deepEqual(body.reminders, []); // Tuesday 09:00: nothing due
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM event WHERE type = 'reminded'").get().n, 0);
});

test('cron endpoint: CRON_SECRET from the environment; production without it is disabled; no "run job now" in production', async () => {
  const custom = await startApp({ cronSecret: 's3cret' });
  try {
    assert.equal((await custom.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'dev-cron-secret' } })).status, 401);
    assert.equal((await custom.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 's3cret' } })).status, 200);
  } finally { await custom.close(); }

  const saved = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  const prod = await startApp({ env: 'production', trustedEmailHeader: 'X-Verified-Email' });
  try {
    const r = await prod.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
    assert.equal(r.status, 503);
    assert.match(r.json().error, /set CRON_SECRET/);
    assert.equal((await prod.request('POST', '/dev/run-job', { form: {} })).status, 404);
    const home = await prod.request('GET', '/signin');
    assert.doesNotMatch(home.text, /Run the hourly job now/);
  } finally {
    await prod.close();
    if (saved !== undefined) process.env.CRON_SECRET = saved;
  }
  const prod2 = await startApp({ env: 'production', trustedEmailHeader: 'X-Verified-Email', cronSecret: 'prod-secret' });
  try {
    assert.equal((await prod2.request('POST', '/cron/hourly', { headers: { 'x-cron-secret': 'prod-secret' } })).status, 200);
  } finally { await prod2.close(); }
});

test('dev panel shows "Run the hourly job now"; reset after the job restores every seed row', async () => {
  const lee = await t.login('person_lee');
  const home = await t.request('GET', '/', { cookie: lee });
  assert.match(home.text, /action="\/dev\/run-job"/);
  assert.match(home.text, /Run the hourly job now/);
  await setClock(addDays(monday, 4), '15:00');
  await runJob();
  assert.ok(t.db.prepare('SELECT count(*) AS n FROM week').get().n > 7);
  await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM week').get().n, 7);
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM week WHERE reminded_on IS NOT NULL').get().n, 0);
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM notification').get().n, 1);
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM event WHERE type = 'reminded'").get().n, 0);
});
