'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, personByName, skillByName } = require('./helpers');

test('sign-in: signed-out pages redirect, API needs a session, inactive people are refused', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();

  let r = await c.get('/');
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/sign-in');
  r = await c.get('/sign-in');
  assert.equal(r.status, 200);
  assert.match(r.data, /data-testid="dev-toolbar"/);

  r = await c.get('/api/me');
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'Sign in first.');

  r = await c.post('/api/dev/sign-in-as', { email: 'nobody@larkspur.example' });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'Ask an admin to add you.');

  r = await c.signInAs('Maya Chen');
  assert.equal(r.status, 200);
  r = await c.get('/api/me');
  assert.equal(r.data.person.name, 'Maya Chen');
  assert.equal(r.data.today, '2026-11-18');

  r = await c.post('/api/sign-out');
  assert.equal((await c.get('/api/me')).status, 401);

  r = await c.get('/sign-in?denied=1');
  assert.match(r.data, /data-testid="signin-error">Ask an admin to add you\.</);
});

test('Admin pages and actions are admins only, also by URL (acceptance 2)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const priya = personByName(s.app.ctx, 'Priya Nair');

  for (const name of ['Maya Chen', 'Ana Lima']) {
    const c = s.client();
    await c.signInAs(name);
    for (const page of ['/admin/people', '/admin/skills', '/admin/holidays']) {
      const r = await c.get(page);
      assert.equal(r.status, 403, `${name} ${page}`);
      assert.match(r.data, /data-testid="page-error">Admins only\.</);
    }
    const home = await c.get('/');
    assert.doesNotMatch(home.data, /data-testid="nav-admin"/, 'no Admin link for non-admins');

    const attempts = [
      c.patch(`/api/admin/people/${priya.id}`, { hours: { fri: 4 } }),
      c.post('/api/admin/people', { name: 'X', email: 'x@larkspur.example' }),
      c.post(`/api/admin/people/${priya.id}/deactivate`),
      c.get('/api/admin/people'),
      c.post('/api/admin/skills', { name: 'Motion' }),
      c.del(`/api/admin/skills/${skillByName(s.app.ctx, 'Illustration').id}`),
      c.post('/api/admin/holidays', { date: '2026-12-24', name: 'Eve' }),
    ];
    for (const r of await Promise.all(attempts)) {
      assert.equal(r.status, 403);
      assert.equal(r.data.error, 'Admins only.');
    }
  }
  assert.equal(personByName(s.app.ctx, 'Priya Nair').fri_minutes, 360, 'nothing changed');
  assert.equal(skillByName(s.app.ctx, 'Motion'), undefined);

  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  for (const page of ['/admin/people', '/admin/skills', '/admin/holidays']) {
    const r = await dana.get(page);
    assert.equal(r.status, 200, page);
    assert.doesNotMatch(r.data, /Admins only\./);
  }
});

test('People page shows rows with stable test ids (acceptance 1)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Dana Ruiz');
  const r = await c.get('/admin/people');
  const rows = r.data.match(/data-testid="person-row-[a-z-]+"/g);
  assert.equal(rows.length, 9);
  const row = (slug) => r.data.split(`data-testid="person-row-${slug}"`)[1].split('</tr>')[0];
  assert.match(row('jo-park'), /data-testid="person-weekly-hours">24 h a week</);
  assert.match(row('ben-cho'), /data-testid="person-weekly-hours">32 h a week</);
  assert.match(row('priya-nair'), /data-testid="person-weekly-hours">30 h a week</);
  assert.match(row('dana-ruiz'), /data-testid="person-on-schedule">No</);
  assert.match(row('dana-ruiz'), /data-testid="person-role">admin</);
  assert.match(row('ana-lima'), /data-testid="person-role">planner</);
});

