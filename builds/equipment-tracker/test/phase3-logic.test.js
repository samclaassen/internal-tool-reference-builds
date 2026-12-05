'use strict';
// Database-level tests of Phase 3: warranty reminders (R7, R8), the scheduled job (section 11), asset checks (R10).
const test = require('node:test');
const assert = require('node:assert/strict');

const { openDatabase, createSchema } = require('../lib/db');
const { loadSeed } = require('../lib/seed');
const repo = require('../lib/repo');
const { performAction } = require('../lib/actions');
const { queueEmail, deliver } = require('../lib/outbox');
const { runJob, warrantySubject, lastJobRun } = require('../lib/job');
const checks = require('../lib/checks');
const { addDays, zonedTimeToUtcMs } = require('../lib/dates');
const { warrantyState } = require('../lib/warranty');

const SEED_DAY = '2026-10-13';
const ORIGIN = 'https://equipment.fernway.example';
const TZ = 'America/New_York';

function freshDb() {
  const db = openDatabase(':memory:');
  createSchema(db);
  loadSeed(db, SEED_DAY);
  return db;
}
// A clock fixed at 10:00 New York time on a date.
function fixedClock(date) {
  const iso = new Date(zonedTimeToUtcMs(date, 10, 0, TZ)).toISOString();
  return { nowIso: () => iso, now: () => new Date(iso), today: () => date };
}
const job = (db, date, opts = {}) => runJob(db, { clock: fixedClock(date), origin: ORIGIN, ...opts });
const day = (n) => addDays(SEED_DAY, n);
const ben = (db) => repo.getPerson(db, 'person-ben');
const ctxAt = (db, date, actor = ben(db)) => ({ actor, at: fixedClock(date).nowIso(), settings: repo.getSettings(db), origin: ORIGIN });
const mails = (db, kind) => db.prepare('SELECT * FROM notification WHERE kind = ? ORDER BY created_at, rowid').all(kind);
const act = (db, action, tag, raw, date) => {
  const item = repo.getItemByTag(db, tag);
  return performAction(db, action, tag, raw, { ...ctxAt(db, date), expectedVersion: item.version });
};
const refusedWith = (fn, re, status) => assert.throws(fn, (err) => {
  assert.ok(err instanceof repo.UserError, String(err));
  assert.match(err.message, re);
  if (status) assert.equal(err.status, status);
  return true;
});

test('R7: the worked examples on Oct 13, 2026', () => {
  const db = freshDb();
  const state = (tag) => warrantyState(repo.getItemByTag(db, tag).warranty_end, SEED_DAY, 30);
  assert.deepEqual([state('NW-0001').state, state('NW-0001').daysLeft], ['ending_soon', 20]);
  assert.equal(state('NW-0002').state, 'covered');
  assert.equal(state('NW-0005').state, 'expired');
  assert.equal(state('NW-0006').state, 'covered');
  // NW-0002 becomes Ending soon on T+123 (Feb 13, 2027), NW-0006 on T+59 (Dec 11, 2026).
  assert.equal(day(123), '2027-02-13');
  assert.equal(warrantyState('2027-03-15', '2027-02-12', 30).state, 'covered');
  assert.equal(warrantyState('2027-03-15', '2027-02-13', 30).state, 'ending_soon');
  assert.equal(warrantyState('2027-01-10', '2026-12-11', 30).state, 'ending_soon');
  assert.equal(warrantyState('2027-01-10', '2027-01-10', 30).state, 'ending_soon');
  assert.equal(warrantyState('2027-01-10', '2027-01-11', 30).state, 'expired');
  assert.equal(warrantyState(null, '2027-01-11', 30).label, 'No warranty date');
});

test('R8: the subject line names the holder, or the status when nobody holds it', () => {
  const db = freshDb();
  assert.equal(warrantySubject(repo.getItemByTag(db, 'NW-0001')), 'Warranty ending Nov 2: NW-0001 MacBook Pro 14 (Lee Park)');
  assert.equal(warrantySubject(repo.getItemByTag(db, 'NW-0008')), 'Warranty ending Mar 15: NW-0008 Dell 27 monitor (in stock)');
  assert.equal(warrantySubject(repo.getItemByTag(db, 'NW-0006')), 'Warranty ending Jan 10: NW-0006 MacBook Air 13 (in repair)');
});

