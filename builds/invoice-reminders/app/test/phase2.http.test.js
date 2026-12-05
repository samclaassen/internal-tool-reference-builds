import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, signInAs, getJson } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

const post = (path, { cookie, json, form, accept = 'application/json', headers = {} } = {}) => {
  const h = { Accept: accept, ...headers };
  if (cookie) h.Cookie = cookie;
  let body;
  if (json) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  return fetch(`${app.base}${path}`, { method: 'POST', headers: h, body, redirect: 'manual' });
};
const cron = (secret = 'test-cron-secret', how = 'header') => fetch(`${app.base}/jobs/reminders`, {
  method: 'POST', headers: how === 'header' ? { 'X-Cron-Secret': secret } : { Authorization: `Bearer ${secret}` },
});
const reminderMails = async (cookie) => (await getJson(app.base, '/outbox', cookie)).body.notifications
  .filter((n) => ['reminder', 'final_notice'].includes(n.kind) && !n.id.startsWith('ntf_seed'));

test('acceptance: Today\'s run preview (Acme $7,300 with INV-1041 and INV-1032; Bluebird Final notice copying Nina; Kestrel and Harbor skipped)', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_theo');
  const r = await getJson(app.base, '/run', cookie);
  assert.equal(r.status, 200);
  const p = r.body.preview;
  assert.equal(p.run_date, '2026-10-15');
  assert.equal(p.emails.length, 2);
  const acme = p.emails.find((e) => e.customer_name === 'Acme Corp');
  assert.deepEqual(acme.invoices.map((i) => i.number).sort(), ['INV-1032', 'INV-1041']);
  assert.equal(acme.total_cents, 730000);
  assert.equal(acme.to, 'ap@acme.example');
  assert.equal(acme.step_name, '7 days overdue');
  const bb = p.emails.find((e) => e.customer_name === 'Bluebird Ltd');
  assert.equal(bb.step_name, 'Final notice');
  assert.equal(bb.cc, 'nina@northwind.example');
  const skip = Object.fromEntries(p.skipped.map((s) => [s.customer_name, s.reason]));
  assert.equal(skip['Kestrel Schools'], 'Promised to pay by Oct 20');
  assert.match(skip['Harbor Clinic'], /^Customer paused/);
  const page = await (await fetch(`${app.base}/run`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /2 emails to send/);
  assert.match(page, /\$7,300\.00/);
  assert.match(page, /nina@northwind\.example/);
  assert.match(page, /\(account owner Nina Shah\)/);
  assert.match(page, /Promised to pay by Oct 20/);
  assert.match(page, /Customer paused \(&quot;disputing the September hours&quot;\)/);
  assert.match(page, /Sending to customers is off/);
  assert.doesNotMatch(page, /action="\/run"/); // Theo can't press Run now
});

test('acceptance: with sending off the job puts exactly those two emails in the outbox as held; running again adds nothing', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const before = (await getJson(app.base, '/outbox', maya)).body.counts.all;
  const res = await cron();
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.daily_run, 'ran');
  let mails = await reminderMails(maya);
  assert.equal(mails.length, 2);
  assert.deepEqual(mails.map((m) => m.status), ['held', 'held']);
  assert.deepEqual(mails.map((m) => m.to_email).sort(), ['ap@acme.example', 'payables@bluebird.example']);
  assert.equal(mails.find((m) => m.kind === 'final_notice').cc, 'nina@northwind.example');
  const again = await (await cron('test-cron-secret', 'bearer')).json();
  assert.equal(again.daily_run, 'already_ran');
  const dev = await (await post('/dev/run-job')).json();
  assert.equal(dev.daily_run, 'already_ran');
  mails = await reminderMails(maya);
  assert.equal(mails.length, 2);
  assert.equal((await getJson(app.base, '/outbox', maya)).body.counts.all, before + 2);
  assert.equal((await getJson(app.base, '/outbox?status=held', maya)).body.notifications.length, 2);
  // Today's run shows the result.
  const run = (await getJson(app.base, '/run', maya)).body;
  assert.equal(run.todays_run.emails.length, 2);
  assert.equal(run.preview.run_date, '2026-10-16');
  // The outbox page and one email.
  const page = await (await fetch(`${app.base}/outbox`, { headers: { Cookie: maya } })).text();
  assert.match(page, /Held \(2\)/);
  const one = await getJson(app.base, `/outbox/${mails[0].id}`, maya);
  assert.equal(one.status, 200);
  assert.ok(one.body.reminders.length >= 1);
});

