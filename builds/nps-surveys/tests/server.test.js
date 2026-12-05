'use strict';
// Integration tests against the real server on a temporary database (port 0).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nps-'));
process.env.DB_FILE = path.join(dir, 'test.db');
process.env.CRON_SECRET = 'secret';
const { server, db } = require('../server');
const L = require('../lib/logic');
let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const as = (pid) => ({ cookie: `uid=${pid}`, accept: 'application/json' });
const post = (p, pid, body, extra = {}) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { ...(pid ? as(pid) : {}), 'content-type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(body || {}) });
const get = (p, pid) => fetch(base + p, { redirect: 'manual', headers: pid ? as(pid) : {} });
// Seed with a fixed "today": Thursday 2026-10-15 14:00 UTC (10:00 New York).
function reseed() { db.prepare("DELETE FROM dev_state WHERE key='clock_offset_ms'").run(); require('../lib/db').seed(db, new Date('2026-10-15T14:00:00Z')); }

test('seed: 300 contacts, 3 people, Sept 40 and Oct 12 responses', () => {
  reseed();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contact').get().n, 300);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM person').get().n, 3);
  const months = db.prepare('SELECT first_clicked_at FROM response').all().map((r) => L.monthKeyOf(new Date(r.first_clicked_at), 'America/New_York'));
  assert.equal(months.filter((m) => m === '2026-09').length, 40); assert.equal(months.filter((m) => m === '2026-10').length, 12);
});
test('seed: September Pro and Starter split', () => {
  const rows = db.prepare('SELECT plan, category, first_clicked_at FROM response').all().filter((r) => L.monthKeyOf(new Date(r.first_clicked_at), 'America/New_York') === '2026-09');
  assert.equal(L.nps(rows.filter((r) => r.plan === 'Pro')).nps, 50); assert.equal(L.nps(rows.filter((r) => r.plan === 'Starter')).nps, 20);
});
test('seed: every detractor has a follow-up; three open in October, one overdue', () => {
  assert.equal(db.prepare("SELECT COUNT(*) n FROM response WHERE category='detractor'").get().n, db.prepare('SELECT COUNT(*) n FROM follow_up').get().n);
  const open = db.prepare("SELECT * FROM follow_up WHERE status='open'").all();
  assert.equal(open.length, 3); assert.equal(open.filter((f) => f.due_on < '2026-10-15').length, 1);
});
test('seed: tags Export 5, Pricing 4, Bank feeds 3 in September', () => {
  const rows = db.prepare('SELECT tags, first_clicked_at FROM response').all().filter((r) => L.monthKeyOf(new Date(r.first_clicked_at), 'America/New_York') === '2026-09');
  const c = {}; for (const r of rows) for (const t of JSON.parse(r.tags)) c[t] = (c[t] || 0) + 1;
  assert.deepEqual(c, { t_export: 5, t_pricing: 4, t_bankfeeds: 3 });
});
test('signed-out requests are refused', async () => { assert.equal((await get('/responses')).status, 303); assert.equal((await post('/settings', null, {})).status, 401); });
test('members cannot read settings, import, outbox, send preview or export', async () => {
  for (const p of ['/settings', '/contacts/import', '/outbox', '/send', '/export.csv', '/people', '/tags']) assert.equal((await get(p, 'p_omar')).status, 403, p);
});
test('members cannot post settings, import, run the job or edit contacts', async () => {
  for (const p of ['/settings', '/contacts/import', '/jobs/run', '/contacts/c_ana', '/people', '/tags']) assert.equal((await post(p, 'p_priya', { plan: 'X' })).status, 403, p);
});
test('the cron endpoint needs the CRON_SECRET header', async () => {
  assert.equal((await post('/api/jobs/run', null, {})).status, 401);
  assert.equal((await post('/api/jobs/run', null, {}, { 'x-cron-secret': 'wrong' })).status, 401);
});
test('unknown sign-in email is told to ask the customer experience lead', async () => {
  const r = await post('/signin', null, { email: 'stranger@tallyco.example' }); assert.equal(r.headers.get('location'), '/signin?denied=1');
  const page = await (await get('/signin?denied=1')).text(); assert.match(page, /Ask the customer experience lead to add you\./);
});
test('import apply upserts and never deletes', async () => {
  reseed();
  const csv = 'email,name,company,plan,account_owner_email\nnew.one@harbor.example,Jo Harbor,Harbor Accounting,Starter,priya@tallyco.example\nben@bluebird.example,Ben Cole,Bluebird Ltd,Pro,priya@tallyco.example\n';
  const r = await post('/contacts/import', 'p_grace', { csv, action: 'apply' }); const j = await r.json();
  assert.deepEqual(j, { new: 1, updated: 1, unchanged: 0, errors: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contact').get().n, 301);
  assert.equal(db.prepare("SELECT plan FROM contact WHERE id='c_ben'").get().plan, 'Pro');
});
test('events are append-only', () => {
  assert.throws(() => db.prepare("UPDATE event SET type='x'").run());
  assert.throws(() => db.prepare('DELETE FROM event').run());
});
test('cron job sends at most 100, holds them while the switch is off, and is safe to run twice', async () => {
  reseed();
  // shift the dev clock so that now is the seed's Thursday at 10:30 New York
  const offset = new Date('2026-10-15T14:30:00Z').getTime() - Date.now();
  db.prepare("INSERT INTO dev_state(key,value) VALUES ('clock_offset_ms',?)").run(String(offset));
  const r1 = await (await post('/api/jobs/run', null, {}, { 'x-cron-secret': 'secret' })).json();
  assert.match(r1.ran[0], /100 surveys held/);
  const r2 = await (await post('/api/jobs/run', null, {}, { 'x-cron-secret': 'secret' })).json();
  assert.match(r2.ran[0], /already done/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notification WHERE kind='survey' AND status='held'").get().n, 100);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM survey_send WHERE status='held'").get().n, 100);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notification n JOIN contact c ON c.email=n.to_email WHERE c.email LIKE '%@tallyco.example' AND n.kind='survey'").get().n, 0);
});
test('score links: record, change within 24 h, comment, unsubscribe', async () => {
  const s = db.prepare("SELECT s.token FROM survey_send s WHERE s.contact_id='c_ana' AND s.status='held'").get();
  assert.ok(s, 'Ana was in the send');
  await get(`/s/${s.token}/2`); let r = db.prepare("SELECT * FROM response WHERE contact_id='c_ana'").get();
  assert.equal(r.score, 2); assert.equal(r.plan, 'Pro'); assert.equal(r.account_owner_id, 'p_omar');
  assert.equal(db.prepare('SELECT status FROM follow_up WHERE response_id=?').get(r.id).status, 'open');
  await get(`/s/${s.token}/10`); r = db.prepare("SELECT * FROM response WHERE contact_id='c_ana'").get(); assert.equal(r.score, 10);
  assert.equal(db.prepare('SELECT status FROM follow_up WHERE response_id=?').get(r.id).status, 'cancelled');
  await get(`/s/${s.token}/4`); assert.equal(db.prepare('SELECT status FROM follow_up WHERE response_id=?').get(r.id).status, 'open');
  await post(`/s/${s.token}/comment`, null, { comment: 'Exports again' }); assert.equal(db.prepare("SELECT comment FROM response WHERE contact_id='c_ana'").get().comment, 'Exports again');
  await post(`/u/${s.token}`, null, {}); assert.ok(db.prepare("SELECT unsubscribed_at FROM contact WHERE id='c_ana'").get().unsubscribed_at);
});
test('an invalid score link is a 404', async () => { assert.equal((await get('/s/nope/5')).status, 404); assert.equal((await get('/s/nope/11')).status, 404); });
test('another member cannot update a follow-up; the owner can, with a note', async () => {
  const f = db.prepare("SELECT * FROM follow_up WHERE owner_id='p_omar' AND status='open'").get();
  assert.equal((await post(`/follow-ups/${f.id}`, 'p_priya', { status: 'resolved', note: 'x' })).status, 403);
  assert.equal((await post(`/follow-ups/${f.id}`, 'p_omar', { status: 'resolved', note: '' })).status, 400);
  assert.equal((await post(`/follow-ups/${f.id}`, 'p_omar', { status: 'resolved', note: 'Called' })).status, 200);
  const notes = JSON.parse(db.prepare('SELECT notes FROM follow_up WHERE id=?').get(f.id).notes); assert.equal(notes[0].text, 'Called');
});
test('deactivating an owner moves their open follow-ups to the admin', async () => {
  reseed();
  await post('/people/p_priya/active', 'p_grace', { active: '0' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM follow_up WHERE owner_id='p_priya' AND status='open'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM follow_up WHERE owner_id='p_grace' AND status='open'").get().n, 2);
});
test('export CSV for September has 40 rows and the section 12 columns', async () => {
  reseed();
  const t = await (await get('/export.csv?month=2026-09', 'p_grace')).text(); const rows = L.parseCsv(t);
  assert.deepEqual(rows[0], ['date', 'contact', 'company', 'plan', 'owner', 'score', 'category', 'comment', 'tags', 'follow-up status']);
  assert.equal(rows.length, 41);
});
test('a plan change after answering does not move segment reports', async () => {
  const r = db.prepare("SELECT * FROM response WHERE plan='Pro' LIMIT 1").get();
  await post(`/contacts/${r.contact_id}`, 'p_grace', { plan: 'Starter' });
  assert.equal(db.prepare('SELECT plan FROM response WHERE id=?').get(r.id).plan, 'Pro');
});
