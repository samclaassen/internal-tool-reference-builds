// Phase 2: maintenance actions (section 7), the every-minute job (R7), R6 with incidents during
// maintenance, the CRON_SECRET endpoint and the "Run scheduled job now" button.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc, zonedParts, inputDate } from '../src/time.js';
import { getComponent } from '../src/model.js';
import { createIncident, resolveIncident } from '../src/incidents.js';
import {
  runEveryMinuteJob,
  scheduleMaintenance,
  updateMaintenance,
  startMaintenanceNow,
  completeMaintenanceNow,
  cancelMaintenance,
  getMaintenanceByNumber,
} from '../src/maintenance.js';
import { RuleError } from '../src/rules.js';
import { startTestServer, get, post, signInAs, cookieFrom } from './helpers.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const M3_START = zonedToUtc(2026, 10, 18, 2, 0, TZ);
const M3_END = zonedToUtc(2026, 10, 18, 3, 0, TZ);
const MIN = 60000;
const owen = { id: 'tm_owen', role: 'responder', active: 1 };

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY });
  return db;
}
const status = (db, id) => getComponent(db, id).status;
const job = (db, now) => runEveryMinuteJob(db, { now, tz: TZ });
const expectRule = (fn, kind) => assert.throws(fn, (e) => e instanceof RuleError && e.kind === kind);

