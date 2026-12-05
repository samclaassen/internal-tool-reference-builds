// Section 13 and section 11: the daily digest (seed table), once per day from 08:00 team time,
// outbox delivery ("logged" with no provider), retries of failed sends up to 5 attempts, and the
// CRON_SECRET-protected /api/cron/tick endpoint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigests, formatDigest, itemLine } from '../src/digest.js';
import { runDigest, runJob } from '../src/job.js';
import { MAX_ATTEMPTS, createOutbox } from '../src/outbox.js';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { zonedTimeToUtc } from '../src/dates.js';
import * as life from '../src/lifecycle.js';
import * as svc from '../src/services.js';
import { byEmail, nyClock, seededDb } from './helpers.js';

const ny = (date, hh, mm = 0) => zonedTimeToUtc(date, hh, mm, 'America/New_York');
const digests = (db) => db.prepare("SELECT n.*, p.name AS person_name FROM notification n JOIN person p ON p.id = n.person_id WHERE kind = 'digest' ORDER BY n.rowid").all().map((r) => ({ ...r }));
const count = (db, where = '1') => Number(db.prepare(`SELECT COUNT(*) AS n FROM notification WHERE ${where}`).get().n);

/** Section 13 worked-example table, as the lines each section of each digest shows. */
const SEED_TABLE = {
  'Dana Ruiz': {
    overdue: ['Confirm success criteria · Northwind (2 days)'],
    dueToday: [],
    onYourProjects: ['Run kickoff workshop · Northwind (Maya, 1 day)'],
    lateAcrossTeam: ['Import client data · Bluebird (Sam, 3 days)'],
  },
  'Ana Lima': { overdue: [], dueToday: [], onYourProjects: [], lateAcrossTeam: ['Import client data · Bluebird (Sam, 3 days)'] },
  'Maya Chen': { overdue: ['Run kickoff workshop · Northwind (1 day)'], dueToday: ['Train client champions · Harbor Studio'], onYourProjects: [], lateAcrossTeam: [] },
  'Sam Okafor': { overdue: ['Import client data · Bluebird (3 days)'], dueToday: [], onYourProjects: ['Verify access and permissions · Bluebird (Ben, 2 days)'], lateAcrossTeam: [] },
  'Ben Cho': { overdue: ['Verify access and permissions · Bluebird (2 days)'], dueToday: [], onYourProjects: [], lateAcrossTeam: [] },
};
const SECTION_KEYS = ['overdue', 'dueToday', 'onYourProjects', 'lateAcrossTeam'];

function lines(d) {
  return Object.fromEntries(SECTION_KEYS.map((k) => [k, d[k].map((it) => itemLine(k, it))]));
}

test('digest (pure): the seed loaded on 2026-10-13 gives exactly the section 13 table; Jo and Lee get nothing', () => {
  const { db } = seededDb(nyClock('2026-10-13', 8, 0));
  const all = buildDigests({
    people: svc.listPeople(db),
    projects: db.prepare('SELECT * FROM project').all(),
    tasks: db.prepare('SELECT * FROM task').all(),
    today: '2026-10-13',
  });
  const nonEmpty = all.filter((d) => d.count > 0);
  assert.deepEqual(nonEmpty.map((d) => d.person.name).sort(), Object.keys(SEED_TABLE).sort());
  for (const d of nonEmpty) assert.deepEqual(lines(d), SEED_TABLE[d.person.name], d.person.name);
  for (const name of ['Jo Park', 'Lee Park']) assert.equal(all.find((d) => d.person.name === name).count, 0);
  // Late across the team is for admins only.
  assert.ok(all.filter((d) => !d.person.is_admin).every((d) => d.lateAcrossTeam.length === 0));
});

