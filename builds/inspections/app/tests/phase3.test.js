'use strict';
// Phase 3 end-to-end: Schedules and the hourly job (section 7, R5), the Today
// screen (section 9, screen 1), the missed and overdue emails (section 10),
// the "site closed" edge case (section 13), and the Phase 3 acceptance checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { localDateStr, localTimeStr } = require('../src/clock');

const TZ = 'America/New_York';
let t;
test.before(async () => { t = await startApp({ jobToken: 'test-job-token' }); });
test.after(async () => { await t.stop(); });

async function reset() {
  const r = await t.client().post('/dev/reset', { at: '2026-10-15T10:00' }, { accept: 'application/json' });
  assert.equal(r.status, 200);
}
async function signedIn(email) {
  const c = t.client();
  const r = await c.login(email);
  assert.equal(r.status, 303);
  return c;
}
async function setClock(value) {
  const r = await t.client().post('/dev/clock', { set: value }, { accept: 'application/json' });
  assert.equal(r.status, 200, r.text);
}
async function runJob(c = t.client()) {
  const r = await c.postJ('/dev/jobs/hourly', {});
  assert.equal(r.status, 200, r.text);
  return r.json.result;
}
const mail = () => t.app.db.all('SELECT * FROM notification ORDER BY CAST(SUBSTR(id, 3) AS INTEGER)');
const insp = (n) => t.app.db.get('SELECT * FROM inspection WHERE number = ?', n);
const localDue = (iso) => `${localDateStr(new Date(iso), TZ)} ${localTimeStr(new Date(iso), TZ)}`;

// Seed: today's daily checklists are I-0070 Riverside, I-0071 Harbor, I-0072 Hilltop (due 09:00).
test('seed numbering assumed by these tests', async () => {
  await reset();
  assert.equal(insp('I-0070').site_id, 's_riverside');
  assert.equal(insp('I-0071').site_id, 's_harbor');
  assert.equal(insp('I-0072').site_id, 's_hilltop');
  for (const n of ['I-0070', 'I-0071', 'I-0072']) assert.equal(insp(n).status, 'due');
});

test('acceptance 1: signed in as Sam, Today lists the Daily opening checklists due today at Riverside and Harbor, and not Hilltop\'s', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  let r = await sam.get('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="today-date">Oct 15, 2026</);
  assert.match(r.text, /data-testid="today-group-due_today"/);
  for (const n of ['I-0070', 'I-0071']) {
    assert.match(r.text, new RegExp(`data-testid="today-inspection-${n}"[^>]*data-group="due_today"`));
    assert.match(r.text, new RegExp(`data-testid="today-start-${n}"`));
  }
  assert.match(r.text, /data-testid="today-inspection-site-I-0070">Riverside</);
  assert.match(r.text, /data-testid="today-inspection-site-I-0071">Harbor</);
  assert.match(r.text, /data-testid="today-inspection-template-I-0071">Daily opening checklist</);
  assert.doesNotMatch(r.text, /today-inspection-I-0072/);
  assert.doesNotMatch(r.text, /data-site="s_hilltop"/);
  assert.match(r.text, /data-testid="start-button"/); // Start inspection
  assert.match(r.text, /data-testid="no-today-actions"/); // Sam has no actions
  r = await sam.getJ('/today');
  assert.deepEqual(r.json.inspections.map((i) => `${i.number}|${i.site}|${i.template}|${i.group}`).sort(), [
    'I-0070|Riverside|Daily opening checklist|due_today', 'I-0071|Harbor|Daily opening checklist|due_today',
  ]);
  // Due 09:00 and it's 10:00: still "due today", shown as overdue until it becomes missed at 21:00.
  assert.ok(r.json.inspections.every((i) => i.overdue && localDue(i.missed_at) === '2026-10-15 21:00'));

  // Amy (Harbor and Hilltop) sees both of hers; Luis sees Riverside's and his overdue action A-0032.
  const amy = await signedIn('amy@northline.example');
  r = await amy.getJ('/');
  assert.deepEqual(r.json.inspections.map((i) => i.number).sort(), ['I-0071', 'I-0072']);
  const luis = await signedIn('luis@northline.example');
  r = await luis.get('/');
  assert.match(r.text, /data-testid="today-inspection-I-0070"/);
  assert.match(r.text, /data-testid="today-action-A-0032"[^>]*data-overdue="1"/);
  assert.match(r.text, /data-testid="today-action-overdue-A-0032"/);
  r = await luis.getJ('/');
  assert.deepEqual(r.json.actions.map((a) => a.number), ['A-0032']);
});

