// HTTP tests: the Phase 1 acceptance checks, clicked through as forms, plus
// server-side enforcement. The seed is loaded with the spec's own "today"
// (Thursday, October 15, 2026) so the messages match the spec word for word.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client, textOf, flashOf } from './helpers.js';

let t;
before(async () => {
  t = await startApp();
});
after(async () => {
  await t.stop();
});

const reset = async () => {
  const c = client(t.base);
  const r = await c.post('/dev/reset', { back: '/signin' });
  assert.equal(r.status, 200);
};

const signedIn = async (email) => {
  const c = client(t.base);
  const r = await c.signIn(email);
  assert.equal(r.status, 200, `sign in as ${email}`);
  return c;
};

test('sign-in: unknown and inactive emails see "Ask your manager to add you."', async () => {
  await reset();
  const c = client(t.base);
  let r = await c.get('/');
  assert.match(r.url, /\/signin$/);
  r = await c.signIn('stranger@example.com');
  assert.equal(r.status, 403);
  assert.ok(textOf(r.text).includes('Ask your manager to add you.'));
  assert.ok(!c.jar.has('sid'));

  // Emails are matched case-insensitively
  r = await c.signIn('  ROSA@harborcafe.example ');
  assert.equal(r.status, 200);
  assert.ok(textOf(r.text).includes('Week of Oct 19 Draft')); // the manager's home is the Schedule (Phase 2)

  // An inactive person cannot sign in
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'per_mia'").run();
  r = await client(t.base).signIn('mia@harborcafe.example');
  assert.equal(r.status, 403);
  assert.ok(textOf(r.text).includes('Ask your manager to add you.'));
});

test('a session ends when the person is deactivated', async () => {
  await reset();
  const mia = await signedIn('mia@harborcafe.example');
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'per_mia'").run();
  const r = await mia.get('/availability');
  assert.match(r.url, /\/signin$/);
  assert.equal(flashOf(r.text), 'Ask your manager to add you.');
});

