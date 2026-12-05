'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { loadSeed } = require('../src/seed-data');

const db = openDb(':memory:');
loadSeed(db);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const ci = (standup, email, date) => one(`SELECT c.* FROM check_in c JOIN person p ON p.id = c.person_id JOIN standup s ON s.id = c.standup_id
  WHERE s.name = ? AND p.email = ? AND c.report_date = ?`, standup, email, date);

test('seed: 9 active people, 2 admins, zones as in section 15', () => {
  const people = all('SELECT * FROM person ORDER BY name');
  assert.equal(people.length, 9);
  assert.ok(people.every((p) => p.active === 1));
  assert.deepEqual(people.filter((p) => p.is_admin).map((p) => p.name).sort(), ['Ana Lima', 'Dana Ruiz']);
  const zone = Object.fromEntries(people.map((p) => [p.name, p.time_zone]));
  assert.equal(zone['Lee Park'], 'America/Los_Angeles');
  assert.equal(zone['Priya Nair'], 'Asia/Kolkata');
  for (const n of ['Maya Chen', 'Jo Park', 'Tom Bennett']) assert.equal(zone[n], 'Europe/London');
  for (const n of ['Dana Ruiz', 'Ana Lima', 'Sam Okafor', 'Ben Cho']) assert.equal(zone[n], 'America/New_York');
});

test('seed: standups, questions and members', () => {
  const pd = one("SELECT * FROM standup WHERE name = 'Product daily'");
  assert.equal(pd.visibility, 'team'); assert.equal(pd.timing, 'local'); assert.equal(pd.days, '[1,2,3,4,5]');
  assert.equal(pd.prompt_time, '09:30'); assert.equal(pd.due_time, '12:00'); assert.equal(pd.reminder_minutes, 90); assert.equal(pd.summary_time, '13:00');
  assert.equal(pd.slack_webhook_url, null); assert.equal(pd.status, 'active');
  const lw = one("SELECT * FROM standup WHERE name = 'Leadership weekly'");
  assert.equal(lw.visibility, 'members'); assert.equal(lw.timing, 'fixed'); assert.equal(lw.days, '[1]');
  assert.equal(lw.reminder_minutes, null); assert.equal(lw.summary_time, '10:30');
  assert.equal(all('SELECT * FROM question WHERE standup_id = ?', pd.id).length, 4);
  assert.equal(one('SELECT options FROM question WHERE standup_id = ? AND position = 4', pd.id).options, '["Light","About right","Heavy"]');
  assert.equal(one('SELECT required FROM question WHERE standup_id = ? AND position = 4', pd.id).required, 0);
  assert.equal(all('SELECT * FROM member WHERE standup_id = ?', pd.id).length, 8);
  assert.equal(all('SELECT * FROM member WHERE standup_id = ?', lw.id).length, 3);
  const dana = one("SELECT m.* FROM member m JOIN person p ON p.id = m.person_id WHERE m.standup_id = ? AND p.name = 'Dana Ruiz'", pd.id);
  assert.deepEqual([dana.reports, dana.is_manager, dana.email_summary], [0, 1, 1]);
  assert.ok(all('SELECT joined_at FROM member').every((m) => m.joined_at === '2026-10-01T12:00:00Z'));
});

test('seed: check-in grid, instants and submission times', () => {
  assert.equal(one('SELECT COUNT(*) AS n FROM check_in').n, 49 + 6 + 6);
  const counts = Object.fromEntries(all(`SELECT c.status, COUNT(*) AS n FROM check_in c JOIN standup s ON s.id = c.standup_id
    WHERE s.name = 'Product daily' AND report_date <= '2026-10-13' GROUP BY c.status`).map((r) => [r.status, r.n]));
  assert.deepEqual(counts, { on_time: 36, late: 6, missed: 5, away: 2 });
  const benLate = ci('Product daily', 'ben@tidewater.example', '2026-10-06');
  assert.equal(benLate.status, 'late');
  assert.equal(benLate.submitted_at, '2026-10-06T18:00:00Z'); // 14:00 New York
  assert.equal(benLate.reminded_at, '2026-10-06T15:00:00Z');
  const priyaOn = ci('Product daily', 'priya@tidewater.example', '2026-10-05');
  assert.equal(priyaOn.prompt_at, '2026-10-05T04:00:00Z');
  assert.equal(priyaOn.submitted_at, '2026-10-05T04:45:00Z');
  const tomAway = ci('Product daily', 'tom@tidewater.example', '2026-10-12');
  assert.equal(tomAway.status, 'away'); assert.equal(tomAway.prompted_at, null);
  const samLw = ci('Leadership weekly', 'sam@tidewater.example', '2026-10-12');
  assert.equal(samLw.status, 'late'); assert.equal(samLw.submitted_at, '2026-10-12T15:00:00Z'); assert.equal(samLw.reminded_at, null);
  const mayaLw = ci('Leadership weekly', 'maya@tidewater.example', '2026-10-12');
  assert.equal(mayaLw.status, 'missed'); assert.equal(mayaLw.schedule_zone, 'America/New_York');
});