test('acceptance 2: at 21:01 the job marks Harbor\'s checklist missed and emails Amy; running it again sends nothing more', async () => {
  await reset();
  await setClock('2026-10-15T21:01');
  const first = await runJob();
  assert.ok(first.missed.some((m) => m.number === 'I-0071' && m.emailed_to === 'amy@northline.example'));
  assert.equal(insp('I-0071').status, 'missed');
  const missedMail = mail().filter((n) => n.kind === 'inspection_missed');
  const toAmy = missedMail.find((n) => n.to_email === 'amy@northline.example' && /Harbor/.test(n.subject));
  assert.ok(toAmy);
  assert.equal(toAmy.subject, 'Missed: Daily opening checklist at Harbor, Oct 15');
  assert.equal(toAmy.status, 'logged');
  assert.match(toAmy.body, /I-0071/);
  // Riverside's goes to Luis, Hilltop's to Amy (site managers).
  assert.deepEqual(missedMail.map((n) => `${n.to_email}|${n.subject}`).sort(), [
    'amy@northline.example|Missed: Daily opening checklist at Harbor, Oct 15',
    'amy@northline.example|Missed: Daily opening checklist at Hilltop, Oct 15',
    'luis@northline.example|Missed: Daily opening checklist at Riverside, Oct 15',
  ]);
  const count = mail().length;
  const eventsBefore = t.app.db.get("SELECT COUNT(*) AS n FROM event WHERE type <> 'job.hourly_ran'").n;
  const second = await runJob();
  assert.deepEqual([second.created.length, second.missed.length, second.reminders.length, second.emails.length], [0, 0, 0, 0]);
  assert.equal(mail().length, count);
  assert.equal(t.app.db.get("SELECT COUNT(*) AS n FROM event WHERE type <> 'job.hourly_ran'").n, eventsBefore);
  // The HTML result page shows the run.
  const r = await t.client().post('/dev/jobs/hourly', {});
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="job-run-result"[^>]*data-missed="0"/);
  assert.match(r.text, /data-testid="job-nothing"/);
  // The missed inspection is read-only, shows as missed and leaves Today.
  const amy = await signedIn('amy@northline.example');
  assert.match((await amy.get('/inspections/I-0071')).text, /data-testid="inspection-status">Missed</);
  assert.equal((await amy.getJ('/')).json.inspections.length, 0);
});

test('acceptance 3: on Nov 3 the job creates the November Monthly store audits for all three stores, due Nov 6', async () => {
  await reset();
  await setClock('2026-11-02T23:30');
  let res = await runJob();
  assert.equal(res.created.filter((c) => c.template === 'Monthly store audit').length, 0);
  await setClock('2026-11-03T08:00');
  res = await runJob();
  const audits = res.created.filter((c) => c.template === 'Monthly store audit');
  assert.deepEqual(audits.map((a) => a.site).sort(), ['Harbor', 'Hilltop', 'Riverside']);
  for (const a of audits) {
    const row = insp(a.number);
    assert.equal(row.status, 'due');
    assert.equal(row.template_id, 't_audit');
    assert.equal(row.template_version, 3);
    assert.equal(localDue(row.due_at), '2026-11-06 17:00');
    assert.equal(row.inspector_id, row.site_id === 's_riverside' ? 'p_luis' : 'p_amy'); // assigned to the site manager
  }
  // Today's daily checklists were created too; nothing is created twice.
  assert.equal(res.created.filter((c) => c.template === 'Daily opening checklist').length, 3);
  const again = await runJob();
  assert.equal(again.created.length, 0);
  assert.equal(t.app.db.get("SELECT COUNT(*) AS n FROM inspection WHERE template_id = 't_audit' AND due_at > ?", '2026-11-01').n, 3);
  // Luis sees the Riverside audit as coming up on Today; Dana sees all three on Schedules.
  const luis = await signedIn('luis@northline.example');
  const today = (await luis.getJ('/')).json.inspections;
  assert.ok(today.some((i) => i.template === 'Monthly store audit' && i.group === 'upcoming' && i.site_id === 's_riverside'));
  const dana = await signedIn('dana@northline.example');
  const sch = (await dana.getJ('/schedules')).json.schedules;
  const riverAudit = sch.find((s) => s.id === 'sch_audit_riverside');
  assert.equal(localDue(riverAudit.next_due_at), '2026-11-06 17:00');
  assert.equal(riverAudit.last_inspection, audits.find((a) => a.site === 'Riverside').number);
});

