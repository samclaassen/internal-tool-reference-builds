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
const page = async (path, cookie) => (await fetch(`${app.base}${path}`, { headers: { Cookie: cookie } })).text();
const preview = async (cookie) => (await getJson(app.base, '/run', cookie)).body.preview;
const emailFor = (p, name) => p.emails.find((e) => e.customer_name === name);
const setClock = (date, time = '10:00') => post('/dev/clock', { form: { date, time } });

test('acceptance: a $2,500 payment on INV-1032 marks it paid; the preview then shows Acme with INV-1041 only', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  // Through the HTML form, as a member.
  const res = await post('/invoices/inv_1032/payments', { cookie: theo, accept: 'text/html', form: { amount: '2,500.00', date: '2026-10-15', note: 'ACH' } });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/invoices\/inv_1032\?msg=Payment\+recorded/);
  const inv = (await getJson(app.base, '/invoices/inv_1032', theo)).body;
  assert.equal(inv.status, 'paid');
  assert.equal(inv.balance_cents, 0);
  assert.equal(inv.payments.length, 1);
  assert.equal(inv.payments[0].recorded_by_name, 'Theo Park');
  const html = await page('/invoices/inv_1032', theo);
  assert.match(html, /<span class="badge ok">Paid<\/span>/);
  assert.match(html, /Payment of \$2,500\.00 received Oct 15, 2026/);
  assert.doesNotMatch(html, /action="\/invoices\/inv_1032\/payments"/); // nothing left to pay
  const acme = emailFor(await preview(theo), 'Acme Corp');
  assert.deepEqual(acme.invoices.map((i) => i.number), ['INV-1041']);
  assert.equal(acme.total_cents, 480000);
  const runPage = await page('/run', theo);
  assert.doesNotMatch(runPage, /INV-1032/);
});

test('acceptance: a $1,000 payment on INV-1029 leaves $11,000 in Bluebird\'s Final notice; $20,000 is refused', async () => {
  await post('/dev/reset');
  const nina = await signInAs(app.base, 'per_nina');
  let r = await post('/invoices/inv_1029/payments', { cookie: nina, json: { amount: '1000' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).invoice.balance_cents, 1100000);
  const bb = emailFor(await preview(nina), 'Bluebird Ltd');
  assert.equal(bb.step_name, 'Final notice');
  assert.equal(bb.total_cents, 1100000);
  assert.match(bb.body, /INV-1029.*\$11,000\.00/);
  assert.match(await page('/run', nina), /\$11,000\.00/);
  r = await post('/invoices/inv_1029/payments', { cookie: nina, json: { amount: '20000' } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /A payment of \$20,000\.00 is more than the balance of \$11,000\.00\./);
  // The HTML form shows the refusal on the invoice page.
  const h = await post('/invoices/inv_1029/payments', { cookie: nina, accept: 'text/html', form: { amount: '20000' } });
  assert.equal(h.status, 303);
  const loc = h.headers.get('location');
  assert.match(loc, /err=1/);
  assert.match(await page(loc, nina), /is more than the balance of \$11,000\.00/);
  assert.equal((await getJson(app.base, '/invoices/inv_1029', nina)).body.balance_cents, 1100000);
});

test('acceptance: on Wed Oct 21 the job marks Kestrel\'s promise broken, emails Theo and puts a 14 days overdue reminder for INV-1035 in the outbox', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  await setClock('2026-10-21', '10:00');
  const j = await (await post('/dev/run-job')).json();
  assert.equal(j.daily_run, 'ran');
  assert.deepEqual(j.promises_broken.map((p) => p.number), ['INV-1035']);
  assert.match(j.message, /1 promise broken \(INV-1035\)/);
  const inv = (await getJson(app.base, '/invoices/inv_1035', maya)).body;
  const broken = inv.notes.find((n) => n.text.startsWith('Promise broken'));
  assert.ok(broken);
  assert.equal(broken.kind, 'promise');
  assert.equal(inv.promise_date, null);
  const out = (await getJson(app.base, '/outbox', maya)).body.notifications;
  const toTheo = out.filter((n) => n.kind === 'promise_broken');
  assert.equal(toTheo.length, 1);
  assert.equal(toTheo[0].to_email, 'theo@northwind.example');
  assert.equal(toTheo[0].subject, 'Kestrel Schools didn\'t pay INV-1035 by Oct 20');
  const kestrel = out.filter((n) => n.to_email === 'finance@kestrel.example');
  assert.equal(kestrel.length, 1);
  assert.equal(kestrel[0].status, 'held');
  assert.match(kestrel[0].subject, /days overdue/);
  const item = (await getJson(app.base, `/outbox/${kestrel[0].id}`, maya)).body;
  assert.deepEqual(item.reminders.map((r) => [r.number, r.step_name]), [['INV-1035', '14 days overdue']]);
  // Running again adds nothing.
  const again = await (await post('/dev/run-job')).json();
  assert.deepEqual(again.promises_broken, []);
  assert.equal((await getJson(app.base, '/outbox', maya)).body.notifications.length, out.length);
});

test('acceptance: marking INV-1041 disputed with a reason removes it from the run; resolving with a note puts it back', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  let r = await post('/invoices/inv_1041/dispute', { cookie: theo, json: { reason: '' } });
  assert.equal(r.status, 400);
  r = await post('/invoices/inv_1041/dispute', { cookie: theo, accept: 'text/html', form: { reason: 'Scope not agreed' } });
  assert.equal(r.status, 303);
  let p = await preview(theo);
  assert.deepEqual(emailFor(p, 'Acme Corp').invoices.map((i) => i.number), ['INV-1032']);
  assert.equal(p.skipped.find((s) => s.number === 'INV-1041').reason, 'Disputed ("Scope not agreed")');
  const html = await page('/invoices/inv_1041', theo);
  assert.match(html, /action="\/invoices\/inv_1041\/resolve-dispute"/);
  assert.doesNotMatch(html, /action="\/invoices\/inv_1041\/promise"/);
  assert.equal((await getJson(app.base, '/?filter=disputed', theo)).body.invoices.length, 1);
  r = await post('/invoices/inv_1041/resolve-dispute', { cookie: theo, json: { note: '' } });
  assert.equal(r.status, 400);
  r = await post('/invoices/inv_1041/resolve-dispute', { cookie: theo, json: { note: 'Agreed on the call' } });
  assert.equal(r.status, 200);
  p = await preview(theo);
  assert.deepEqual(emailFor(p, 'Acme Corp').invoices.map((i) => i.number).sort(), ['INV-1032', 'INV-1041']);
  assert.equal(emailFor(p, 'Acme Corp').total_cents, 730000);
});