test('Check 1: Rosa sees the eight people with positions and wages; Ben sees no wages and is refused', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  const r = await rosa.get('/people');
  assert.equal(r.status, 200);
  const text = textOf(r.text);
  const rows = [
    ['Rosa Diaz', 'Shift lead', '$26.00'],
    ['Ana Lima', 'Barista, Shift lead', '$19.00'],
    ['Ben Cho', 'Barista', '$17.50'],
    ['Jo Park', 'Barista', '$17.00'],
    ['Lee Grant', 'Barista', '$17.00'],
    ['Sam Okafor', 'Barista, Kitchen', '$19.50'],
    ['Kai Brooks', 'Kitchen', '$18.50'],
    ['Mia Torres', 'Kitchen', '$18.50'],
  ];
  for (const [name, positions, wage] of rows) {
    const re = new RegExp(`${name}.*?${positions.replace(/,/g, ',')}\\s+\\${wage}/h`);
    assert.match(text, re, `${name} row`);
  }
  assert.equal((r.text.match(/<tr class="/g) || []).length, 8);
  assert.match(text, /Ben Cho .*? 35 h/);
  const api = await rosa.get('/api/people');
  assert.equal(api.status, 200);
  assert.equal(JSON.parse(api.text).people.find((p) => p.name === 'Ben Cho').wage_cents, 1750);

  const ben = await signedIn('ben@harborcafe.example');
  for (const path of ['/', '/availability', '/time-off']) {
    const page = await ben.get(path);
    assert.equal(page.status, 200, path);
    assert.ok(!/\$\d/.test(page.text), `no wages on ${path}`);
    assert.ok(!/wage/i.test(textOf(page.text)), `no wage wording on ${path}`);
  }
  for (const path of ['/people', '/people/per_ben', '/people/new', '/api/people', '/api/people/per_ben', '/templates', '/settings', '/outbox']) {
    const page = await ben.get(path);
    assert.equal(page.status, 403, path);
    assert.ok(!/\$\d/.test(page.text), `no wages in refusal for ${path}`);
  }
  // Writes are refused on the server too
  const w = await ben.post('/people/per_ben', { name: 'Ben Cho', email: 'ben@harborcafe.example', wage: '40.00', max_hours: '40', positions: 'pos_barista', active: '1' });
  assert.equal(w.status, 403);
  assert.equal(t.db.prepare("SELECT wage_cents FROM person WHERE id = 'per_ben'").get().wage_cents, 1750);
  // Staff navigation has no manager screens
  const home = await ben.get('/');
  assert.ok(!home.text.includes('href="/people"'));
});

test('Check 2: Jo marks herself unavailable on Wednesdays 18:00 to 22:00; she cannot edit Ben\'s', async () => {
  await reset();
  const jo = await signedIn('jo@harborcafe.example');
  let r = await jo.post('/availability', { weekday: '3', start_time: '18:00', end_time: '22:00', note: '' });
  assert.equal(r.status, 200);
  const text = textOf(r.text);
  assert.ok(text.includes('Wednesday, 18:00 to 22:00'));
  assert.ok(text.includes('Tuesday, all day (classes)'));

  // Ben adds an entry of his own; Jo cannot see, add to, change or remove Ben's.
  const ben = await signedIn('ben@harborcafe.example');
  await ben.post('/availability', { weekday: '1', start_time: '09:00', end_time: '12:00', note: 'school run' });
  const benEntry = t.db.prepare("SELECT id FROM availability WHERE person_id = 'per_ben'").get();
  assert.ok(benEntry);
  assert.equal((await jo.get('/availability?person=per_ben')).status, 403);
  assert.equal((await jo.post('/availability', { person_id: 'per_ben', weekday: '5', start_time: '09:00', end_time: '10:00' })).status, 403);
  assert.equal((await jo.post(`/availability/${benEntry.id}`, { weekday: '5', start_time: '09:00', end_time: '10:00' })).status, 403);
  assert.equal((await jo.post(`/availability/${benEntry.id}/delete`)).status, 403);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM availability WHERE person_id = 'per_ben'").get().n, 1);
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM availability WHERE person_id = 'per_jo'").get().n, 2);
  // Jo's page doesn't show Ben's entry
  assert.ok(!textOf((await jo.get('/availability')).text).includes('school run'));

  // Managers see everyone's
  const rosa = await signedIn('rosa@harborcafe.example');
  const all = textOf((await rosa.get('/availability')).text);
  assert.ok(all.includes('Wednesday, 18:00 to 22:00'));
  assert.ok(all.includes('Monday, 09:00 to 12:00 (school run)'));
  // Events written
  assert.ok(t.db.prepare("SELECT COUNT(*) n FROM event WHERE type = 'availability.added'").get().n >= 2);
});

test('availability validation', async () => {
  await reset();
  const jo = await signedIn('jo@harborcafe.example');
  let r = await jo.post('/availability', { weekday: '3', start_time: '22:00', end_time: '18:00' });
  assert.equal(r.status, 422);
  r = await jo.post('/availability', { weekday: '9', start_time: '10:00', end_time: '11:00' });
  assert.equal(r.status, 422);
  r = await jo.post('/availability', { weekday: '6', all_day: '1' });
  assert.equal(r.status, 200);
  assert.ok(textOf(r.text).includes('Saturday, all day'));
});

test('Check 3: time off on Oct 19 is refused with the R5 message; Nov 2 is approved and emailed', async () => {
  await reset();
  const ben = await signedIn('ben@harborcafe.example');
  let r = await ben.post('/time-off', { start_date: '2026-10-19', end_date: '', reason: 'appointment' });
  assert.equal(r.status, 200);
  assert.ok(textOf(r.text).includes('Mon Oct 19'));

  const rosa = await signedIn('rosa@harborcafe.example');
  const first = t.db.prepare("SELECT * FROM time_off WHERE person_id = 'per_ben' AND start_date = '2026-10-19'").get();
  assert.equal(first.status, 'requested');
  // The manager's list shows the clash before deciding
  assert.ok(textOf((await rosa.get('/time-off')).text).includes('Ben has 1 shift on Oct 19. Reassign it first.'));
  r = await rosa.post(`/time-off/${first.id}/approve`);
  assert.equal(flashOf(r.text), 'Ben has 1 shift on Oct 19. Reassign it first.');
  assert.equal(t.db.prepare('SELECT status FROM time_off WHERE id = ?').get(first.id).status, 'requested');
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM notification').get().n, 0);

  r = await ben.post('/time-off', { start_date: '2026-11-02', reason: '' });
  const second = t.db.prepare("SELECT * FROM time_off WHERE person_id = 'per_ben' AND start_date = '2026-11-02'").get();
  r = await rosa.post(`/time-off/${second.id}/approve`);
  assert.ok(flashOf(r.text).includes('approved'));
  const row = t.db.prepare('SELECT * FROM time_off WHERE id = ?').get(second.id);
  assert.equal(row.status, 'approved');
  assert.equal(row.decided_by, 'per_rosa');

  const mail = t.db.prepare('SELECT * FROM notification').all();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'ben@harborcafe.example');
  assert.equal(mail[0].subject, 'Time off Nov 2: approved');
  assert.equal(mail[0].status, 'logged');
  const outbox = textOf((await rosa.get('/outbox')).text);
  assert.ok(outbox.includes('ben@harborcafe.example'));
  assert.ok(outbox.includes('Time off Nov 2: approved'));
  assert.ok(t.db.prepare("SELECT COUNT(*) n FROM event WHERE type = 'time_off.approved'").get().n === 1);

  // Ben sees the decision; staff cannot approve
  assert.ok(textOf((await ben.get('/time-off')).text).includes('Approved'));
  assert.equal((await ben.post(`/time-off/${first.id}/approve`)).status, 403);
  // Declining sends the "declined" email
  r = await rosa.post(`/time-off/${first.id}/decline`);
  assert.equal(t.db.prepare('SELECT status FROM time_off WHERE id = ?').get(first.id).status, 'declined');
  assert.ok(t.db.prepare("SELECT 1 FROM notification WHERE subject = 'Time off Oct 19: declined'").get());
});

test('time-off reasons: managers and the requester only', async () => {
  await reset();
  const ben = await signedIn('ben@harborcafe.example');
  await ben.post('/time-off', { start_date: '2026-11-02', reason: 'family wedding' });
  assert.ok(textOf((await ben.get('/time-off')).text).includes('family wedding'));
  const jo = await signedIn('jo@harborcafe.example');
  const joPage = textOf((await jo.get('/time-off')).text.split('<main>')[1]);
  assert.ok(!joPage.includes('family wedding'));
  assert.ok(!joPage.includes('Ben'));
  // Staff cannot request for someone else
  assert.equal((await jo.post('/time-off', { person_id: 'per_ben', start_date: '2026-11-03' })).status, 403);
  // Past dates and reversed ranges are refused
  assert.equal((await jo.post('/time-off', { start_date: '2026-10-14' })).status, 422);
  assert.equal((await jo.post('/time-off', { start_date: '2026-11-05', end_date: '2026-11-03' })).status, 422);
  const rosa = await signedIn('rosa@harborcafe.example');
  assert.ok(textOf((await rosa.get('/time-off')).text).includes('family wedding'));
});

test('Check 4: deactivating Ana Lima is refused because she has future shifts (R8)', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  let r = await rosa.post('/people/per_ana/deactivate');
  assert.equal(flashOf(r.text), 'Ana has 3 future shifts (Thu Oct 15, Wed Oct 21 and Thu Oct 22). Reassign or open them before deactivating Ana.');
  assert.equal(t.db.prepare("SELECT active FROM person WHERE id = 'per_ana'").get().active, 1);
  // The same through the edit form (unticking Active)
  r = await rosa.post('/people/per_ana', { name: 'Ana Lima', email: 'ana@harborcafe.example', wage: '19.00', max_hours: '40', positions: ['pos_barista', 'pos_lead'] });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Ana has 3 future shifts'));
  assert.equal(t.db.prepare("SELECT active FROM person WHERE id = 'per_ana'").get().active, 1);

  // Once her shifts are opened she can be deactivated
  t.db.prepare("UPDATE shift SET person_id = NULL WHERE person_id = 'per_ana'").run();
  r = await rosa.post('/people/per_ana/deactivate');
  assert.equal(flashOf(r.text), 'Ana Lima deactivated.');
  assert.equal(t.db.prepare("SELECT active FROM person WHERE id = 'per_ana'").get().active, 0);
  assert.ok(t.db.prepare("SELECT 1 FROM event WHERE type = 'person.deactivated'").get());
});