test('the job endpoint needs the CRON_SECRET header', async () => {
  await post('/dev/reset');
  assert.equal((await fetch(`${app.base}/jobs/reminders`, { method: 'POST' })).status, 401);
  assert.equal((await cron('wrong')).status, 401);
  assert.equal((await cron('test-cron-secret-but-longer')).status, 401);
  const maya = await signInAs(app.base, 'per_maya');
  // A signed-in session is not enough.
  assert.equal((await post('/jobs/reminders', { cookie: maya })).status, 401);
  assert.equal((await reminderMails(maya)).length, 0);
  assert.equal((await fetch(`${app.base}/jobs/reminders`, { headers: { 'X-Cron-Secret': 'test-cron-secret' } })).status, 200);
});

test('acceptance: saving a template that uses {amount_due} is refused', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const tpl = (await getJson(app.base, '/schedule/templates/tpl_7_days', maya)).body;
  const res = await post('/schedule/templates/tpl_7_days', { cookie: maya, form: { name: tpl.name, subject: tpl.subject, body: 'Please pay {amount_due} today.' }, accept: 'text/html' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /\{amount_due\} isn&#39;t a merge field\./);
  const j = await post('/schedule/templates/tpl_7_days', { cookie: maya, json: { subject: 'Due: {amount_due}' } });
  assert.equal(j.status, 400);
  assert.equal((await j.json()).error, '{amount_due} isn\'t a merge field.');
  assert.equal((await getJson(app.base, '/schedule/templates/tpl_7_days', maya)).body.body, tpl.body);
  // A valid edit saves and redirects.
  const ok = await post('/schedule/templates/tpl_7_days', { cookie: maya, form: { name: tpl.name, subject: '{from_name}: {total_due} overdue', body: tpl.body + '\nThanks.' }, accept: 'text/html' });
  assert.equal(ok.status, 303);
  // A new template, then a new step using it.
  const nt = await post('/schedule/templates/new', { cookie: maya, json: { name: 'Gentle', subject: 'Hi {customer_name}', body: '{invoice_table}' } });
  assert.equal(nt.status, 200);
  const tid = (await nt.json()).template.id;
  const ns = await post('/schedule/steps/new', { cookie: maya, form: { name: '3 days overdue', offset_days: '3', template_id: tid, active: '1' }, accept: 'text/html' });
  assert.equal(ns.status, 303);
  const sched = (await getJson(app.base, '/schedule', maya)).body;
  assert.deepEqual(sched.steps.map((s) => s.offset_days), [-3, 0, 3, 7, 14, 30]);
  // Turning a step off through the form (hidden active=0, no checkbox).
  const id = sched.steps.find((s) => s.offset_days === 3).id;
  const offRes = await post(`/schedule/steps/${id}`, { cookie: maya, form: { name: '3 days overdue', offset_days: '3', template_id: tid, active: '0' }, accept: 'text/html' });
  assert.equal(offRes.status, 303);
  assert.equal((await getJson(app.base, `/schedule/steps/${id}`, maya)).body.active, 0);
  const html = await (await fetch(`${app.base}/schedule`, { headers: { Cookie: maya } })).text();
  assert.match(html, /Schedule and templates/);
  assert.match(html, /Final notice<\/span>/);
});

test('acceptance: Saturday the job sends nothing; Monday Oct 19 it sends Acme the "Due today" reminder for INV-1041', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  await cron(); // today's run (Thursday)
  assert.equal((await reminderMails(maya)).length, 2);
  await post('/dev/clock', { json: { date: '2026-10-17', time: '10:00' } });
  const sat = await (await post('/dev/run-job')).json();
  assert.equal(sat.daily_run, 'not_a_business_day');
  assert.equal((await reminderMails(maya)).length, 2);
  const satPreview = (await getJson(app.base, '/run', maya)).body.preview;
  assert.equal(satPreview.run_date, '2026-10-19');
  assert.deepEqual(satPreview.emails.map((e) => [e.customer_name, e.step_name, e.invoices.map((i) => i.number).join()]), [['Acme Corp', 'Due today', 'INV-1041']]);
  await post('/dev/clock', { json: { date: '2026-10-19', time: '09:05' } });
  const mon = await (await post('/dev/run-job')).json();
  assert.equal(mon.daily_run, 'ran');
  const mails = await reminderMails(maya);
  assert.equal(mails.length, 3);
  const newest = mails[0];
  assert.equal(newest.to_email, 'ap@acme.example');
  assert.equal(newest.status, 'held');
  assert.match(newest.body, /INV-1041/);
  assert.doesNotMatch(newest.body, /INV-1032/);
  assert.match(newest.subject, /due today/);
  const inv = (await getJson(app.base, '/invoices/inv_1041', maya)).body;
  assert.deepEqual(inv.reminders.map((r) => [r.step_name, r.sent_on, r.notification_status]), [['Heads-up', '2026-10-15', 'held'], ['Due today', '2026-10-19', 'held']]);
});

