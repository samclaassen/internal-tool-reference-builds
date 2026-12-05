import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, signInAs, getJson, SAMPLE_CSV } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

const post = (path, { cookie, json, form, text, accept = 'application/json', type } = {}) => {
  const headers = { Accept: accept };
  if (cookie) headers.Cookie = cookie;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  if (text != null) { headers['Content-Type'] = type || 'text/csv'; body = text; }
  return fetch(`${app.base}${path}`, { method: 'POST', headers, body, redirect: 'manual' });
};

test('dev reset sets the clock to Thu Oct 15 2026 and reloads the seed', async () => {
  const res = await post('/dev/reset');
  assert.equal(res.status, 200);
  const state = await res.json();
  assert.equal(state.today, '2026-10-15');
  assert.equal(state.local_time, '10:00');
  assert.deepEqual(state.people.map((p) => p.name), ['Maya Ortiz', 'Nina Shah', 'Theo Park']);
});

test('signed out, pages redirect to sign-in and JSON requests get 401', async () => {
  const html = await fetch(`${app.base}/`, { redirect: 'manual' });
  assert.equal(html.status, 303);
  assert.equal(html.headers.get('location'), '/signin');
  assert.equal((await getJson(app.base, '/aging')).status, 401);
  assert.equal((await post('/import/apply', { text: SAMPLE_CSV })).status, 401);
});

test('a signed-in email must match an active Person on the company domain', async () => {
  for (const email of ['stranger@gmail.com', 'bob@northwind.example', 'maya@northwind.example.evil.com', '']) {
    const res = await post('/signin', { form: { email }, accept: 'text/html' });
    assert.equal(res.status, 403, email);
    assert.match(await res.text(), /Ask the finance lead to add you\./);
  }
  const ok = await post('/signin', { form: { email: 'Theo@Northwind.example' }, accept: 'text/html' });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('set-cookie'), /ir_session=/);
});

test('a deactivated person is signed out at once', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_nina');
  assert.equal((await getJson(app.base, '/', cookie)).status, 200);
  app.db.exec("UPDATE person SET active = 0 WHERE id = 'per_nina'");
  assert.equal((await getJson(app.base, '/', cookie)).status, 401);
  const res = await post('/signin', { form: { email: 'nina@northwind.example' }, accept: 'text/html' });
  assert.equal(res.status, 403);
  await post('/dev/reset');
});

test('a forged session cookie is ignored', async () => {
  const r = await getJson(app.base, '/', 'ir_session=per_maya.1.forged');
  assert.equal(r.status, 401);
});

test('acceptance: Invoices shows seven open invoices, $31,800 total, $20,500 overdue', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_theo');
  const r = await getJson(app.base, '/', cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.all_totals, { count: 7, total_cents: 3180000, overdue_cents: 2050000 });
  const page = await (await fetch(`${app.base}/`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /data-testid="open-total">\$31,800\.00</);
  assert.match(page, /data-testid="overdue-total">\$20,500\.00</);
  assert.match(page, /Promised by Oct 20/);
  assert.match(page, /Customer paused/);
  // Filters
  const f = async (name) => (await getJson(app.base, `/?filter=${name}`, cookie)).body.invoices.map((i) => i.number);
  assert.deepEqual(await f('overdue'), ['INV-1025', 'INV-1029', 'INV-1035', 'INV-1037', 'INV-1032']);
  assert.deepEqual(await f('promised'), ['INV-1035']);
  assert.deepEqual(await f('disputed'), []);
  assert.deepEqual(await f('not_in_import'), []);
});

test('acceptance: aging report', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_nina');
  const r = await getJson(app.base, '/aging', cookie);
  assert.deepEqual(Object.fromEntries(r.body.buckets.map((b) => [b.label, b.cents])), {
    'Not yet due': 1130000, '1 to 30 days': 1960000, '31 to 60 days': 90000, '61 to 90 days': 0, 'Over 90 days': 0,
  });
  const page = await (await fetch(`${app.base}/aging`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /Not yet due<\/td><td class="num">2<\/td><td class="num">\$11,300\.00/);
});

