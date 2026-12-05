'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, alertText } = require('./helpers');

let t;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.close(); });
test.beforeEach(async () => {
  const r = await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(r.status, 303);
});

// ---------- Phase 1 acceptance checks ----------

test('acceptance 1: Dana sees Website redesign at $150.00, 120 h budget, owner Maya Chen, three assigned people', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('GET', '/admin/clients', { cookie: dana });
  assert.equal(r.status, 200);
  const row = /<tr>\s*<td data-label="Project"><strong>Website redesign<\/strong>[\s\S]*?<\/tr>/.exec(r.text)[0];
  assert.match(row, /\$150\.00\/h/);
  assert.match(row, /data-label="Budget">120 h</);
  assert.match(row, /data-label="Owner">Maya Chen</);
  assert.match(row, /data-label="Assigned">Jo Park, Lee Park, Maya Chen</);
});

test('acceptance 2: Jo sees "Only admins can open this page." and a direct rate change is refused', async () => {
  const jo = await t.login('person_jo');
  for (const path of ['/admin/people', '/admin/clients', '/admin/settings', '/admin/projects/project_website', '/admin/people/person_jo']) {
    const r = await t.request('GET', path, { cookie: jo });
    assert.equal(r.status, 403, path);
    assert.equal(alertText(r.text), 'Only admins can open this page.');
  }
  const form = await t.request('POST', '/admin/projects/project_website', { cookie: jo, form: { rate: '999.00' } });
  assert.equal(form.status, 403);
  assert.equal(alertText(form.text), 'Only admins can open this page.');
  const api = await t.request('POST', '/admin/projects/project_website', { cookie: jo, json: { rate_cents: 1 } });
  assert.equal(api.status, 403);
  assert.deepEqual(api.json(), { error: 'Only admins can open this page.' });
  for (const [path, body] of [['/admin/people/person_jo', { is_admin: '1' }], ['/admin/settings', { company_name: 'X' }],
    ['/admin/clients', { name: 'Sneaky' }], ['/admin/projects/project_brand/assignments', { person_id: 'person_lee' }]]) {
    assert.equal((await t.request('POST', path, { cookie: jo, form: body })).status, 403, path);
  }
  assert.equal(t.db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 15000);
  assert.equal(t.db.prepare("SELECT is_admin FROM person WHERE id = 'person_jo'").get().is_admin, 0);
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM client WHERE name = 'Sneaky'").get().n, 0);
  // Jo's nav has no admin links.
  const home = await t.request('GET', '/', { cookie: jo });
  assert.doesNotMatch(home.text, /href="\/admin\/people"/);
});

test('acceptance 3: saving a billable project without a rate is refused', async () => {
  const dana = await t.login('person_dana');
  const create = await t.request('POST', '/admin/projects', { cookie: dana,
    form: { client_id: 'client_acme', name: 'Intranet', owner_id: 'person_maya', billable: ['0', '1'], rate: '', budget_hours: '50' } });
  assert.equal(create.status, 400);
  assert.equal(alertText(create.text), 'A billable project needs a rate.');
  assert.match(create.text, /value="Intranet"/, 'form keeps what was typed');
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM project WHERE name = 'Intranet'").get().n, 0);

  const edit = await t.request('POST', '/admin/projects/project_website', { cookie: dana, form: { billable: ['0', '1'], rate: '' } });
  assert.equal(edit.status, 400);
  assert.equal(alertText(edit.text), 'A billable project needs a rate.');
  assert.equal(t.db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 15000);

  const api = await t.request('POST', '/admin/projects', { cookie: dana, json: { name: 'Intranet', owner_id: 'person_maya', billable: true } });
  assert.equal(api.status, 400);
  assert.equal(api.json().error, 'A billable project needs a rate.');
});

test('acceptance 4: deactivating Maya Chen is refused (approver of Jo\'s submitted week, owns an active project)', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/people/person_maya', { cookie: dana,
    form: { name: 'Maya Chen', email: 'maya@fernway.example', manager_id: 'person_dana', capacity_hours: '40', is_admin: '0', active: '0' } });
  assert.equal(r.status, 409);
  const msg = alertText(r.text);
  assert.match(msg, /^Can't deactivate Maya Chen/);
  assert.match(msg, /approver of Jo Park's submitted timesheet for the week of /);
  assert.match(msg, /owner of the active project Acme Corp · Website redesign/);
  assert.equal(t.db.prepare("SELECT active FROM person WHERE id = 'person_maya'").get().active, 1);
  // The edit page lists what to reassign.
  const page = await t.request('GET', '/admin/people/person_maya', { cookie: dana });
  assert.match(page.text, /Reassign before deactivating/);
});

// ---------- admin pages ----------

