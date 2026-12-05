import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSeed } from '../src/seed.js';
import { formatDateTime } from '../src/dates.js';
import { byEmail, nyClock, seededDb } from './helpers.js';

const TZ = 'America/New_York';

function projectByClient(db, client) {
  return { ...db.prepare('SELECT * FROM project WHERE client_name = ?').get(client) };
}

test('seed: settings, people and templates (section 15)', () => {
  const { db } = seededDb();
  const s = db.prepare('SELECT * FROM settings').get();
  assert.equal(s.company_name, 'Copperline');
  assert.equal(s.time_zone, 'America/New_York');
  assert.equal(s.last_digest_on, null);

  const people = db.prepare('SELECT name, title, email, is_admin, active FROM person ORDER BY name').all().map((r) => ({ ...r }));
  assert.equal(people.length, 7);
  const admins = people.filter((p) => p.is_admin).map((p) => p.name).sort();
  assert.deepEqual(admins, ['Ana Lima', 'Dana Ruiz']);
  assert.ok(people.every((p) => p.active === 1));
  assert.equal(people.find((p) => p.name === 'Maya Chen').title, 'Customer success lead');
  assert.equal(people.find((p) => p.name === 'Lee Park').email, 'lee@copperline.example');

  const std = db.prepare("SELECT * FROM template WHERE name = 'Implementation · standard'").get();
  const tasks = db.prepare(`SELECT tt.*, p.name AS owner FROM template_task tt JOIN person p ON p.id = tt.default_owner_id
    WHERE template_id = ? ORDER BY CASE stage WHEN 'kickoff' THEN 1 WHEN 'setup' THEN 2 ELSE 3 END, position`).all(std.id);
  assert.deepEqual(tasks.map((t) => t.owner.split(' ')[0]), ['Dana', 'Maya', 'Sam', 'Ben', 'Maya', 'Dana']);
  assert.deepEqual(tasks.map((t) => t.offset_days), [1, 2, 5, 6, 9, 10]);
  assert.deepEqual(tasks.filter((t) => !t.visible_to_client).map((t) => t.title), ['Verify access and permissions']);

  const draft = db.prepare("SELECT * FROM template WHERE name = 'Enterprise · draft'").get();
  assert.equal(draft.active, 1);
  const dt = db.prepare('SELECT * FROM template_task WHERE template_id = ?').all(draft.id);
  assert.equal(dt.length, 1);
  assert.equal(dt[0].title, 'Complete security questionnaire');
  assert.equal(dt[0].offset_days, 3);
  assert.equal(dt[0].default_owner_id, byEmail(db, 'ben').id);
});