test('people: add, edit, validation, positions and the last manager', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  let r = await rosa.post('/people', { name: 'Noa Reyes', email: 'Noa@HarborCafe.example', wage: '18.25', max_hours: '30', positions: ['pos_barista', 'pos_kitchen'], active: '1' });
  assert.equal(r.status, 200);
  const noa = t.db.prepare("SELECT * FROM person WHERE email = 'noa@harborcafe.example'").get();
  assert.equal(noa.wage_cents, 1825);
  assert.equal(noa.max_weekly_minutes, 1800);
  assert.ok(noa.calendar_token.length >= 20);
  // Noa can now sign in
  assert.equal((await client(t.base).signIn('noa@harborcafe.example')).status, 200);
  // Duplicate email
  r = await rosa.post('/people', { name: 'Other', email: 'noa@harborcafe.example', wage: '18', max_hours: '40', active: '1' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Another person already uses that email.'));
  // Bad wage
  r = await rosa.post('/people', { name: 'Other', email: 'o@x.example', wage: 'lots', max_hours: '40', active: '1' });
  assert.equal(r.status, 422);
  // Removing a position someone still has future shifts in is refused
  r = await rosa.post('/people/per_sam', { name: 'Sam Okafor', email: 'sam@harborcafe.example', wage: '19.50', max_hours: '40', positions: 'pos_barista', active: '1' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('before removing Kitchen'));
  // Rosa is the only manager
  r = await rosa.post('/people/per_rosa', { name: 'Rosa Diaz', email: 'rosa@harborcafe.example', wage: '26.00', max_hours: '40', positions: 'pos_lead', active: '1' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('at least one active manager'));
  // Positions: add, rename, refuse deleting one in use
  r = await rosa.post('/positions', { name: 'Cashier' });
  assert.ok(textOf(r.text).includes('Cashier'));
  r = await rosa.post('/positions', { name: 'barista' });
  assert.match(flashOf(r.text), /already a position/);
  r = await rosa.post('/positions/pos_barista/delete');
  assert.match(flashOf(r.text), /can't be deleted/);
  const cashier = t.db.prepare("SELECT id FROM position WHERE name = 'Cashier'").get();
  r = await rosa.post(`/positions/${cashier.id}`, { name: 'Till' });
  assert.ok(t.db.prepare("SELECT 1 FROM position WHERE name = 'Till'").get());
  r = await rosa.post(`/positions/${cashier.id}/delete`);
  assert.ok(!t.db.prepare("SELECT 1 FROM position WHERE id = ?").get(cashier.id));
});

test('templates and settings are managers-only and validated', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  let r = await rosa.get('/templates');
  const text = textOf(r.text);
  for (const s of ['Opening', 'Barista 06:00 to 14:00', 'Mon to Fri', 'Weekend barista', 'Sat and Sun', 'Every day', 'Shift lead']) assert.ok(text.includes(s), s);
  // Crossing midnight is fine
  r = await rosa.post('/templates', { name: 'Overnight', position_id: 'pos_kitchen', start_time: '22:00', end_time: '06:00', weekdays: ['5', '6'] });
  assert.equal(r.status, 200);
  assert.ok(textOf(r.text).includes('22:00 to 06:00 (next day)'));
  // Too short, too long, no days
  assert.equal((await rosa.post('/templates', { name: 'Short', position_id: 'pos_kitchen', start_time: '10:00', end_time: '11:45', weekdays: '1' })).status, 422);
  assert.equal((await rosa.post('/templates', { name: 'Long', position_id: 'pos_kitchen', start_time: '06:00', end_time: '18:15', weekdays: '1' })).status, 422);
  assert.equal((await rosa.post('/templates', { name: 'None', position_id: 'pos_kitchen', start_time: '06:00', end_time: '14:00' })).status, 422);
  assert.equal((await rosa.post('/templates', { name: 'Odd', position_id: 'pos_kitchen', start_time: '06:10', end_time: '14:00', weekdays: '1' })).status, 422);
  // Edit and delete
  r = await rosa.post('/templates/tpl_lead', { name: 'Shift lead', position_id: 'pos_lead', start_time: '10:00', end_time: '18:00', weekdays: ['1', '2', '3', '4', '5', '6'] });
  assert.deepEqual(JSON.parse(t.db.prepare("SELECT weekdays FROM template WHERE id = 'tpl_lead'").get().weekdays), [1, 2, 3, 4, 5, 6]);
  r = await rosa.post('/templates/tpl_lead/delete');
  assert.ok(!t.db.prepare("SELECT 1 FROM template WHERE id = 'tpl_lead'").get());

  // Settings
  r = await rosa.get('/settings');
  assert.ok(r.text.includes('value="Harbor Café"'));
  assert.ok(r.text.includes('value="600"'));
  r = await rosa.post('/settings', { location_name: 'Harbor Café East', time_zone: 'America/Chicago', min_rest_minutes: '540' });
  assert.equal(flashOf(r.text), 'Settings saved.');
  assert.deepEqual({ ...t.db.prepare('SELECT location_name, time_zone, min_rest_minutes FROM settings').get() }, { location_name: 'Harbor Café East', time_zone: 'America/Chicago', min_rest_minutes: 540 });
  assert.equal((await rosa.post('/settings', { location_name: 'X', time_zone: 'Mars/Base', min_rest_minutes: '600' })).status, 422);
  assert.ok(t.db.prepare("SELECT 1 FROM event WHERE type = 'settings.changed'").get());

  const ben = await signedIn('ben@harborcafe.example');
  assert.equal((await ben.post('/templates', { name: 'X', position_id: 'pos_kitchen', start_time: '06:00', end_time: '14:00', weekdays: '1' })).status, 403);
  assert.equal((await ben.post('/settings', { location_name: 'X', time_zone: 'UTC', min_rest_minutes: '0' })).status, 403);
});

test('development bar: sign in as, move the clock forward, reset', async () => {
  await reset();
  const c = client(t.base);
  let r = await c.get('/signin');
  assert.ok(r.text.includes('DEVELOPMENT'));
  assert.ok(r.text.includes('Thu Oct 15, 09:00'));
  r = await c.post('/dev/sign-in-as', { person_id: 'per_jo', back: '/' });
  assert.ok(textOf(r.text).includes('Hi Jo'));
  r = await c.post('/dev/clock', { amount: '1', unit: 'days', back: '/' });
  assert.ok(r.text.includes('Fri Oct 16, 09:00'));
  r = await c.post('/dev/clock', { amount: '-5', unit: 'days', back: '/' });
  assert.match(flashOf(r.text), /only moves forward/);
  // Ana's Thursday shift has now ended: only 2 future shifts remain
  const rosa = await signedIn('rosa@harborcafe.example');
  r = await rosa.post('/people/per_ana/deactivate');
  assert.match(flashOf(r.text), /^Ana has 2 future shifts/);
  // Reset brings back the seed and the Thursday 09:00 clock, keeping Jo signed in
  t.db.prepare("UPDATE person SET wage_cents = 1 WHERE id = 'per_ben'").run();
  r = await c.post('/dev/reset', { back: '/' });
  assert.ok(r.text.includes('Thu Oct 15, 09:00'));
  assert.ok(textOf(r.text).includes('Hi Jo'));
  assert.equal(t.db.prepare("SELECT wage_cents FROM person WHERE id = 'per_ben'").get().wage_cents, 1750);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM shift').get().n, 48);
  // Sign in as an inactive person is refused
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'per_kai'").run();
  r = await c.post('/dev/sign-in-as', { person_id: 'per_kai', back: '/' });
  assert.equal(flashOf(r.text), 'Ask your manager to add you.');
});

test('outbox retry job: protected by CRON_SECRET, retries failed sends', async () => {
  await reset();
  // A failing provider: the action still succeeds and the email is marked failed.
  const http = await import('node:http');
  let ok = false;
  const provider = http.createServer((req, res) => {
    req.resume();
    res.writeHead(ok ? 200 : 500).end();
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  process.env.EMAIL_WEBHOOK_URL = `http://127.0.0.1:${provider.address().port}/send`;
  try {
    const ben = await signedIn('ben@harborcafe.example');
    await ben.post('/time-off', { start_date: '2026-11-02' });
    const rosa = await signedIn('rosa@harborcafe.example');
    const req = t.db.prepare("SELECT id FROM time_off WHERE person_id = 'per_ben' AND status = 'requested'").get();
    const r = await rosa.post(`/time-off/${req.id}/approve`);
    assert.match(flashOf(r.text), /approved/);
    assert.equal(t.db.prepare('SELECT status FROM time_off WHERE id = ?').get(req.id).status, 'approved');
    let n = t.db.prepare('SELECT * FROM notification').get();
    assert.equal(n.status, 'failed');
    assert.match(n.error, /500/);

    // Job endpoint needs the secret
    const anon = client(t.base);
    assert.equal((await anon.post('/jobs/retry-notifications', {})).status, 401);
    ok = true;
    // Run job now (development control)
    await anon.post('/dev/run-job', { back: '/signin' });
    n = t.db.prepare('SELECT * FROM notification').get();
    assert.equal(n.status, 'sent');
    assert.ok(n.sent_at);
  } finally {
    delete process.env.EMAIL_WEBHOOK_URL;
    await new Promise((r) => provider.close(r));
  }
});

test('cross-site form posts are refused', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  const r = await rosa.post('/settings', { location_name: 'Evil', time_zone: 'UTC', min_rest_minutes: '0' }, { headers: { origin: 'http://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(t.db.prepare('SELECT location_name FROM settings').get().location_name, 'Harbor Café');
});