test('seed: today, Wed 14 Oct', () => {
  const s = (e) => ci('Product daily', e, '2026-10-14');
  assert.equal(s('priya@tidewater.example').submitted_at, '2026-10-14T05:10:00Z');
  assert.equal(s('maya@tidewater.example').submitted_at, '2026-10-14T09:05:00Z');
  assert.equal(s('sam@tidewater.example').submitted_at, '2026-10-14T13:50:00Z');
  const jo = s('jo@tidewater.example');
  assert.deepEqual([jo.status, jo.prompted_at, jo.reminded_at], ['open', '2026-10-14T08:30:00Z', '2026-10-14T10:00:00Z']);
  const ben = s('ben@tidewater.example');
  assert.deepEqual([ben.status, ben.prompted_at, ben.reminded_at], ['open', '2026-10-14T13:30:00Z', null]);
  const tom = s('tom@tidewater.example');
  assert.deepEqual([tom.status, tom.created_at, tom.prompted_at], ['away', '2026-10-14T08:30:00Z', null]);
  assert.equal(s('lee@tidewater.example'), undefined);
});

test('seed: answers and blockers', () => {
  const answers = all(`SELECT a.* FROM answer a JOIN check_in c ON c.id = a.check_in_id JOIN person p ON p.id = c.person_id
    JOIN question q ON q.id = a.question_id WHERE p.email = 'jo@tidewater.example' AND c.report_date = '2026-10-13' ORDER BY q.position`);
  assert.deepEqual(answers.map((a) => a.text ?? a.choice), ['Fixed the login crash on Android 15', 'Start the offline sync spike', 'Blocked: Need staging database access from Ana', 'Heavy']);
  const open = all(`SELECT b.*, p.name, s.name AS standup FROM blocker b JOIN person p ON p.id = b.person_id JOIN standup s ON s.id = b.standup_id
    WHERE b.status = 'open' ORDER BY b.opened_on`);
  assert.deepEqual(open.map((b) => [b.name, b.standup, b.opened_on, b.text]), [
    ['Dana Ruiz', 'Leadership weekly', '2026-10-12', 'Waiting on the board to approve the 2027 hiring plan'],
    ['Jo Park', 'Product daily', '2026-10-13', 'Need staging database access from Ana'],
    ['Sam Okafor', 'Product daily', '2026-10-14', 'Waiting on Apple review for the 4.2 build'],
  ]);
  const priya = one("SELECT b.*, r.name AS resolver FROM blocker b JOIN person r ON r.id = b.resolved_by WHERE b.text = 'API rate limit on the maps provider'");
  assert.deepEqual([priya.status, priya.resolved_at, priya.resolver, priya.resolution_note, priya.last_reported_on],
    ['resolved', '2026-10-13T15:00:00Z', 'Sam Okafor', 'Raised the plan limit', '2026-10-13']);
  const ben = one("SELECT * FROM blocker WHERE text = 'Flaky checkout test on CI'");
  assert.equal(ben.status, 'resolved'); assert.ok(ben.resolved_check_in_id);
  const unblocked = one('SELECT * FROM answer WHERE check_in_id = ? AND kind = ?', ben.resolved_check_in_id, 'blocker');
  assert.deepEqual([unblocked.blocker_action, unblocked.text], ['unblocked', 'Unblocked: Flaky checkout test on CI']);
  const ooo = all('SELECT * FROM out_of_office');
  assert.equal(ooo.length, 1);
  assert.deepEqual([ooo[0].start_date, ooo[0].end_date, ooo[0].note], ['2026-10-12', '2026-10-16', 'Family visit']);
  assert.equal(one('SELECT COUNT(*) AS n FROM notification').n, 0);
  assert.equal(one('SELECT COUNT(*) AS n FROM summary_run').n, 0);
});

test('seed: loading twice gives the same data (reset is repeatable)', () => {
  const before = all('SELECT id FROM check_in ORDER BY id').map((r) => r.id);
  loadSeed(db);
  assert.deepEqual(all('SELECT id FROM check_in ORDER BY id').map((r) => r.id), before);
  assert.equal(one("SELECT value FROM app_setting WHERE key = 'dev_clock'").value, '2026-10-14T14:00:00Z');
});