test('invoice and customer pages render for members (read-only)', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_theo');
  for (const path of ['/invoices/inv_1025', '/invoices/inv_1035', '/customers', '/customers/cus_harbor', '/customers/cus_olsen']) {
    const res = await fetch(`${app.base}${path}`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200, path);
  }
  const inv = await getJson(app.base, '/invoices/inv_1025', cookie);
  assert.equal(inv.body.reminders.length, 5);
  const page = await (await fetch(`${app.base}/invoices/inv_1025`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /Final notice<\/td><td>Sep 30, 2026/);
  // Phase 1 had no actions here. Since Phase 3 a member sees the invoice actions,
  // but never the admin-only write-off form.
  assert.doesNotMatch(page, /<form[^>]*action="\/invoices\/[^"]*\/write-off"/);
  const harbor = await (await fetch(`${app.base}/customers/cus_harbor`, { headers: { Cookie: cookie } })).text();
  assert.match(harbor, /disputing the September hours/);
  assert.equal((await getJson(app.base, '/invoices/nope', cookie)).status, 404);
});

test('acceptance: signed in as Theo, Import and Settings are not offered and direct requests are refused', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_theo');
  const page = await (await fetch(`${app.base}/`, { headers: { Cookie: cookie } })).text();
  assert.doesNotMatch(page, /href="\/import"/);
  assert.doesNotMatch(page, /href="\/settings"/);
  for (const path of ['/import', '/settings', '/import/runs/x']) {
    assert.equal((await fetch(`${app.base}${path}`, { headers: { Cookie: cookie } })).status, 403, path);
  }
  assert.equal((await post('/import/preview', { cookie, text: SAMPLE_CSV })).status, 403);
  assert.equal((await post('/import/apply', { cookie, text: SAMPLE_CSV })).status, 403);
  assert.equal((await post('/settings', { cookie, form: { company_name: 'Hacked' } })).status, 403);
  // Nothing changed.
  const maya = await signInAs(app.base, 'per_maya');
  assert.equal((await getJson(app.base, '/settings', maya)).body.company_name, 'Northwind Design');
  assert.equal((await getJson(app.base, '/', maya)).body.all_totals.total_cents, 3180000);
});

test('acceptance: Maya checks and imports the sample file', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_maya');
  const page = await (await fetch(`${app.base}/`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /href="\/import"/);
  assert.match(page, /href="\/settings"/);

  // Preview through a real multipart upload, as the browser form sends it.
  const fd = new FormData();
  fd.append('file', new Blob([SAMPLE_CSV], { type: 'text/csv' }), 'sample.csv');
  fd.append('csv', '');
  const prev = await fetch(`${app.base}/import/preview`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
  assert.equal(prev.status, 200);
  const html = await prev.text();
  assert.match(html, /data-testid="count-unchanged">5</);
  assert.match(html, /data-testid="count-updated">1</);
  assert.match(html, /data-testid="count-new">2</);
  assert.match(html, /data-testid="count-errors">1</);
  assert.match(html, /data-testid="count-missing">1</);
  assert.match(html, /Balance \$6,500\.00 to \$3,500\.00/);
  assert.match(html, /New customer Quill Studio/);
  assert.match(html, /Missing due_date/);
  assert.match(html, /INV-1032/);
  // Still nothing changed.
  assert.equal((await getJson(app.base, '/', cookie)).body.all_totals.total_cents, 3180000);

  // Press Import (the hidden form fields from the preview).
  const csvB64 = /name="csv_b64" value="([^"]+)"/.exec(html)[1];
  const applied = await post('/import/apply', { cookie, form: { csv_b64: csvB64, file_name: 'sample.csv' }, accept: 'text/html' });
  assert.equal(applied.status, 303);
  assert.match(applied.headers.get('location'), /^\/import\/runs\/imp_/);
  const result = await fetch(`${app.base}${applied.headers.get('location')}`, { headers: { Cookie: cookie } });
  assert.equal(result.status, 200);
  const totals = (await getJson(app.base, '/', cookie)).body.all_totals;
  assert.equal(totals.total_cents, 3250000);
  assert.deepEqual((await getJson(app.base, '/?filter=not_in_import', cookie)).body.invoices.map((i) => i.number), ['INV-1032']);
  const runs = (await getJson(app.base, '/import', cookie)).body.runs;
  assert.equal(runs.length, 1);
});