test('R7: the job reminds 1 hour before, starts and completes on time, and is safe to run twice', () => {
  const db = seeded();
  assert.deepEqual(job(db, M3_START - 61 * MIN).reminders, []);
  assert.deepEqual(job(db, M3_START - 60 * MIN).reminders, ['M-0003']);
  assert.deepEqual(job(db, M3_START - 59 * MIN).reminders, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'maintenance.reminder_due'").get().n, 1);
  assert.equal(getMaintenanceByNumber(db, 'M-0003').status, 'scheduled');
  assert.equal(status(db, 'cmp_api'), 'operational');

  assert.deepEqual(job(db, M3_START).started, ['M-0003']);
  assert.deepEqual(job(db, M3_START).started, []);
  assert.deepEqual(job(db, M3_START + MIN).started, []);
  assert.equal(getMaintenanceByNumber(db, 'M-0003').status, 'in_progress');
  assert.equal(status(db, 'cmp_api'), 'under_maintenance');
  assert.equal(status(db, 'cmp_dashboard'), 'under_maintenance');
  assert.equal(status(db, 'cmp_webhooks'), 'operational');

  assert.deepEqual(job(db, M3_END - MIN).completed, []);
  assert.deepEqual(job(db, M3_END).completed, ['M-0003']);
  assert.deepEqual(job(db, M3_END).completed, []);
  assert.equal(getMaintenanceByNumber(db, 'M-0003').status, 'completed');
  assert.equal(status(db, 'cmp_api'), 'operational');
  // Exactly one StatusChange row each way per component, by "schedule".
  const rows = db.prepare("SELECT status, actor, maintenance_id FROM status_changes WHERE component_id = 'cmp_dashboard' AND maintenance_id IS NOT NULL ORDER BY rowid").all();
  assert.deepEqual(rows.map((r) => [r.status, r.actor]), [['under_maintenance', 'schedule'], ['operational', 'schedule']]);
  const events = db.prepare("SELECT type, actor FROM events WHERE actor = 'schedule' ORDER BY rowid").all();
  assert.deepEqual(events.map((e) => e.type), ['maintenance.reminder_due', 'maintenance.started', 'maintenance.completed']);
});

test('section 13: an incident during maintenance shows over it, and resolving returns to under maintenance', () => {
  const db = seeded();
  job(db, M3_START);
  const inc = createIncident(db, {
    member: owen,
    now: M3_START + 10 * MIN,
    input: { title: 'API errors', impact: 'minor', status: 'investigating', message: 'API requests are failing for some users.', components: [{ component_id: 'cmp_api', status: 'partial_outage' }] },
    publish: true,
  });
  assert.equal(status(db, 'cmp_api'), 'partial_outage');
  assert.equal(status(db, 'cmp_dashboard'), 'under_maintenance');
  resolveIncident(db, inc.id, { member: owen, now: M3_START + 20 * MIN, message: 'This incident has been resolved.' });
  assert.equal(status(db, 'cmp_api'), 'under_maintenance');
  job(db, M3_END);
  assert.equal(status(db, 'cmp_api'), 'operational');
  assert.equal(status(db, 'cmp_dashboard'), 'operational');
});

test('R6: completing maintenance leaves the status of an incident that is still open', () => {
  const db = seeded();
  job(db, M3_START);
  createIncident(db, {
    member: owen,
    now: M3_START + 5 * MIN,
    input: { title: 'API errors', impact: 'major', status: 'identified', message: 'API is down for everyone right now.', components: [{ component_id: 'cmp_api', status: 'major_outage' }] },
    publish: true,
  });
  job(db, M3_END);
  assert.equal(status(db, 'cmp_api'), 'major_outage');
  assert.equal(status(db, 'cmp_dashboard'), 'operational');
});

test('schedule, edit, start early, complete early and cancel; wrong states are refused', () => {
  const db = seeded();
  const input = { title: 'Payments provider upgrade', message: 'Card payments may be slow.', startsAt: SEED_DAY + 2 * 3600000, endsAt: SEED_DAY + 3 * 3600000, components: ['cmp_payments'], notify: true };
  expectRule(() => scheduleMaintenance(db, { member: owen, now: SEED_DAY, input: { ...input, components: [] } }), 'invalid');
  expectRule(() => scheduleMaintenance(db, { member: owen, now: SEED_DAY, input: { ...input, endsAt: input.startsAt } }), 'invalid');
  const m = scheduleMaintenance(db, { member: owen, now: SEED_DAY, input });
  assert.equal(m.number, 'M-0004');
  assert.equal(m.status, 'scheduled');
  expectRule(() => completeMaintenanceNow(db, m.id, { member: owen, now: SEED_DAY }), 'forbidden');
  updateMaintenance(db, m.id, { member: owen, now: SEED_DAY, input: { ...input, title: 'Payments upgrade' } });
  assert.equal(getMaintenanceByNumber(db, 'M-0004').title, 'Payments upgrade');
  startMaintenanceNow(db, m.id, { member: owen, now: SEED_DAY + MIN });
  let after = getMaintenanceByNumber(db, 'M-0004');
  assert.equal(after.status, 'in_progress');
  assert.equal(Date.parse(after.starts_at), SEED_DAY + MIN);
  assert.equal(status(db, 'cmp_payments'), 'under_maintenance');
  expectRule(() => startMaintenanceNow(db, m.id, { member: owen, now: SEED_DAY }), 'forbidden');
  expectRule(() => cancelMaintenance(db, m.id, { member: owen, now: SEED_DAY }), 'forbidden');
  completeMaintenanceNow(db, m.id, { member: owen, now: SEED_DAY + 30 * MIN });
  after = getMaintenanceByNumber(db, 'M-0004');
  assert.equal(after.status, 'completed');
  assert.equal(Date.parse(after.ends_at), SEED_DAY + 30 * MIN);
  assert.equal(status(db, 'cmp_payments'), 'operational');
  expectRule(() => updateMaintenance(db, m.id, { member: owen, now: SEED_DAY, input }), 'forbidden');

  cancelMaintenance(db, getMaintenanceByNumber(db, 'M-0003').id, { member: owen, now: SEED_DAY });
  assert.equal(getMaintenanceByNumber(db, 'M-0003').status, 'cancelled');
  assert.deepEqual(job(db, M3_START).started, []);
  assert.equal(status(db, 'cmp_api'), 'operational');
  const ev = db.prepare("SELECT data FROM events WHERE type = 'maintenance.cancelled'").get();
  assert.equal(JSON.parse(ev.data).subscribers_were_told, true);
});

test('section 13: an end time moved earlier than now completes on the next job run; a missed window completes cleanly', () => {
  const db = seeded();
  job(db, M3_START);
  const m = getMaintenanceByNumber(db, 'M-0003');
  updateMaintenance(db, m.id, { member: owen, now: M3_START + 20 * MIN, input: { title: m.title, message: m.message, startsAt: M3_START, endsAt: M3_START + 10 * MIN } });
  assert.equal(getMaintenanceByNumber(db, 'M-0003').status, 'in_progress');
  assert.deepEqual(job(db, M3_START + 21 * MIN).completed, ['M-0003']);
  assert.equal(status(db, 'cmp_api'), 'operational');

  // A window the job never saw (the clock jumped past it) is started and completed without
  // flipping components to under maintenance.
  const db2 = seeded();
  const before = db2.prepare('SELECT COUNT(*) AS n FROM status_changes').get().n;
  const r = job(db2, M3_END + 60 * MIN);
  assert.deepEqual([r.started, r.completed], [['M-0003'], ['M-0003']]);
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM status_changes').get().n, before);
});

// Moves the app clock to a wall-clock time n days after today (page time zone) through the dev tools.
async function setClock(base, daysAfterToday, time) {
  const p = zonedParts(Date.now(), TZ);
  const date = inputDate(zonedToUtc(p.year, p.month, p.day + daysAfterToday, 12, 0, TZ), TZ);
  return post(base, '/dev/clock', { date, time, return_to: '/' });
}

test('HTTP acceptance 3-4: M-0003 starts and completes with the clock; an incident shows over it; all in the activity log', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const o = await signInAs(app.base, 'tm_owen');
  const res = await setClock(app.base, 3, '02:00');
  assert.equal(res.status, 303);
  let page = await (await get(app.base, '/')).text();
  assert.match(page, /<h1>Under maintenance<\/h1>/);
  assert.match(page, /data-component="Dashboard" data-status="under_maintenance"/);
  assert.match(page, /data-component="API" data-status="under_maintenance"/);

  await post(app.base, '/admin/incidents', { title: 'API errors', impact: 'minor', status: 'investigating', message: 'API requests are failing for some users.', comp_cmp_api: 'partial_outage', notify: '1', intent: 'publish' }, o);
  page = await (await get(app.base, '/')).text();
  assert.match(page, /data-component="API" data-status="partial_outage"/);
  await post(app.base, '/admin/incidents/INC-0015/resolve', { message: 'This incident has been resolved.', notify: '1' }, o);
  page = await (await get(app.base, '/')).text();
  assert.match(page, /data-component="API" data-status="under_maintenance"/);

  await setClock(app.base, 3, '03:00');
  page = await (await get(app.base, '/')).text();
  assert.match(page, /<h1>All systems operational<\/h1>/);
  assert.match(page, /data-component="API" data-status="operational"/);
  assert.match(page, /data-component="Dashboard" data-status="operational"/);
  const admin = await (await get(app.base, '/admin/maintenance', o)).text();
  assert.match(admin, /data-number="M-0003" data-status="completed"/);
  const hist = await (await get(app.base, '/history')).text();
  assert.match(hist, /M-0003 · Database upgrade <span class="pill">Completed maintenance/);

  const log = await (await get(app.base, '/admin/activity', o)).text();
  assert.match(log, /schedule<\/td><td><span class="event-text">Started M-0003/);
  assert.match(log, /schedule<\/td><td><span class="event-text">Completed M-0003/);
  assert.match(log, /Owen Price<\/td><td><span class="event-text">Resolved INC-0015; API under maintenance/);
  assert.match(log, /Owen Price<\/td><td><span class="event-text">Published INC-0015/);
});