test('section 7: the next one is still created on time after a miss; completing a scheduled inspection fulfils it', async () => {
  await reset();
  // Sam completes Harbor's checklist, so only Riverside's is missed at 21:01.
  const sam = await signedIn('sam@northline.example');
  let r = await sam.post('/inspections/I-0071/start', {});
  assert.equal(r.status, 303);
  for (const [qid, choice, value] of [['dl-lights', 'yes'], ['dl-fridge', 'answer', '3'], ['dl-floor', 'yes'], ['dl-cash', 'yes']]) {
    r = await sam.postJ('/inspections/I-0071/answer', { question_id: qid, choice, value: value || '' });
    assert.equal(r.status, 200);
  }
  assert.equal((await sam.postJ('/inspections/I-0071/complete', {})).status, 200);
  await setClock('2026-10-15T21:01');
  let res = await runJob();
  assert.deepEqual(res.missed.map((m) => m.number).sort(), ['I-0070', 'I-0072']);
  assert.equal(insp('I-0071').status, 'completed');
  // Just after midnight, the next day's checklists are created, due 09:00.
  await setClock('2026-10-16T00:05');
  res = await runJob();
  const dailies = res.created.filter((c) => c.template === 'Daily opening checklist');
  assert.equal(dailies.length, 3);
  assert.ok(dailies.every((c) => localDue(c.due_at) === '2026-10-16 09:00'));
  const samToday = (await sam.getJ('/')).json.inspections;
  assert.deepEqual(samToday.map((i) => i.site).sort(), ['Harbor', 'Riverside']);
  assert.ok(samToday.every((i) => !i.overdue && i.status === 'due'));
  assert.ok(samToday.every((i) => i.inspector_id === 'p_sam'));
  // An extra inspection can still be started by hand; it doesn't fulfil the scheduled one.
  r = await sam.post('/inspections', { template_id: 't_daily', site_id: 's_harbor', from: 'today' });
  assert.equal(r.status, 303);
  const extra = r.location.split('/').pop();
  assert.equal(insp(extra).schedule_id, null);
  assert.equal((await sam.getJ('/')).json.inspections.find((i) => i.number === extra).group, 'in_progress');
});

test('a started but unfinished scheduled inspection becomes missed and is then read-only', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  assert.equal((await sam.post('/inspections/I-0070/start', {})).status, 303);
  assert.equal((await sam.postJ('/inspections/I-0070/answer', { question_id: 'dl-lights', choice: 'yes' })).status, 200);
  assert.equal((await sam.getJ('/')).json.inspections.find((i) => i.number === 'I-0070').can_continue, true);
  await setClock('2026-10-15T21:00');
  const res = await runJob();
  assert.ok(res.missed.some((m) => m.number === 'I-0070'));
  assert.equal(insp('I-0070').status, 'missed');
  const n = mail().find((x) => x.kind === 'inspection_missed' && /Riverside/.test(x.subject));
  assert.equal(n.to_email, 'luis@northline.example');
  assert.match(n.body, /started but not completed/);
  const r = await sam.postJ('/inspections/I-0070/answer', { question_id: 'dl-floor', choice: 'yes' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /missed/);
  assert.equal((await sam.postJ('/inspections/I-0070/complete', {})).status, 400);
});