test('digest job at 08:00 on seed day: five digests queued in one go, bodies match the table, last_digest_on set', () => {
  const { db } = seededDb(nyClock('2026-10-13', 8, 0));
  const r = runDigest(db, ny('2026-10-13', 8, 0));
  assert.equal(r.ran, true);
  assert.equal(r.queued, 5);
  const rows = digests(db);
  assert.deepEqual(rows.map((n) => n.person_name).sort(), Object.keys(SEED_TABLE).sort());
  assert.ok(rows.every((n) => n.status === 'queued' && n.attempts === 0 && n.project_id === null));
  assert.equal(svc.getSettings(db).last_digest_on, '2026-10-13');

  const dana = rows.find((n) => n.person_name === 'Dana Ruiz');
  assert.equal(dana.body, [
    'Hi Dana, here is your onboarding digest for Tue, Oct 13, 2026.',
    '',
    'Overdue',
    '- Confirm success criteria · Northwind (2 days)',
    '',
    'On your projects',
    '- Run kickoff workshop · Northwind (Maya, 1 day)',
    '',
    'Late across the team',
    '- Import client data · Bluebird (Sam, 3 days)',
  ].join('\n'));
  assert.equal(dana.subject, 'Daily digest for Tue, Oct 13, 2026: 1 overdue, 2 to watch');
  const ana = rows.find((n) => n.person_name === 'Ana Lima');
  assert.deepEqual(ana.body.split('\n').filter((l) => l.startsWith('- ')), ['- Import client data · Bluebird (Sam, 3 days)']);
  const maya = rows.find((n) => n.person_name === 'Maya Chen');
  assert.match(maya.body, /Due today\n- Train client champions · Harbor Studio(\n|$)/);
  const sam = rows.find((n) => n.person_name === 'Sam Okafor');
  assert.match(sam.body, /Overdue\n- Import client data · Bluebird \(3 days\)\n\nOn your projects\n- Verify access and permissions · Bluebird \(Ben, 2 days\)$/);
});

test('digest timing: 07:00 sends nothing, 08:00 sends five, 09:00 the same day sends nothing; the next day sends again', () => {
  const { db } = seededDb(nyClock('2026-10-13', 7, 0));
  const at7 = runDigest(db, ny('2026-10-13', 7, 0));
  assert.equal(at7.ran, false);
  assert.match(at7.reason, /08:00/);
  assert.equal(count(db), 0);
  assert.equal(svc.getSettings(db).last_digest_on, null);

  assert.equal(runDigest(db, ny('2026-10-13', 8, 0)).queued, 5);
  const at9 = runDigest(db, ny('2026-10-13', 9, 0));
  assert.equal(at9.ran, false);
  assert.match(at9.reason, /already sent/);
  assert.equal(runDigest(db, ny('2026-10-13', 23, 59)).ran, false);
  assert.equal(count(db), 5, 'no second digest on the same day');

  // 07:59 the next day is still too early; 08:00 sends the next day's digests.
  assert.equal(runDigest(db, ny('2026-10-14', 7, 59)).ran, false);
  const next = runDigest(db, ny('2026-10-14', 8, 0));
  assert.equal(next.ran, true);
  assert.equal(svc.getSettings(db).last_digest_on, '2026-10-14');
});

test('a missed day is not sent late; the job only ever builds the current day\'s digest', () => {
  const { db } = seededDb(nyClock('2026-10-13', 8, 0));
  runDigest(db, ny('2026-10-13', 8, 0));
  // Oct 14 is missed entirely. On Oct 15 at 10:00 one digest per person goes out, for Oct 15.
  const r = runDigest(db, ny('2026-10-15', 10, 0));
  assert.equal(r.today, '2026-10-15');
  const later = digests(db).slice(5);
  assert.equal(later.length, r.queued);
  assert.ok(later.every((n) => n.subject.includes('Thu, Oct 15, 2026')));
  assert.equal(runDigest(db, ny('2026-10-15', 11, 0)).ran, false);
});