test('Admin API flow: Priya hours, skills, deactivation, holidays (acceptance 3 to 6)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const c = s.client();
  await c.signInAs('Dana Ruiz');
  const priya = personByName(ctx, 'Priya Nair');

  let r = await c.patch(`/api/admin/people/${priya.id}`, { hours: { fri: 25 } });
  assert.deepEqual([r.status, r.data.error], [400, 'Enter 0 to 24 hours a day, in steps of 0.25.']);
  r = await c.patch(`/api/admin/people/${priya.id}`, { hours: { fri: '6.1' } });
  assert.equal(r.data.error, 'Enter 0 to 24 hours a day, in steps of 0.25.');
  r = await c.patch(`/api/admin/people/${priya.id}`, { hours: { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 } });
  assert.equal(r.data.error, 'Someone on the schedule needs at least one working day.');
  r = await c.patch(`/api/admin/people/${priya.id}`, { hours: { fri: '4' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.weekly_hours_label, '28 h a week');

  r = await c.post('/api/admin/skills', { name: 'ui design' });
  assert.deepEqual([r.status, r.data.error], [409, "There's already a skill called UI design."]);
  const illus = skillByName(ctx, 'Illustration');
  r = await c.get(`/api/admin/skills/${illus.id}/delete-question`);
  assert.equal(r.data.question, 'Remove Illustration from 1 person?');
  r = await c.del(`/api/admin/skills/${illus.id}`);
  assert.equal(r.status, 200);
  r = await c.get(`/api/admin/people/${personByName(ctx, 'Jo Park').id}`);
  assert.deepEqual(r.data.skills.map((k) => k.name), ['UI design']);

  r = await c.post(`/api/admin/people/${personByName(ctx, 'Lee Park').id}/deactivate`);
  assert.equal(r.data.error, 'Lee Park has 1 booking that runs this week or later. End or delete it first.');
  r = await c.patch(`/api/admin/people/${personByName(ctx, 'Ben Cho').id}`, { on_schedule: false });
  assert.equal(r.data.error, 'Ben Cho has 2 bookings that run this week or later. End or delete them first.');
  r = await c.patch(`/api/admin/people/${personByName(ctx, 'Dana Ruiz').id}`, { role: 'planner' });
  assert.equal(r.data.error, 'There must be at least one active admin.');
  r = await c.post(`/api/admin/people/${personByName(ctx, 'Tom Bennett').id}/deactivate`);
  assert.equal(r.status, 200);
  assert.equal(r.data.active, false);
  const page = await c.get('/admin/people');
  assert.match(page.data.split('data-testid="person-row-tom-bennett"')[1].split('</tr>')[0], /data-testid="person-active">Inactive</);

  const tom = s.client();
  r = await tom.signInAs('Tom Bennett');
  assert.deepEqual([r.status, r.data.error], [403, 'Ask an admin to add you.']);

  r = await c.get('/api/admin/holidays?year=2026');
  assert.deepEqual(r.data.map((h) => `${h.label} ${h.name}`), ['Thu 26 Nov Thanksgiving', 'Fri 27 Nov Day after Thanksgiving', 'Fri 25 Dec Christmas Day']);
  const hp = await c.get('/admin/holidays?year=2027');
  assert.match(hp.data, /data-testid="holiday-row-2027-01-01"/);
  assert.match(hp.data, /Fri 1 Jan 2027/);
  r = await c.post('/api/admin/holidays', { date: '2026-12-25', name: 'Christmas again' });
  assert.equal(r.data.error, "There's already a holiday on Fri 25 Dec.");
  r = await c.post('/api/admin/holidays', { date: '2026-02-30', name: 'Nope' });
  assert.deepEqual([r.status, r.data.error], [400, 'Enter a real date.']);
});

test('A session ends when its person is deactivated', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const tom = s.client();
  await tom.signInAs('Tom Bennett');
  assert.equal((await tom.get('/api/me')).status, 200);
  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  await dana.post(`/api/admin/people/${personByName(s.app.ctx, 'Tom Bennett').id}/deactivate`);
  const r = await tom.get('/api/me');
  assert.deepEqual([r.status, r.data.error], [403, 'Ask an admin to add you.']);
  const home = await tom.get('/');
  assert.equal(home.status, 403);
  assert.match(home.data, /Ask an admin to add you\./);
});

