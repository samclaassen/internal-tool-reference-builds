// Phase 3: R8 subscriptions (double opt-in, 7-day links, no duplicates, unsubscribe, rate limit)
// and R9 recipients.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc } from '../src/time.js';
import { RuleError } from '../src/rules.js';
import {
  requestSubscription,
  confirmSubscription,
  updateChoice,
  unsubscribe,
  resubscribe,
  removeSubscriber,
  recipientsFor,
  takeSubscribeAttempt,
  confirmTokenIssuedAt,
  makeConfirmToken,
  getSubscriber,
  subscriberState,
  CONFIRM_MS,
} from '../src/subscribers.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const DAY = 86400000;

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY, baseUrl: 'http://status.test' });
  return db;
}

const outbox = (db, kind) => db.prepare('SELECT * FROM notifications WHERE kind = ? ORDER BY rowid').all(kind);
const emails = (list) => list.map((s) => s.email).sort();

test('R8: subscribing writes one confirmation email to the outbox and nothing else; the subscriber is pending', () => {
  const db = seeded();
  const { subscriber, outcome } = requestSubscription(db, { email: ' New@Example.com ', componentIds: ['cmp_api'], ip: '10.0.0.1', now: SEED_DAY });
  assert.equal(outcome, 'new');
  assert.equal(subscriber.email, 'new@example.com');
  assert.equal(subscriber.all_components, 0);
  assert.deepEqual(subscriber.component_ids, ['cmp_api']);
  assert.equal(subscriber.created_ip, '10.0.0.1');
  assert.equal(subscriberState(subscriber), 'pending');
  const mail = outbox(db, 'subscribe_confirm');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'new@example.com');
  assert.equal(mail[0].subject, 'Confirm your subscription to Larkspur status');
  assert.match(mail[0].body, new RegExp(`http://status.test/subscribe/confirm/${subscriber.confirm_token.replace('.', '\\.')}`));
  assert.match(mail[0].body, /Unsubscribe \(one click\): http:\/\/status\.test\/unsubscribe\/[0-9a-f]+/);
  const meta = db.prepare('SELECT headers FROM notification_meta WHERE notification_id = ?').get(mail[0].id);
  assert.match(JSON.parse(meta.headers)['List-Unsubscribe'], /^<http:\/\/status\.test\/unsubscribe\/[0-9a-f]+>$/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind != 'subscribe_confirm' AND kind != 'maintenance_scheduled'").get().n, 0);
  // Pending subscribers get no notifications (R8).
  assert.ok(!emails(recipientsFor(db, ['cmp_api'])).includes('new@example.com'));
});

test('R8: the confirmation link confirms; it expires after 7 days', () => {
  const db = seeded();
  const { subscriber } = requestSubscription(db, { email: 'a@example.com', allComponents: true, now: SEED_DAY });
  assert.equal(confirmTokenIssuedAt(subscriber.confirm_token), SEED_DAY);
  const late = confirmSubscription(db, subscriber.confirm_token, { now: SEED_DAY + CONFIRM_MS + 1 });
  assert.equal(late.result, 'expired');
  assert.equal(getSubscriber(db, subscriber.id).confirmed_at, null);
  const ok = confirmSubscription(db, subscriber.confirm_token, { now: SEED_DAY + CONFIRM_MS - 1000 });
  assert.equal(ok.result, 'confirmed');
  assert.equal(subscriberState(ok.subscriber), 'confirmed');
  assert.equal(confirmSubscription(db, subscriber.confirm_token, { now: SEED_DAY + DAY }).result, 'invalid', 'a used link does not work again');
  assert.equal(confirmSubscription(db, 'nonsense', { now: SEED_DAY }).result, 'invalid');
  // max@pending.example's seeded link was issued the day before the seed day.
  const max = db.prepare("SELECT confirm_token FROM subscribers WHERE email = 'max@pending.example'").get();
  assert.equal(confirmSubscription(db, max.confirm_token, { now: SEED_DAY + 7 * DAY }).result, 'expired');
});