test('seed: projects, tasks and dates relative to today (loaded on 2026-10-13)', () => {
  const { db } = seededDb(nyClock('2026-10-13'));
  const expected = {
    Northwind: { start: '2026-10-10', stage: 'kickoff', owner: 'dana', done: 0 },
    Bluebird: { start: '2026-10-05', stage: 'setup', owner: 'sam', done: 2 },
    'Harbor Studio': { start: '2026-10-04', stage: 'training', owner: 'maya', done: 4 },
    Kestrel: { start: '2026-09-29', stage: 'live', owner: 'dana', done: 6 },
  };
  for (const [client, e] of Object.entries(expected)) {
    const p = projectByClient(db, client);
    assert.equal(p.start_date, e.start, client);
    assert.equal(p.stage, e.stage, client);
    assert.equal(p.status, 'active', client);
    assert.equal(p.owner_id, byEmail(db, e.owner).id, client);
    assert.equal(p.created_by_id, byEmail(db, 'jo').id, client);
    assert.equal(p.template_name, 'Implementation · standard');
    assert.equal(formatDateTime(p.created_at, TZ), formatDateTime(`${e.start}T13:00:00Z`, TZ), client); // 09:00 EDT
    const tasks = db.prepare('SELECT * FROM task WHERE project_id = ?').all(p.id);
    assert.equal(tasks.length, 6);
    assert.equal(tasks.filter((t) => t.status === 'done').length, e.done, client);
    assert.equal(tasks.filter((t) => t.status === 'skipped').length, 0);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM task').get().n, 24);

  const nw = projectByClient(db, 'Northwind');
  const nwTasks = db.prepare('SELECT title, due_date FROM task WHERE project_id = ? ORDER BY due_date').all(nw.id);
  assert.deepEqual(nwTasks.map((t) => t.due_date), ['2026-10-11', '2026-10-12', '2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20']);

  // Stage started: Northwind at creation 3 days ago; others at their last handoff, 17:00 team time.
  assert.equal(nw.stage_started_at, '2026-10-10T13:00:00.000Z');
  assert.equal(projectByClient(db, 'Bluebird').stage_started_at, '2026-10-07T21:00:00.000Z');
  assert.equal(projectByClient(db, 'Harbor Studio').stage_started_at, '2026-10-10T21:00:00.000Z');
  const k = projectByClient(db, 'Kestrel');
  assert.equal(k.stage_started_at, '2026-10-09T21:00:00.000Z');
  assert.equal(k.live_at, '2026-10-09T21:00:00.000Z'); // "Live since Oct 9"

  // Done tasks were completed by their owner at 16:00 team time on the due date.
  const done = db.prepare("SELECT * FROM task WHERE status = 'done'").all();
  assert.equal(done.length, 12);
  for (const t of done) {
    assert.equal(t.closed_by_id, t.owner_id);
    assert.equal(formatDateTime(t.closed_at, TZ).endsWith('16:00'), true);
    assert.equal(t.closed_at.slice(0, 10), t.due_date); // 16:00 EDT is the same UTC date
  }
});

test('seed: handoffs, events, no notifications and no client links', () => {
  const { db } = seededDb(nyClock('2026-10-13'));
  const handoffs = db.prepare(`SELECT h.*, p.client_name, a.name AS from_name, b.name AS to_name, c.name AS by_name
    FROM handoff h JOIN project p ON p.id = h.project_id JOIN person a ON a.id = h.from_owner_id
    JOIN person b ON b.id = h.to_owner_id JOIN person c ON c.id = h.by_id ORDER BY h.created_at DESC`).all();
  assert.deepEqual(handoffs.map((h) => [h.created_at, h.client_name, h.from_stage, h.to_stage, h.from_name, h.to_name, h.by_name]), [
    ['2026-10-10T21:00:00.000Z', 'Harbor Studio', 'setup', 'training', 'Sam Okafor', 'Maya Chen', 'Sam Okafor'],
    ['2026-10-09T21:00:00.000Z', 'Kestrel', 'training', 'live', 'Maya Chen', 'Dana Ruiz', 'Maya Chen'],
    ['2026-10-07T21:00:00.000Z', 'Bluebird', 'kickoff', 'setup', 'Dana Ruiz', 'Sam Okafor', 'Dana Ruiz'],
    ['2026-10-06T21:00:00.000Z', 'Harbor Studio', 'kickoff', 'setup', 'Dana Ruiz', 'Sam Okafor', 'Dana Ruiz'],
    ['2026-10-05T21:00:00.000Z', 'Kestrel', 'setup', 'training', 'Sam Okafor', 'Maya Chen', 'Sam Okafor'],
    ['2026-10-01T21:00:00.000Z', 'Kestrel', 'kickoff', 'setup', 'Dana Ruiz', 'Sam Okafor', 'Dana Ruiz'],
  ]);

  const types = db.prepare('SELECT type, COUNT(*) n FROM event GROUP BY type ORDER BY type').all().map((r) => [r.type, r.n]);
  assert.deepEqual(types, [['commented', 1], ['handed_off', 6], ['project_created', 4], ['task_completed', 12]]);
  const comment = db.prepare("SELECT e.*, p.name AS actor FROM event e JOIN person p ON p.id = e.actor_id WHERE type = 'commented'").get();
  assert.equal(comment.comment, "Waiting on the client's data export.");
  assert.equal(comment.actor, 'Sam Okafor');
  assert.equal(comment.created_at.slice(0, 10), '2026-10-11');

  assert.equal(db.prepare('SELECT COUNT(*) n FROM notification').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM client_link').get().n, 0);
});

test('reload seed deletes all data and rebuilds relative to the (moved) clock', () => {
  const clock = nyClock('2026-10-13');
  const { db } = seededDb(clock);
  db.prepare("INSERT INTO person (id, name, email) VALUES ('x', 'Extra', 'extra@copperline.example')").run();
  clock.moveDays(5, TZ);
  const summary = loadSeed(db, clock);
  assert.equal(summary.today, '2026-10-18');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM person').get().n, 7);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM event').get().n, 23);
  assert.equal(projectByClient(db, 'Northwind').start_date, '2026-10-15');
});

test('events are append-only', () => {
  const { db } = seededDb();
  assert.throws(() => db.prepare("UPDATE event SET comment = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
});