test('R8: one reminder per item to each active IT admin, never twice for the same warranty_end', async () => {
  const db = freshDb();
  const s = await job(db, SEED_DAY);
  assert.deepEqual(s.warranty.map((w) => w.tag), ['NW-0001']);
  assert.equal(mails(db, 'warranty_reminder').length, 2);
  assert.ok(mails(db, 'warranty_reminder').every((n) => n.status === 'logged' && n.body.includes('Lee Park')));
  const ev = db.prepare("SELECT * FROM event WHERE type = 'warranty_reminded'").all();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor_id, null);
  assert.equal(JSON.parse(ev[0].data).warranty_end, '2026-11-02');
  // Later the same day and on later days while it stays Ending soon: nothing new.
  assert.equal((await job(db, SEED_DAY)).warranty.length, 0);
  assert.equal((await job(db, day(10))).warranty.length, 0);
  assert.equal(mails(db, 'warranty_reminder').length, 2);
  // An inactive IT admin gets nothing.
  db.prepare("UPDATE person SET active = 0 WHERE id = 'person-dana'").run();
  const s2 = await job(db, day(59)); // NW-0006 (in repair) becomes Ending soon on T+59
  assert.deepEqual(s2.warranty.map((w) => w.tag), ['NW-0006']);
  assert.deepEqual(mails(db, 'warranty_reminder').slice(2).map((n) => n.to_email), ['ben@fernway.example']);
});

test('R8: a new warranty_end gets its own reminder; expired-when-first-seen, retired and lost items get none', async () => {
  const db = freshDb();
  await job(db, SEED_DAY);
  // Extending NW-0001's warranty to T+25 is a new warranty_end: reminded again.
  const nw1 = repo.getItemByTag(db, 'NW-0001');
  repo.updateItem(db, 'NW-0001', { ...nw1, warranty_end: day(25) }, { expectedVersion: nw1.version, actorId: 'person-ben', at: fixedClock(SEED_DAY).nowIso() });
  assert.deepEqual((await job(db, SEED_DAY)).warranty.map((w) => w.tag), ['NW-0001']);
  // NW-0008 lost and NW-0004 retired with warranties ending soon: nothing.
  const nw8 = repo.getItemByTag(db, 'NW-0008');
  repo.updateItem(db, 'NW-0008', { ...nw8, warranty_end: day(10) }, { expectedVersion: nw8.version, actorId: 'person-ben', at: fixedClock(SEED_DAY).nowIso() });
  act(db, 'mark_lost', 'NW-0008', { note: 'Not in the storage room' }, SEED_DAY);
  const nw4 = repo.getItemByTag(db, 'NW-0004');
  repo.updateItem(db, 'NW-0004', { ...nw4, warranty_end: day(10) }, { expectedVersion: nw4.version, actorId: 'person-ben', at: fixedClock(SEED_DAY).nowIso() });
  act(db, 'retire', 'NW-0004', { reason: 'Water damage' }, SEED_DAY);
  assert.equal((await job(db, SEED_DAY)).warranty.length, 0);
  // Skipping straight past NW-0006's notice window: it is Expired when first seen, so no reminder.
  const s = await job(db, day(90));
  assert.ok(!s.warranty.some((w) => w.tag === 'NW-0006'));
  assert.ok(!mails(db, 'warranty_reminder').some((n) => /NW-0005|NW-0006|NW-0007/.test(n.subject)));
});