test('HTTP: maintenance screen actions, 403 for wrong states, responders allowed', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const o = await signInAs(app.base, 'tm_ivy');
  const p = zonedParts(Date.now(), TZ);
  const day = inputDate(zonedToUtc(p.year, p.month, p.day + 5, 12, 0, TZ), TZ);
  let res = await post(app.base, '/admin/maintenance', { title: 'Webhook queue move', message: '', start_date: day, start_time: '01:00', end_date: day, end_time: '02:00', components: 'cmp_webhooks', notify: '1' }, o);
  assert.equal(res.status, 303);
  assert.equal(getMaintenanceByNumber(app.db, 'M-0004').status, 'scheduled');
  assert.equal((await post(app.base, '/admin/maintenance/M-0004/complete', {}, o)).status, 403);
  assert.equal((await post(app.base, '/admin/maintenance/M-0004/start', {}, o)).status, 303);
  assert.equal(getComponent(app.db, 'cmp_webhooks').status, 'under_maintenance');
  assert.equal((await post(app.base, '/admin/maintenance/M-0004/cancel', {}, o)).status, 403);
  assert.equal((await post(app.base, '/admin/maintenance/M-0004/complete', {}, o)).status, 303);
  assert.equal(getComponent(app.db, 'cmp_webhooks').status, 'operational');
  assert.equal((await post(app.base, '/admin/maintenance/M-0004/start', {}, o)).status, 403);
  assert.equal((await post(app.base, '/admin/maintenance/M-0003/cancel', {}, o)).status, 303);
  assert.equal(getMaintenanceByNumber(app.db, 'M-0003').status, 'cancelled');
  assert.equal((await post(app.base, '/admin/maintenance/M-0003', { title: 'Edited' }, o)).status, 403);
  res = await post(app.base, '/admin/maintenance', { title: 'x' });
  assert.match(res.headers.get('location'), /^\/sign-in/);
});

