import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText } from './helpers.js';

let t, dana, ben;
before(async () => {
  t = await startApp();
  dana = t.client();
  await dana.signInAs('per_dana');
  ben = t.client();
  await ben.signInAs('per_ben');
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

const person = (email) => t.db.prepare('SELECT * FROM person WHERE email = ?').get(email);
const settings = () => t.db.prepare('SELECT * FROM settings').get();
const settingsForm = (o = {}) => ({ company_name: 'Fernway', time_zone: 'America/New_York', it_owner_id: 'per_ben', people_owner_id: 'per_dana', digest_hour: '8', ...o });

test('R12: deactivating Ben Cho is refused with a message naming his open tasks', async () => {
  const r = await dana.post('/admin/people/per_ben/deactivate', { return_to: 'list' });
  assert.equal(r.status, 422);
  const msg = alertText(r.text);
  assert.match(msg, /Reassign Ben Cho's 6 open tasks first/);
  assert.match(msg, /Order laptop \(Priya Nair\)/);
  assert.match(msg, /Prepare desk or ship equipment \(Kai Brooks\)/);
  assert.match(msg, /Ben Cho is the IT owner/);
  assert.equal(person('ben.cho@fernway.com').active, 1);
});

test('R12: a buddy with open tasks cannot be deactivated; someone without open tasks can', async () => {
  const r = await dana.post('/admin/people/per_ana/deactivate', { return_to: 'person' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Reassign Ana Lima's 2 open tasks first: Coffee with your buddy \(Priya Nair\); Shadow three sales calls \(Priya Nair\)/);
  assert.match(r.text, /<h1>Ana Lima/);

  await dana.post('/admin/people', { name: 'Ola Berg', email: 'ola.berg@fernway.com', title: 'Analyst', manager_id: 'per_sam' });
  const ola = person('ola.berg@fernway.com');
  const d = await dana.post(`/admin/people/${ola.id}/deactivate`, { return_to: 'list' });
  assert.equal(d.status, 303);
  assert.equal(person('ola.berg@fernway.com').active, 0);
  assert.match((await dana.get('/admin/people')).text, /Ola Berg[\s\S]*?Inactive/);
  assert.equal((await dana.post(`/admin/people/${ola.id}/activate`, {})).status, 303);
  assert.equal(person('ola.berg@fernway.com').active, 1);
});

test('R12: tasks on a cancelled onboarding do not block deactivation', async () => {
  // Jo's Leo tasks are done; her only open task is Kai's Coffee with your buddy.
  const r = await dana.post('/admin/people/per_jo/deactivate', {});
  assert.equal(r.status, 422);
  assert.equal(alertText(r.text), "Reassign Jo Park's 1 open task first: Coffee with your buddy (Kai Brooks).");
  t.db.prepare("UPDATE onboarding SET status = 'cancelled', cancel_reason = 'Offer withdrawn' WHERE id = 'onb_kai'").run();
  assert.equal((await dana.post('/admin/people/per_jo/deactivate', {})).status, 303);
});

test('R12: the IT owner and people owner cannot be deactivated, and Settings only accepts active people', async () => {
  // Make Ben's tasks not block, so only the Settings rule remains.
  t.db.prepare("UPDATE task SET owner_id = 'per_sam' WHERE owner_id = 'per_ben'").run();
  let r = await dana.post('/admin/people/per_ben/deactivate', {});
  assert.equal(r.status, 422);
  assert.equal(alertText(r.text), 'Ben Cho is the IT owner in Admin: Settings. Choose another IT owner first.');

  await dana.post('/admin/people', { name: 'Ola Berg', email: 'ola.berg@fernway.com' });
  const ola = person('ola.berg@fernway.com');
  await dana.post(`/admin/people/${ola.id}/deactivate`, {});
  r = await dana.post('/admin/settings', settingsForm({ it_owner_id: ola.id }));
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Ola Berg is inactive\. The IT owner must be an active person/);
  r = await dana.post('/admin/settings', settingsForm({ people_owner_id: ola.id }));
  assert.equal(r.status, 422);
  assert.equal(settings().people_owner_id, 'per_dana');

  // Hand IT to Sam, then Ben can be deactivated.
  assert.equal((await dana.post('/admin/settings', settingsForm({ it_owner_id: 'per_sam' }))).status, 303);
  assert.equal((await dana.post('/admin/people/per_ben/deactivate', {})).status, 303);
});

test('Dana cannot deactivate herself or leave the people team', async () => {
  t.db.prepare("UPDATE task SET owner_id = 'per_sam' WHERE owner_id = 'per_dana'").run();
  t.db.prepare("UPDATE settings SET people_owner_id = 'per_sam'").run();
  const r = await dana.post('/admin/people/per_dana/deactivate', {});
  assert.equal(r.status, 422);
  assert.equal(alertText(r.text), 'You cannot deactivate yourself.');
  const u = await dana.post('/admin/people/per_dana', { name: 'Dana Ruiz', email: 'dana.ruiz@fernway.com' });
  assert.equal(u.status, 422);
  assert.match(alertText(u.text), /cannot take yourself off the people team/);
});

test('people: email required, valid, stored lowercase and unique', async () => {
  let r = await dana.post('/admin/people', { name: 'Nia Cole', email: 'Nia.Cole@Fernway.com', title: 'Engineer', manager_id: 'per_maya', start_date: '2026-11-09' });
  assert.equal(r.status, 303);
  const nia = person('nia.cole@fernway.com');
  assert.equal(nia.name, 'Nia Cole');
  assert.equal(nia.start_date, '2026-11-09');
  assert.equal(nia.manager_id, 'per_maya');
  assert.equal(nia.active, 1);
  assert.equal(nia.is_people_team, 0);
  r = await dana.post('/admin/people', { name: 'Other', email: 'NIA.cole@fernway.com' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Nia Cole already uses nia\.cole@fernway\.com/);
  r = await dana.post('/admin/people', { name: '', email: 'x' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Enter the person's name/);
  assert.match(alertText(r.text), /not a valid email/);
  r = await dana.post('/admin/people', { name: 'Bad Date', email: 'bad.date@fernway.com', start_date: '2026-02-30' });
  assert.equal(r.status, 422);
  // The form keeps what was typed.
  assert.match(r.text, /value="bad.date@fernway.com"/);
});

test('people: manager must not be self or create a loop; editing works', async () => {
  let r = await dana.post('/admin/people/per_sam', { name: 'Sam Okafor', email: 'sam.okafor@fernway.com', manager_id: 'per_sam' });
  assert.equal(r.status, 422);
  r = await dana.post('/admin/people/per_sam', { name: 'Sam Okafor', email: 'sam.okafor@fernway.com', manager_id: 'per_ana' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Ana Lima reports to Sam Okafor/);
  r = await dana.post('/admin/people/per_ana', { name: 'Ana Lima', email: 'ana.lima@fernway.com', title: 'Senior Account Executive', manager_id: 'per_sam', is_people_team: '1' });
  assert.equal(r.status, 303);
  const ana = person('ana.lima@fernway.com');
  assert.equal(ana.title, 'Senior Account Executive');
  assert.equal(ana.is_people_team, 1);
});

test('people: a new hire with an onboarding keeps the start date set by the onboarding', async () => {
  const r = await dana.post('/admin/people/per_priya', { name: 'Priya Nair', email: 'priya.nair@fernway.com', title: 'Account Executive', manager_id: 'per_sam', start_date: '2026-11-02' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /start date can only be moved from the onboarding/);
  assert.equal(person('priya.nair@fernway.com').start_date, '2026-10-26');
  // Other fields can still change when the start date is unchanged.
  const ok = await dana.post('/admin/people/per_priya', { name: 'Priya Nair', email: 'priya.nair@fernway.com', title: 'Senior Account Executive', manager_id: 'per_sam', start_date: '2026-10-26' });
  assert.equal(ok.status, 303);
});

test('people and settings pages are for the people team only', async () => {
  for (const path of ['/admin/people', '/admin/people/per_ben', '/admin/settings']) {
    const r = await ben.get(path);
    assert.equal(r.status, 403, path);
    assert.equal(alertText(r.text), 'Only the people team can open this page.');
  }
  assert.equal((await ben.post('/admin/people/per_ana/deactivate', {})).status, 403);
  assert.equal((await ben.post('/admin/people', { name: 'X', email: 'x@fernway.com' })).status, 403);
  assert.equal((await ben.post('/admin/settings', settingsForm({ digest_hour: '9' }))).status, 403);
  assert.equal(settings().digest_hour, 8);
  assert.equal((await dana.get('/admin/people/nobody')).status, 404);
});

test('Admin: People lists everyone with data-label cells', async () => {
  const r = await dana.get('/admin/people');
  assert.equal(r.status, 200);
  for (const name of ['Dana Ruiz', 'Ben Cho', 'Sam Okafor', 'Maya Chen', 'Ana Lima', 'Jo Park', 'Priya Nair', 'Leo Grant', 'Kai Brooks']) assert.match(r.text, new RegExp(name));
  assert.match(r.text, /<td data-label="Start date">Mon Oct 26<\/td>/);
});

test('settings: saves valid values and validates time zone and digest hour', async () => {
  const page = await dana.get('/admin/settings');
  assert.equal(page.status, 200);
  assert.match(page.text, /<option value="8" selected>08:00<\/option>/);
  let r = await dana.post('/admin/settings', settingsForm({ digest_hour: '24' }));
  assert.equal(r.status, 422);
  r = await dana.post('/admin/settings', settingsForm({ time_zone: 'Mars/Olympus' }));
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /not a time zone/);
  r = await dana.post('/admin/settings', settingsForm({ it_owner_id: '' }));
  assert.equal(r.status, 422);
  r = await dana.post('/admin/settings', settingsForm({ company_name: 'Fernway Inc', digest_hour: '9', people_owner_id: 'per_sam', time_zone: 'Europe/Lisbon' }));
  assert.equal(r.status, 303);
  assert.deepEqual({ ...settings() }, { id: 1, company_name: 'Fernway Inc', time_zone: 'Europe/Lisbon', it_owner_id: 'per_ben', people_owner_id: 'per_sam', digest_hour: 9 });
});