test('digest leaves out projects on hold (R18) and counts later-stage overdue tasks in the project owner\'s digest', () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 8, 0));
  const sam = byEmail(db, 'sam');
  const bb = db.prepare("SELECT * FROM project WHERE client_name = 'Bluebird'").get();
  life.putOnHold(db, clock, sam, bb.id, { reason: 'Client paused for budget review' });
  db.exec('DELETE FROM notification');
  const all = buildDigests({ people: svc.listPeople(db), projects: db.prepare('SELECT * FROM project').all(), tasks: db.prepare('SELECT * FROM task').all(), today: '2026-10-13' });
  const of = (name) => lines(all.find((d) => d.person.name === name));
  assert.equal(all.find((d) => d.person.name === 'Sam Okafor').count, 0);
  assert.equal(all.find((d) => d.person.name === 'Ben Cho').count, 0);
  assert.deepEqual(of('Ana Lima').lateAcrossTeam, []);
  assert.deepEqual(of('Dana Ruiz').lateAcrossTeam, []);

  // Section 14: a later-stage task that passes its due date shows up in the project owner's digest.
  const all21 = buildDigests({ people: svc.listPeople(db), projects: db.prepare('SELECT * FROM project').all(), tasks: db.prepare('SELECT * FROM task').all(), today: '2026-10-21' });
  const dana21 = lines(all21.find((d) => d.person.name === 'Dana Ruiz'));
  // Northwind (Dana's, still in Kickoff): its Setup and Training tasks are overdue by Oct 21. Dana's
  // own Training task is not in her Overdue section (not the current stage) but is on her projects.
  // Harbor Studio's Approve go-live checklist (Dana, Training = its current stage) is in her Overdue.
  assert.deepEqual(dana21.overdue, ['Confirm success criteria · Northwind (10 days)', 'Approve go-live checklist · Harbor Studio (7 days)']);
  assert.deepEqual(dana21.onYourProjects, [
    'Run kickoff workshop · Northwind (Maya, 9 days)',
    'Import client data · Northwind (Sam, 6 days)',
    'Verify access and permissions · Northwind (Ben, 5 days)',
    'Train client champions · Northwind (Maya, 2 days)',
    'Approve go-live checklist · Northwind (Dana, 1 day)',
  ]);
  // Maya's Overdue has only current-stage tasks; Northwind's Training task is not hers to see as Overdue.
  assert.deepEqual(lines(all21.find((d) => d.person.name === 'Maya Chen')).overdue, [
    'Run kickoff workshop · Northwind (9 days)', 'Train client champions · Harbor Studio (8 days)',
  ]);
  const ids = all21.flatMap((d) => SECTION_KEYS.flatMap((k) => d[k].map((it) => `${d.person.id}:${it.task_id}`)));
  assert.equal(new Set(ids).size, ids.length, 'each task appears at most once per digest');
});

// ---------------------------------------------------------------- delivery

function failingMailer(failTimes = Infinity) {
  const calls = [];
  return {
    name: 'test',
    calls,
    async send(msg) {
      calls.push(msg);
      if (calls.length <= failTimes) throw new Error(`SMTP 451 try again (${calls.length})`);
    },
  };
}

test('delivery with no email provider marks rows "logged" (attempts 1, sent_at set); kick does not retry failed rows', async () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 8, 0));
  const outbox = createOutbox({ db, clock, mailer: null });
  const r = await runJob(db, clock, outbox);
  assert.equal(r.digest.queued, 5);
  assert.deepEqual(r.delivery, { attempted: 5, sent: 0, logged: 5, failed: 0 });
  const rows = digests(db);
  assert.ok(rows.every((n) => n.status === 'logged' && n.attempts === 1 && n.sent_at === clock.nowIso() && n.error === null));
  // Logged rows are final: the next run touches nothing.
  const again = await runJob(db, clock, outbox);
  assert.equal(again.delivery.attempted, 0);
});

test('a failed send is kept as failed with the error and retried on the next scheduled run', async () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 8, 0));
  const mailer = failingMailer(5); // the first five sends fail (the five digests on run 1)
  const outbox = createOutbox({ db, clock, mailer });
  const first = await runJob(db, clock, outbox);
  assert.deepEqual(first.delivery, { attempted: 5, sent: 0, failed: 5, logged: 0 });
  let rows = digests(db);
  assert.ok(rows.every((n) => n.status === 'failed' && n.attempts === 1 && n.sent_at === null));
  assert.match(rows[0].error, /SMTP 451 try again/);
  assert.equal(mailer.calls[0].to, rows[0].person_name.split(' ')[0].toLowerCase() + '@copperline.example');

  // After-commit delivery (kick) only sends queued rows; failed ones wait for the scheduled run.
  await outbox.kick();
  assert.equal(mailer.calls.length, 5);

  clock.moveHours(1);
  const second = await runJob(db, clock, outbox);
  assert.equal(second.digest.ran, false, 'no second digest the same day');
  assert.deepEqual(second.delivery, { attempted: 5, sent: 5, failed: 0, logged: 0 });
  rows = digests(db);
  assert.ok(rows.every((n) => n.status === 'sent' && n.attempts === 2 && n.error === null && n.sent_at === clock.nowIso()));
  assert.equal(rows.length, 5);
});