test('the every-minute job endpoint needs the CRON_SECRET header; a session cookie is not enough', async (t) => {
  const app = await startTestServer({ CRON_SECRET: 'test-secret' });
  t.after(app.close);
  const n = await signInAs(app.base, 'tm_nadia');
  const call = (headers, method = 'POST') => fetch(app.base + '/api/cron/every-minute', { method, headers });
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ 'x-cron-secret': 'wrong' })).status, 401);
  assert.equal((await call({ cookie: `sp_session=${n}` })).status, 401);
  let res = await call({ 'x-cron-secret': 'test-secret' });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).started, []);
  res = await call({ authorization: 'Bearer test-secret' }, 'GET');
  assert.equal(res.status, 200);
  // Moving the clock past the start and calling the endpoint starts M-0003; a second call does nothing.
  const p = zonedParts(Date.now(), TZ);
  const target = zonedToUtc(p.year, p.month, p.day + 3, 2, 30, TZ);
  app.db.prepare("INSERT INTO app_state (key, value) VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(target - Date.now()));
  assert.deepEqual((await (await call({ 'x-cron-secret': 'test-secret' })).json()).started, ['M-0003']);
  assert.deepEqual((await (await call({ 'x-cron-secret': 'test-secret' })).json()).started, []);

  const off = await startTestServer({ CRON_SECRET: '' });
  t.after(off.close);
  assert.equal((await fetch(off.base + '/api/cron/every-minute', { method: 'POST', headers: { 'x-cron-secret': '' } })).status, 401);
});

test('dev tools: "Run scheduled job now" runs the job and redirects back; hidden in production', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const html = await (await get(app.base, '/')).text();
  assert.match(html, /<form method="post" action="\/dev\/run-job">[\s\S]*?<button type="submit">Run scheduled job now<\/button>/);
  const p = zonedParts(Date.now(), TZ);
  const target = zonedToUtc(p.year, p.month, p.day + 3, 2, 5, TZ);
  app.db.prepare("INSERT INTO app_state (key, value) VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(target - Date.now()));
  assert.equal(getMaintenanceByNumber(app.db, 'M-0003').status, 'scheduled');
  const res = await post(app.base, '/dev/run-job', { return_to: '/history' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/history');
  assert.equal(getMaintenanceByNumber(app.db, 'M-0003').status, 'in_progress');
  const flash = cookieFrom(res, 'sp_flash');
  assert.match(Buffer.from(decodeURIComponent(flash), 'base64url').toString(), /started M-0003/);

  const prod = await startTestServer({ NODE_ENV: 'production' });
  t.after(prod.close);
  assert.doesNotMatch(await (await get(prod.base, '/')).text(), /Run scheduled job now/);
  assert.equal((await post(prod.base, '/dev/run-job', {})).status, 404);
});