test('section 10/11: the job retries failed notifications and stuck pending ones', async () => {
  const db = freshDb();
  const at = fixedClock(SEED_DAY).nowIso();
  const failing = async () => { throw new Error('SMTP down'); };
  const id = queueEmail(db, { kind: 'test', to: 'lee@fernway.example', subject: 'Hello', body: 'Hi', at });
  await deliver(db, [id], { sender: failing });
  assert.equal(db.prepare('SELECT status FROM notification WHERE id = ?').get(id).status, 'failed');
  // Still failing: stays failed with the error.
  let s = await job(db, SEED_DAY, { sender: failing });
  assert.deepEqual(s.retried, { count: 1, sent: 0, logged: 0, failed: 1 });
  // The new reminders of this run also failed, and are retried in the next run, not the same one.
  assert.equal(s.emails_queued, 2);
  const sent = [];
  s = await job(db, SEED_DAY, { sender: async (m) => { sent.push(m.to); } });
  assert.deepEqual(s.retried, { count: 3, sent: 3, logged: 0, failed: 0 });
  const row = db.prepare('SELECT * FROM notification WHERE id = ?').get(id);
  assert.equal(row.status, 'sent');
  assert.equal(row.error, null);
  // A pending notification left behind (server stopped before delivery) is picked up once it is 10 minutes old.
  const stuck = queueEmail(db, { kind: 'test', to: 'jo@fernway.example', subject: 'Stuck', body: 'Hi', at });
  assert.equal((await job(db, SEED_DAY)).retried.count, 0);
  assert.equal((await job(db, day(1))).retried.count, 1);
  assert.equal(db.prepare('SELECT status FROM notification WHERE id = ?').get(stuck).status, 'logged');
  assert.equal(lastJobRun(db).today, day(1));
});

test('R10: starting a check: one pending answer per assigned item, one email per holder, only one open check', () => {
  const db = freshDb();
  const r = checks.startCheck(db, ctxAt(db, SEED_DAY));
  const responses = checks.listResponses(db, r.check.id);
  assert.deepEqual(responses.map((x) => `${x.tag}:${x.person_id}:${x.answer}`).sort(),
    ['NW-0001:person-lee:pending', 'NW-0002:person-jo:pending', 'NW-0003:person-jo:pending', 'NW-0005:person-sam:pending']);
  assert.equal(r.check.due_date, day(7));
  assert.equal(r.notificationIds.length, 3);
  assert.deepEqual(mails(db, 'check_started').map((n) => n.to_email).sort(), ['jo@fernway.example', 'lee@fernway.example', 'sam@fernway.example']);
  refusedWith(() => checks.startCheck(db, ctxAt(db, SEED_DAY)), /^An asset check is already open \(started Oct 13, 2026\)\. Close it before starting another one\.$/, 409);
  // The database refuses a second open check too.
  assert.throws(() => db.prepare("INSERT INTO asset_check (id, started_at, started_by, due_date) VALUES ('x', '2026-10-13T00:00:00Z', NULL, '2026-10-20')").run());
  // Employees cannot start or close.
  const lee = repo.getPerson(db, 'person-lee');
  refusedWith(() => checks.startCheck(db, ctxAt(db, SEED_DAY, lee)), /Only IT/, 403);
  refusedWith(() => checks.closeCheck(db, r.check.id, { actor: lee, at: fixedClock(SEED_DAY).nowIso() }), /Only IT/, 403);
});

