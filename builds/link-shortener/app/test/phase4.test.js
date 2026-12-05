'use strict';
// The Phase 4 acceptance checks, in order, from a fresh reset, over HTTP; plus
// the cron endpoint, the dev control, the Outbox screen and R8 by direct request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');
const JOBS = require('../src/jobs');
const L = require('../src/links');
const auth = require('../src/auth');
const { tzParts, toLocalInput, DAY_MS } = require('../src/time');
const { dayKey, addDays } = require('../src/reports');

const TZ = 'America/New_York';
const SECRET = 'test-cron-secret';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

function nextMondayKey(date) {
  const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(tzParts(date, TZ).weekday);
  return addDays(dayKey(date, TZ), 7 - idx);
}

const cron = (srv, headers = {}, method = 'POST') => fetch(`${srv.base}/api/cron/daily`, { method, headers })
  .then(async (r) => ({ status: r.status, json: await r.json() }));

const outboxRows = (text) => [...text.matchAll(/<tr data-kind="([^"]+)" data-to="([^"]+)">[\s\S]*?<summary data-subject>([^<]*)<\/summary>/g)]
  .map((m) => ({ kind: m[1], to: m[2], subject: decode(m[3]) }));

// Edit form fields for a stored link.
function formFor(link, csrf, extra = {}) {
  return {
    _csrf: csrf, title: link.title, slug: link.slug, base_url: link.base_url, utm_source: link.utm_source, utm_medium: link.utm_medium,
    campaign_id: link.campaign_id, utm_term: link.utm_term || '', utm_content: link.utm_content || '', expires_at: '', notes: link.notes,
    owner_id: link.owner_id, ...extra,
  };
}

