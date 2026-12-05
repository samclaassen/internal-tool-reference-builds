// Phase 3 over HTTP: Subscribe, Manage subscription, Subscribers, Outbox, /history.atom and
// /api/v1/status.json, following the Phase 3 acceptance checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, get, post, signInAs } from './helpers.js';

const outbox = (app, where = '1 = 1', ...args) => app.db.prepare(`SELECT * FROM notifications WHERE ${where} ORDER BY rowid`).all(...args);
const linkIn = (body, re) => (body.match(re) || [])[0];

async function subscribeAs(app, ip, data) {
  return fetch(app.base + '/subscribe', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
    body: new URLSearchParams(data).toString(),
  });
}

async function publishApi(app, owen, title, notify = true) {
  const res = await post(
    app.base,
    '/admin/incidents',
    { intent: 'publish', title, impact: 'minor', status: 'investigating', message: 'We are investigating errors on API requests.', comp_cmp_api: 'partial_outage', ...(notify ? { notify: '1' } : {}) },
    owen,
  );
  assert.equal(res.status, 303);
  return res.headers.get('location').split('/').pop();
}

test('Phase 3 acceptance checks 1 to 4 over HTTP', async (t) => {
  const app = await startTestServer({ TRUST_PROXY: '1' });
  t.after(() => app.close());
  const owen = await signInAs(app.base, 'tm_owen');

  // 1. Subscribing new@example.com to API only puts a confirmation email in the outbox.
  const before = outbox(app).length;
  const res = await subscribeAs(app, '203.0.113.1', { email: 'new@example.com', components: 'cmp_api', website: '' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/subscribe?sent=1');
  const added = outbox(app).slice(before);
  assert.equal(added.length, 1);
  assert.equal(added[0].kind, 'subscribe_confirm');
  assert.equal(added[0].to_email, 'new@example.com');
  assert.equal(added[0].subject, 'Confirm your subscription to Larkspur status');
  assert.equal(added[0].status, 'logged', 'no provider configured: logged');

  // The Outbox screen shows recipient, subject and body with clickable links.
  const ob = await (await get(app.base, '/admin/outbox', owen)).text();
  assert.match(ob, /<span class="email-to">new@example\.com<\/span>/);
  assert.match(ob, /<span class="email-subject">Confirm your subscription to Larkspur status<\/span>/);
  const confirmHref = linkIn(ob, /href="http:\/\/127\.0\.0\.1:\d+\/subscribe\/confirm\/[\w.]+"/);
  assert.ok(confirmHref, 'confirmation link is clickable in the outbox');
  assert.match(ob, /List-Unsubscribe:<\/strong> <span class="email-header" data-header="List-Unsubscribe">&lt;http:\/\/127\.0\.0\.1:\d+\/unsubscribe\/[0-9a-f]+&gt;/);

  // Publishing an API incident before she confirms emails sam, lee and ana only.
  const n1 = await publishApi(app, owen, 'Elevated API error rates');
  assert.equal(n1, 'INC-0015');
  const first = outbox(app, "subject = '[Larkspur status] Investigating: Elevated API error rates'").map((n) => n.to_email).sort();
  assert.deepEqual(first, ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);

  // She confirms from the link in the outbox; the next update also emails her.
  const confirmUrl = confirmHref.slice(6, -1);
  const confirmed = await fetch(confirmUrl);
  assert.equal(confirmed.status, 200);
  assert.match(await confirmed.text(), /You're subscribed[\s\S]*class="subscription-components">API</);
  const upd = await post(app.base, '/admin/incidents/INC-0015/updates', { status: 'identified', message: 'We found the cause and are fixing it.', notify: '1' }, owen);
  assert.equal(upd.status, 303);
  const second = outbox(app, "subject = '[Larkspur status] Identified: Elevated API error rates'").map((n) => n.to_email).sort();
  assert.deepEqual(second, ['ana@studio.example', 'lee@agency.example', 'new@example.com', 'sam@clientco.example']);

  // 2. An Email delivery incident emails sam, ana and jo, not lee or max.
  await post(
    app.base,
    '/admin/incidents',
    { intent: 'publish', title: 'Invoice emails delayed', impact: 'minor', status: 'investigating', message: 'Invoice emails are delayed. We are on it.', comp_cmp_email_delivery: 'partial_outage', notify: '1' },
    owen,
  );
  const delivery = outbox(app, "subject = '[Larkspur status] Investigating: Invoice emails delayed'").map((n) => n.to_email).sort();
  assert.deepEqual(delivery, ['ana@studio.example', 'jo@freelance.example', 'sam@clientco.example']);

  // 3. An update posted with notify off sends no email.
  const count = outbox(app).length;
  await post(app.base, '/admin/incidents/INC-0015/updates', { status: 'monitoring', message: 'A fix is in place and we are monitoring.' }, owen);
  assert.equal(app.db.prepare("SELECT status FROM incidents WHERE number = 'INC-0015'").get().status, 'monitoring');
  assert.equal(outbox(app).length, count);

  // 4. The unsubscribe link in an email works in one click, and that address gets nothing afterwards.
  const joMail = outbox(app, "to_email = 'jo@freelance.example' AND kind = 'incident_update'")[0];
  const unsub = linkIn(joMail.body, /http:\/\/\S+\/unsubscribe\/[0-9a-f]+/);
  const u = await fetch(unsub);
  assert.equal(u.status, 200);
  assert.match(await u.text(), /You're unsubscribed/);
  await post(app.base, '/admin/incidents/INC-0016/resolve', { message: 'This incident has been resolved.', notify: '1' }, owen);
  const resolved = outbox(app, "subject = '[Larkspur status] Resolved: Invoice emails delayed'").map((n) => n.to_email).sort();
  assert.deepEqual(resolved, ['ana@studio.example', 'sam@clientco.example']);
  assert.equal(outbox(app, "to_email = 'jo@freelance.example' AND rowid > (SELECT rowid FROM notifications WHERE id = ?)", joMail.id).length, 0);
});

test('acceptance 5: a sixth subscribe attempt from the same IP within an hour is refused; honeypot', async (t) => {
  const app = await startTestServer({ TRUST_PROXY: '1' });
  t.after(() => app.close());
  // A filled-in honeypot looks like success but creates nothing (it still counts as an attempt).
  const hp = await subscribeAs(app, '198.51.100.7', { email: 'bot@example.com', all_components: '1', website: 'http://spam.example' });
  assert.equal(hp.status, 303);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'bot@example.com'").get().n, 0);
  assert.equal(outbox(app, "to_email = 'bot@example.com'").length, 0);
  for (let i = 2; i <= 5; i++) {
    const r = await subscribeAs(app, '198.51.100.7', { email: `p${i}@example.com`, all_components: '1' });
    assert.equal(r.status, 303, `attempt ${i}`);
  }
  const sixth = await subscribeAs(app, '198.51.100.7', { email: 'p6@example.com', all_components: '1' });
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers.get('retry-after')) > 0);
  assert.match(await sixth.text(), /<main>[\s\S]*class="alert"[^>]*>Too many subscribe attempts/);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'p6@example.com'").get().n, 0);
  // Another address is fine, and an hour later (app clock) this one is fine again.
  assert.equal((await subscribeAs(app, '198.51.100.8', { email: 'p7@example.com', all_components: '1' })).status, 303);
  await post(app.base, '/dev/clock/advance', { minutes: '60', return_to: '/' });
  assert.equal((await subscribeAs(app, '198.51.100.7', { email: 'p6@example.com', all_components: '1' })).status, 303);
});

test('subscribe form: page, validation errors keep the input, no duplicates, works without JavaScript', async (t) => {
  const app = await startTestServer({ TRUST_PROXY: '1' });
  t.after(() => app.close());
  const page = await (await get(app.base, '/subscribe')).text();
  assert.match(page, /<form method="post" action="\/subscribe"/);
  assert.match(page, /name="all_components" value="1"/);
  for (const c of ['cmp_dashboard', 'cmp_api', 'cmp_webhooks', 'cmp_email_delivery', 'cmp_payments']) assert.match(page, new RegExp(`name="components" value="${c}"`));
  assert.match(page, /<div class="hp" aria-hidden="true">[\s\S]*name="website" tabindex="-1"/);
  const home = await (await get(app.base, '/')).text();
  assert.match(home, /id="subscribe"[\s\S]*action="\/subscribe"/);

  const noChoice = await subscribeAs(app, '192.0.2.1', { email: 'x@example.com' });
  assert.equal(noChoice.status, 303);
  assert.match(noChoice.headers.get('location'), /^\/subscribe\?prefill=1&email=x%40example\.com/);
  const flash = noChoice.headers.getSetCookie().find((c) => c.startsWith('sp_flash='));
  assert.match(Buffer.from(flash.split(';')[0].slice(9), 'base64url').toString(), /Choose at least one component/);
  const badEmail = await subscribeAs(app, '192.0.2.1', { email: 'nope', all_components: '1' });
  assert.match(badEmail.headers.get('location'), /^\/subscribe\?prefill=1/);

  await subscribeAs(app, '192.0.2.1', { email: 'dup@example.com', all_components: '1' });
  await subscribeAs(app, '192.0.2.1', { email: 'DUP@example.com', all_components: '1' });
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'dup@example.com'").get().n, 1);
  assert.equal(outbox(app, "to_email = 'dup@example.com' AND kind = 'subscribe_confirm'").length, 2);
});

test('manage subscription page: change components, unsubscribe, subscribe again; bad links refused', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const lee = app.db.prepare("SELECT * FROM subscribers WHERE email = 'lee@agency.example'").get();
  const page = await (await get(app.base, `/subscription/${lee.manage_token}`)).text();
  assert.match(page, /lee@agency\.example/);
  assert.match(page, /class="subscription-components">API, Webhooks</);
  const save = await post(app.base, `/subscription/${lee.manage_token}`, { action: 'update', components: 'cmp_payments' });
  assert.equal(save.status, 303);
  assert.equal(app.db.prepare('SELECT component_ids FROM subscribers WHERE id = ?').get(lee.id).component_ids, '["cmp_payments"]');
  const un = await post(app.base, `/subscription/${lee.manage_token}`, { action: 'unsubscribe' });
  assert.equal(un.status, 303);
  assert.ok(app.db.prepare('SELECT unsubscribed_at FROM subscribers WHERE id = ?').get(lee.id).unsubscribed_at);
  assert.match(await (await get(app.base, `/subscription/${lee.manage_token}`)).text(), /data-state="unsubscribed"/);
  await post(app.base, `/subscription/${lee.manage_token}`, { action: 'resubscribe' });
  assert.equal(app.db.prepare('SELECT unsubscribed_at FROM subscribers WHERE id = ?').get(lee.id).unsubscribed_at, null);
  // RFC 8058 one-click POST from a mail app.
  const oneClick = await fetch(`${app.base}/unsubscribe/${lee.manage_token}`, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(oneClick.status, 200);
  assert.ok(app.db.prepare('SELECT unsubscribed_at FROM subscribers WHERE id = ?').get(lee.id).unsubscribed_at);

  assert.equal((await get(app.base, '/subscription/0000')).status, 404);
  assert.equal((await get(app.base, '/unsubscribe/0000')).status, 404);
  assert.equal((await get(app.base, '/subscribe/confirm/abc.def')).status, 404);
  // max's seeded link is a day old; 7 days later it has expired.
  const max = app.db.prepare("SELECT confirm_token FROM subscribers WHERE email = 'max@pending.example'").get();
  await post(app.base, '/dev/clock/advance', { minutes: String(7 * 1440), return_to: '/' });
  const expired = await get(app.base, `/subscribe/confirm/${max.confirm_token}`);
  assert.equal(expired.status, 410);
  assert.match(await expired.text(), /class="alert"[^>]*>Confirmation links work for 7 days/);
});

test('Subscribers screen: admins only; search, CSV export, remove', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const owen = await signInAs(app.base, 'tm_owen');
  const nadia = await signInAs(app.base, 'tm_nadia');
  assert.equal((await get(app.base, '/admin/subscribers', owen)).status, 403);
  assert.equal((await get(app.base, '/admin/subscribers.csv', owen)).status, 403);
  const ana = app.db.prepare("SELECT id FROM subscribers WHERE email = 'ana@studio.example'").get();
  assert.equal((await post(app.base, `/admin/subscribers/${ana.id}/remove`, {}, owen)).status, 403);
  assert.match(await (await get(app.base, '/admin', owen)).text(), /href="\/admin\/outbox"/);
  assert.doesNotMatch(await (await get(app.base, '/admin', owen)).text(), /href="\/admin\/subscribers"/);
  assert.equal((await get(app.base, '/admin/subscribers')).status, 303, 'signed out: sign in first');

  const list = await (await get(app.base, '/admin/subscribers?q=lee', nadia)).text();
  assert.match(list, /data-email="lee@agency\.example"/);
  assert.doesNotMatch(list, /data-email="sam@clientco\.example"/);
  const pending = await (await get(app.base, '/admin/subscribers?state=pending', nadia)).text();
  assert.match(pending, /data-email="max@pending\.example"/);
  assert.doesNotMatch(pending, /data-email="ana@studio\.example"/);
  const csvRes = await get(app.base, '/admin/subscribers.csv', nadia);
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type'), /text\/csv/);
  const csv = await csvRes.text();
  assert.match(csv, /^"email","status","components"/);
  assert.match(csv, /"lee@agency\.example","confirmed","API; Webhooks"/);
  assert.match(csv, /"max@pending\.example","pending","All components"/);
  const rm = await post(app.base, `/admin/subscribers/${ana.id}/remove`, {}, nadia);
  assert.equal(rm.status, 303);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'ana@studio.example'").get().n, 0);
  assert.match(await (await get(app.base, '/admin/activity?area=subscriber', nadia)).text(), /Removed subscriber ana@studio\.example/);
});

test('Outbox screen: team only; team sign-in links are hidden from other members', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  assert.equal((await get(app.base, '/admin/outbox')).status, 303);
  await post(app.base, '/sign-in', { email: 'nadia@larkspur.example', next: '/admin' });
  const owen = await signInAs(app.base, 'tm_owen');
  const html = await (await get(app.base, '/admin/outbox?kind=team_sign_in', owen)).text();
  assert.match(html, /nadia@larkspur\.example/);
  assert.match(html, /sign-in link hidden/);
  assert.doesNotMatch(html, /sign-in\/verify\?token=/);
  const seedMail = await (await get(app.base, '/admin/outbox?kind=maintenance_scheduled', owen)).text();
  assert.match(seedMail, /Scheduled maintenance: Database upgrade/);
  assert.match(seedMail, /href="http:\/\/[^"]+\/unsubscribe\/[0-9a-f]+"/);
});