test('R10: nothing to check when no items are assigned', () => {
  const db = freshDb();
  for (const tag of ['NW-0001', 'NW-0002', 'NW-0003', 'NW-0005']) act(db, 'check_in', tag, {}, SEED_DAY);
  refusedWith(() => checks.startCheck(db, ctxAt(db, SEED_DAY)), /nothing to check/, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM asset_check').get().n, 0);
});

test('R10: answers: note rules, final, own only, disputes email the IT admins', () => {
  const db = freshDb();
  const { check } = checks.startCheck(db, ctxAt(db, SEED_DAY));
  const jo = repo.getPerson(db, 'person-jo');
  const rsp = (tag) => checks.listResponses(db, check.id).find((x) => x.tag === tag);
  refusedWith(() => checks.answerCheck(db, rsp('NW-0003').id, { answer: 'dont_have_it', note: 'gone' }, ctxAt(db, SEED_DAY, jo)), /must be 5 to 300 characters/);
  refusedWith(() => checks.answerCheck(db, rsp('NW-0003').id, { answer: 'dont_have_it', note: 'x'.repeat(301) }, ctxAt(db, SEED_DAY, jo)), /must be 5 to 300 characters/);
  refusedWith(() => checks.answerCheck(db, rsp('NW-0003').id, { answer: 'maybe' }, ctxAt(db, SEED_DAY, jo)), /Choose/);
  refusedWith(() => checks.answerCheck(db, rsp('NW-0001').id, { answer: 'have_it' }, ctxAt(db, SEED_DAY, jo)), /only answer/, 403);
  const a = checks.answerCheck(db, rsp('NW-0003').id, { answer: 'dont_have_it', note: '  Left at the old office ' }, ctxAt(db, SEED_DAY, jo));
  assert.equal(a.notificationIds.length, 2);
  assert.equal(rsp('NW-0003').note, 'Left at the old office');
  assert.deepEqual(mails(db, 'check_disputed').map((n) => n.subject), ['Disputed: NW-0003 Dell 27 monitor (Jo Park)', 'Disputed: NW-0003 Dell 27 monitor (Jo Park)']);
  refusedWith(() => checks.answerCheck(db, rsp('NW-0003').id, { answer: 'have_it' }, ctxAt(db, SEED_DAY, jo)), /already answered/, 409);
  const b = checks.answerCheck(db, rsp('NW-0002').id, { answer: 'have_it', note: '' }, ctxAt(db, SEED_DAY, jo));
  assert.equal(b.notificationIds.length, 0);
  const ev = db.prepare("SELECT * FROM event WHERE type = 'check_answered' ORDER BY rowid").all();
  assert.equal(ev.length, 2);
  assert.equal(ev[0].actor_id, 'person-jo');
  // Items checked out after the start are not part of the check.
  act(db, 'check_out', 'NW-0004', { person_id: 'person-priya' }, SEED_DAY);
  assert.equal(checks.myOpenCheck(db, 'person-priya'), null);
});

test('R10: seven days after the start, each person with pending answers gets one reminder; then close', async () => {
  const db = freshDb();
  const { check } = checks.startCheck(db, ctxAt(db, SEED_DAY));
  const jo = repo.getPerson(db, 'person-jo');
  for (const r of checks.listResponses(db, check.id).filter((x) => x.person_id === 'person-jo')) {
    checks.answerCheck(db, r.id, r.tag === 'NW-0002' ? { answer: 'have_it' } : { answer: 'dont_have_it', note: 'Left at the old office' }, ctxAt(db, SEED_DAY, jo));
  }
  assert.equal((await job(db, day(6))).checkReminders.length, 0);
  const s = await job(db, day(7));
  assert.deepEqual(s.checkReminders.map((r) => r.person_name), ['Lee Park', 'Sam Okafor']);
  assert.deepEqual(mails(db, 'check_reminder').map((n) => n.to_email).sort(), ['lee@fernway.example', 'sam@fernway.example']);
  assert.ok(mails(db, 'check_reminder').every((n) => n.subject === 'Reminder: please confirm your equipment'));
  // Lee answers after the reminder; nobody is reminded again.
  checks.answerCheck(db, checks.listResponses(db, check.id).find((x) => x.tag === 'NW-0001').id, { answer: 'have_it' }, ctxAt(db, day(8), repo.getPerson(db, 'person-lee')));
  assert.equal((await job(db, day(9))).checkReminders.length, 0);
  const closed = checks.closeCheck(db, check.id, { actor: ben(db), at: fixedClock(day(10)).nowIso() });
  assert.deepEqual({ confirmed: closed.counts.confirmed, disputed: closed.counts.disputed, unanswered: closed.counts.pending }, { confirmed: 2, disputed: 1, unanswered: 1 });
  refusedWith(() => checks.closeCheck(db, check.id, { actor: ben(db), at: fixedClock(day(10)).nowIso() }), /already closed/, 409);
  assert.equal((await job(db, day(30))).checkReminders.length, 0);
  const past = checks.listChecks(db);
  assert.equal(past.length, 1);
  assert.deepEqual([past[0].confirmed, past[0].disputed, past[0].pending, past[0].people], [2, 1, 1, 3]);
  // A new check can start once the old one is closed.
  assert.ok(checks.startCheck(db, ctxAt(db, day(11))).check.id);
});
