'use strict';
// Phase 1 acceptance checks (section 16) and server-side rules, over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client } = require('../testlib/helpers');

const E = (n) => `${n}@tidewater.example`;
const J = 'application/json';

let srv;
test.before(async () => { srv = await startApp(); });
test.after(async () => { await srv.close(); });
async function reset() {
  const c = client(srv.base);
  const r = await c.post('/dev/reset', { form: {} });
  assert.equal(r.status, 303);
}
async function as(name) {
  const c = client(srv.base);
  const r = await c.signInAs(E(name));
  assert.equal(r.status, 303, `sign in as ${name}`);
  return c;
}

test('sign-in: unknown email and inactive person see "Ask an admin to add you."', async () => {
  await reset();
  const c = client(srv.base);
  const r = await c.post('/signin', { form: { email: 'stranger@example.com' } });
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  const ok = await c.post('/signin', { form: { email: 'ANA@tidewater.example' } });
  assert.equal(ok.status, 303);
  const me = await c.get('/api/me');
  assert.equal(me.data.email, E('ana'));
  const anon = await client(srv.base).get('/standups');
  assert.equal(anon.status, 303);
  assert.equal(anon.location, '/signin');
});

test('check 1: Ana sees 9 active people with zones and admins', async () => {
  await reset();
  const ana = await as('ana');
  const page = await ana.page('/admin/people');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-testid="people-active-count">9 active people/);
  const { data } = await ana.get('/api/people');
  assert.equal(data.people.filter((p) => p.active).length, 9);
  const zone = Object.fromEntries(data.people.map((p) => [p.name, p.time_zone]));
  assert.equal(zone['Lee Park'], 'America/Los_Angeles');
  assert.equal(zone['Priya Nair'], 'Asia/Kolkata');
  for (const n of ['Maya Chen', 'Jo Park', 'Tom Bennett']) assert.equal(zone[n], 'Europe/London');
  for (const n of ['Dana Ruiz', 'Ana Lima', 'Sam Okafor', 'Ben Cho']) assert.equal(zone[n], 'America/New_York');
  assert.deepEqual(data.people.filter((p) => p.is_admin).map((p) => p.name).sort(), ['Ana Lima', 'Dana Ruiz']);
  for (const p of data.people) assert.ok(page.text.includes(`data-testid="person-row-${p.email}"`));
});

test('check 2: Jo gets "Admins only" and a direct save is refused', async () => {
  await reset();
  const jo = await as('jo');
  const page = await jo.page('/admin/people');
  assert.equal(page.status, 403);
  assert.match(page.text, /Admins only/);
  assert.doesNotMatch(page.text, /person-row-/);
  const save = await jo.post(`/admin/people/${E('jo')}`, { form: { is_admin: '1' } });
  assert.equal(save.status, 403);
  assert.match(save.text, /Admins only/);
  const add = await jo.post('/admin/people', { json: { name: 'X', email: 'x@tidewater.example' } });
  assert.equal(add.status, 403);
  assert.equal(add.data.error, 'Admins only');
  const deact = await jo.post(`/admin/people/${E('ana')}/deactivate`, { form: {} });
  assert.equal(deact.status, 403);
});

test('check 3: Ben sees only Product daily; Leadership weekly is "Not found"; Ana sees both', async () => {
  await reset();
  const ben = await as('ben');
  const list = await ben.page('/standups');
  assert.match(list.text, /standup-row-Product daily/);
  assert.doesNotMatch(list.text, /Leadership weekly/);
  const lw = await ben.page('/standups/leadership-weekly/settings');
  assert.equal(lw.status, 404);
  assert.match(lw.text, /Not found/);
  const ana = await as('ana');
  const { data } = await ana.get('/api/standups');
  const lwId = data.standups.find((s) => s.name === 'Leadership weekly').id;
  assert.deepEqual(data.standups.map((s) => s.name), ['Leadership weekly', 'Product daily']);
  const byId = await ben.get(`/standups/${lwId}/settings`);
  assert.equal(byId.status, 404);
  const post = await ben.post(`/standups/${lwId}/settings`, { form: { due_time: '11:00' } });
  assert.equal(post.status, 404);
  assert.match(post.text, /Not found/);
  const schedule = Object.fromEntries(data.standups.map((s) => [s.name, s.schedule]));
  assert.equal(schedule['Product daily'], "Mon–Fri at 09:30, each person's time");
  assert.equal(schedule['Leadership weekly'], 'Mon at 08:00 America/New_York');
});