test('acceptance: signed in as Theo, the sending switch can\'t be changed, including by a direct request', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  for (const body of [{ enabled: '1', confirm: 'yes' }, { enabled: '0' }]) {
    assert.equal((await post('/settings/sending', { cookie: theo, form: body })).status, 403);
  }
  assert.equal((await post('/settings', { cookie: theo, form: { sending_enabled: '1' } })).status, 403);
  for (const path of ['/settings', '/schedule', '/schedule/templates/tpl_7_days', '/schedule/steps/step_final', '/outbox']) {
    assert.equal((await getJson(app.base, path, theo)).status, 403, path);
  }
  assert.equal((await post('/schedule/templates/tpl_7_days', { cookie: theo, json: { subject: 'x' } })).status, 403);
  assert.equal((await post('/schedule/steps/step_final', { cookie: theo, json: { active: '0' } })).status, 403);
  assert.equal((await post('/run', { cookie: theo })).status, 403);
  const page = await (await fetch(`${app.base}/run`, { headers: { Cookie: theo } })).text();
  assert.doesNotMatch(page, /href="\/(settings|schedule|outbox)"/);
  assert.match(page, /href="\/run"/);
  const maya = await signInAs(app.base, 'per_maya');
  assert.equal((await getJson(app.base, '/settings', maya)).body.sending_enabled, 0);
});

test('R8: turning sending on needs a confirmation; then the run queues emails and the job logs them (no provider)', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const ask = await post('/settings/sending', { cookie: maya, form: { enabled: '1' } });
  assert.equal(ask.status, 409);
  const askHtml = await post('/settings/sending', { cookie: maya, form: { enabled: '1' }, accept: 'text/html' });
  assert.equal(askHtml.status, 200);
  assert.match(await askHtml.text(), /Turn on sending to customers\?/);
  assert.equal((await getJson(app.base, '/settings', maya)).body.sending_enabled, 0);
  const yes = await post('/settings/sending', { cookie: maya, form: { enabled: '1', confirm: 'yes' } });
  assert.equal(yes.status, 200);
  assert.equal((await getJson(app.base, '/settings', maya)).body.sending_enabled, 1);
  const r = await (await post('/run', { cookie: maya })).json();
  assert.equal(r.ran, true);
  assert.deepEqual(r.dispatch, { sent: 0, logged: 2, failed: 0 });
  assert.deepEqual((await reminderMails(maya)).map((m) => m.status), ['logged', 'logged']);
  // Run now twice: only one run happens for the day.
  const second = await post('/run', { cookie: maya });
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /already happened/);
  // Turning it off needs no confirmation.
  assert.equal((await post('/settings/sending', { cookie: maya, form: { enabled: '0' } })).status, 200);
  assert.equal((await getJson(app.base, '/settings', maya)).body.sending_enabled, 0);
});

