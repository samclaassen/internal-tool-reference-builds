import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadSeed } from '../src/seed.js';

let db;
before(() => {
  db = openDb(':memory:');
  loadSeed(db);
});
after(() => db.close());

const n = (sql, ...args) => db.prepare(sql).get(...args).n;
const card = (num) => db.prepare('SELECT * FROM card WHERE number = ?').get(num);
const personId = (name) => db.prepare('SELECT id FROM person WHERE name = ?').get(name).id;

test('settings, teams and people (section 15)', () => {
  const s = db.prepare('SELECT * FROM settings').get();
  assert.equal(s.company_name, 'Pinecrest Software');
  assert.equal(s.time_zone, 'America/New_York');
  assert.equal(s.last_daily_run_at, null);
  assert.equal(n('SELECT COUNT(*) AS n FROM team'), 5);
  assert.equal(n('SELECT COUNT(*) AS n FROM person'), 11);
  assert.equal(n('SELECT COUNT(*) AS n FROM person WHERE active = 1'), 10);
  const admins = db.prepare('SELECT name FROM person WHERE is_admin = 1 ORDER BY name').all().map((r) => r.name);
  assert.deepEqual(admins, ['Ben Cho', 'Dana Ruiz']);
  const kai = db.prepare("SELECT * FROM person WHERE email = 'kai@pinecrest.example'").get();
  assert.equal(kai.active, 0);
  assert.equal(kai.slack_user_id, null);
  assert.equal(db.prepare("SELECT slack_user_id FROM person WHERE name = 'Priya Nair'").get().slack_user_id, 'U0PRIYA');
  assert.equal(n("SELECT COUNT(*) AS n FROM person p JOIN team t ON t.id = p.team_id WHERE t.name = 'Sales'"), 2);
});

test('collections, their teams and editors', () => {
  const cols = db.prepare('SELECT * FROM collection ORDER BY rowid').all();
  assert.deepEqual(cols.map((c) => [c.name, c.visibility]), [
    ['IT & Accounts', 'everyone'], ['People & Policies', 'everyone'], ['Sales playbook', 'teams'], ['Finance', 'teams'],
  ]);
  const teamsOf = (name) => db.prepare(`SELECT t.name FROM collection_team ct JOIN team t ON t.id = ct.team_id
    JOIN collection c ON c.id = ct.collection_id WHERE c.name = ?`).all(name).map((r) => r.name);
  assert.deepEqual(teamsOf('Sales playbook'), ['Sales']);
  assert.deepEqual(teamsOf('Finance'), ['Operations']);
  const editorsOf = (name) => db.prepare(`SELECT p.name FROM collection_editor ce JOIN person p ON p.id = ce.person_id
    JOIN collection c ON c.id = ce.collection_id WHERE c.name = ? ORDER BY ce.rowid`).all(name).map((r) => r.name);
  assert.deepEqual(editorsOf('IT & Accounts'), ['Ben Cho', 'Sam Okafor', 'Kai Brooks']);
  assert.deepEqual(editorsOf('People & Policies'), ['Ana Lima', 'Dana Ruiz']);
  assert.deepEqual(editorsOf('Sales playbook'), ['Rosa Quinn', 'Lee Park']);
  assert.deepEqual(editorsOf('Finance'), ['Ana Lima']);
});

test('cards: statuses, versions and the resulting verified_until values', () => {
  assert.equal(n('SELECT COUNT(*) AS n FROM card'), 12);
  assert.equal(n("SELECT COUNT(*) AS n FROM card WHERE status = 'published'"), 10);
  const expected = {
    101: '2027-01-11', 102: '2027-01-16', 103: '2026-10-04', 104: '2026-11-01', 105: '2026-12-13',
    106: '2027-01-08', 107: '2026-10-25', 108: '2027-04-03', 109: null, 112: '2026-10-03',
  };
  for (const [num, until] of Object.entries(expected)) assert.equal(card(Number(num)).verified_until, until, `KB-${num}`);
  for (const c of db.prepare('SELECT * FROM card').all()) {
    assert.equal(c.reminder_sent_for, null);
    assert.equal(c.overdue_sent_for, null);
  }
  assert.equal(card(101).verified_at, '2026-10-13T14:00:00Z');
  assert.equal(card(101).verified_by, personId('Ben Cho'));
  assert.equal(card(101).version, 2);
  assert.equal(card(101).needs_verification, null);
  assert.equal(card(104).needs_verification, 'edited');
  assert.equal(card(104).needs_verification_by, personId('Sam Okafor'));
  assert.equal(card(104).needs_verification_at, '2026-10-13T15:30:00Z');
  assert.equal(card(104).updated_by, personId('Sam Okafor'));
  assert.equal(card(104).verified_at, '2026-08-03T14:00:00Z');
  assert.equal(card(109).review_interval_days, null);
  assert.equal(card(109).verified_by, personId('Dana Ruiz'));
  assert.equal(card(110).status, 'draft');
  assert.equal(card(110).version, 0);
  assert.equal(card(110).created_by, personId('Ana Lima'));
  assert.equal(card(111).status, 'archived');
  assert.equal(card(111).archived_by, personId('Ben Cho'));
  assert.equal(card(111).archived_at, '2026-10-05T14:00:00Z');
  assert.equal(card(112).owner_id, personId('Kai Brooks'));
  assert.equal(card(103).body, 'The network is Pinecrest-Guest.\nThe password is on the board by reception and changes on the first Monday of each month.');
  assert.deepEqual(JSON.parse(card(101).questions), ['VPN not working', 'Tailscale setup']);
  assert.deepEqual(JSON.parse(card(106).tags), ['vacation', 'pto', 'leave']);
});