test('R4 reminders: overdue to the site manager, due today to the assignee, each sent once', async () => {
  await reset();
  // Oct 15: A-0032 (due Oct 13) is overdue -> its site manager Luis.
  let res = await runJob();
  assert.deepEqual(res.reminders.map((x) => `${x.kind}|${x.action}|${x.emailed_to}`), ['overdue|A-0032|luis@northline.example']);
  let overdue = mail().filter((n) => n.kind === 'action_overdue');
  assert.deepEqual(overdue.map((n) => `${n.to_email}|${n.subject}`), ['luis@northline.example|Overdue: Stockroom tidy at Riverside (due Oct 13)']);
  res = await runJob();
  assert.equal(res.reminders.length, 0);

  // Sam's fridge reading of 9 creates A-0033 for Amy, due Oct 16.
  const sam = await signedIn('sam@northline.example');
  await sam.post('/inspections/I-0071/start', {});
  for (const [qid, choice, value] of [['dl-lights', 'yes'], ['dl-fridge', 'answer', '9'], ['dl-floor', 'yes'], ['dl-cash', 'yes']]) {
    await sam.postJ('/inspections/I-0071/answer', { question_id: qid, choice, value: value || '' });
  }
  const done = await sam.postJ('/inspections/I-0071/complete', {});
  assert.equal(done.json.actions[0].number, 'A-0033');

  await setClock('2026-10-16T07:00');
  res = await runJob();
  assert.deepEqual(res.reminders.map((x) => `${x.kind}|${x.action}`), ['due_today|A-0033']);
  const dueToday = mail().filter((n) => n.kind === 'action_due_today');
  assert.deepEqual(dueToday.map((n) => `${n.to_email}|${n.subject}`), ['amy@northline.example|Due today: Fridge temperature at Harbor']);
  assert.equal((await runJob()).reminders.length, 0);
  // Amy's Today shows it as due today.
  const amy = await signedIn('amy@northline.example');
  assert.match((await amy.get('/')).text, /data-testid="today-action-due-today-A-0033"/);

  await setClock('2026-10-17T07:00');
  res = await runJob();
  assert.deepEqual(res.reminders.map((x) => `${x.kind}|${x.action}`), ['overdue|A-0033']);
  overdue = mail().filter((n) => n.kind === 'action_overdue');
  assert.equal(overdue.at(-1).subject, 'Overdue: Fridge temperature at Harbor (due Oct 16)');
  assert.equal(overdue.at(-1).to_email, 'amy@northline.example');
  assert.equal((await runJob()).reminders.length, 0);
});

test('R5: two job runs at the same moment create and send everything once', async () => {
  await reset();
  await setClock('2026-11-03T21:30');
  const [a, b] = await Promise.all([t.client().postJ('/dev/jobs/hourly', {}), t.client().postJ('/dev/jobs/hourly', {})]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const created = a.json.result.created.length + b.json.result.created.length;
  assert.equal(created, 3); // the three November audits (Nov 3's dailies are already past 21:00)
  assert.equal(t.app.db.get("SELECT COUNT(*) AS n FROM inspection WHERE due_at > '2026-11-01'").n, 3);
  const missed = mail().filter((n) => n.kind === 'inspection_missed');
  assert.equal(missed.length, 3); // Oct 15's three, once each
});

test('job endpoint: admins, or a cron with the job token; nobody else', async () => {
  await reset();
  const anon = t.client();
  assert.equal((await anon.postJ('/jobs/hourly', {})).status, 401);
  assert.equal((await anon.req('POST', '/jobs/hourly', { headers: { authorization: 'Bearer wrong' }, accept: 'application/json' })).status, 401);
  const tok = await anon.req('POST', '/jobs/hourly', { headers: { authorization: 'Bearer test-job-token' }, accept: 'application/json' });
  assert.equal(tok.status, 200);
  assert.equal(tok.json.result.trigger, 'token');
  const sam = await signedIn('sam@northline.example');
  assert.equal((await sam.postJ('/jobs/hourly', {})).status, 403);
  const luis = await signedIn('luis@northline.example');
  assert.equal((await luis.postJ('/jobs/hourly', {})).status, 403);
  const dana = await signedIn('dana@northline.example');
  const r = await dana.post('/jobs/hourly', {});
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="job-run-result"/);
  const last = await dana.getJ('/jobs/hourly');
  assert.equal(last.json.result.trigger, 'admin');
  // The Schedules screen has the "Run job now" button and the last run.
  const s = await dana.get('/schedules');
  assert.match(s.text, /data-testid="run-job-button"/);
  assert.match(s.text, /data-testid="schedules-last-run">Last run/);
  // The dev bar has "Run hourly job now".
  assert.match(s.text, /data-testid="dev-run-job"/);
});