test('retries stop after 5 attempts in total; the row stays failed with its last error', async () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 8, 0));
  const mailer = failingMailer();
  const outbox = createOutbox({ db, clock, mailer });
  for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
    await runJob(db, clock, outbox);
    clock.moveHours(1);
  }
  const rows = digests(db);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((n) => n.status === 'failed' && n.attempts === MAX_ATTEMPTS));
  assert.equal(mailer.calls.length, 5 * MAX_ATTEMPTS);
});

test('a mailer that throws synchronously or hangs only fails the row; delivery carries on with the next one', async () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 8, 0));
  let n = 0;
  const mailer = {
    name: 'flaky',
    send() {
      n += 1;
      if (n === 1) throw new Error('boom');
      if (n === 2) return new Promise(() => {}); // never settles
      return Promise.resolve();
    },
  };
  const outbox = createOutbox({ db, clock, mailer, timeoutMs: 50 });
  const r = await runJob(db, clock, outbox);
  assert.deepEqual(r.delivery, { attempted: 5, sent: 3, failed: 2, logged: 0 });
  const errors = digests(db).filter((x) => x.status === 'failed').map((x) => x.error).sort();
  assert.deepEqual(errors, ['Timed out after 0.05s.', 'boom']);
});

// ---------------------------------------------------------------- /api/cron/tick

async function withApp(opts, fn) {
  const app = createApp({ db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock('2026-10-13', 7, 0), google: null, secret: 's', dev: true, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await fn(app, base);
  } finally {
    await app.close();
  }
}

test('cron tick: refused without CRON_SECRET configured, or with a missing or wrong secret; nothing runs', async () => {
  await withApp({ cronSecret: null }, async (app, base) => {
    const r = await fetch(`${base}/api/cron/tick`);
    assert.equal(r.status, 503);
  });
  await withApp({ cronSecret: 'right-secret' }, async (app, base) => {
    assert.equal((await fetch(`${base}/api/cron/tick?now=2026-10-13T12:00:00Z`)).status, 401);
    assert.equal((await fetch(`${base}/api/cron/tick`, { headers: { authorization: 'Bearer wrong-secret' } })).status, 401);
    assert.equal((await fetch(`${base}/api/cron/tick`, { method: 'POST', headers: { 'x-cron-secret': 'right-secre' } })).status, 401);
    assert.equal(Number(app.db.prepare('SELECT COUNT(*) n FROM notification').get().n), 0);
    assert.equal(svc.getSettings(app.db).last_digest_on, null);
  });
});

test('cron tick: with the secret it runs the job at the clock time; in development an optional "now" is used', async () => {
  await withApp({ cronSecret: 'right-secret' }, async (app, base) => {
    const auth = { authorization: 'Bearer right-secret' };
    // The clock says 07:00 team time: no digest.
    let r = await fetch(`${base}/api/cron/tick`, { headers: auth });
    assert.equal(r.status, 200);
    let j = await r.json();
    assert.equal(j.digest.ran, false);
    assert.equal(j.digest.time, '07:00');
    // "now" = 08:00 New York (12:00 UTC): five digests, delivered as "logged".
    r = await fetch(`${base}/api/cron/tick`, { method: 'POST', headers: { 'x-cron-secret': 'right-secret', 'content-type': 'application/json' }, body: JSON.stringify({ now: '2026-10-13T12:00:00Z' }) });
    j = await r.json();
    assert.equal(j.digest.queued, 5);
    assert.equal(j.delivery.logged, 5);
    assert.match(j.summary, /5 digests queued/);
    // 09:00: nothing more.
    j = await (await fetch(`${base}/api/cron/tick?now=${encodeURIComponent('2026-10-13T13:00:00Z')}`, { headers: auth })).json();
    assert.equal(j.digest.ran, false);
    assert.equal(Number(app.db.prepare("SELECT COUNT(*) n FROM notification WHERE status = 'logged'").get().n), 5);
    assert.equal((await fetch(`${base}/api/cron/tick?now=not-a-time`, { headers: auth })).status, 400);
  });
});

test('cron tick: "now" is refused in production', async () => {
  await withApp({ cronSecret: 'right-secret', dev: false }, async (app, base) => {
    const r = await fetch(`${base}/api/cron/tick?now=2026-10-13T12:00:00Z`, { headers: { authorization: 'Bearer right-secret' } });
    assert.equal(r.status, 400);
    const ok = await fetch(`${base}/api/cron/tick`, { headers: { authorization: 'Bearer right-secret' } });
    assert.equal(ok.status, 200);
  });
});