test('settings: admin can save; invalid values and the sending switch are refused', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_maya');
  const bad = await post('/settings', { cookie, form: { company_name: 'Northwind Design', from_name: 'Northwind Design', from_email: 'nope', reply_to: 'accounts@northwind.example', time_zone: 'Mars/Base' } });
  assert.equal(bad.status, 400);
  const errs = (await bad.json()).errors;
  assert.ok(errs.from_email && errs.time_zone);
  const sw = await post('/settings', { cookie, form: { sending_enabled: '1' } });
  assert.equal(sw.status, 400);
  const ok = await post('/settings', { cookie, form: { company_name: 'Northwind Design Co', from_name: 'Northwind Design', from_email: 'accounts@northwind.example', reply_to: 'accounts@northwind.example', time_zone: 'America/New_York' } });
  assert.equal(ok.status, 200);
  const s = (await getJson(app.base, '/settings', cookie)).body;
  assert.equal(s.company_name, 'Northwind Design Co');
  assert.equal(s.sending_enabled, 0);
  await post('/dev/reset');
});

test('dev clock: move by days, set date and time, back to real time', async () => {
  await post('/dev/reset');
  let s = await (await post('/dev/clock', { json: { days: 2 } })).json();
  assert.equal(s.today, '2026-10-17');
  assert.equal(s.local_time, '10:00');
  s = await (await post('/dev/clock', { form: { date: '2026-10-19', time: '09:15' } })).json();
  assert.equal(s.today, '2026-10-19');
  assert.equal(s.local_time, '09:15');
  const cookie = await signInAs(app.base, 'per_maya');
  // On Oct 19, INV-1041 (due Oct 18) is overdue.
  const t = (await getJson(app.base, '/', cookie)).body.all_totals;
  assert.equal(t.overdue_cents, 2050000 + 480000);
  assert.equal((await post('/dev/clock', { json: { days: 'x' } })).status, 400);
  assert.equal((await post('/dev/clock', { json: { date: '2026-02-30' } })).status, 400);
  s = await (await post('/dev/clock', { json: { real: true } })).json();
  assert.equal(s.offset_ms, 0);
  await post('/dev/reset');
});

test('the dev bar is shown in development', async () => {
  await post('/dev/reset');
  const cookie = await signInAs(app.base, 'per_maya');
  const page = await (await fetch(`${app.base}/`, { headers: { Cookie: cookie } })).text();
  assert.match(page, /action="\/dev\/sign-in-as"/);
  assert.match(page, /action="\/dev\/clock"/);
  assert.match(page, /action="\/dev\/reset"/);
  assert.match(page, /Thu, Oct 15, 2026 10:00/);
});

test('cross-site form posts are refused', async () => {
  const cookie = await signInAs(app.base, 'per_maya');
  const res = await fetch(`${app.base}/settings`, {
    method: 'POST', redirect: 'manual',
    headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'company_name=Evil',
  });
  assert.equal(res.status, 403);
});

test('production: no dev controls, no clock offset, sign-in through the proxy header', async () => {
  const prod = await startApp({ dev: false, authHeader: 'x-forwarded-email' });
  try {
    for (const p of ['/dev/reset', '/dev/clock', '/dev/sign-in-as', '/signin']) {
      assert.equal((await fetch(`${prod.base}${p}`, { method: 'POST', redirect: 'manual' })).status, 404, p);
    }
    assert.equal((await fetch(`${prod.base}/dev/state`)).status, 404);
    const theo = { 'x-forwarded-email': 'theo@northwind.example' };
    const page = await fetch(`${prod.base}/`, { headers: theo });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.doesNotMatch(html, /devbar"/);
    assert.doesNotMatch(html, /\/dev\//);
    assert.equal((await fetch(`${prod.base}/import`, { headers: theo })).status, 403);
    const stranger = await fetch(`${prod.base}/`, { headers: { 'x-forwarded-email': 'someone@gmail.com' } });
    assert.equal(stranger.status, 403);
    assert.match(await stranger.text(), /Ask the finance lead to add you\./);
    assert.equal((await fetch(`${prod.base}/import`, { headers: { 'x-forwarded-email': 'maya@northwind.example' } })).status, 200);
    assert.equal(prod.db.prepare('SELECT COUNT(*) AS n FROM dev_clock').get().n, 0);
  } finally {
    await prod.close();
  }
});