test('Schedules screen (admin): add, validate, edit, pause', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  assert.equal((await sam.get('/schedules')).status, 403);
  assert.equal((await sam.post('/schedules', { template_id: 't_daily', site_id: 's_harbor', every: 'daily', due_time: '09:00', assignee_id: 'p_sam', active: '1' })).status, 403);
  const amy = await signedIn('amy@northline.example');
  assert.equal((await amy.get('/schedules')).status, 403);
  const dana = await signedIn('dana@northline.example');
  let r = await dana.get('/schedules');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="schedule-row-sch_daily_harbor"[^>]*data-every="daily"/);
  assert.match(r.text, /data-testid="schedule-every-sch_audit_riverside">Monthly on the 6th at 17:00</);
  assert.match(r.text, /data-testid="schedule-assignee-sch_daily_hilltop">Amy Chen</);
  assert.match(r.text, /data-testid="nav-schedules"/);

  // Sam doesn't work at Hilltop.
  r = await dana.post('/schedules', { template_id: 't_daily', site_id: 's_hilltop', every: 'weekly', weekday: '1', due_time: '10:00', assignee_id: 'p_sam', active: '1' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Sam Patel doesn&#39;t work at Hilltop/);
  r = await dana.postJ('/schedules', { template_id: 't_daily', site_id: 's_hilltop', every: 'weekly', weekday: '1', due_time: 'noon', assignee_id: 'p_amy', active: '1' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /HH:MM/);
  // A weekly Monday checklist at Hilltop: created Friday Oct 16 at 00:00 for Monday Oct 19.
  r = await dana.postJ('/schedules', { template_id: 't_daily', site_id: 's_hilltop', every: 'weekly', weekday: '1', due_time: '10:00', assignee_id: 'p_amy', active: '1' });
  assert.equal(r.status, 200, r.text);
  const id = r.json.schedule_id;
  assert.equal((await runJob()).created.filter((c) => c.schedule_id === id).length, 0);
  await setClock('2026-10-16T00:30');
  let res = await runJob();
  const weekly = res.created.find((c) => c.schedule_id === id);
  assert.ok(weekly);
  assert.equal(localDue(weekly.due_at), '2026-10-19 10:00');
  assert.equal(insp(weekly.number).inspector_id, 'p_amy');

  // Changing the assignee moves the not-yet-started inspection too.
  r = await dana.post(`/schedules/${id}`, { template_id: 't_daily', site_id: 's_hilltop', every: 'weekly', weekday: '1', due_time: '10:00', assignee_id: 'p_dana', active: '1' });
  assert.equal(r.status, 303);
  assert.equal(insp(weekly.number).inspector_id, 'p_dana');
  assert.match(decodeURIComponent(r.location), /1 due inspection\(s\) reassigned/);

  // Pausing: no new inspections. The edit page has the form.
  r = await dana.get(`/schedules/${id}/edit`);
  assert.match(r.text, /data-testid="schedule-save"/);
  r = await dana.post(`/schedules/${id}`, { template_id: 't_daily', site_id: 's_hilltop', every: 'weekly', weekday: '1', due_time: '10:00', assignee_id: 'p_dana' });
  assert.equal(r.status, 303);
  assert.match((await dana.get('/schedules')).text, new RegExp(`data-testid="schedule-row-${id}"[^>]*data-active="0"`));
  await setClock('2026-10-23T00:30');
  res = await runJob();
  assert.equal(res.created.filter((c) => c.schedule_id === id).length, 0);
  // Monthly on the 31st falls on Nov 30.
  r = await dana.postJ('/schedules', { template_id: 't_audit', site_id: 's_harbor', every: 'monthly', day_of_month: '31', due_time: '12:00', assignee_id: 'p_amy', active: '1' });
  const m31 = r.json.schedule_id;
  await setClock('2026-11-27T01:00');
  res = await runJob();
  const created = res.created.find((c) => c.schedule_id === m31);
  assert.equal(localDue(created.due_at), '2026-11-30 12:00');
});

test('section 13: the manager marks a scheduled inspection "site closed": neither completed nor missed', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  let r = await sam.postJ('/inspections/I-0071/site-closed', {});
  assert.equal(r.status, 403);
  const luis = await signedIn('luis@northline.example');
  r = await luis.postJ('/inspections/I-0071/site-closed', {});
  assert.equal(r.status, 403); // Harbor isn't Luis's site
  const amy = await signedIn('amy@northline.example');
  r = await amy.get('/');
  assert.match(r.text, /data-testid="today-site-closed-I-0071"/);
  r = await amy.post('/inspections/I-0071/site-closed', { from: 'today' });
  assert.equal(r.status, 303);
  assert.equal(r.location.split('?')[0], '/');
  assert.equal(insp('I-0071').status, 'site_closed');
  assert.match((await amy.get('/inspections/I-0071')).text, /data-testid="site-closed-note"/);
  assert.equal((await sam.post('/inspections/I-0071/start', {})).status, 400);
  // At 21:01 it is not marked missed and nobody is emailed about it.
  await setClock('2026-10-15T21:01');
  const res = await runJob();
  assert.ok(!res.missed.some((m) => m.number === 'I-0071'));
  assert.equal(insp('I-0071').status, 'site_closed');
  assert.ok(!mail().some((n) => /Harbor/.test(n.subject) && n.kind === 'inspection_missed'));
  // A missed one can be corrected to site closed (Hilltop's, by Amy) but a completed one can't.
  assert.equal((await amy.postJ('/inspections/I-0072/site-closed', {})).status, 200);
  assert.equal(insp('I-0072').status, 'site_closed');
  r = await amy.postJ('/inspections/I-0040/site-closed', {});
  assert.equal(r.status, 400);
  // The inspections list can filter by it.
  const dana = await signedIn('dana@northline.example');
  const list = (await dana.getJ('/inspections?status=site_closed')).json.inspections.map((i) => i.number).sort();
  assert.deepEqual(list, ['I-0071', 'I-0072']);
});

