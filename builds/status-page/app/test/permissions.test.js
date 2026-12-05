// Section 4 roles: only active team members open /admin; Team and Settings are for admins only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { can, createSignInToken, emailInCompanyDomain } from '../src/auth.js';
import { startTestServer, get, post, signInAs, cookieFrom } from './helpers.js';

const admin = { id: 'a', role: 'admin', active: 1 };
const responder = { id: 'r', role: 'responder', active: 1 };
const inactive = { id: 'i', role: 'admin', active: 0 };

test('permission matrix', () => {
  for (const action of ['admin.open', 'components.view', 'components.manage', 'team.manage', 'settings.manage']) {
    assert.equal(can(admin, action), true, `admin ${action}`);
    assert.equal(can(null, action), false, `visitor ${action}`);
    assert.equal(can(inactive, action), false, `inactive ${action}`);
  }
  assert.equal(can(responder, 'admin.open'), true);
  assert.equal(can(responder, 'components.view'), true);
  assert.equal(can(responder, 'components.manage'), false);
  assert.equal(can(responder, 'team.manage'), false);
  assert.equal(can(responder, 'settings.manage'), false);
});

test('company email domain check', () => {
  const env = { ALLOWED_EMAIL_DOMAIN: 'larkspur.example' };
  assert.equal(emailInCompanyDomain('owen@larkspur.example', env), true);
  assert.equal(emailInCompanyDomain('owen@gmail.com', env), false);
  assert.equal(emailInCompanyDomain('owen@evil-larkspur.example', env), false);
});

test('HTTP: signed out, /admin asks for sign-in; visitors read the public pages without signing in', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  for (const p of ['/admin', '/admin/team', '/admin/settings', '/admin/components']) {
    const res = await get(app.base, p);
    assert.equal(res.status, 303, p);
    assert.match(res.headers.get('location'), /^\/sign-in\?next=/);
  }
  const postRes = await post(app.base, '/admin/settings', { page_name: 'Hacked' });
  assert.equal(postRes.status, 303);
  assert.match(postRes.headers.get('location'), /^\/sign-in/);
  for (const p of ['/', '/history', '/incidents/INC-0013']) {
    assert.equal((await get(app.base, p)).status, 200, p);
  }
});

test('HTTP: Owen (responder) is not offered Team or Settings and direct requests are refused with 403', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const owen = await signInAs(app.base, 'tm_owen');
  assert.ok(owen);
  const adminHtml = await (await get(app.base, '/admin', owen)).text();
  assert.match(adminHtml, /<header[\s\S]*Owen Price[\s\S]*<\/header>/);
  assert.doesNotMatch(adminHtml, /href="\/admin\/team"/);
  assert.doesNotMatch(adminHtml, /href="\/admin\/settings"/);
  assert.match(adminHtml, /href="\/admin\/components"/);

  for (const p of ['/admin/team', '/admin/settings']) {
    const res = await get(app.base, p, owen);
    assert.equal(res.status, 403, p);
    assert.match(await res.text(), /<main>[\s\S]*class="alert"[\s\S]*<\/main>/);
  }
  const refused = [
    ['/admin/settings', { page_name: 'Hacked', company_name: 'x', time_zone: 'UTC' }],
    ['/admin/team', { name: 'Eve', email: 'eve@larkspur.example', role: 'admin' }],
    ['/admin/team/tm_owen', { name: 'Owen Price', email: 'owen@larkspur.example', role: 'admin', active: '1' }],
    ['/admin/components', { name: 'New thing' }],
    ['/admin/groups', { name: 'New group' }],
    ['/admin/components/cmp_api', { name: 'API', hidden: '1' }],
  ];
  for (const [p, data] of refused) {
    const res = await post(app.base, p, data, owen);
    assert.equal(res.status, 403, p);
  }
  assert.equal(app.db.prepare('SELECT page_name FROM settings').get().page_name, 'Larkspur status');
  assert.equal(app.db.prepare("SELECT role FROM team_members WHERE id = 'tm_owen'").get().role, 'responder');
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM team_members").get().n, 3);
  // Responders can still see the components list (read-only).
  const comps = await (await get(app.base, '/admin/components', owen)).text();
  assert.match(comps, /Only admins can add, edit, hide or delete them/);
});