test('check 4: Sam sees the Product daily schedule preview', async () => {
  await reset();
  const sam = await as('sam');
  const { data } = await sam.get('/api/standups/product-daily');
  const rows = Object.fromEntries(data.preview.map((r) => [r.name, r]));
  assert.equal(data.preview.length, 7);
  assert.ok(!rows['Dana Ruiz']);
  const expect = {
    'Lee Park': ['2026-10-14', '09:30', '16:30'],
    'Priya Nair': ['2026-10-15', '09:30', '04:00'],
    'Maya Chen': ['2026-10-15', '09:30', '08:30'],
    'Jo Park': ['2026-10-15', '09:30', '08:30'],
    'Sam Okafor': ['2026-10-15', '09:30', '13:30'],
    'Ben Cho': ['2026-10-15', '09:30', '13:30'],
    'Tom Bennett': ['2026-10-19', '09:30', '08:30'],
  };
  for (const [name, [date, local, utc]] of Object.entries(expect)) {
    assert.deepEqual([rows[name].report_date, rows[name].prompt_local, rows[name].prompt_utc], [date, local, utc], name);
  }
  assert.equal(rows['Tom Bennett'].away_until, '2026-10-16');
  const page = await sam.page('/standups/product-daily/settings');
  assert.match(page.text, /data-testid="preview-date-Lee Park">Wed 14 Oct</);
  assert.match(page.text, /data-testid="preview-prompt-utc-Lee Park">16:30 UTC</);
  assert.match(page.text, /data-testid="preview-date-Tom Bennett">Mon 19 Oct</);
  assert.match(page.text, /data-testid="preview-note-Tom Bennett">Away until Fri 16 Oct</);
  assert.doesNotMatch(page.text, /preview-row-Dana Ruiz/);
});

test('check 5: Ana sees the Leadership weekly preview in each person\'s own time', async () => {
  await reset();
  const ana = await as('ana');
  const { data } = await ana.get('/api/standups/leadership-weekly');
  const rows = Object.fromEntries(data.preview.map((r) => [r.name, r]));
  assert.equal(data.preview.length, 3);
  for (const n of ['Dana Ruiz', 'Sam Okafor']) {
    assert.deepEqual([rows[n].report_date, rows[n].prompt_local, rows[n].due_local, rows[n].time_zone, rows[n].prompt_utc],
      ['2026-10-19', '08:00', '10:00', 'America/New_York', '12:00']);
  }
  assert.deepEqual([rows['Maya Chen'].report_date, rows['Maya Chen'].prompt_local, rows['Maya Chen'].due_local, rows['Maya Chen'].time_zone, rows['Maya Chen'].prompt_utc],
    ['2026-10-19', '13:00', '15:00', 'Europe/London', '12:00']);
});