test('Dana can add a person, client and project with assignments, and edit settings', async () => {
  const dana = await t.login('person_dana');
  let r = await t.request('POST', '/admin/people', { cookie: dana,
    form: { name: ' Ana Silva ', email: 'ANA@fernway.example', manager_id: 'person_maya', capacity_hours: '32', is_admin: '0', active: ['0', '1'] } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin/people?notice=person_added');
  const ana = t.db.prepare("SELECT * FROM person WHERE email = 'ana@fernway.example'").get();
  assert.equal(ana.name, 'Ana Silva');
  r = await t.request('GET', '/admin/people', { cookie: dana });
  assert.match(r.text, /Ana Silva/);
  assert.match(r.text, /32 h/);

  r = await t.request('POST', '/admin/clients', { cookie: dana, form: { name: 'Cobalt' } });
  assert.equal(r.status, 303);
  const cobalt = t.db.prepare("SELECT id FROM client WHERE name = 'Cobalt'").get();
  r = await t.request('POST', '/admin/projects', { cookie: dana,
    form: { client_id: cobalt.id, name: 'Data platform', owner_id: 'person_sam', billable: ['0', '1'], rate: '175', budget_hours: '80', assign: [ana.id, 'person_ben'] } });
  assert.equal(r.status, 303);
  const proj = t.db.prepare("SELECT * FROM project WHERE name = 'Data platform'").get();
  assert.equal(proj.rate_cents, 17500);
  assert.equal(proj.budget_minutes, 4800);
  r = await t.request('GET', '/admin/clients', { cookie: dana });
  assert.match(r.text, /Billable · \$175\.00\/h/);
  assert.match(r.text, /Ana Silva, Ben Cho/);

  r = await t.request('POST', `/admin/projects/${proj.id}/assignments/person_ben/delete`, { cookie: dana, form: {} });
  assert.equal(r.status, 303);
  r = await t.request('POST', `/admin/projects/${proj.id}/assignments`, { cookie: dana, form: { person_id: 'person_lee' } });
  assert.equal(r.status, 303);
  r = await t.request('GET', `/admin/projects/${proj.id}`, { cookie: dana });
  assert.match(r.text, /aria-label="Remove Lee Park"/);
  assert.doesNotMatch(r.text, /aria-label="Remove Ben Cho"/);

  r = await t.request('POST', '/admin/settings', { cookie: dana, form: { company_name: 'Fernway', time_zone: 'Europe/London', reminder_weekday: 'Thursday', reminder_time: '16:30' } });
  assert.equal(r.status, 303);
  r = await t.request('GET', '/admin/settings', { cookie: dana });
  assert.match(r.text, /<option selected>Europe\/London<\/option>/);
  assert.match(r.text, /<option selected>Thursday<\/option>/);
  assert.match(r.text, /value="16:30"/);
  r = await t.request('POST', '/admin/settings', { cookie: dana, form: { time_zone: 'Mars/Base' } });
  assert.equal(r.status, 400);
  assert.match(alertText(r.text), /valid time zone/);
});

test('R8: names and notes are rendered as text, never HTML', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/clients', { cookie: dana, form: { name: '<script>alert(1)</script>' } });
  assert.equal(r.status, 303);
  const page = await t.request('GET', '/admin/clients', { cookie: dana });
  assert.doesNotMatch(page.text, /<script>alert\(1\)<\/script>/);
  assert.match(page.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('validation errors are shown on the page with a 400', async () => {
  const dana = await t.login('person_dana');
  const cases = [
    ['/admin/projects/project_website', { rate: '-10' }, "Rate can't be negative."],
    ['/admin/projects/project_website', { budget_hours: '-5' }, "Budget can't be negative."],
    ['/admin/clients', { name: '  ' }, 'Client name is required.'],
    ['/admin/clients', { name: 'acme corp' }, 'A client named Acme Corp already exists.'],
    ['/admin/people/person_maya', { manager_id: 'person_jo' }, null],
    ['/admin/people', { name: 'Dup', email: 'jo@fernway.example' }, 'Jo Park already uses jo@fernway.example.'],
  ];
  for (const [path, form, msg] of cases) {
    const r = await t.request('POST', path, { cookie: dana, form });
    assert.equal(r.status, 400, path);
    if (msg) assert.equal(alertText(r.text), msg);
    else assert.match(alertText(r.text), /loop/);
  }
});

test('unknown ids are "Not found"', async () => {
  const dana = await t.login('person_dana');
  assert.equal((await t.request('GET', '/admin/projects/nope', { cookie: dana })).status, 404);
  assert.equal((await t.request('POST', '/admin/people/nope', { cookie: dana, form: { name: 'x' } })).status, 404);
  assert.equal((await t.request('GET', '/nowhere', { cookie: dana })).status, 404);
});

// ---------- sign-in ----------

test('signed-out visitors are sent to sign in; signed-out POSTs are refused', async () => {
  const r = await t.request('GET', '/admin/people');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/signin');
  const p = await t.request('POST', '/admin/clients', { form: { name: 'X' } });
  assert.equal(p.status, 401);
  const s = await t.request('GET', '/signin');
  assert.match(s.text, /Development: sign in as/);
});

test('a verified email must match an active Person in the company domain', async () => {
  for (const email of ['stranger@fernway.example', 'dana@gmail.com', '']) {
    const r = await t.request('POST', '/dev/login', { form: { email: email || ' ', person_id: email ? '' : 'nobody' } });
    assert.equal(r.status, 403);
    assert.equal(alertText(r.text), 'Ask an admin to add you.');
  }
  const ok = await t.request('POST', '/dev/login', { form: { email: ' Jo@Fernway.example ' } });
  assert.equal(ok.status, 303);

  // Deactivated people are signed out on their next request.
  const dana = await t.login('person_dana');
  const ben = await t.login('person_ben');
  const off = await t.request('POST', '/admin/people/person_ben', { cookie: dana, form: { active: '0' } });
  assert.equal(off.status, 303);
  const r = await t.request('GET', '/', { cookie: ben });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask an admin to add you.');
  const inactiveLogin = await t.request('POST', '/dev/login', { form: { person_id: 'person_ben' } });
  assert.equal(inactiveLogin.status, 403);
});

test('session cookies are signed', async () => {
  const forged = 'ts_session=person_dana.forged';
  const r = await t.request('GET', '/admin/people', { cookie: forged });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/signin');
});

test('platform auth: a trusted verified-email header maps to an active Person', async () => {
  const p = await startApp({ trustedEmailHeader: 'X-Verified-Email' });
  try {
    const ok = await p.request('GET', '/admin/people', { headers: { 'x-verified-email': 'dana@fernway.example' } });
    assert.equal(ok.status, 200);
    assert.match(ok.text, /Signed in as <strong>Dana Ruiz<\/strong>/);
    const no = await p.request('GET', '/', { headers: { 'x-verified-email': 'outsider@example.com' } });
    assert.equal(no.status, 403);
    assert.equal(alertText(no.text), 'Ask an admin to add you.');
  } finally { await p.close(); }
});

test('cross-site form posts are refused', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/clients', { cookie: dana, form: { name: 'Evil' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

// ---------- development controls ----------

test('dev tools are visible in development, and reset puts the clock at 09:00 Tuesday', async () => {
  const dana = await t.login('person_dana');
  const home = await t.request('GET', '/', { cookie: dana });
  assert.match(home.text, /Development tools/);
  assert.match(home.text, /Sign in as/);
  assert.match(home.text, /Move the clock forward/);
  assert.match(home.text, /Reset to seed data/);
  const state = (await t.request('GET', '/dev/state', { headers: { accept: 'application/json' } })).json();
  assert.equal(state.team_time, '09:00');
  assert.equal(new Date(state.team_date + 'T00:00:00Z').getUTCDay(), 2);
  // Seeded current week is the week containing the clock date.
  const current = t.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
  assert.equal(new Date(Date.parse(current + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10), state.team_date);
});

test('dev clock: set to a team date-time and move forward by days and hours', async () => {
  let r = await t.request('POST', '/dev/clock', { json: { at: '2026-11-06T15:00' } });
  assert.equal(r.status, 200);
  assert.equal(r.json().team_date, '2026-11-06');
  assert.equal(r.json().team_time, '15:00');
  r = await t.request('POST', '/dev/clock', { json: { add_days: 3 } }); // across the DST change
  assert.deepEqual([r.json().team_date, r.json().team_time], ['2026-11-09', '15:00']);
  r = await t.request('POST', '/dev/clock', { json: { add_hours: 2 } });
  assert.deepEqual([r.json().team_date, r.json().team_time], ['2026-11-09', '17:00']);
  r = await t.request('POST', '/dev/clock', { form: { add_days: '1', add_hours: '0', return_to: '/admin/people' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin/people?notice=clock');
  r = await t.request('POST', '/dev/clock', { json: { at: 'tomorrow' } });
  assert.equal(r.status, 400);
  r = await t.request('POST', '/dev/clock', { json: { real: 1 } });
  assert.equal(r.json().offset_ms, 0);
});

test('reset to seed data wipes changes', async () => {
  const dana = await t.login('person_dana');
  await t.request('POST', '/admin/projects/project_website', { cookie: dana, form: { rate: '160' } });
  assert.equal(t.db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 16000);
  const r = await t.request('POST', '/dev/reset', { json: {} });
  assert.equal(r.status, 200);
  assert.equal(t.db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 15000);
});

test('production: no dev tools, dev endpoints are Not found, clock offset ignored', async () => {
  const p = await startApp({ env: 'production', trustedEmailHeader: 'X-Verified-Email' });
  try {
    // Production does not seed; add an admin to sign in with.
    p.db.prepare("INSERT INTO person (id, name, email, is_admin) VALUES ('a', 'Admin', 'admin@fernway.example', 1)").run();
    p.db.prepare('INSERT INTO dev_clock (id, offset_ms) VALUES (1, 999999999)').run();
    const page = await p.request('GET', '/', { headers: { 'x-verified-email': 'admin@fernway.example' } });
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /Development tools/);
    for (const path of ['/dev/reset', '/dev/clock', '/dev/login']) {
      assert.equal((await p.request('POST', path, { form: {} })).status, 404, path);
    }
    assert.equal((await p.request('GET', '/dev/state')).status, 404);
    assert.ok(Math.abs(p.app.clock.nowMs() - Date.now()) < 5000);
    const signin = await p.request('GET', '/signin');
    assert.doesNotMatch(signin.text, /Development/);
  } finally { await p.close(); }
});