test('HTTP: Nadia (admin) manages team and settings', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const nadia = await signInAs(app.base, 'tm_nadia');
  assert.equal((await get(app.base, '/admin/team', nadia)).status, 200);
  assert.equal((await get(app.base, '/admin/settings', nadia)).status, 200);

  let res = await post(app.base, '/admin/settings', {
    page_name: 'Larkspur status',
    company_name: 'Larkspur Inc',
    time_zone: 'America/New_York',
    support_url: 'https://larkspur.example/help',
    from_email: 'status@larkspur.example',
    logo: '',
  }, nadia);
  assert.equal(res.status, 303);
  const s = app.db.prepare('SELECT * FROM settings').get();
  assert.equal(s.company_name, 'Larkspur Inc');
  assert.equal(s.time_zone, 'America/New_York');
  const ev = app.db.prepare("SELECT * FROM events WHERE type = 'settings.updated'").get();
  assert.equal(ev.actor, 'tm_nadia');

  res = await post(app.base, '/admin/settings', { page_name: 'X', company_name: 'Y', time_zone: 'Not/AZone' }, nadia);
  assert.equal(res.status, 303);
  const page = await (await fetch(app.base + res.headers.get('location'), { headers: { cookie: `sp_session=${nadia}; ${res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')}` } })).text();
  assert.match(page, /<main>[\s\S]*class="alert"[^>]*>[^<]*not a known time zone/);

  res = await post(app.base, '/admin/team', { name: 'Zed Ray', email: 'zed@larkspur.example', role: 'responder' }, nadia);
  assert.equal(res.status, 303);
  assert.equal(app.db.prepare("SELECT role FROM team_members WHERE email = 'zed@larkspur.example'").get().role, 'responder');
  await post(app.base, '/admin/team', { name: 'Out', email: 'out@gmail.com', role: 'responder' }, nadia);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM team_members WHERE email = 'out@gmail.com'").get().n, 0);
  // The last active admin cannot remove their own admin role.
  await post(app.base, '/admin/team/tm_nadia', { name: 'Nadia Brooks', email: 'nadia@larkspur.example', role: 'responder', active: '1' }, nadia);
  assert.equal(app.db.prepare("SELECT role FROM team_members WHERE id = 'tm_nadia'").get().role, 'admin');
});

test('HTTP: deactivated team members lose access at once', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const nadia = await signInAs(app.base, 'tm_nadia');
  const ivy = await signInAs(app.base, 'tm_ivy');
  assert.equal((await get(app.base, '/admin', ivy)).status, 200);
  await post(app.base, '/admin/team/tm_ivy', { name: 'Ivy Chen', email: 'ivy@larkspur.example', role: 'responder' }, nadia);
  assert.equal(app.db.prepare("SELECT active FROM team_members WHERE id = 'tm_ivy'").get().active, 0);
  const res = await get(app.base, '/admin', ivy);
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/sign-in/);
  // And can't sign in again.
  assert.equal(createSignInToken(app.db, 'ivy@larkspur.example', { ALLOWED_EMAIL_DOMAIN: 'larkspur.example' }), null);
  const again = await post(app.base, '/dev/sign-in', { member_id: 'tm_ivy', return_to: '/admin' });
  assert.equal(cookieFrom(again, 'sp_session'), '');
});

test('HTTP: email sign-in link works once, only for active members at the company domain', async (t) => {
  const app = await startTestServer({ NODE_ENV: 'production' });
  t.after(app.close);
  const env = { ALLOWED_EMAIL_DOMAIN: 'larkspur.example' };
  assert.equal(createSignInToken(app.db, 'stranger@larkspur.example', env), null);
  assert.equal(createSignInToken(app.db, 'owen@gmail.com', env), null);
  const res = await post(app.base, '/sign-in', { email: 'Owen@Larkspur.example', next: '/admin' });
  assert.equal(res.status, 303);
  const mail = app.db.prepare("SELECT * FROM notifications WHERE kind = 'team_sign_in'").get();
  assert.equal(mail.to_email, 'owen@larkspur.example');
  assert.equal(mail.status, 'logged');
  const link = mail.body.match(/(\/sign-in\/verify\?[^\s]+)/)[1];
  const first = await get(app.base, link);
  assert.equal(first.status, 303);
  const session = cookieFrom(first, 'sp_session');
  assert.ok(session);
  assert.equal((await get(app.base, '/admin', session)).status, 200);
  assert.equal((await get(app.base, link)).status, 400);
});

test('Phase 2 permission matrix: responders run incidents and maintenance; templates and corrections are for admins', () => {
  for (const action of ['incidents.manage', 'maintenance.manage', 'components.status', 'activity.view']) {
    assert.equal(can(admin, action), true, `admin ${action}`);
    assert.equal(can(responder, action), true, `responder ${action}`);
    assert.equal(can(null, action), false, `visitor ${action}`);
    assert.equal(can(inactive, action), false, `inactive ${action}`);
  }
  for (const action of ['templates.manage', 'incidents.correct']) {
    assert.equal(can(admin, action), true, `admin ${action}`);
    assert.equal(can(responder, action), false, `responder ${action}`);
  }
});

test('HTTP: signed out, the Phase 2 admin screens ask for sign-in', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  for (const p of ['/admin/incidents', '/admin/incidents/new', '/admin/incidents/INC-0013', '/admin/maintenance', '/admin/templates', '/admin/activity']) {
    const res = await get(app.base, p);
    assert.equal(res.status, 303, p);
    assert.match(res.headers.get('location'), /^\/sign-in\?next=/);
  }
});