test('check 6: settings refusals for Sam; Ben is read-only and refused', async () => {
  await reset();
  const sam = await as('sam');
  let r = await sam.post('/standups/product-daily/settings', { form: { due_time: '09:00' } });
  assert.equal(r.status, 400);
  assert.match(r.text, /The due time must be later than the prompt time\./);
  r = await sam.post('/standups/product-daily/questions', { form: { text: 'Another blocker?', kind: 'blocker' } });
  assert.equal(r.status, 400);
  assert.match(r.text, /A standup can have only one blocker question\./);
  r = await sam.post('/standups/product-daily/settings', { form: { reminder_minutes: '180' } });
  assert.equal(r.status, 400);
  assert.match(r.text, /The reminder must come before the due time\./);
  // Full form post (as the browser sends it) also works.
  r = await sam.post('/standups/product-daily/settings', { form: {
    name: 'Product daily', visibility: 'team', timing: 'local', time_zone: 'America/New_York', days: ['', '1', '2', '3', '4', '5'],
    prompt_time: '09:30', due_time: '12:00', reminder_minutes: '90', summary_time: '13:00' } });
  assert.equal(r.status, 303);

  const ben = await as('ben');
  const page = await ben.page('/standups/product-daily/settings');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-testid="settings-read-only"/);
  assert.doesNotMatch(page.text, /data-testid="settings-save"/);
  assert.doesNotMatch(page.text, /data-testid="new-question-add"/);
  assert.match(page.text, /data-testid="settings-name"[^>]*/);
  const msg = 'Only managers of Product daily and admins can change this standup.';
  r = await ben.post('/standups/product-daily/settings', { form: { due_time: '11:00' } });
  assert.equal(r.status, 403); assert.match(r.text, new RegExp(msg.replace(/\./g, '\\.')));
  r = await ben.post('/standups/product-daily/settings', { json: { due_time: '11:00' } });
  assert.equal(r.status, 403); assert.equal(r.data.error, msg);
  r = await ben.post('/standups/product-daily/questions', { json: { text: 'Mood?', kind: 'text' } });
  assert.equal(r.data.error, msg);
  r = await ben.post(`/standups/product-daily/members/${E('jo')}/remove`, { json: {} });
  assert.equal(r.status, 403); assert.equal(r.data.error, msg);
  r = await ben.post('/standups/product-daily/members', { json: { person: E('ana'), reports: true } });
  assert.equal(r.status, 403); assert.equal(r.data.error, msg);
});

test('check 7: deactivating Tom; last-admin rule', async () => {
  await reset();
  const ana = await as('ana');
  let r = await ana.post(`/admin/people/${E('tom')}/deactivate`, { form: {} });
  assert.equal(r.status, 303);
  const { data } = await ana.get('/api/standups/product-daily');
  assert.ok(!data.members.some((m) => m.email === E('tom')));
  assert.ok(!data.preview.some((p) => p.name === 'Tom Bennett'));
  const tom = client(srv.base);
  r = await tom.signInAs(E('tom'));
  assert.equal(r.status, 403);
  assert.match(r.text, /Ask an admin to add you\./);
  r = await tom.post('/signin', { form: { email: E('tom') } });
  assert.match(r.text, /Ask an admin to add you\./);

  r = await ana.post(`/admin/people/${E('dana')}`, { form: { is_admin: '0' } });
  assert.equal(r.status, 303);
  r = await ana.post(`/admin/people/${E('ana')}`, { form: { is_admin: '0' } });
  assert.equal(r.status, 409);
  assert.match(r.text, /At least one active admin is needed\./);
  r = await ana.post(`/admin/people/${E('ana')}/deactivate`, { json: {} });
  assert.equal(r.data.error, 'At least one active admin is needed.');
});