test('acceptance: Needs a call lists INV-1025 for Olsen & Co with "Final notice sent Sep 30"', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  const j = (await getJson(app.base, '/calls', theo)).body;
  assert.equal(j.count, 1);
  assert.equal(j.invoices[0].number, 'INV-1025');
  assert.equal(j.invoices[0].customer_name, 'Olsen & Co');
  assert.equal(j.invoices[0].final_label, 'Final notice sent Sep 30');
  const html = await page('/calls', theo);
  assert.match(html, /Final notice sent Sep 30/);
  assert.match(html, /Olsen &amp; Co/);
  assert.match(html, /href="\/calls" class="on">Needs a call/);
  assert.match(await page('/invoices/inv_1025', theo), /On the <a href="\/calls">Needs a call<\/a> list: Final notice sent Sep 30/);
  // Logging a call shows on the list.
  await post('/invoices/inv_1025/notes', { cookie: theo, form: { kind: 'call', text: 'Spoke to Ann, paying Friday' } });
  assert.match(await page('/calls', theo), /Spoke to Ann, paying Friday/);
});

test('acceptance: Theo can\'t write off INV-1025; Maya can, with a reason, and the balance becomes $0', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  const maya = await signInAs(app.base, 'per_maya');
  assert.doesNotMatch(await page('/invoices/inv_1025', theo), /action="\/invoices\/inv_1025\/write-off"/);
  let r = await post('/invoices/inv_1025/write-off', { cookie: theo, json: { reason: 'Uncollectable' } });
  assert.equal(r.status, 403);
  r = await post('/invoices/inv_1025/write-off', { cookie: theo, accept: 'text/html', form: { reason: 'Uncollectable' } });
  assert.equal(r.status, 403);
  assert.match(await r.text(), /Only an admin/);
  assert.equal((await getJson(app.base, '/invoices/inv_1025', theo)).body.balance_cents, 90000);
  assert.match(await page('/invoices/inv_1025', maya), /action="\/invoices\/inv_1025\/write-off"/);
  r = await post('/invoices/inv_1025/write-off', { cookie: maya, json: { reason: '' } });
  assert.equal(r.status, 400);
  r = await post('/invoices/inv_1025/write-off', { cookie: maya, accept: 'text/html', form: { reason: 'Olsen & Co closed down' } });
  assert.equal(r.status, 303);
  const inv = (await getJson(app.base, '/invoices/inv_1025', maya)).body;
  assert.equal(inv.balance_cents, 0);
  assert.equal(inv.status, 'written_off');
  assert.match(inv.notes.at(-1).text, /Written off \$900\.00: Olsen & Co closed down/);
  assert.equal((await getJson(app.base, '/calls', maya)).body.count, 0);
  assert.equal((await getJson(app.base, '/', maya)).body.all_totals.total_cents, 3180000 - 90000);
});

