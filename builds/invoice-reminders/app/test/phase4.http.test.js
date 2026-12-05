// Phase 4 over HTTP: the aging report by customer and its CSV, the reminders-sent
// report and its CSV, and who may see and export them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, signInAs, getJson } from './helpers.js';
import { parseCsv } from '../src/csv.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

const post = (path, { cookie, form } = {}) => {
  const h = { Accept: 'application/json' };
  if (cookie) h.Cookie = cookie;
  let body;
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  return fetch(`${app.base}${path}`, { method: 'POST', headers: h, body, redirect: 'manual' });
};
const page = async (path, cookie) => {
  const res = await fetch(`${app.base}${path}`, { headers: { Cookie: cookie }, redirect: 'manual' });
  return { status: res.status, text: await res.text() };
};
const download = async (path, cookie) => {
  const res = await fetch(`${app.base}${path}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  return { status: res.status, headers: res.headers, text, bytes, rows: res.status === 200 ? parseCsv(text).map((r) => r.fields) : null };
};

test('acceptance: aging by customer shows Bluebird $12,000 in 1 to 30 and Olsen $900 in 31 to 60; the CSV has the same rows and totals', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  const r = await getJson(app.base, '/aging?view=customer', theo);
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.body.customers.map((c) => [c.customer_name, c]));
  assert.equal(by['Bluebird Ltd'].buckets.d1_30, 1200000);
  assert.equal(by['Bluebird Ltd'].total_cents, 1200000);
  assert.equal(by['Olsen & Co'].buckets.d31_60, 90000);
  assert.equal(by['Olsen & Co'].total_cents, 90000);
  assert.deepEqual(r.body.totals.buckets, { not_due: 1130000, d1_30: 1960000, d31_60: 90000, d61_90: 0, over_90: 0 });
  assert.equal(r.body.totals.total_cents, 3180000);

  const html = (await page('/aging?view=customer', theo)).text;
  assert.match(html, /<tr data-customer="Bluebird Ltd">[\s\S]*?<td class="num" data-bucket="d1_30">\$12,000\.00<\/td>/);
  assert.match(html, /<tr data-customer="Olsen &amp; Co">[\s\S]*?<td class="num" data-bucket="d31_60">\$900\.00<\/td>/);
  assert.match(html, /<tr data-customer="Total">[\s\S]*?\$11,300\.00[\s\S]*?\$19,600\.00[\s\S]*?\$900\.00[\s\S]*?\$31,800\.00/);
  assert.match(html, /href="\/aging\/export\.csv"/);

  const csv = await download('/aging/export.csv', theo);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="aging-by-customer-2026-10-15\.csv"/);
  assert.deepEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'starts with a UTF-8 BOM for Excel');
  const [header, ...rows] = csv.rows;
  assert.deepEqual(header, ['customer', 'not_yet_due', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90_days', 'total']);
  // Same rows, in the same order, with the same amounts as the screen.
  assert.deepEqual(rows.map((x) => x[0]), [...r.body.customers.map((c) => c.customer_name), 'Total']);
  for (const c of r.body.customers) {
    const row = rows.find((x) => x[0] === c.customer_name);
    assert.deepEqual(row.slice(1), [...Object.values(c.buckets), c.total_cents].map((n) => (n / 100).toFixed(2)));
  }
  assert.deepEqual(rows.find((x) => x[0] === 'Bluebird Ltd'), ['Bluebird Ltd', '0.00', '12000.00', '0.00', '0.00', '0.00', '12000.00']);
  assert.deepEqual(rows.find((x) => x[0] === 'Olsen & Co'), ['Olsen & Co', '0.00', '0.00', '900.00', '0.00', '0.00', '900.00']);
  assert.deepEqual(rows.at(-1), ['Total', '11300.00', '19600.00', '900.00', '0.00', '0.00', '31800.00']);
});

test('the bucket summary is still at /aging, with tabs to the per-customer view and the export', async () => {
  await post('/dev/reset');
  const nina = await signInAs(app.base, 'per_nina');
  const r = await getJson(app.base, '/aging', nina);
  assert.equal(r.body.view, 'summary');
  assert.equal(r.body.total_cents, 3180000);
  const html = (await page('/aging', nina)).text;
  assert.match(html, /href="\/aging\?view=customer"/);
  assert.match(html, /href="\/aging\/export\.csv"/);
  // The CSV follows the data: a payment changes it.
  const pay = await fetch(`${app.base}/invoices/inv_1025/payments`, {
    method: 'POST', headers: { Cookie: nina, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: '900' }),
  });
  assert.equal(pay.status, 200);
  const csv = await download('/aging/export.csv', nina);
  assert.ok(!csv.rows.some((x) => x[0] === 'Olsen & Co'));
  assert.deepEqual(csv.rows.at(-1), ['Total', '11300.00', '19600.00', '0.00', '0.00', '0.00', '30900.00']);
});

test('acceptance: after today\'s run, reminders sent for this week lists the Acme and Bluebird emails, held, and exports as CSV', async () => {
  await post('/dev/reset');
  const maya = await signInAs(app.base, 'per_maya');
  let r = await getJson(app.base, '/reports/reminders', maya);
  assert.equal(r.status, 200);
  assert.equal(r.body.preset, 'this_week');
  assert.equal(r.body.from, '2026-10-12');
  assert.equal(r.body.to, '2026-10-18');
  assert.equal(r.body.emails.length, 0, 'nothing yet this week');

  const job = await post('/dev/run-job');
  assert.equal((await job.json()).daily_run, 'ran');

  r = await getJson(app.base, '/reports/reminders?range=this_week', maya);
  assert.deepEqual(r.body.emails.map((e) => e.customer_name), ['Acme Corp', 'Bluebird Ltd']);
  const [acme, bluebird] = r.body.emails;
  assert.deepEqual(acme.invoices.map((i) => i.number), ['INV-1032', 'INV-1041']);
  assert.equal(acme.step_name, '7 days overdue');
  assert.equal(acme.status, 'held');
  assert.equal(acme.to, 'ap@acme.example');
  assert.deepEqual(bluebird.invoices.map((i) => i.number), ['INV-1029']);
  assert.equal(bluebird.step_name, 'Final notice');
  assert.equal(bluebird.status, 'held');
  assert.deepEqual(r.body.totals, { emails: 2, invoices: 3, by_status: { held: 2 } });

  const html = (await page('/reports/reminders', maya)).text;
  assert.match(html, /<tr data-customer="Acme Corp">[\s\S]*?INV-1032[\s\S]*?INV-1041[\s\S]*?7 days overdue[\s\S]*?ap@acme\.example[\s\S]*?held/);
  assert.match(html, /<tr data-customer="Bluebird Ltd">[\s\S]*?INV-1029[\s\S]*?Final notice[\s\S]*?payables@bluebird\.example[\s\S]*?held/);
  assert.match(html, /href="\/reports\/reminders\/export\.csv\?from=2026-10-12&amp;to=2026-10-18"/);
  assert.match(html, /href="\/outbox\/ntf_/, 'an admin gets a link to the outbox');

  const csv = await download('/reports/reminders/export.csv?from=2026-10-12&to=2026-10-18', maya);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /filename="reminders-sent-2026-10-12-to-2026-10-18\.csv"/);
  assert.deepEqual(csv.rows, [
    ['date', 'customer', 'invoices', 'step', 'to', 'status', 'cc'],
    ['2026-10-15', 'Acme Corp', 'INV-1032; INV-1041', '7 days overdue', 'ap@acme.example', 'held', ''],
    ['2026-10-15', 'Bluebird Ltd', 'INV-1029', 'Final notice', 'payables@bluebird.example', 'held', 'nina@northwind.example'],
  ]);
  // Without a range the export uses this week too.
  assert.deepEqual((await download('/reports/reminders/export.csv', maya)).rows, csv.rows);
  // Running the job again adds nothing to the report.
  await post('/dev/run-job');
  assert.equal((await getJson(app.base, '/reports/reminders', maya)).body.emails.length, 2);
});

test('reminders sent: other ranges, and bad ranges are refused', async () => {
  await post('/dev/reset');
  const theo = await signInAs(app.base, 'per_theo');
  const r = await getJson(app.base, '/reports/reminders?from=2026-09-01&to=2026-10-14', theo);
  assert.equal(r.status, 200);
  // Seed history in the range: Olsen 3 (Sep 7, 14, 30), Bluebird 4 (Sep 14, 15, 22, 29), Acme 2 (Oct 5, 8).
  assert.equal(r.body.emails.length, 9);
  assert.ok(r.body.emails.every((e) => e.date >= '2026-09-01' && e.date <= '2026-10-14'));
  const lastWeek = await getJson(app.base, '/reports/reminders?range=last_week', theo);
  assert.equal(lastWeek.body.from, '2026-10-05');
  assert.deepEqual(lastWeek.body.emails.map((e) => [e.date, e.customer_name, e.step_name]), [
    ['2026-10-05', 'Acme Corp', 'Heads-up'], ['2026-10-08', 'Acme Corp', 'Due today'],
  ]);

  let bad = await getJson(app.base, '/reports/reminders?from=2026-10-20&to=2026-10-01', theo);
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /on or before/);
  bad = await getJson(app.base, '/reports/reminders?range=forever', theo);
  assert.equal(bad.status, 400);
  const badPage = await page('/reports/reminders?from=2026-02-30&to=2026-03-01', theo);
  assert.equal(badPage.status, 400);
  assert.match(badPage.text, /must be a real date/);
  const badCsv = await download('/reports/reminders/export.csv?from=nope', theo);
  assert.equal(badCsv.status, 400);
});

test('acceptance: signed in as Theo, both reports are visible and both exports work', async () => {
  await post('/dev/reset');
  await post('/dev/run-job');
  const theo = await signInAs(app.base, 'per_theo');
  const home = (await page('/', theo)).text;
  assert.match(home, /<a href="\/aging"[^>]*>Aging report<\/a>/);
  assert.match(home, /<a href="\/reports\/reminders"[^>]*>Reminders sent<\/a>/);

  for (const path of ['/aging', '/aging?view=customer', '/reports/reminders']) {
    const p = await page(path, theo);
    assert.equal(p.status, 200, path);
    assert.match(p.text, /Export CSV/, path);
  }
  const rem = (await page('/reports/reminders', theo)).text;
  assert.match(rem, /Acme Corp/);
  assert.doesNotMatch(rem, /href="\/outbox\//, 'a member gets no outbox links (the Outbox is admin-only)');
  assert.equal((await getJson(app.base, '/outbox', theo)).status, 403, 'the Outbox itself stays admin-only');

  const aging = await download('/aging/export.csv', theo);
  assert.equal(aging.status, 200);
  assert.equal(aging.rows.at(-1)[0], 'Total');
  const reminders = await download('/reports/reminders/export.csv', theo);
  assert.equal(reminders.status, 200);
  assert.equal(reminders.rows.length, 3);
});

test('signed out, the reports and exports are refused', async () => {
  await post('/dev/reset');
  for (const path of ['/aging?view=customer', '/aging/export.csv', '/reports/reminders', '/reports/reminders/export.csv']) {
    const r = await download(path);
    assert.ok([302, 303].includes(r.status), `${path} redirects to sign-in`);
    assert.equal(r.headers.get('location'), '/signin');
    assert.equal((await getJson(app.base, path)).status, 401, `${path} JSON`);
  }
});
