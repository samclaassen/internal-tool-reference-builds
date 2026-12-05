// Phase 1 acceptance checks (section 16), run over HTTP against a fresh seed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf, rowText } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

async function reset() {
  const c = app.client();
  const r = await c.post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
}
beforeEach(reset);

const id = (sql, ...args) => app.db.prepare(sql).get(...args).id;
const personId = (name) => id('SELECT id FROM person WHERE name = ?', name);
const teamId = (name) => id('SELECT id FROM team WHERE name = ?', name);
const collectionId = (name) => id('SELECT id FROM collection WHERE name = ?', name);

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}

test('Dana sees 11 people with teams, admins, active state and Slack', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.get('/admin/people');
  assert.equal(r.status, 200);
  const rows = [...r.text.matchAll(/<tr data-person="([^"]+)">/g)].map((m) => m[1]);
  assert.equal(rows.length, 11);
  const expected = {
    'dana@pinecrest.example': ['Dana Ruiz', 'Operations', 'admin', 'active', 'U0DANA'],
    'ana@pinecrest.example': ['Ana Lima', 'Operations', 'no', 'active', 'U0ANA'],
    'ben@pinecrest.example': ['Ben Cho', 'Operations', 'admin', 'active', 'U0BEN'],
    'sam@pinecrest.example': ['Sam Okafor', 'Engineering', 'no', 'active', 'U0SAM'],
    'jo@pinecrest.example': ['Jo Park', 'Engineering', 'no', 'active', 'U0JO'],
    'rosa@pinecrest.example': ['Rosa Quinn', 'Sales', 'no', 'active', 'U0ROSA'],
    'lee@pinecrest.example': ['Lee Park', 'Sales', 'no', 'active', 'U0LEE'],
    'priya@pinecrest.example': ['Priya Nair', 'Support', 'no', 'active', 'U0PRIYA'],
    'tom@pinecrest.example': ['Tom Bennett', 'Support', 'no', 'active', 'U0TOM'],
    'maya@pinecrest.example': ['Maya Chen', 'Design', 'no', 'active', 'not linked'],
    'kai@pinecrest.example': ['Kai Brooks', 'Operations', 'no', 'inactive', 'not linked'],
  };
  for (const [email, [name, team, admin, active, slack]] of Object.entries(expected)) {
    const t = rowText(r.text, 'person', email);
    assert.ok(t.startsWith(`${name} ${email} ${team} ${admin} ${active} ${slack}`), `${email}: ${t}`);
  }
  assert.match(textOf(r.text), /10 active, 1 inactive/);
});

test('Jo gets "Admins only" for admin pages, also by URL, and direct saves are refused', async () => {
  const jo = await as('jo@pinecrest.example');
  for (const path of ['/admin', '/admin/people', '/admin/collections', `/admin/people/${personId('Tom Bennett')}`, `/admin/collections/${collectionId('Finance')}`, '/insights']) {
    const r = await jo.get(path);
    assert.equal(r.status, 403, path);
    assert.match(r.text, /<h1>Admins only<\/h1>/, path);
  }
  const home = await jo.get('/');
  assert.doesNotMatch(home.text, /href="\/admin"/);

  const tom = personId('Tom Bennett');
  const attempts = [
    [`/admin/people/${tom}`, { name: 'Hacked', email: 'tom@pinecrest.example', team_id: teamId('Support'), is_admin: '1' }],
    [`/admin/people/${tom}/deactivate`, {}],
    ['/admin/people', { name: 'New', email: 'new@pinecrest.example', team_id: teamId('Support') }],
    ['/admin/teams', { name: 'Hackers' }],
    [`/admin/teams/${teamId('Design')}/delete`, {}],
    ['/admin/collections', { name: 'Mine', visibility: 'everyone' }],
    [`/admin/collections/${collectionId('Sales playbook')}/editors`, { person_id: personId('Jo Park') }],
    [`/admin/collections/${collectionId('Finance')}`, { name: 'Finance', visibility: 'everyone' }],
  ];
  for (const [path, form] of attempts) {
    const r = await jo.post(path, form);
    assert.equal(r.status, 403, path);
    assert.match(r.text, /Admins only/);
  }
  const json = await jo.post(`/admin/people/${tom}`, { name: 'Hacked' }, { headers: { accept: 'application/json' } });
  assert.equal(json.status, 403);
  assert.deepEqual(JSON.parse(json.text), { error: 'Admins only' });

  const t = app.db.prepare('SELECT * FROM person WHERE id = ?').get(tom);
  assert.equal(t.name, 'Tom Bennett');
  assert.equal(t.is_admin, 0);
  assert.equal(t.active, 1);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM team WHERE name = 'Hackers'").get().n, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM person').get().n, 11);
});