test('R8: subscribing again with the same email resends the confirmation instead of creating a duplicate', () => {
  const db = seeded();
  const first = requestSubscription(db, { email: 'b@example.com', componentIds: ['cmp_api'], now: SEED_DAY });
  const second = requestSubscription(db, { email: 'B@example.com', componentIds: ['cmp_webhooks'], now: SEED_DAY + DAY });
  assert.equal(second.outcome, 'resent');
  assert.equal(second.subscriber.id, first.subscriber.id);
  assert.deepEqual(second.subscriber.component_ids, ['cmp_webhooks']);
  assert.notEqual(second.subscriber.confirm_token, first.subscriber.confirm_token);
  assert.equal(confirmSubscription(db, first.subscriber.confirm_token, { now: SEED_DAY + DAY }).result, 'invalid', 'the older link is replaced');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'b@example.com'").get().n, 1);
  assert.equal(outbox(db, 'subscribe_confirm').length, 2);

  // A confirmed address: a confirmation is resent, and the choice is not changed by the form.
  const sam = requestSubscription(db, { email: 'sam@clientco.example', componentIds: ['cmp_api'], now: SEED_DAY });
  assert.equal(sam.outcome, 'already_confirmed');
  assert.equal(sam.subscriber.all_components, 1);
  assert.ok(sam.subscriber.confirmed_at);
  assert.equal(outbox(db, 'subscribe_confirm').filter((n) => n.to_email === 'sam@clientco.example').length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subscribers').get().n, 6);
});

test('R8: input checks — valid email, at least one component, only visible components', () => {
  const db = seeded();
  const bad = (input) => assert.throws(() => requestSubscription(db, { now: SEED_DAY, ...input }), (e) => e instanceof RuleError && e.kind === 'invalid');
  bad({ email: 'not-an-email', allComponents: true });
  bad({ email: '', allComponents: true });
  bad({ email: 'c@example.com', componentIds: [] });
  bad({ email: 'c@example.com', componentIds: ['cmp_nope'] });
  db.prepare("UPDATE components SET hidden = 1 WHERE id = 'cmp_webhooks'").run();
  bad({ email: 'c@example.com', componentIds: ['cmp_webhooks'] });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE email = 'c@example.com'").get().n, 0);
});

test('R8: unsubscribe is immediate and safe to repeat; manage changes components; resubscribe', () => {
  const db = seeded();
  const lee = db.prepare("SELECT * FROM subscribers WHERE email = 'lee@agency.example'").get();
  updateChoice(db, lee.manage_token, { componentIds: ['cmp_webhooks'], now: SEED_DAY });
  assert.ok(!emails(recipientsFor(db, ['cmp_api'])).includes('lee@agency.example'));
  assert.ok(emails(recipientsFor(db, ['cmp_webhooks'])).includes('lee@agency.example'));
  unsubscribe(db, lee.manage_token, { now: SEED_DAY });
  unsubscribe(db, lee.manage_token, { now: SEED_DAY + 1000 });
  assert.equal(subscriberState(getSubscriber(db, lee.id)), 'unsubscribed');
  assert.ok(!emails(recipientsFor(db, ['cmp_webhooks'])).includes('lee@agency.example'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'subscriber.unsubscribed'").get().n, 1);
  // Lee had confirmed before, so the manage link makes the address active again at once.
  assert.equal(resubscribe(db, lee.manage_token, { now: SEED_DAY }).outcome, 'active');
  assert.ok(emails(recipientsFor(db, ['cmp_webhooks'])).includes('lee@agency.example'));
  // Max never confirmed: resubscribing from the manage link sends a new confirmation instead.
  const max = db.prepare("SELECT * FROM subscribers WHERE email = 'max@pending.example'").get();
  unsubscribe(db, max.manage_token, { now: SEED_DAY });
  assert.equal(resubscribe(db, max.manage_token, { now: SEED_DAY }).outcome, 'confirmation_sent');
  assert.equal(outbox(db, 'subscribe_confirm').filter((n) => n.to_email === 'max@pending.example').length, 1);
  // Unknown links are refused.
  assert.throws(() => unsubscribe(db, 'nope', { now: SEED_DAY }), (e) => e instanceof RuleError && e.kind === 'not_found');
});

test('R8: an unsubscribed address that subscribes again must confirm again', () => {
  const db = seeded();
  const jo = db.prepare("SELECT * FROM subscribers WHERE email = 'jo@freelance.example'").get();
  unsubscribe(db, jo.manage_token, { now: SEED_DAY });
  const r = requestSubscription(db, { email: 'jo@freelance.example', allComponents: true, now: SEED_DAY + DAY });
  assert.equal(r.outcome, 'resubscribed');
  assert.equal(subscriberState(r.subscriber), 'pending');
  assert.ok(!emails(recipientsFor(db, ['cmp_email_delivery'])).includes('jo@freelance.example'));
  confirmSubscription(db, r.subscriber.confirm_token, { now: SEED_DAY + DAY });
  assert.ok(emails(recipientsFor(db, ['cmp_dashboard'])).includes('jo@freelance.example'));
});

test('R8: 5 subscribe attempts per IP address per hour', () => {
  const db = seeded();
  for (let i = 0; i < 5; i++) assert.equal(takeSubscribeAttempt(db, '1.2.3.4', SEED_DAY + i * 60000).allowed, true);
  const sixth = takeSubscribeAttempt(db, '1.2.3.4', SEED_DAY + 10 * 60000);
  assert.equal(sixth.allowed, false);
  assert.equal(sixth.retryAfterMs, 50 * 60000);
  assert.equal(takeSubscribeAttempt(db, '5.6.7.8', SEED_DAY + 10 * 60000).allowed, true, 'other addresses are not affected');
  assert.equal(takeSubscribeAttempt(db, '1.2.3.4', SEED_DAY + 60 * 60000 + 1).allowed, true, 'the hour slides');
});

test('R9: confirmed subscribers who follow all components or an affected component', () => {
  const db = seeded();
  assert.deepEqual(emails(recipientsFor(db, ['cmp_api'])), ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);
  assert.deepEqual(emails(recipientsFor(db, ['cmp_email_delivery'])), ['ana@studio.example', 'jo@freelance.example', 'sam@clientco.example']);
  assert.deepEqual(emails(recipientsFor(db, ['cmp_payments'])), ['ana@studio.example', 'sam@clientco.example']);
  assert.deepEqual(emails(recipientsFor(db, [])), ['ana@studio.example', 'sam@clientco.example']);
});

test('admin remove deletes the subscriber and logs it; confirm token format carries the issue time', () => {
  const db = seeded();
  const ana = db.prepare("SELECT * FROM subscribers WHERE email = 'ana@studio.example'").get();
  removeSubscriber(db, ana.id, { member: { id: 'tm_nadia' }, now: SEED_DAY });
  assert.equal(getSubscriber(db, ana.id), null);
  const ev = db.prepare("SELECT * FROM events WHERE type = 'subscriber.removed'").get();
  assert.equal(ev.actor, 'tm_nadia');
  const t = makeConfirmToken(SEED_DAY);
  assert.match(t, /^[0-9a-f]{32}\.[0-9a-z]+$/);
  assert.equal(confirmTokenIssuedAt(t), SEED_DAY);
});