test('Toolbar clock, +1 day, +1 week, set and reset (acceptance 7)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const c = s.client();
  await c.signInAs('Dana Ruiz');

  let page = await c.get('/');
  assert.match(page.data, /data-testid="dev-clock">Today: Wed 18 Nov 2026</);
  let r = await c.post('/api/dev/clock/advance', { days: 1 });
  assert.equal(r.data.label, 'Today: Thu 19 Nov 2026');
  page = await c.get('/');
  assert.match(page.data, /data-testid="dev-clock">Today: Thu 19 Nov 2026</);
  r = await c.post('/api/dev/clock/advance', { days: 7 });
  assert.equal(r.data.label, 'Today: Thu 26 Nov 2026');
  r = await c.post('/api/dev/clock', { local: '2027-01-04T08:30' });
  assert.equal(r.data.label, 'Today: Mon 4 Jan 2027');
  assert.equal(r.data.now, '2027-01-04T13:30:00.000Z');
  r = await c.post('/api/dev/clock', { local: '2026-02-30T09:00' });
  assert.deepEqual([r.status, r.data.error], [400, 'Enter a real date.']);

  // Make changes, then reset.
  const dana = personByName(ctx, 'Dana Ruiz');
  await c.post(`/api/admin/people/${personByName(ctx, 'Tom Bennett').id}/deactivate`);
  await c.patch(`/api/admin/people/${personByName(ctx, 'Priya Nair').id}`, { hours: { fri: 4 } });
  await c.del(`/api/admin/skills/${skillByName(ctx, 'Illustration').id}`);
  assert.ok(dana);

  r = await c.post('/api/dev/reset');
  assert.equal(r.status, 200);
  assert.equal(r.data.label, 'Today: Wed 18 Nov 2026');
  // The session survives a reset (it holds an email).
  assert.equal((await c.get('/api/me')).data.person.name, 'Dana Ruiz');
  r = await c.get('/api/admin/people');
  const by = Object.fromEntries(r.data.map((p) => [p.name, p]));
  assert.equal(by['Tom Bennett'].active, true);
  assert.equal(by['Priya Nair'].weekly_hours_label, '30 h a week');
  assert.deepEqual(by['Jo Park'].skills.map((k) => k.name), ['Illustration', 'UI design']);
});

test('Reading pages never changes anything (R1)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Dana Ruiz');
  const snapshot = () =>
    JSON.stringify(
      ['person', 'skill', 'person_skill', 'holiday', 'time_off', 'project', 'phase', 'booking', 'notification', 'app_setting'].map((tbl) =>
        s.app.ctx.db.prepare(`SELECT * FROM ${tbl}`).all()
      )
    );
  const before = snapshot();
  for (const p of ['/', '/admin/people', '/admin/skills', '/admin/holidays', '/admin/holidays?year=2027', '/api/admin/people', '/api/dev/clock']) {
    await c.get(p);
  }
  assert.equal(snapshot(), before);
});

test('Production: no toolbar, dev routes do not respond, sign-in is a stub that refuses', async (t) => {
  const s = await startServer({ production: true });
  t.after(s.close);
  const ctx = s.app.ctx;
  // Production does not auto-seed; load the seed directly so there are people.
  require('../src/seed').loadSeed(ctx);
  // The stored clock is ignored in production: now() is the real time.
  assert.ok(Math.abs(ctx.now().getTime() - Date.now()) < 5000);

  const c = s.client();
  for (const [method, path] of [
    ['POST', '/api/dev/sign-in-as'],
    ['GET', '/api/dev/clock'],
    ['POST', '/api/dev/clock'],
    ['POST', '/api/dev/clock/advance'],
    ['POST', '/api/dev/reset'],
    ['GET', '/api/dev/people'],
  ]) {
    const r = await c.request(method, path, method === 'POST' ? { email: 'dana@larkspur.example', days: 1 } : undefined);
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  const page = await c.get('/sign-in');
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.data, /dev-toolbar|dev-clock|Reset to seed data|Sign in as/);
  const g = await c.post('/auth/google');
  assert.equal(g.status, 501);
  assert.equal(g.data.error, "Google sign-in isn't set up yet.");
  assert.equal((await c.get('/api/me')).status, 401);

  // A verified Google email (as the real provider would hand over) is limited to the
  // company domain and must match an active Person.
  const auth = require('../src/auth');
  assert.throws(() => auth.signInWithVerifiedEmail(ctx, 'dana@gmail.com'), /Ask an admin to add you\./);
  assert.throws(() => auth.signInWithVerifiedEmail(ctx, 'zoe@larkspur.example'), /Ask an admin to add you\./);
  const { token } = auth.signInWithVerifiedEmail(ctx, 'Dana@Larkspur.example');
  const r = await fetch(`${s.base}/admin/people`, { headers: { cookie: `cp_session=${token}` } });
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.doesNotMatch(html, /dev-toolbar/);
});

test('Errors are JSON with a 4xx status; unknown API routes are 404', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Dana Ruiz');
  let r = await c.request('POST', '/api/admin/skills');
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'Enter a skill name of 1 to 40 characters.');
  r = await c.get('/api/nothing-here');
  assert.equal(r.status, 404);
  r = await fetch(`${s.base}/api/admin/skills`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: '' }, body: '{bad' });
  assert.equal(r.status, 401);
});