test('acceptance 6: /history.atom and /api/v1/status.json, with no drafts and no subscriber data', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const owen = await signInAs(app.base, 'tm_owen');
  // An open incident with a latest update (INC-0015), and a draft (INC-0016) that must not appear anywhere public.
  assert.equal(await publishApi(app, owen, 'Elevated API error rates'), 'INC-0015');
  await post(app.base, '/admin/incidents', { intent: 'draft', title: 'Secret draft incident', impact: 'minor', status: 'investigating', message: 'Draft text that is not public.', comp_cmp_payments: 'major_outage' }, owen);
  assert.equal(app.db.prepare("SELECT status FROM incidents WHERE number = 'INC-0016'").get().status, 'draft');

  const atomRes = await get(app.base, '/history.atom');
  assert.equal(atomRes.status, 200);
  assert.match(atomRes.headers.get('content-type'), /application\/atom\+xml/);
  const atom = await atomRes.text();
  assert.match(atom, /^<\?xml version="1\.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.match(atom, /<title>Resolved: API errors for some requests \(INC-0013\)<\/title>/);
  assert.match(atom, /<title>Resolved: Invoice emails delayed \(INC-0014\)<\/title>/);
  assert.match(atom, /<title>Investigating: Elevated API error rates \(INC-0015\)<\/title>/);
  assert.match(atom, /<title>Scheduled: Database upgrade \(M-0003\)<\/title>/);
  assert.match(atom, /<id>http:\/\/127\.0\.0\.1:\d+\/incidents\/INC-0013<\/id>/);
  assert.equal((atom.match(/<entry>/g) || []).length, 4);
  for (const banned of ['Secret draft', 'INC-0016', '@clientco', '@larkspur.example', 'Owen', 'Nadia', 'Ivy', 'subscription/', 'automation_token']) {
    assert.ok(!atom.includes(banned), `feed must not include ${banned}`);
  }
  // The entry is updated whenever a new update is posted, with the latest status in the title.
  await post(app.base, '/dev/clock/advance', { minutes: '10', return_to: '/' });
  await post(app.base, '/admin/incidents/INC-0015/updates', { status: 'identified', message: 'We found the cause and are fixing it.', comp_cmp_api: 'major_outage' }, owen);
  const atom2 = await (await get(app.base, '/history.atom')).text();
  assert.match(atom2, /<entry>\s*<id>[^<]+INC-0015<\/id>\s*<title>Identified: Elevated API error rates \(INC-0015\)<\/title>/, 'newest entry first');
  const upd = app.db.prepare("SELECT published_at FROM incident_updates WHERE status = 'identified' AND message LIKE 'We found%'").get().published_at;
  assert.ok(atom2.includes(`<updated>${upd}</updated>`));

  const jsonRes = await get(app.base, '/api/v1/status.json');
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.headers.get('access-control-allow-origin'), '*');
  assert.match(jsonRes.headers.get('content-type'), /application\/json/);
  const text = await jsonRes.text();
  const data = JSON.parse(text);
  assert.equal(data.page.name, 'Larkspur status');
  assert.equal(data.overall_status, 'major_outage');
  assert.equal(data.banner, 'Major outage');
  assert.deepEqual(
    data.components.map((c) => [c.name, c.group, c.status]),
    [
      ['Dashboard', 'App', 'operational'],
      ['API', 'App', 'major_outage'],
      ['Webhooks', 'App', 'operational'],
      ['Email delivery', 'Delivery', 'operational'],
      ['Payments', 'Delivery', 'operational'],
    ],
  );
  assert.equal(data.open_incidents.length, 1);
  assert.equal(data.open_incidents[0].number, 'INC-0015');
  assert.equal(data.open_incidents[0].latest_update.status, 'identified');
  assert.equal(data.open_incidents[0].latest_update.message, 'We found the cause and are fixing it.');
  assert.deepEqual(data.open_incidents[0].components, ['API']);
  assert.equal(data.upcoming_maintenance.length, 1);
  assert.equal(data.upcoming_maintenance[0].number, 'M-0003');
  assert.deepEqual(data.upcoming_maintenance[0].components, ['Dashboard', 'API']);
  for (const banned of ['Secret draft', '@clientco', '@agency', '@larkspur.example', 'Owen', 'automation_token', 'manage_token', 'confirm_token', 'author']) {
    assert.ok(!text.includes(banned), `JSON must not include ${banned}`);
  }
  // Hidden components are left out.
  app.db.prepare("UPDATE components SET hidden = 1 WHERE id = 'cmp_webhooks'").run();
  const data2 = await (await get(app.base, '/api/v1/status.json')).json();
  assert.ok(!data2.components.some((c) => c.name === 'Webhooks'));
  // Preflight for cross-origin reads.
  const pre = await fetch(`${app.base}/api/v1/status.json`, { method: 'OPTIONS', headers: { origin: 'https://example.org', 'access-control-request-method': 'GET' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-methods'), /GET/);
});

test('feeds are cached for at most 30 seconds in production', async (t) => {
  const app = await startTestServer({ NODE_ENV: 'production' });
  t.after(() => app.close());
  for (const p of ['/history.atom', '/api/v1/status.json']) {
    const r = await get(app.base, p);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=30');
  }
  const manage = app.db.prepare("SELECT manage_token FROM subscribers WHERE email = 'sam@clientco.example'").get().manage_token;
  assert.equal((await get(app.base, `/subscription/${manage}`)).headers.get('cache-control'), 'no-store', 'personal pages are never cached');
});

test('maintenance emails over HTTP: moving the clock sends the reminder, started and completed emails', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const m = app.db.prepare("SELECT starts_at FROM maintenances WHERE number = 'M-0003'").get();
  const start = Date.parse(m.starts_at);
  const parts = (ms) => {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const o = Object.fromEntries(f.map((p) => [p.type, p.value]));
    return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` };
  };
  for (const ms of [start - 30 * 60000, start, start + 61 * 60000]) {
    await post(app.base, '/dev/clock', { ...parts(ms), return_to: '/' });
  }
  for (const subject of ['Starting in 1 hour: Database upgrade', 'Maintenance in progress: Database upgrade', 'Maintenance completed: Database upgrade']) {
    const to = outbox(app, 'subject = ?', `[Larkspur status] ${subject}`).map((n) => n.to_email).sort();
    assert.deepEqual(to, ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example'], subject);
  }
  assert.equal(outbox(app, "status = 'queued'").length, 0);
});
