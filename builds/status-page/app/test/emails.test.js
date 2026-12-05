// Phase 3: section 10 emails written to the outbox (R9), and outbox delivery (logged, sent, failed,
// retries, three failures in a row unsubscribe, a failed email never blocks the action).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc } from '../src/time.js';
import { createIncident, postUpdate, resolveIncident } from '../src/incidents.js';
import { scheduleMaintenance, cancelMaintenance, runEveryMinuteJob, getMaintenanceByNumber } from '../src/maintenance.js';
import { requestSubscription, confirmSubscription, unsubscribe } from '../src/subscribers.js';
import { deliverPending, enqueueEmail, MAX_ATTEMPTS } from '../src/outbox.js';
import { automationEmail } from '../src/emails.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const MIN = 60000;
const owen = { id: 'tm_owen', role: 'responder', active: 1 };

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY, baseUrl: 'http://status.test' });
  return db;
}

const recipientsOf = (db, subjectLike) =>
  db.prepare('SELECT to_email FROM notifications WHERE subject LIKE ? ORDER BY to_email').all(subjectLike).map((r) => r.to_email);

function apiIncident(db, now, extra = {}) {
  return createIncident(db, {
    member: owen,
    now,
    publish: true,
    input: {
      title: 'Elevated API error rates',
      impact: 'minor',
      status: 'investigating',
      message: "We're investigating increased error rates on API requests.",
      notify: true,
      components: [{ component_id: 'cmp_api', status: 'partial_outage' }],
      ...extra,
    },
  });
}

test('acceptance 1: pending subscriber is skipped; after she confirms, the next update emails her too', () => {
  const db = seeded();
  const { subscriber } = requestSubscription(db, { email: 'new@example.com', componentIds: ['cmp_api'], now: SEED_DAY });
  const inc = apiIncident(db, SEED_DAY);
  assert.deepEqual(recipientsOf(db, '%Investigating: Elevated API error rates'), ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);
  confirmSubscription(db, subscriber.confirm_token, { now: SEED_DAY + MIN });
  postUpdate(db, inc.id, {
    member: owen,
    now: SEED_DAY + 10 * MIN,
    input: { status: 'identified', message: 'We found the cause and are fixing it.', notify: true, components: [] },
  });
  assert.deepEqual(recipientsOf(db, '%Identified: Elevated API error rates'), ['ana@studio.example', 'lee@agency.example', 'new@example.com', 'sam@clientco.example']);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'incident.updated' AND json_extract(data, '$.incident') = 'INC-0015'").get();
  assert.equal(JSON.parse(ev.data).emails, 4);
});

test('acceptance 2: an Email delivery incident emails sam, ana and jo, not lee or max', () => {
  const db = seeded();
  createIncident(db, {
    member: owen,
    now: SEED_DAY,
    publish: true,
    input: { title: 'Delayed invoice emails', impact: 'minor', status: 'investigating', message: 'Invoice emails are delayed; we are on it.', notify: true, components: [{ component_id: 'cmp_email_delivery', status: 'degraded_performance' }] },
  });
  assert.deepEqual(recipientsOf(db, '%Investigating: Delayed invoice emails'), ['ana@studio.example', 'jo@freelance.example', 'sam@clientco.example']);
});

test('acceptance 3: an update with notify off sends no email; drafts send nothing', () => {
  const db = seeded();
  const before = db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n;
  const draft = createIncident(db, { member: owen, now: SEED_DAY, input: { title: 'Draft only', status: 'investigating', message: 'Not public yet, no email.', notify: true, components: [{ component_id: 'cmp_api', status: 'major_outage' }] } });
  assert.equal(draft.status, 'draft');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, before);
  const inc = apiIncident(db, SEED_DAY, { notify: false });
  postUpdate(db, inc.id, { member: owen, now: SEED_DAY + MIN, input: { status: 'monitoring', message: 'A fix is in place; monitoring.', notify: false, components: [] } });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, before);
});