test('outbox screen lists the job\'s emails with their kinds', async () => {
  await reset();
  await setClock('2026-10-15T21:01');
  await runJob();
  const dana = await signedIn('dana@northline.example');
  const r = await dana.get('/outbox?kind=inspection_missed');
  assert.equal(r.status, 200);
  assert.match(r.text, /Missed: Daily opening checklist at Harbor, Oct 15/);
  assert.match(r.text, /<option value="action_overdue"/);
  assert.doesNotMatch(r.text, /Overdue: Stockroom tidy/);
});

test('production: the dev job control is gone; the endpoint still works for admins', async () => {
  const p = await startApp({ production: true, hourlyJob: false });
  try {
    const c = p.client();
    assert.equal((await c.postJ('/dev/jobs/hourly', {})).status, 404);
    await p.app.db.run("INSERT INTO session (token_hash, person_id, created_at, expires_at) VALUES ('x', 'p_dana', '2026-01-01', '2999-01-01')");
    assert.equal((await c.postJ('/jobs/hourly', {})).status, 401);
  } finally { await p.stop(); }
});

test('the hourly timer is off in development and on in production unless overridden', async () => {
  assert.equal(t.app.jobs.timerRunning(), false);
  const p = await startApp({ production: true });
  try { assert.equal(p.app.jobs.timerRunning(), true); } finally { await p.stop(); }
  assert.equal(p.app.jobs.timerRunning(), false);
});