test('check 8: development clock and reset', async () => {
  await reset();
  const ana = await as('ana');
  let page = await ana.page('/standups');
  assert.match(page.text, /data-testid="dev-clock">Now: Wed 14 Oct 2026, 14:00 UTC</);
  await ana.post('/dev/clock/plus-hour', { form: { back: '/standups' } });
  page = await ana.page('/standups');
  assert.match(page.text, /Now: Wed 14 Oct 2026, 15:00 UTC/);
  await ana.post(`/admin/people/${E('tom')}/deactivate`, { form: {} });
  await ana.post(`/admin/people/${E('dana')}`, { form: { is_admin: '0' } });
  await ana.post('/dev/reset', { form: { back: '/standups' } });
  page = await ana.page('/standups');
  assert.match(page.text, /Now: Wed 14 Oct 2026, 14:00 UTC/);
  const { data } = await ana.get('/api/people');
  const tom = data.people.find((p) => p.name === 'Tom Bennett');
  assert.equal(tom.active, true);
  assert.equal(data.people.find((p) => p.name === 'Dana Ruiz').is_admin, true);
  const pd = await ana.get('/api/standups/product-daily');
  assert.ok(pd.data.members.some((m) => m.email === E('tom')));
  // Set the clock to a UTC date-time and +1 day.
  await ana.post('/dev/clock', { form: { value: '2026-10-26T09:00' } });
  await ana.post('/dev/clock/plus-day', { form: {} });
  const clock = await ana.get('/dev/clock');
  assert.equal(clock.data.now, '2026-10-27T09:00:00Z');
});