test('the incident email has the section 10 subject, the message, times in the page time zone and personal links', () => {
  const db = seeded();
  const inc = apiIncident(db, SEED_DAY);
  resolveIncident(db, inc.id, { member: owen, now: SEED_DAY + 30 * MIN, message: 'This incident has been resolved.' });
  const lee = db.prepare("SELECT manage_token FROM subscribers WHERE email = 'lee@agency.example'").get().manage_token;
  const mails = db.prepare("SELECT n.*, m.headers FROM notifications n JOIN notification_meta m ON m.notification_id = n.id WHERE n.to_email = 'lee@agency.example' AND n.kind LIKE 'incident%' ORDER BY n.rowid").all();
  assert.deepEqual(mails.map((m) => m.subject), ['[Larkspur status] Investigating: Elevated API error rates', '[Larkspur status] Resolved: Elevated API error rates']);
  assert.deepEqual(mails.map((m) => m.kind), ['incident_update', 'incident_resolved']);
  const body = mails[0].body;
  assert.match(body, /increased error rates on API requests/);
  assert.match(body, /- API: Partial outage/);
  assert.match(body, /Posted Thu, Oct 15, 2026, 10:00 CDT/);
  assert.match(body, /— Larkspur/);
  assert.match(body, /http:\/\/status\.test\/incidents\/INC-0015/);
  assert.ok(body.includes(`http://status.test/subscription/${lee}`));
  assert.ok(body.includes(`http://status.test/unsubscribe/${lee}`));
  assert.equal(JSON.parse(mails[0].headers)['List-Unsubscribe'], `<http://status.test/unsubscribe/${lee}>`);
  assert.equal(JSON.parse(mails[0].headers)['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(!/Owen/.test(body), 'emails are signed with the company name, not the author');
});

test('R9: once per update, even when the same update is notified twice; unsubscribed addresses get nothing', () => {
  const db = seeded();
  const sam = db.prepare("SELECT manage_token FROM subscribers WHERE email = 'sam@clientco.example'").get();
  unsubscribe(db, sam.manage_token, { now: SEED_DAY });
  const inc = apiIncident(db, SEED_DAY);
  const u = db.prepare('SELECT id FROM incident_updates WHERE incident_id = ?').get(inc.id);
  assert.deepEqual(recipientsOf(db, '%Investigating: Elevated API%'), ['ana@studio.example', 'lee@agency.example']);
  const again = enqueueEmail(db, { kind: 'incident_update', to: 'ana@studio.example', subject: 'dup', body: 'dup', ref: `update:${u.id}` });
  assert.equal(again, null);
});

test('maintenance emails: scheduled, 1-hour reminder, started, completed (once each, job safe to run twice), cancelled to those told', () => {
  const db = seeded();
  // Seeded M-0003 was announced to sam, lee and ana. jo follows everything now, but was never told.
  db.prepare("UPDATE subscribers SET all_components = 1 WHERE email = 'jo@freelance.example'").run();
  cancelMaintenance(db, 'mnt_0003', { member: owen, now: SEED_DAY });
  assert.deepEqual(recipientsOf(db, '[Larkspur status] Maintenance cancelled: Database upgrade'), ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);
  db.prepare("UPDATE subscribers SET all_components = 0 WHERE email = 'jo@freelance.example'").run();
  const startsAt = zonedToUtc(2026, 10, 20, 2, 0, TZ);
  const m = scheduleMaintenance(db, {
    member: owen,
    now: SEED_DAY,
    input: { title: 'Queue upgrade', message: 'Short pause for webhooks.', startsAt, endsAt: startsAt + 60 * MIN, components: ['cmp_webhooks'], notify: true },
  });
  assert.deepEqual(recipientsOf(db, '[Larkspur status] Scheduled maintenance: Queue upgrade, Tue Oct 20, 02:00 to 03:00 CDT'), ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);
  for (const t of [startsAt - 50 * MIN, startsAt - 49 * MIN, startsAt, startsAt + MIN, startsAt + 60 * MIN, startsAt + 61 * MIN]) runEveryMinuteJob(db, { now: t, tz: TZ });
  assert.equal(recipientsOf(db, '[Larkspur status] Starting in 1 hour: Queue upgrade').length, 3);
  assert.equal(recipientsOf(db, '[Larkspur status] Maintenance in progress: Queue upgrade').length, 3);
  assert.equal(recipientsOf(db, '[Larkspur status] Maintenance completed: Queue upgrade').length, 3);
  assert.equal(getMaintenanceByNumber(db, m.number).status, 'completed');

});

test('maintenance with notify off emails nobody', () => {
  const db = seeded();
  const before = db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n;
  const startsAt = SEED_DAY + 2 * 3600000;
  const m = scheduleMaintenance(db, { member: owen, now: SEED_DAY, input: { title: 'Quiet work', message: '', startsAt, endsAt: startsAt + 30 * MIN, components: ['cmp_api'], notify: false } });
  for (const t of [startsAt - 30 * MIN, startsAt, startsAt + 31 * MIN]) runEveryMinuteJob(db, { now: t, tz: TZ });
  assert.equal(getMaintenanceByNumber(db, m.number).status, 'completed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, before);
});

test('outbox: queued first; with no provider the emails are logged', async () => {
  const db = seeded();
  apiIncident(db, SEED_DAY);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE status = 'queued'").get().n, 3);
  const r = await deliverPending(db, { provider: null, now: SEED_DAY });
  assert.equal(r.logged, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE status = 'queued'").get().n, 0);
});

test('outbox: a provider sends; failures are marked failed, retried by the job, and 3 in a row unsubscribe the address', async () => {
  const db = seeded();
  const sent = [];
  const provider = async (msg) => {
    if (msg.to === 'lee@agency.example') throw new Error('550 mailbox unavailable');
    sent.push(msg);
  };
  const inc = apiIncident(db, SEED_DAY);
  let r = await deliverPending(db, { provider, now: SEED_DAY });
  assert.equal(r.sent, 2);
  assert.equal(r.failed, 1);
  assert.equal(sent[0].from, '"Larkspur status" <status@larkspur.example>');
  assert.match(sent[0].headers['List-Unsubscribe'], /^<http:\/\/status\.test\/unsubscribe\//);
  const leeMail = db.prepare("SELECT * FROM notifications WHERE to_email = 'lee@agency.example' AND kind = 'incident_update'").get();
  assert.equal(leeMail.status, 'failed');
  assert.match(leeMail.error, /550/);
  // The action itself went ahead.
  assert.equal(db.prepare("SELECT status FROM components WHERE id = 'cmp_api'").get().status, 'partial_outage');
  // Not retried within the same minute; retried by the job afterwards (up to 3 attempts).
  r = await deliverPending(db, { provider, now: SEED_DAY + 10000, retryFailed: true });
  assert.equal(r.failed, 0);
  r = await deliverPending(db, { provider, now: SEED_DAY + MIN, retryFailed: true });
  assert.equal(r.failed, 1);
  assert.equal(db.prepare("SELECT unsubscribed_at FROM subscribers WHERE email = 'lee@agency.example'").get().unsubscribed_at, null);
  r = await deliverPending(db, { provider, now: SEED_DAY + 2 * MIN, retryFailed: true });
  assert.equal(r.failed, 1);
  assert.deepEqual(r.unsubscribed, ['lee@agency.example']);
  assert.ok(db.prepare("SELECT unsubscribed_at FROM subscribers WHERE email = 'lee@agency.example'").get().unsubscribed_at);
  assert.equal(db.prepare("SELECT attempts FROM notification_meta WHERE notification_id = ?").get(leeMail.id).attempts, MAX_ATTEMPTS);
  r = await deliverPending(db, { provider, now: SEED_DAY + 3 * MIN, retryFailed: true });
  assert.equal(r.failed, 0, 'no more attempts after 3');
  const ev = db.prepare("SELECT * FROM events WHERE type = 'subscriber.unsubscribed'").get();
  assert.equal(ev.actor, 'outbox');
  // Lee gets nothing afterwards.
  postUpdate(db, inc.id, { member: owen, now: SEED_DAY + 5 * MIN, input: { status: 'identified', message: 'Found it, fixing now.', notify: true, components: [] } });
  assert.deepEqual(recipientsOf(db, '%Identified: Elevated API%'), ['ana@studio.example', 'sam@clientco.example']);
});

test('a broken email step never blocks the action that caused it', () => {
  const db = seeded();
  db.exec('DROP TABLE notification_meta');
  const inc = apiIncident(db, SEED_DAY);
  assert.equal(inc.status, 'investigating');
  assert.equal(db.prepare("SELECT status FROM components WHERE id = 'cmp_api'").get().status, 'partial_outage');
});

test('monitor report email for the team (sent by Phase 4 automation) has the section 10 subject', () => {
  const e = automationEmail({ settings: { page_name: 'Larkspur status' }, baseUrl: 'http://status.test', componentName: 'Payments', status: 'major_outage', number: 'INC-0015' });
  assert.equal(e.subject, 'Monitor reports Payments: major outage (draft incident INC-0015)');
});