test('card versions', () => {
  assert.equal(n('SELECT COUNT(*) AS n FROM card_version'), 13);
  const v = (num, number) => db.prepare('SELECT v.* FROM card_version v JOIN card c ON c.id = v.card_id WHERE c.number = ? AND v.number = ?').get(num, number);
  assert.match(v(101, 1).body, /^Install Cisco AnyConnect from the Self Service app\.\nSign in/);
  assert.equal(v(101, 1).change_note, '');
  assert.equal(v(101, 1).published_at, '2026-07-06T14:00:00Z');
  assert.equal(v(101, 2).change_note, 'Moved from Cisco AnyConnect to Tailscale');
  assert.match(v(101, 2).body, /^Install Tailscale/);
  assert.equal(v(104, 2).change_note, 'Added the $500 yearly limit');
  assert.equal(v(104, 2).author_id, personId('Sam Okafor'));
  assert.equal(v(104, 2).published_at, '2026-10-13T15:30:00Z');
  assert.equal(n("SELECT COUNT(*) AS n FROM card_version v JOIN card c ON c.id = v.card_id WHERE c.number = 110"), 0);
});

test('flags and follows', () => {
  const flags = db.prepare('SELECT f.*, c.number, p.name FROM flag f JOIN card c ON c.id = f.card_id JOIN person p ON p.id = f.person_id ORDER BY c.number').all();
  assert.equal(flags.length, 2);
  assert.equal(flags[0].number, 101);
  assert.equal(flags[0].name, 'Priya Nair');
  assert.equal(flags[0].created_at, '2026-10-12T19:00:00Z');
  assert.equal(flags[0].status, 'resolved');
  assert.equal(flags[0].resolution, 'verified');
  assert.equal(flags[0].resolved_at, '2026-10-13T14:00:00Z');
  assert.equal(flags[1].number, 105);
  assert.equal(flags[1].name, 'Jo Park');
  assert.equal(flags[1].reason, 'The meal limit changed to $60 in October.');
  assert.equal(flags[1].status, 'open');
  const follows = db.prepare('SELECT p.name FROM follow f JOIN person p ON p.id = f.person_id JOIN card c ON c.id = f.card_id WHERE c.number = 101 ORDER BY p.name').all().map((r) => r.name);
  assert.deepEqual(follows, ['Jo Park', 'Lee Park']);
  assert.equal(n('SELECT COUNT(*) AS n FROM follow'), 2);
});

test('events: one per action (R19)', () => {
  const ev = (num) => db.prepare('SELECT e.type FROM card_event e JOIN card c ON c.id = e.card_id WHERE c.number = ? ORDER BY e.created_at, e.rowid').all(num).map((r) => r.type);
  assert.deepEqual(ev(101), ['created', 'published', 'flagged', 'updated']);
  assert.deepEqual(ev(104), ['created', 'published', 'updated']);
  assert.deepEqual(ev(105), ['created', 'published', 'flagged']);
  assert.deepEqual(ev(110), ['created']);
  assert.deepEqual(ev(111), ['created', 'published', 'archived']);
  assert.deepEqual(ev(109), ['created', 'published']);
  const upd = db.prepare("SELECT e.data FROM card_event e JOIN card c ON c.id = e.card_id WHERE c.number = 101 AND e.type = 'updated'").get();
  assert.deepEqual(JSON.parse(upd.data), { version: 2, verified: true, flags_resolved: 1 });
  assert.equal(n('SELECT COUNT(*) AS n FROM card_event'), 28);
});

test('search log and empty outbox', () => {
  const rows = db.prepare('SELECT query, result_count, created_at FROM search_log ORDER BY created_at').all();
  assert.equal(rows.length, 7);
  assert.ok(rows.every((r) => r.result_count === 0));
  assert.deepEqual(rows.map((r) => r.query), ['dental plan', 'dental plan', 'payroll date', 'parking pass', 'parking pass', 'payroll date', 'parking pass']);
  assert.equal(rows[0].created_at, '2026-09-07T14:00:00Z');
  assert.ok(rows.some((r) => r.query === 'parking pass' && r.created_at === '2026-10-13T13:00:00Z'));
  assert.ok(rows.some((r) => r.query === 'parking pass' && r.created_at === '2026-10-13T18:00:00Z'));
  assert.equal(n('SELECT COUNT(*) AS n FROM notification'), 0);
});

test('versions and events cannot be changed; the database enforces limits', () => {
  assert.throws(() => db.exec("UPDATE card_version SET body = 'x'"), /never changed/);
  assert.throws(() => db.exec('DELETE FROM card_version'), /never deleted/);
  assert.throws(() => db.exec("UPDATE card_event SET type = 'created'"), /never edited/);
  assert.throws(() => db.exec("DELETE FROM card_event WHERE type = 'published'"), /deleted draft/);
  assert.throws(() => db.prepare("INSERT INTO team (id, name) VALUES ('x', 'sales')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO person (id, name, email, team_id) VALUES ('x', 'X', 'Upper@x.example', (SELECT id FROM team LIMIT 1))").run(), /CHECK/);
});

test('loading the seed twice gives the same data', () => {
  const snapshot = () => db.prepare('SELECT id, number, verified_until FROM card ORDER BY number').all();
  const a = snapshot();
  loadSeed(db);
  assert.deepEqual(snapshot(), a);
});