test('R3 validation messages and question rules', async () => {
  await reset();
  const ana = await as('ana');
  const post = (url, json) => ana.post(url, { json });
  const s = '/standups/product-daily';
  assert.equal((await post(`${s}/settings`, { name: 'LEADERSHIP WEEKLY' })).data.error, 'A standup with this name already exists.');
  assert.equal((await post(`${s}/settings`, { days: [] })).data.error, 'Pick at least one day.');
  assert.equal((await post(`${s}/settings`, { time_zone: 'Mars/Olympus' })).data.error, 'Pick a time zone from the list.');
  assert.equal((await post(`${s}/settings`, { prompt_time: '03:30' })).data.error, 'Prompt and due times must be between 04:00 and 22:00.');
  assert.equal((await post(`${s}/settings`, { due_time: '22:30' })).data.error, 'Prompt and due times must be between 04:00 and 22:00.');
  assert.equal((await post(`${s}/settings`, { due_time: '09:30' })).data.error, 'The due time must be later than the prompt time.');
  assert.equal((await post(`${s}/settings`, { reminder_minutes: 150 })).data.error, 'The reminder must come before the due time.');
  assert.equal((await post(`${s}/settings`, { reminder_minutes: 149 })).status, 200);
  assert.equal((await post(`${s}/settings`, { time_zone: 'Asia/Kolkata', days: [1, 3, 5] })).status, 200);
  assert.equal((await post(`${s}/questions`, { text: 'Mood?', kind: 'choice', options: ['Good', 'good'] })).data.error, 'Choice questions need 2 to 6 different options.');
  assert.equal((await post(`${s}/questions`, { text: 'Mood?', kind: 'choice', options: ['Good'] })).data.error, 'Choice questions need 2 to 6 different options.');
  assert.equal((await post(`${s}/questions`, { text: 'Mood?', kind: 'choice', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).data.error, 'Choice questions need 2 to 6 different options.');

  const { data } = await ana.get('/api/standups/product-daily');
  const q1 = data.questions[0];
  assert.equal((await post(`${s}/questions/${q1.id}`, { kind: 'choice', options: ['A', 'B'] })).data.error, 'Archive this question and add a new one instead.');
  assert.equal((await post(`${s}/questions/${q1.id}`, { text: 'What did you finish since your last update?' })).status, 200);
  // Up to 8 questions.
  for (let i = 0; i < 4; i++) assert.equal((await post(`${s}/questions`, { text: `Extra ${i}`, kind: 'text' })).status, 200);
  assert.equal((await post(`${s}/questions`, { text: 'Ninth', kind: 'text' })).data.error, 'A standup needs 1 to 8 questions.');
  // Reorder and archive.
  let after = (await ana.get('/api/standups/product-daily')).data;
  const last = after.questions[after.questions.length - 1];
  assert.equal((await post(`${s}/questions/${last.id}/move`, { direction: 'up' })).status, 200);
  after = (await ana.get('/api/standups/product-daily')).data;
  assert.equal(after.questions[after.questions.length - 2].id, last.id);
  assert.equal((await post(`${s}/questions/${last.id}/archive`, {})).status, 200);
  after = (await ana.get('/api/standups/product-daily')).data;
  assert.equal(after.questions.length, 7);
  assert.equal(after.archived_questions.length, 1);
  // A blocker question can't stop being required.
  const blocker = after.questions.find((q) => q.kind === 'blocker');
  await post(`${s}/questions/${blocker.id}`, { required: false });
  after = (await ana.get('/api/standups/product-daily')).data;
  assert.equal(after.questions.find((q) => q.id === blocker.id).required, true);
});

test('R3: the last active question cannot be archived', async () => {
  await reset();
  const ana = await as('ana');
  const r = await ana.post('/standups', { json: { name: 'Solo', days: [2], questions: [{ text: 'Only one?', kind: 'text', required: true }] } });
  assert.equal(r.status, 200);
  const { data } = await ana.get(`/api/standups/${r.data.result.id}`);
  const out = await ana.post(`/standups/${r.data.result.id}/questions/${data.questions[0].id}/archive`, { json: {} });
  assert.equal(out.data.error, 'A standup needs 1 to 8 questions.');
  const none = await ana.post('/standups', { json: { name: 'Empty', days: [2], questions: [] } });
  assert.equal(none.data.error, 'A standup needs 1 to 8 questions.');
  const dup = await ana.post('/standups', { json: { name: 'product DAILY', questions: [{ text: 'Q', kind: 'text' }] } });
  assert.equal(dup.data.error, 'A standup with this name already exists.');
  const sam = await as('sam');
  const notAdmin = await sam.post('/standups', { json: { name: 'Mine', questions: [{ text: 'Q', kind: 'text' }] } });
  assert.equal(notAdmin.status, 403);
});

test('R4: removing a member deletes open unsubmitted check-ins and keeps reports; re-adding sets joined_at', async () => {
  await reset();
  const sam = await as('sam');
  const db = srv.app.db;
  const countFor = (email, status) => db.prepare(`SELECT COUNT(*) AS n FROM check_in c JOIN person p ON p.id = c.person_id WHERE p.email = ? AND c.status = ?`).get(email, status).n;
  assert.equal(countFor(E('jo'), 'open'), 1);
  let r = await sam.post(`/standups/product-daily/members/${E('jo')}/remove`, { form: {} });
  assert.equal(r.status, 303);
  assert.equal(countFor(E('jo'), 'open'), 0);
  assert.equal(countFor(E('jo'), 'on_time'), 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM blocker b JOIN person p ON p.id = b.person_id WHERE p.email = ? AND b.status = 'open'").get(E('jo')).n, 1);
  r = await sam.post('/standups/product-daily/members', { form: { person: E('jo'), reports: ['0', '1'] } });
  assert.equal(r.status, 303);
  const m = db.prepare("SELECT m.* FROM member m JOIN person p ON p.id = m.person_id JOIN standup s ON s.id = m.standup_id WHERE p.email = ? AND s.name = 'Product daily'").get(E('jo'));
  assert.equal(m.joined_at, '2026-10-14T14:00:00Z');
  assert.equal(m.removed_at, null);
  // Added after today's prompt: starts tomorrow.
  const { data } = await sam.get('/api/standups/product-daily');
  assert.equal(data.preview.find((p) => p.name === 'Jo Park').report_date, '2026-10-15');
  r = await sam.post('/standups/product-daily/members', { json: { person: E('jo'), reports: true } });
  assert.equal(r.status, 409);
  // Unticking reports deletes Ben's open check-in.
  assert.equal(countFor(E('ben'), 'open'), 1);
  r = await sam.post(`/standups/product-daily/members/${E('ben')}`, { form: { reports: '0', is_manager: '0', email_summary: '0' } });
  assert.equal(r.status, 303);
  assert.equal(countFor(E('ben'), 'open'), 0);
});

test('R13: admins add and edit people; deactivating removes them from standups; reactivating does not add back', async () => {
  await reset();
  const ana = await as('ana');
  let r = await ana.post('/admin/people', { form: { name: 'Kai Ito', email: 'Kai@Tidewater.example', time_zone: 'Asia/Tokyo', is_admin: '0' } });
  assert.equal(r.status, 303);
  let people = (await ana.get('/api/people')).data.people;
  assert.equal(people.find((p) => p.name === 'Kai Ito').email, 'kai@tidewater.example');
  r = await ana.post('/admin/people', { json: { name: 'Kai Two', email: 'kai@tidewater.example' } });
  assert.equal(r.data.error, 'A person with this email already exists.');
  r = await ana.post('/admin/people', { json: { name: 'Zed', email: 'zed@tidewater.example', time_zone: 'Nowhere/Land' } });
  assert.equal(r.data.error, 'Pick a time zone from the list.');
  r = await ana.post('/admin/people', { json: { name: '', email: 'zed@tidewater.example' } });
  assert.equal(r.status, 400);
  r = await ana.post(`/admin/people/${E('lee')}`, { json: { time_zone: 'America/Denver' } });
  assert.equal(r.status, 200);
  await ana.post(`/admin/people/${E('sam')}/deactivate`, { json: {} });
  const db = srv.app.db;
  const removed = db.prepare("SELECT COUNT(*) AS n FROM member m JOIN person p ON p.id = m.person_id WHERE p.email = ? AND m.removed_at IS NOT NULL").get(E('sam')).n;
  assert.equal(removed, 2);
  await ana.post(`/admin/people/${E('sam')}/reactivate`, { json: {} });
  people = (await ana.get('/api/people')).data.people;
  assert.equal(people.find((p) => p.name === 'Sam Okafor').active, true);
  const pd = (await ana.get('/api/standups/product-daily')).data;
  assert.ok(!pd.members.some((m) => m.email === E('sam')));
  // The open blocker stays open.
  assert.equal(db.prepare("SELECT status FROM blocker WHERE text = 'Waiting on Apple review for the 4.2 build'").get().status, 'open');
});

test('R18: opening pages writes nothing', async () => {
  await reset();
  const db = srv.app.db;
  const snapshot = () => ['person', 'standup', 'question', 'member', 'check_in', 'answer', 'blocker', 'out_of_office', 'notification', 'summary_run']
    .map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n).join(',');
  const before = snapshot();
  const ana = await as('ana');
  for (const url of ['/standups', '/standups/product-daily/settings', '/standups/leadership-weekly/settings', '/admin/people', '/api/standups/product-daily']) {
    await ana.page(url);
  }
  assert.equal(snapshot(), before);
});

test('text people type is shown as text, never as HTML', async () => {
  await reset();
  const ana = await as('ana');
  await ana.post(`/admin/people/${E('lee')}`, { json: { name: '<script>alert(1)</script>' } });
  const page = await ana.page('/admin/people');
  assert.doesNotMatch(page.text, /<script>alert/);
  assert.match(page.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('production: no development toolbar and its endpoints are 404', async () => {
  const prod = await startApp({ production: true });
  try {
    const c = client(prod.base);
    for (const url of ['/dev/reset', '/dev/sign-in-as', '/dev/clock', '/dev/clock/plus-hour', '/dev/clock/plus-day']) {
      const r = await c.post(url, { form: { email: E('ana'), value: '2026-10-14T14:00' } });
      assert.equal(r.status, 404, url);
    }
    assert.equal((await c.get('/dev/clock')).status, 404);
    const ok = await c.post('/signin', { form: { email: E('ana') } });
    assert.equal(ok.status, 303);
    const page = await c.page('/standups');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /dev-toolbar|dev-clock|dev-reset|dev-sign-in-as/);
    // now() is the real clock, not the stored development clock.
    assert.ok(Math.abs(prod.app.clock.now() - Date.now()) < 5000);
  } finally {
    await prod.close();
  }
});