test('Admin → Collections lists visibility, teams and editors', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.get('/admin/collections');
  assert.equal(r.status, 200);
  assert.equal(rowText(r.text, 'collection', 'IT & Accounts'), 'IT & Accounts – everyone Ben Cho, Sam Okafor, Kai Brooks (inactive) Edit');
  assert.equal(rowText(r.text, 'collection', 'People & Policies'), 'People & Policies – everyone Ana Lima, Dana Ruiz Edit');
  assert.equal(rowText(r.text, 'collection', 'Sales playbook'), 'Sales playbook – Sales Rosa Quinn, Lee Park Edit');
  assert.equal(rowText(r.text, 'collection', 'Finance'), 'Finance – Operations Ana Lima Edit');
});

test('R3: Jo can\'t edit Sales playbook; Finance can\'t be narrowed to Sales while Ana edits it', async () => {
  const dana = await as('dana@pinecrest.example');
  const sales = collectionId('Sales playbook');
  const r1 = await dana.post(`/admin/collections/${sales}/editors`, { person_id: personId('Jo Park') });
  assert.equal(r1.status, 400);
  assert.match(textOf(r1.text), /Jo Park can't see Sales playbook, so they can't edit it\./);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM collection_editor WHERE collection_id = ?').get(sales).n, 2);

  const finance = collectionId('Finance');
  const r2 = await dana.post(`/admin/collections/${finance}`, { name: 'Finance', description: '', visibility: 'teams', team_ids: [teamId('Sales')] });
  assert.equal(r2.status, 400);
  assert.match(textOf(r2.text), /Ana Lima edits Finance and couldn't see it any more\. Remove them as an editor first\./);
  const teams = app.db.prepare('SELECT t.name FROM collection_team ct JOIN team t ON t.id = ct.team_id WHERE ct.collection_id = ?').all(finance).map((x) => x.name);
  assert.deepEqual(teams, ['Operations']);

  // Inactive people can't become editors; admins can always see, so Ben can edit Sales playbook.
  const r3 = await dana.post(`/admin/collections/${sales}/editors`, { person_id: personId('Kai Brooks') });
  assert.match(textOf(r3.text), /Kai Brooks is inactive, so they can't edit Sales playbook\./);
  const r4 = await dana.post(`/admin/collections/${sales}/editors`, { person_id: personId('Ben Cho') });
  assert.equal(r4.status, 303);
  // Adding Sales and Operations together keeps Ana able to see Finance.
  const r5 = await dana.post(`/admin/collections/${finance}`, { name: 'Finance', visibility: 'teams', team_ids: [teamId('Sales'), teamId('Operations')] });
  assert.equal(r5.status, 303);
  // Removing an editor works, and their cards stay with them.
  const r6 = await dana.post(`/admin/collections/${collectionId('IT & Accounts')}/editors/${personId('Kai Brooks')}/remove`, {});
  assert.equal(r6.status, 303);
  assert.equal(app.db.prepare('SELECT owner_id FROM card WHERE number = 112').get().owner_id, personId('Kai Brooks'));
  // Teams visibility needs at least one team.
  const r7 = await dana.post(`/admin/collections/${finance}`, { name: 'Finance', visibility: 'teams' });
  assert.match(textOf(r7.text), /Pick at least one team that can see Finance\./);
});

test('R3: a person who edits a team-only collection can\'t be moved out of its teams', async () => {
  const dana = await as('dana@pinecrest.example');
  const ana = personId('Ana Lima');
  const r = await dana.post(`/admin/people/${ana}`, { name: 'Ana Lima', email: 'ana@pinecrest.example', team_id: teamId('Sales'), slack_user_id: 'U0ANA' });
  assert.equal(r.status, 400);
  assert.match(textOf(r.text), /Ana Lima edits Finance and couldn't see it any more\. Remove them as an editor first\./);
});

test('R15: teams and collections in use can\'t be deleted', async () => {
  const dana = await as('dana@pinecrest.example');
  const r1 = await dana.post(`/admin/teams/${teamId('Sales')}/delete`, {});
  assert.equal(r1.status, 400);
  assert.match(textOf(r1.text), /Sales has 2 people and is used by 1 collection, so it can't be deleted\./);
  const r2 = await dana.post(`/admin/collections/${collectionId('IT & Accounts')}/delete`, {});
  assert.equal(r2.status, 400);
  assert.match(textOf(r2.text), /IT & Accounts has 6 cards, so it can't be deleted\./);
  const r3 = await dana.post(`/admin/teams/${teamId('Design')}/delete`, {});
  assert.match(textOf(r3.text), /Design has 1 person, so it can't be deleted\./);
  const r4 = await dana.post(`/admin/teams/${teamId('Operations')}/delete`, {});
  assert.match(textOf(r4.text), /Operations has 4 people and is used by 1 collection, so it can't be deleted\./);

  // An unused team and an empty collection can be deleted.
  assert.equal((await dana.post('/admin/teams', { name: 'Legal' })).status, 303);
  assert.match(textOf((await dana.post('/admin/teams', { name: 'legal' })).text), /There is already a team called Legal\./);
  assert.equal((await dana.post(`/admin/teams/${teamId('Legal')}/delete`, {})).status, 303);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM team WHERE name = 'Legal'").get().n, 0);
  const created = await dana.post('/admin/collections', { name: 'Legal docs', description: 'Contracts', visibility: 'everyone' });
  assert.equal(created.status, 303);
  assert.match(textOf((await dana.post('/admin/collections', { name: 'legal DOCS', visibility: 'everyone' })).text), /There is already a collection called Legal docs\./);
  assert.equal((await dana.post(`/admin/collections/${collectionId('Legal docs')}/delete`, {})).status, 303);
});

test('R15: at least one active admin; a deactivated person sees "Ask an admin to add you."', async () => {
  const dana = await as('dana@pinecrest.example');
  const ben = personId('Ben Cho');
  const danaId = personId('Dana Ruiz');
  const r1 = await dana.post(`/admin/people/${ben}`, { name: 'Ben Cho', email: 'ben@pinecrest.example', team_id: teamId('Operations'), slack_user_id: 'U0BEN' });
  assert.equal(r1.status, 303);
  assert.equal(app.db.prepare('SELECT is_admin FROM person WHERE id = ?').get(ben).is_admin, 0);

  const r2 = await dana.post(`/admin/people/${danaId}`, { name: 'Dana Ruiz', email: 'dana@pinecrest.example', team_id: teamId('Operations'), slack_user_id: 'U0DANA' });
  assert.equal(r2.status, 400);
  assert.match(textOf(r2.text), /At least one active admin is needed\./);
  assert.equal(app.db.prepare('SELECT is_admin FROM person WHERE id = ?').get(danaId).is_admin, 1);
  const r3 = await dana.post(`/admin/people/${danaId}/deactivate`, {});
  assert.match(textOf(r3.text), /At least one active admin is needed\./);

  const tom = personId('Tom Bennett');
  assert.equal((await dana.post(`/admin/people/${tom}/deactivate`, {})).status, 303);
  const people = await dana.get('/admin/people');
  assert.match(rowText(people.text, 'person', 'tom@pinecrest.example'), /Tom Bennett tom@pinecrest\.example Support no inactive U0TOM/);

  const tomClient = await as('tom@pinecrest.example');
  const r4 = await tomClient.get('/');
  assert.equal(r4.status, 403);
  assert.match(r4.text, /Ask an admin to add you\./);
  assert.doesNotMatch(r4.text, /<nav aria-label="Main">/);

  // Reactivating lets Tom back in.
  assert.equal((await dana.post(`/admin/people/${tom}/reactivate`, {})).status, 303);
  assert.equal((await tomClient.get('/')).status, 200);
});

test('Unknown emails and signed-out visitors can\'t get in', async () => {
  const stranger = await as('stranger@elsewhere.example');
  const r = await stranger.get('/admin/people');
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  const anon = app.client();
  const r2 = await anon.get('/');
  assert.equal(r2.status, 401);
  assert.match(r2.text, /id="dev-tools"/);
  const r3 = await anon.post('/admin/teams', { name: 'Nope' });
  assert.equal(r3.status, 401);
});

test('Toolbar clock, +1 day and Reset to seed data', async () => {
  const dana = await as('dana@pinecrest.example');
  let r = await dana.get('/admin/people');
  assert.match(r.text, /id="dev-tools"/);
  assert.match(textOf(r.text), /Today: Wed 14 Oct 2026, 09:00 \(America\/New_York\)/);

  r = await dana.follow(await dana.post('/dev/clock/plus-day', { back: '/admin/people' }));
  assert.match(textOf(r.text), /Today: Thu 15 Oct 2026, 09:00 \(America\/New_York\)/);
  assert.equal(app.clock.today(), '2026-10-15');

  r = await dana.follow(await dana.post('/dev/clock', { date: '2026-12-31', time: '23:45', back: '/' }));
  assert.match(textOf(r.text), /Today: Thu 31 Dec 2026, 23:45 \(America\/New_York\)/);
  assert.equal(app.clock.nowIso(), '2027-01-01T04:45:00Z');

  // Change things, then reset.
  await dana.post(`/admin/people/${personId('Ben Cho')}`, { name: 'Ben Cho', email: 'ben@pinecrest.example', team_id: teamId('Operations'), slack_user_id: 'U0BEN' });
  await dana.post(`/admin/people/${personId('Tom Bennett')}/deactivate`, {});
  assert.equal(app.db.prepare("SELECT is_admin FROM person WHERE name = 'Ben Cho'").get().is_admin, 0);

  r = await dana.follow(await dana.post('/dev/reset', { back: '/admin/people' }));
  assert.match(textOf(r.text), /Today: Wed 14 Oct 2026, 09:00 \(America\/New_York\)/);
  assert.equal(app.db.prepare("SELECT is_admin FROM person WHERE name = 'Ben Cho'").get().is_admin, 1);
  assert.equal(app.db.prepare("SELECT active FROM person WHERE name = 'Tom Bennett'").get().active, 1);
  // Dana is still signed in after the reset (sign-in is by email).
  assert.equal(r.status, 200);
  assert.match(rowText(r.text, 'person', 'ben@pinecrest.example'), /Ben Cho ben@pinecrest\.example Operations admin active U0BEN/);
});

test('Admins can add and edit people, including a Slack ID by hand', async () => {
  const dana = await as('dana@pinecrest.example');
  const r1 = await dana.post('/admin/people', { name: 'Nia Ward', email: 'Nia@Pinecrest.example', team_id: teamId('Design') });
  assert.equal(r1.status, 303);
  const nia = app.db.prepare("SELECT * FROM person WHERE name = 'Nia Ward'").get();
  assert.equal(nia.email, 'nia@pinecrest.example');
  assert.equal(nia.active, 1);
  assert.equal(nia.is_admin, 0);
  const dup = await dana.post('/admin/people', { name: 'Other', email: 'nia@pinecrest.example', team_id: teamId('Design') });
  assert.match(textOf(dup.text), /nia@pinecrest\.example is already used by Nia Ward\./);
  const slackDup = await dana.post(`/admin/people/${nia.id}`, { name: 'Nia Ward', email: 'nia@pinecrest.example', team_id: teamId('Design'), slack_user_id: 'U0JO' });
  assert.match(textOf(slackDup.text), /U0JO is already linked to Jo Park\./);
  const ok = await dana.post(`/admin/people/${personId('Maya Chen')}`, { name: 'Maya Chen', email: 'maya@pinecrest.example', team_id: teamId('Design'), slack_user_id: 'u0maya' });
  assert.equal(ok.status, 303);
  assert.equal(app.db.prepare("SELECT slack_user_id FROM person WHERE name = 'Maya Chen'").get().slack_user_id, 'U0MAYA');
  const bad = await dana.post('/admin/people', { name: '', email: 'x@pinecrest.example', team_id: teamId('Design') });
  assert.match(textOf(bad.text), /Enter a name of 1 to 80 characters\./);
});

test('Typed text is shown as text, never as HTML', async () => {
  const dana = await as('dana@pinecrest.example');
  await dana.post('/admin/teams', { name: '<b>Evil</b>' });
  const r = await dana.get('/admin/people');
  assert.match(r.text, /&lt;b&gt;Evil&lt;\/b&gt;/);
  assert.doesNotMatch(r.text, /<b>Evil<\/b>/);
});

test('Cross-site form posts are refused', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.post('/admin/teams', { name: 'Via CSRF' }, { headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});