test('Run now: refused before the send time and at weekends', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  await post('/dev/clock', { json: { date: '2026-10-15', time: '08:30' } });
  let r = await post('/run', { cookie: maya });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /before the send time/);
  assert.equal((await (await post('/dev/run-job')).json()).daily_run, 'before_send_time');
  await post('/dev/clock', { json: { date: '2026-10-18', time: '12:00' } });
  r = await post('/run', { cookie: maya });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /business days/);
});

test('settings: send time and copy-owner-on-final are editable by an admin', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const s = (await getJson(app.base, '/settings', maya)).body;
  const base = { company_name: s.company_name, from_name: s.from_name, from_email: s.from_email, reply_to: s.reply_to, time_zone: s.time_zone };
  assert.equal((await post('/settings', { cookie: maya, form: { ...base, send_time: '9am' } })).status, 400);
  assert.equal((await post('/settings', { cookie: maya, form: { ...base, send_time: '10:30', account_owner_cc_on_final: '0' } })).status, 200);
  let after = (await getJson(app.base, '/settings', maya)).body;
  assert.equal(after.send_time, '10:30');
  assert.equal(after.account_owner_cc_on_final, 0);
  const preview = (await getJson(app.base, '/run', maya)).body.preview;
  assert.equal(preview.emails.find((e) => e.customer_name === 'Bluebird Ltd').cc, '');
  // At 10:00 the job waits for 10:30.
  assert.equal((await (await post('/dev/run-job')).json()).daily_run, 'before_send_time');
  // Checkbox form: hidden 0 followed by checked 1.
  const body = new URLSearchParams({ ...base, send_time: '09:00' });
  body.append('account_owner_cc_on_final', '0');
  body.append('account_owner_cc_on_final', '1');
  await fetch(`${app.base}/settings`, { method: 'POST', headers: { Cookie: maya, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  after = (await getJson(app.base, '/settings', maya)).body;
  assert.equal(after.account_owner_cc_on_final, 1);
  assert.equal(after.send_time, '09:00');
});

test('the dev bar has Run job now; production has no dev job control and refuses the job without CRON_SECRET', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const page = await (await fetch(`${app.base}/`, { headers: { Cookie: maya } })).text();
  assert.match(page, /action="\/dev\/run-job"/);
  // Browser form post: redirects back with a message.
  const res = await fetch(`${app.base}/dev/run-job`, { method: 'POST', redirect: 'manual', headers: { Accept: 'text/html', Referer: `${app.base}/outbox?msg=old` } });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/outbox\?msg=Job\+ran/);
  const prod = await startApp({ dev: false, authHeader: 'x-forwarded-email', cronSecret: null });
  try {
    assert.equal((await fetch(`${prod.base}/dev/run-job`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${prod.base}/jobs/reminders`, { method: 'POST', headers: { 'X-Cron-Secret': '' } })).status, 503);
  } finally { await prod.close(); }
  const prod2 = await startApp({ dev: false, authHeader: 'x-forwarded-email', cronSecret: 's3cret' });
  try {
    assert.equal((await fetch(`${prod2.base}/jobs/reminders`, { method: 'POST', headers: { 'X-Cron-Secret': 'dev-cron-secret' } })).status, 401);
    const ok = await fetch(`${prod2.base}/jobs/reminders`, { method: 'POST', headers: { 'X-Cron-Secret': 's3cret' } });
    assert.equal(ok.status, 200);
  } finally { await prod2.close(); }
});

test('two people press Run at once: only one run happens for the day', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  const results = await Promise.all([post('/run', { cookie: maya }), post('/run', { cookie: maya }), cron(), post('/dev/run-job')]);
  const bodies = await Promise.all(results.map((r) => r.json()));
  const ran = bodies.filter((b) => b.ran === true || b.daily_run === 'ran');
  assert.equal(ran.length, 1);
  assert.equal((await reminderMails(maya)).length, 2);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM daily_run').get().n, 1);
});
