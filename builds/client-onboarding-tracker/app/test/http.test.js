// End-to-end checks over HTTP, following the Phase 1 acceptance checks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nyClock } from './helpers.js';

let app;
let base;

before(async () => {
  app = createApp({
    db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock('2026-10-13', 10, 0), dev: true, google: null, secret: 'test-secret',
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
});

function client() {
  let cookie = '';
  async function req(method, path, form) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const set = res.headers.getSetCookie();
    for (const c of set) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      if (name === 'cot_session') cookie = value ? `cot_session=${value}` : '';
    }
    const text = await res.text();
    return { status: res.status, text, location: res.headers.get('location'), headers: res.headers };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, form = {}) => req('POST', p, form),
  };
}

const plain = (htmlText) => htmlText.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

function peopleIds(htmlText) {
  // From the sign-in-as list: <button name="person_id" value="ID">Name<br>
  const out = {};
  for (const m of htmlText.matchAll(/name="person_id" value="([^"]+)">([^<]+)<br>/g)) out[m[2]] = m[1];
  return out;
}

function switcherNames(htmlText) {
  const m = /<select id="signin-as"[^>]*>([\s\S]*?)<\/select>/.exec(htmlText);
  return [...m[1].matchAll(/<option[^>]*>([^<(]+)/g)].map((x) => x[1].trim());
}

async function signInAs(c, name) {
  const page = await c.get('/signin');
  const ids = peopleIds(page.text);
  assert.ok(ids[name], `${name} listed on sign-in page`);
  const r = await c.post('/dev/signin-as', { person_id: ids[name] });
  assert.equal(r.status, 303);
  return ids;
}

async function templateId(c, name) {
  const list = await c.get('/admin/templates');
  const m = new RegExp(`href="/admin/templates/([^"]+)">${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<`).exec(list.text);
  assert.ok(m, `template ${name} in list`);
  return m[1];
}

test('signed out: redirected to sign-in; unknown email sees "Ask an admin to add you."', async () => {
  const c = client();
  const home = await c.get('/');
  assert.equal(home.status, 303);
  assert.equal(home.location, '/signin');
  const admin = await c.get('/admin/templates');
  assert.equal(admin.status, 303);
  const post = await c.post('/admin/templates', { name: 'Sneaky' });
  assert.equal(post.status, 401);

  await c.post('/dev/signin-email', { email: 'stranger@copperline.example' });
  const r = await c.get('/');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  const r2 = await c.get('/admin/people');
  assert.match(r2.text, /Ask an admin to add you\./);

  // A seeded email signs in regardless of case.
  await c.post('/dev/signin-email', { email: 'DANA@copperline.example' });
  assert.match((await c.get('/')).text, /Dana Ruiz/);
});

test('Admin -> People lists the seven seeded people with titles; Dana and Ana are admins', async () => {
  const c = client();
  await signInAs(c, 'Ana Lima');
  const r = await c.get('/admin/people');
  assert.equal(r.status, 200);
  const rows = [...r.text.matchAll(/<tr data-person="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => plain(m[2]).trim());
  assert.equal(rows.length, 7);
  const expected = [
    ['Dana Ruiz', 'Head of Ops', 'Yes'], ['Ana Lima', 'Finance lead', 'Yes'], ['Maya Chen', 'Customer success lead', 'No'],
    ['Sam Okafor', 'Engineering lead', 'No'], ['Ben Cho', 'IT', 'No'], ['Jo Park', 'Account manager', 'No'], ['Lee Park', 'Engineer', 'No'],
  ];
  for (const [name, title, admin] of expected) {
    const row = rows.find((x) => x.startsWith(name));
    assert.ok(row, name);
    assert.ok(row.includes(title), `${name} title`);
    assert.ok(row.includes(` ${admin} Active`), `${name} admin=${admin}: ${row}`);
  }
});

test('Jo has no Admin menu and gets "Admins only." on every admin address and action; Ana opens all three', async () => {
  const jo = client();
  await signInAs(jo, 'Jo Park');
  const home = await jo.get('/');
  assert.equal(home.status, 200);
  assert.doesNotMatch(home.text, /href="\/admin\//);
  for (const p of ['/admin/templates', '/admin/people', '/admin/settings', '/admin/templates/new', '/admin/people/new']) {
    const r = await jo.get(p);
    assert.equal(r.status, 403, p);
    assert.match(r.text, /Admins only\./, p);
  }
  for (const p of ['/admin/templates', '/admin/people', '/admin/settings', '/dev/reseed', '/dev/clock']) {
    const r = await jo.post(p, { name: 'X', email: 'x@copperline.example', company_name: 'X', action: 'forward-day' });
    assert.equal(r.status, 403, `POST ${p}`);
    assert.match(r.text, /Admins only\./);
  }
  const ana = client();
  await signInAs(ana, 'Ana Lima');
  assert.match((await ana.get('/')).text, /href="\/admin\/people"/);
  for (const p of ['/admin/people', '/admin/templates', '/admin/settings']) {
    assert.equal((await ana.get(p)).status, 200, p);
  }
});

test('Admin -> Templates shows labels, the six standard tasks and Internal', async () => {
  const c = client();
  await signInAs(c, 'Dana Ruiz');
  const list = await c.get('/admin/templates');
  const row = (name) => plain(new RegExp(`<tr data-template="${name}">([\\s\\S]*?)</tr>`).exec(list.text)[1]);
  assert.match(row('Implementation · standard'), /2 2 2 Usable/);
  assert.match(row('Enterprise · draft'), /1 0 0 Incomplete: needs Setup and Training tasks/);
  assert.match(list.text, /Changes apply to new projects only\./);

  const id = await templateId(c, 'Implementation · standard');
  const ed = await c.get(`/admin/templates/${id}`);
  const tasks = [...ed.text.matchAll(/<li data-task="([^"]+)">([\s\S]*?)<\/li>/g)].map((m) => ({ title: m[1], body: m[2] }));
  assert.deepEqual(tasks.map((t) => t.title), [
    'Confirm success criteria', 'Run kickoff workshop', 'Import client data', 'Verify access and permissions',
    'Train client champions', 'Approve go-live checklist',
  ]);
  assert.deepEqual(tasks.map((t) => /class="default-owner">([^<]+)/.exec(t.body)[1].split(' ')[0]), ['Dana', 'Maya', 'Sam', 'Ben', 'Maya', 'Dana']);
  assert.deepEqual(tasks.map((t) => Number(/class="offset">(\d+)/.exec(t.body)[1])), [1, 2, 5, 6, 9, 10]);
  assert.deepEqual(tasks.filter((t) => t.body.includes('tag internal')).map((t) => t.title), ['Verify access and permissions']);
  assert.match(ed.text, /Changes apply to new projects only\./);
  assert.match(plain(ed.text), /A project starting today \(Oct 13\) gets: Confirm success criteria \(Dana Ruiz\), due Oct 14/);
});

test('duplicate template name and offset 366 are refused on the server; 365 saves', async () => {
  const c = client();
  await signInAs(c, 'Dana Ruiz');
  const dup = await c.post('/admin/templates', { name: 'implementation · STANDARD', active: '1' });
  assert.equal(dup.status, 409);
  assert.match(plain(dup.text), /A template named "Implementation · standard" already exists\./);

  const created = await c.post('/admin/templates', { name: 'Onboarding · light', description: 'Small clients', active: '1' });
  assert.equal(created.status, 303);
  const id = await templateId(c, 'Onboarding · light');
  const bad = await c.post(`/admin/templates/${id}/tasks`, { stage: 'kickoff', title: 'Too far', offset_days: '366', internal: '0' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Offset days must be a whole number from 0 to 365\./);
  const ok = await c.post(`/admin/templates/${id}/tasks`, { stage: 'kickoff', title: 'Far but fine', offset_days: '365', internal: '0' });
  assert.equal(ok.status, 303);
  const ed = await c.get(`/admin/templates/${id}`);
  assert.match(ed.text, /data-task="Far but fine"/);
  assert.doesNotMatch(ed.text, /data-task="Too far"/);
  assert.match(plain(ed.text), /Incomplete: needs Setup and Training tasks/);
  assert.match(plain(ed.text), /Far but fine \(project owner\), due Oct 13, 2027/);

  // Renaming a template onto an existing name (any case) is refused too.
  const ren = await c.post(`/admin/templates/${id}`, { name: 'ENTERPRISE · DRAFT', active: '1' });
  assert.equal(ren.status, 409);
  // Over-long name refused.
  const long = await c.post('/admin/templates', { name: 'x'.repeat(81) });
  assert.equal(long.status, 400);
});

test('deactivating Lee removes him from the sign-in-as switcher and the default-owner picker; reactivating restores him', async () => {
  const c = client();
  const ids = await signInAs(c, 'Dana Ruiz');
  const tplId = await templateId(c, 'Implementation · standard');
  const pickerHasLee = async () => {
    const ed = await c.get(`/admin/templates/${tplId}`);
    const pickers = [...ed.text.matchAll(/<select[^>]*class="owner-picker"[^>]*>([\s\S]*?)<\/select>/g)];
    assert.ok(pickers.length >= 3);
    return pickers.every((m) => m[1].includes('>Lee Park<'));
  };
  const switcherHasLee = async () => switcherNames((await c.get('/')).text).includes('Lee Park');
  const signInListHasLee = async () => Object.keys(peopleIds((await client().get('/signin')).text)).includes('Lee Park');

  assert.equal(await switcherHasLee(), true);
  assert.equal(await pickerHasLee(), true);

  const d = await c.post(`/admin/people/${ids['Lee Park']}/deactivate`);
  assert.equal(d.status, 303);
  assert.equal(await switcherHasLee(), false);
  assert.equal(await signInListHasLee(), false);
  assert.equal(await pickerHasLee(), false);
  // A direct request to sign in as Lee, or to make him a default owner, is refused.
  const lee = client();
  const r = await lee.post('/dev/signin-as', { person_id: ids['Lee Park'] });
  assert.match(r.location, /error=/);
  const add = await c.post(`/admin/templates/${tplId}/tasks`, { stage: 'setup', title: 'Lee task', offset_days: '3', default_owner_id: ids['Lee Park'] });
  assert.equal(add.status, 400);
  assert.match(add.text, /Lee Park is inactive/);

  const a = await c.post(`/admin/people/${ids['Lee Park']}/activate`);
  assert.equal(a.status, 303);
  assert.equal(await switcherHasLee(), true);
  assert.equal(await signInListHasLee(), true);
  assert.equal(await pickerHasLee(), true);
});

test('a signed-in person who is deactivated is signed out at once', async () => {
  const dana = client();
  const ids = await signInAs(dana, 'Dana Ruiz');
  const jo = client();
  await signInAs(jo, 'Jo Park');
  await dana.post(`/admin/people/${ids['Jo Park']}/deactivate`);
  const r = await jo.get('/');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  await dana.post(`/admin/people/${ids['Jo Park']}/activate`);
  assert.equal((await jo.get('/')).status, 200);
});

test('people: add, edit, duplicate email refused, cannot deactivate yourself', async () => {
  const c = client();
  const ids = await signInAs(c, 'Dana Ruiz');
  const add = await c.post('/admin/people', { name: 'Riley Stone', email: 'riley@copperline.example', title: 'Support' });
  assert.equal(add.status, 303);
  const dup = await c.post('/admin/people', { name: 'Riley Two', email: 'RILEY@copperline.example' });
  assert.equal(dup.status, 409);
  assert.match(dup.text, /already uses/);
  const self = await c.post(`/admin/people/${ids['Dana Ruiz']}/deactivate`);
  assert.equal(self.status, 409);
  assert.match(self.text, /deactivate yourself/);
  const edit = await c.post(`/admin/people/${ids['Ben Cho']}`, { name: 'Ben Cho', email: 'ben@copperline.example', title: 'IT and security' });
  assert.equal(edit.status, 303);
  assert.match((await c.get('/admin/people')).text, /IT and security/);
});

test('clock: moving forward one day changes the header date and every live-example date; moving back restores them', async () => {
  const c = client();
  await signInAs(c, 'Dana Ruiz');
  const tplId = await templateId(c, 'Implementation · standard');
  const dues = async () => {
    const ed = await c.get(`/admin/templates/${tplId}`);
    return { dues: [...ed.text.matchAll(/<li data-due="([^"]+)"/g)].map((m) => m[1]), text: ed.text };
  };
  const before = await dues();
  assert.deepEqual(before.dues, ['2026-10-14', '2026-10-15', '2026-10-18', '2026-10-19', '2026-10-22', '2026-10-23']);
  assert.doesNotMatch(before.text, /id="app-clock"/);

  const mv = await c.post('/dev/clock', { action: 'forward-day' });
  assert.equal(mv.status, 303);
  const moved = await dues();
  assert.deepEqual(moved.dues, ['2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20', '2026-10-23', '2026-10-24']);
  assert.match(moved.text, /id="app-clock"[^>]*>App date: Wed, Oct 14, 2026 · 10:00 \(America\/New_York\)/);
  assert.match(plain(moved.text), /A project starting today \(Oct 14\) gets/);

  await c.post('/dev/clock', { action: 'back-day' });
  const back = await dues();
  assert.deepEqual(back.dues, before.dues);
  assert.doesNotMatch(back.text, /id="app-clock"/);

  // Set to a specific team time, then reset.
  await c.post('/dev/clock', { action: 'set', date: '2026-10-20', time: '07:00' });
  assert.match((await c.get('/')).text, /App date: Tue, Oct 20, 2026 · 07:00/);
  const badSet = await c.post('/dev/clock', { action: 'set', date: '2026-02-30', time: '07:00' });
  assert.equal(badSet.status, 400);
  await c.post('/dev/clock', { action: 'reset' });
  assert.doesNotMatch((await c.get('/')).text, /id="app-clock"/);
});

test('reload seed data deletes everything and rebuilds relative to the app today', async () => {
  const c = client();
  await signInAs(c, 'Dana Ruiz');
  await c.post('/admin/people', { name: 'Temp Person', email: 'temp@copperline.example' });
  await c.post('/admin/settings', { company_name: 'Other Co', time_zone: 'UTC' });
  await c.post('/dev/clock', { action: 'forward-day' });
  const r = await c.post('/dev/reseed');
  assert.equal(r.status, 303);
  assert.match(decodeURIComponent(r.location), /Seed data reloaded for 2026-10-14/);
  const people = await c.get('/admin/people');
  assert.equal([...people.text.matchAll(/<tr data-person=/g)].length, 7);
  assert.doesNotMatch(people.text, /Temp Person/);
  const settings = await c.get('/admin/settings');
  assert.match(settings.text, /value="Copperline"/);
  assert.match(settings.text, /<option value="America\/New_York" selected>/);
  const row = app.db.prepare("SELECT start_date FROM project WHERE client_name = 'Northwind'").get();
  assert.equal(row.start_date, '2026-10-11');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 0);
  await c.post('/dev/clock', { action: 'back-day' });
  await c.post('/dev/reseed');
});

test('settings: saved on the server with validation', async () => {
  const c = client();
  await signInAs(c, 'Ana Lima');
  const bad = await c.post('/admin/settings', { company_name: '', time_zone: 'UTC' });
  assert.equal(bad.status, 400);
  const badTz = await c.post('/admin/settings', { company_name: 'Copperline', time_zone: 'Moon/Base' });
  assert.equal(badTz.status, 400);
  const ok = await c.post('/admin/settings', { company_name: 'Copperline', time_zone: 'America/New_York' });
  assert.equal(ok.status, 303);
});

test('cross-site POSTs are refused', async () => {
  const res = await fetch(`${base}/dev/reseed`, { method: 'POST', headers: { origin: 'https://evil.example' }, redirect: 'manual' });
  assert.equal(res.status, 403);
});

test('development routes do not exist in production mode', async () => {
  const prod = createApp({ db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock(), dev: false, google: null, secret: 'x' });
  await new Promise((r) => prod.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${prod.server.address().port}`;
  try {
    const s = await fetch(`${url}/signin`);
    const t = await s.text();
    assert.doesNotMatch(t, /Sign in as/);
    assert.match(t, /Sign-in is not configured/);
    const r = await fetch(`${url}/dev/signin-email`, { method: 'POST', body: 'email=dana@copperline.example', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    assert.equal(r.status, 404);
  } finally {
    await prod.close();
  }
});