test('HTTP: Phase 4 acceptance checks', async (t) => {
  const srv = await startServer({ trustProxy: true, cronSecret: SECRET });
  t.after(srv.close);
  const { app } = srv;
  const maya = srv.client();
  const chris = srv.client();
  let seedNow;

  await t.test('reset to seed data', async () => {
    assert.equal((await maya.post('/admin/dev/reset', { return_to: '/admin/links' })).status, 303);
    seedNow = app.clock.now();
    await maya.signInAs('usr_maya');
    await chris.signInAs('usr_chris');
  });

  await t.test('1. running the daily job emails Chris once that /q4-podcast expires in 3 days; running it again sends nothing more', async () => {
    const r = await maya.post('/admin/dev/run-daily-job', { return_to: '/admin/outbox' });
    assert.equal(r.status, 303);
    assert.equal(r.location, '/admin/outbox');
    const page = await maya.get('/admin/outbox');
    assert.match(page.text, /Daily job ran: 1 expiry reminder sent/);
    const expectedDate = JOBS.shortDate(seedNow.getTime() + 3 * DAY_MS, TZ, seedNow);
    const reminders = outboxRows(page.text).filter((x) => x.kind === 'expiry_reminder');
    assert.deepEqual(reminders, [{ kind: 'expiry_reminder', to: 'chris@northwind.example', subject: `go.northwind.example/q4-podcast expires on ${expectedDate}` }]);
    // Again, from the dev control and from the cron endpoint: nothing more.
    await maya.post('/admin/dev/run-daily-job', { return_to: '/admin/links' });
    const again = await cron(srv, { 'x-cron-secret': SECRET });
    assert.equal(again.status, 200);
    assert.equal(again.json.reminders.queued, 0);
    assert.equal(again.json.reminders.already_sent, 1);
    const after = outboxRows((await maya.get('/admin/outbox')).text).filter((x) => x.kind === 'expiry_reminder');
    assert.equal(after.length, 1);
    // Chris sees it in his Outbox too.
    assert.match((await chris.get('/admin/outbox?kind=expiry_reminder')).text, /q4-podcast expires on/);
  });

  await t.test('2. next Monday 08:00 team time: a digest for Maya and Chris with each link\'s counted clicks and scans, none for Sana', async () => {
    const monday = nextMondayKey(seedNow);
    // 07:59 is too early.
    await maya.post('/admin/dev/clock', { action: 'set', at: `${monday}T07:59`, return_to: '/admin/links' });
    assert.equal((await cron(srv, { authorization: `Bearer ${SECRET}` })).json.digests.queued, 0);
    await maya.post('/admin/dev/clock', { action: 'set', at: `${monday}T08:00`, return_to: '/admin/links' });
    assert.equal(toLocalInput(app.clock.now(), TZ), `${monday}T08:00`);
    const res = await cron(srv, { authorization: `Bearer ${SECRET}` });
    assert.equal(res.status, 200);
    assert.equal(res.json.digests.due, true);
    assert.equal(res.json.digests.week.from, addDays(monday, -7));
    assert.equal(res.json.digests.week.to, addDays(monday, -1));
    assert.equal(res.json.digests.queued, 2);
    const digests = outboxRows((await maya.get('/admin/outbox?kind=weekly_digest')).text);
    assert.deepEqual(digests.map((d) => d.to).sort(), ['chris@northwind.example', 'maya@northwind.example']);
    // Each link's counted clicks and scans for that week, from the clicks table.
    const w = JOBS.digestWindow(app.clock.now(), TZ);
    const counts = (id) => app.db.prepare(`SELECT coalesce(sum(kind = 'click'), 0) AS clicks, coalesce(sum(kind = 'scan'), 0) AS scans FROM clicks
      WHERE link_id = ? AND counted = 1 AND kind IN ('click', 'scan') AND at >= ? AND at < ?`).get(id, w.since, w.until);
    const body = (to) => app.db.prepare("SELECT body FROM notifications WHERE kind = 'weekly_digest' AND to_email = ?").get(to).body;
    const mayaBody = body('maya@northwind.example');
    for (const [id, slug] of [['lnk_spring', 'spring'], ['lnk_spring_li', 'spring-li']]) {
      const c = counts(id);
      assert.match(mayaBody, new RegExp(`^- go\\.northwind\\.example/${slug} \\(.*\\): ${c.clicks} clicks?$`, 'm'), slug);
    }
    const chrisBody = body('chris@northwind.example');
    const f = counts('lnk_flyer');
    if (f.clicks + f.scans) assert.match(chrisBody, new RegExp(`/flyer \\(.*\\): ${f.clicks} clicks?${f.scans ? `, ${f.scans} scans?` : ''}`));
    const p = counts('lnk_q4_podcast');
    if (p.clicks) assert.match(chrisBody, new RegExp(`/q4-podcast \\(.*\\): ${p.clicks} clicks?`));
    // The subject: "Your links last week: N links, N clicks".
    const mayaSubject = digests.find((d) => d.to === 'maya@northwind.example').subject;
    const mc = counts('lnk_spring').clicks + counts('lnk_spring_li').clicks;
    assert.equal(mayaSubject, `Your links last week: 2 links, ${mc} clicks`);
    // Running it again sends nothing more; Sana never gets one.
    assert.equal((await cron(srv, { 'x-cron-secret': SECRET })).json.digests.queued, 0);
    assert.equal(app.db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'weekly_digest'").get().n, 2);
    assert.equal(app.db.prepare("SELECT count(*) AS n FROM notifications WHERE to_email = 'sana@northwind.example'").get().n, 0);
  });

  await t.test('3. changing /flyer\'s destination to another domain asks for confirmation because it was scanned in the last 30 days', async () => {
    const csrf = await chris.csrf();
    const flyer = L.getLink(app.db, 'lnk_flyer');
    const scans = L.recentScans(app, 'lnk_flyer');
    assert.ok(scans > 0);
    // The live preview warns first.
    const pv = await chris.request('POST', '/admin/links/preview', { json: { ...formFor(flyer, csrf), base_url: 'https://events.example.org/demo', link_id: flyer.id }, headers: { 'x-csrf-token': csrf } });
    assert.match(JSON.parse(pv.text).warnings.join(' '), /This link is in a QR code that was scanned \d+ times in the last 30 days\./);
    // Saving asks for confirmation and changes nothing.
    const ask = await chris.post('/admin/links/lnk_flyer', formFor(flyer, csrf, { base_url: 'https://events.example.org/demo' }));
    assert.equal(ask.status, 409);
    assert.match(ask.text, new RegExp(`This link is in a QR code that was scanned ${scans} times in the last 30 days\\.`));
    assert.match(ask.text, /data-qr-confirm/);
    assert.match(ask.text, /Yes, change the destination/);
    assert.equal(L.getLink(app.db, 'lnk_flyer').destination_url, flyer.destination_url);
    // Confirming saves it, with history; the next scan goes there.
    const confirm = decode(/name="confirm_destination" value="([^"]+)"/.exec(ask.text)[1]);
    assert.equal(confirm, 'https://events.example.org/demo?utm_source=print&utm_medium=qr&utm_campaign=q4-launch');
    const ok = await chris.post('/admin/links/lnk_flyer', formFor(flyer, csrf, { base_url: 'https://events.example.org/demo', confirm_destination: confirm, intent: 'save' }));
    assert.equal(ok.status, 303);
    const history = await chris.get('/admin/links/lnk_flyer');
    assert.match(decode(history.text), /<td data-new><code>https:\/\/events\.example\.org\/demo\?utm_source=print/);
    const scan = await fetch(`${srv.base}/flyer?qr=1`, { redirect: 'manual', headers: { 'user-agent': BROWSER, 'x-forwarded-for': '203.0.113.40' } });
    assert.equal(scan.headers.get('location'), confirm);
    // A change on the same domain doesn't ask.
    const same = await chris.post('/admin/links/lnk_flyer', formFor(L.getLink(app.db, 'lnk_flyer'), csrf, { base_url: 'https://events.example.org/demo-2' }));
    assert.equal(same.status, 303);
  });

  await t.test('4. archiving /flyer makes it return the 404 page; links with counted clicks have no Delete; a direct delete is refused', async () => {
    const csrf = await chris.csrf();
    const page = await chris.get('/admin/links/lnk_flyer');
    assert.match(page.text, /data-archive/);
    assert.doesNotMatch(page.text, /data-delete/);
    assert.match(page.text, /can be archived but never deleted/);
    // Chris can't archive Maya's link.
    assert.equal((await chris.post('/admin/links/lnk_spring/archive', { _csrf: csrf })).status, 403);
    assert.doesNotMatch((await chris.get('/admin/links/lnk_spring')).text, /data-archive/);
    // Archive /flyer.
    const a = await chris.post('/admin/links/lnk_flyer/archive', { _csrf: csrf });
    assert.equal(a.status, 303);
    assert.equal(L.getLink(app.db, 'lnk_flyer').status, 'archived');
    for (const path of ['/flyer', '/flyer?qr=1', '/Flyer/']) {
      const r = await fetch(srv.base + path, { redirect: 'manual', headers: { 'user-agent': BROWSER } });
      assert.equal(r.status, 404, path);
      assert.match(await r.text(), /This link doesn't exist\./);
    }
    const archivedPage = await chris.get('/admin/links/lnk_flyer');
    assert.match(archivedPage.text, /data-restore/);
    assert.doesNotMatch(archivedPage.text, /data-delete/);
    // No Delete anywhere for links with counted clicks; direct requests are refused.
    const list = await maya.get('/admin/links');
    assert.doesNotMatch(list.text, /\/delete"/);
    for (const id of ['lnk_flyer', 'lnk_spring']) {
      const who = id === 'lnk_flyer' ? chris : maya;
      const tok = await who.csrf();
      const d = await who.post(`/admin/links/${id}/delete`, { _csrf: tok });
      assert.equal(d.status, 409, id);
      assert.match(d.text, /can be archived but never deleted/);
      const del = await who.request('DELETE', `/admin/links/${id}`, { headers: { 'x-csrf-token': tok } });
      assert.equal(del.status, 409);
      assert.ok(L.getLink(app.db, id), `${id} still exists`);
    }
    // Without the CSRF token, refused before anything else.
    assert.equal((await maya.request('DELETE', '/admin/links/lnk_spring')).status, 403);
  });

  await t.test('R8: a link that was never used can be deleted by its owner; restore brings an archived link back', async () => {
    const csrf = await chris.csrf();
    const r = await chris.post('/admin/links', { _csrf: csrf, title: 'Draft flyer v2', base_url: 'https://northwind.example/demo', utm_source: 'print', utm_medium: 'qr', campaign_id: 'cmp_q4_launch' });
    assert.equal(r.status, 303);
    const draft = app.db.prepare("SELECT * FROM links WHERE slug = 'draft-flyer-v2'").get();
    const page = await chris.get(`/admin/links/${draft.id}`);
    assert.match(page.text, /data-delete/);
    // Sana (a member) can't delete it.
    const sana = srv.client();
    await sana.signInAs('usr_sana');
    assert.equal((await sana.post(`/admin/links/${draft.id}/delete`, { _csrf: await sana.csrf() })).status, 403);
    const d = await chris.post(`/admin/links/${draft.id}/delete`, { _csrf: csrf });
    assert.equal(d.status, 303);
    assert.equal(L.getLink(app.db, draft.id), null);
    assert.equal((await fetch(`${srv.base}/draft-flyer-v2`, { redirect: 'manual' })).status, 404);
    // Restore /flyer: it redirects again.
    assert.equal((await chris.post('/admin/links/lnk_flyer/restore', { _csrf: csrf })).status, 303);
    const back = await fetch(`${srv.base}/flyer`, { redirect: 'manual', headers: { 'user-agent': BROWSER } });
    assert.equal(back.status, 302);
    const hist = L.listChanges(app.db, 'lnk_flyer').filter((c) => c.field === 'status').map((c) => `${c.old_value}->${c.new_value}`);
    assert.deepEqual(hist, ['active->archived', 'archived->active']);
  });
});

test('HTTP: the cron endpoint needs the CRON_SECRET header', async (t) => {
  const srv = await startServer({ cronSecret: SECRET });
  t.after(srv.close);
  assert.equal((await cron(srv)).status, 401);
  assert.equal((await cron(srv, { 'x-cron-secret': 'wrong' })).status, 401);
  assert.equal((await cron(srv, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal(srv.app.db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'expiry_reminder'").get().n, 0);
  // GET works too (Vercel Cron sends GET with "Authorization: Bearer").
  const ok = await cron(srv, { authorization: `Bearer ${SECRET}` }, 'GET');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.trigger, 'cron');
  assert.equal((await fetch(`${srv.base}/api/cron/daily`, { method: 'PUT', headers: { 'x-cron-secret': SECRET } })).status, 405);
  // /api is reserved, so no short link can hide it, and other /api paths are the 404 page.
  assert.equal((await fetch(`${srv.base}/api`, { redirect: 'manual' })).status, 404);
});

test('HTTP: with no CRON_SECRET set, the endpoint is off', async (t) => {
  const srv = await startServer({ cronSecret: '' });
  t.after(srv.close);
  const r = await cron(srv, { 'x-cron-secret': '' });
  assert.equal(r.status, 503);
  assert.match(r.json.error, /CRON_SECRET is not set/);
});

test('HTTP: "Run daily job now" is on every admin page in development, and absent in production', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const c = srv.client();
  assert.match((await c.get('/admin/sign-in')).text, /data-run-daily-job/);
  await c.signInAs('usr_maya');
  for (const p of ['/admin/links', '/admin/links/new', '/admin/links/lnk_spring', '/admin/links/lnk_spring/edit', '/admin/campaigns',
    '/admin/utm', '/admin/presets', '/admin/users', '/admin/settings', '/admin/outbox']) {
    const r = await c.get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.text, /<form method="post" action="\/admin\/dev\/run-daily-job"[\s\S]*?Run daily job now<\/button>/, p);
  }

  const prod = await startServer({ env: 'production', cronSecret: SECRET });
  t.after(prod.close);
  const pc = prod.client();
  assert.equal((await pc.post('/admin/dev/run-daily-job', {})).status, 404);
  pc.cookies.ls_session = auth.createSession(prod.app, 'usr_maya');
  const page = await pc.get('/admin/links');
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /Run daily job now/);
  // The cron endpoint works in production.
  assert.equal((await cron(prod, { 'x-cron-secret': SECRET })).status, 200);
});

test('HTTP: Outbox in production: admins see every email, members only their own; filters work', async (t) => {
  const srv = await startServer({ env: 'production', cronSecret: SECRET });
  t.after(srv.close);
  const { app } = srv;
  // Seed-day clock is real time in production; put an expiry 2 days out on /flyer so the job has a reminder for Chris.
  app.db.prepare("UPDATE links SET expires_at = ? WHERE id IN ('lnk_flyer', 'lnk_q4_podcast')").run(new Date(Date.now() + 2 * DAY_MS).toISOString());
  app.db.prepare("UPDATE links SET expires_at = ? WHERE id = 'lnk_spring'").run(new Date(Date.now() + 2 * DAY_MS).toISOString());
  await cron(srv, { 'x-cron-secret': SECRET });
  const maya = srv.client();
  maya.cookies.ls_session = auth.createSession(app, 'usr_maya');
  const chris = srv.client();
  chris.cookies.ls_session = auth.createSession(app, 'usr_chris');
  const all = outboxRows((await maya.get('/admin/outbox')).text);
  assert.deepEqual([...new Set(all.map((r) => r.to))].sort(), ['chris@northwind.example', 'maya@northwind.example']);
  const mine = await chris.get('/admin/outbox');
  assert.equal(mine.status, 200);
  assert.match(mine.text, /You see the emails sent to you/);
  const rows = outboxRows(mine.text);
  assert.ok(rows.length >= 2);
  assert.ok(rows.every((r) => r.to === 'chris@northwind.example'));
  // Filters.
  const f = outboxRows((await maya.get('/admin/outbox?q=spring')).text);
  assert.deepEqual(f.map((r) => r.subject.split(' ')[0]), ['go.northwind.example/spring']);
  assert.equal(outboxRows((await maya.get('/admin/outbox?status=failed')).text).length, 0);
  assert.equal(outboxRows((await maya.get('/admin/outbox?kind=weekly_digest')).text).length, 0);
  // Outbox is in the nav for members now.
  assert.match((await chris.get('/admin/links')).text, /href="\/admin\/outbox"/);
});