test('customer pausing over HTTP: a member pauses with a reason and resumes; the preview follows', async () => {
  await post('/dev/reset');
  const nina = await signInAs(app.base, 'per_nina');
  assert.match(await page('/customers/cus_acme', nina), /action="\/customers\/cus_acme\/pause"/);
  let r = await post('/customers/cus_acme/pause', { cookie: nina, json: { reason: '' } });
  assert.equal(r.status, 400);
  r = await post('/customers/cus_acme/pause', { cookie: nina, accept: 'text/html', form: { reason: 'New AP contact' } });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /^\/customers\/cus_acme\?msg=/);
  let p = await preview(nina);
  assert.equal(emailFor(p, 'Acme Corp'), undefined);
  assert.equal(p.skipped.find((s) => s.number === 'INV-1041').reason, 'Customer paused ("New AP contact")');
  assert.match(await page('/customers/cus_acme', nina), /action="\/customers\/cus_acme\/resume"/);
  r = await post('/customers/cus_acme/resume', { cookie: nina, json: {} });
  assert.equal(r.status, 200);
  p = await preview(nina);
  assert.equal(emailFor(p, 'Acme Corp').total_cents, 730000);
  const c = (await getJson(app.base, '/customers/cus_acme', nina)).body;
  assert.deepEqual(c.timeline.filter((n) => n.kind === 'pause').length, 2);
  assert.equal((await post('/customers/nope/pause', { cookie: nina, json: { reason: 'x' } })).status, 404);
});

test('promises over HTTP: within 30 days only; the preview skips it; members can record them', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  let r = await post('/invoices/inv_1032/promise', { cookie: theo, json: { promise_date: '2026-11-15' } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /within 30 days/);
  r = await post('/invoices/inv_1032/promise', { cookie: theo, json: { promise_date: '2026-10-14' } });
  assert.equal(r.status, 400);
  r = await post('/invoices/inv_1032/promise', { cookie: theo, json: { promise_date: '2026-10-23', note: 'Email from AP' } });
  assert.equal(r.status, 200);
  const p = await preview(theo);
  assert.equal(p.skipped.find((s) => s.number === 'INV-1032').reason, 'Promised to pay by Oct 23');
  assert.equal((await getJson(app.base, '/?filter=promised', theo)).body.invoices.map((i) => i.number).sort().join(), 'INV-1032,INV-1035');
});

test('actions need sign-in, refuse unknown invoices, and refuse cross-site posts', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  for (const path of ['/invoices/inv_1032/payments', '/invoices/inv_1032/promise', '/invoices/inv_1032/dispute',
    '/invoices/inv_1032/resolve-dispute', '/invoices/inv_1032/notes', '/invoices/inv_1032/write-off', '/customers/cus_acme/pause', '/customers/cus_acme/resume']) {
    assert.equal((await post(path, { json: {} })).status, 401, path);
  }
  assert.equal((await getJson(app.base, '/calls')).status, 401);
  assert.equal((await post('/invoices/nope/payments', { cookie: theo, json: { amount: '1' } })).status, 404);
  assert.equal((await post('/invoices/nope/notes', { cookie: theo, accept: 'text/html', form: { text: 'x' } })).status, 404);
  const xs = await post('/invoices/inv_1032/payments', { cookie: theo, json: { amount: '1' }, headers: { Origin: 'http://evil.example' } });
  assert.equal(xs.status, 403);
  assert.equal((await getJson(app.base, '/invoices/inv_1032', theo)).body.balance_cents, 250000);
  // A payment in the future, and a note of an unknown kind, are refused.
  assert.equal((await post('/invoices/inv_1032/payments', { cookie: theo, json: { amount: '1', date: '2026-10-16' } })).status, 400);
  assert.equal((await post('/invoices/inv_1032/notes', { cookie: theo, json: { kind: 'dispute', text: 'x' } })).status, 400);
});

test('Run now also marks broken promises before the run', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  await setClock('2026-10-21', '09:30');
  const r = await post('/run', { cookie: maya, json: {} });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(j.run.sent.some((e) => e.customer === 'Kestrel Schools' && e.step === '14 days overdue'));
  const out = (await getJson(app.base, '/outbox', maya)).body.notifications;
  assert.equal(out.filter((n) => n.kind === 'promise_broken').length, 1);
});
