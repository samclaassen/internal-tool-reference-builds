import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { loadSeed, SEED_TEMPLATE } from '../src/seed.js';
import { DAY_MS } from '../src/clock.js';
import { ADMIN_ONLY_ACTION, NOT_ON_TEAM } from '../src/rules.js';

const T = Date.parse('2026-10-28T14:00:00Z');
const daysBefore = (iso) => Math.round((T - Date.parse(iso)) / DAY_MS);

// ---------- seed (section 14) ----------

test('seed: settings, five active people with Dana as the only admin', () => {
  const { svc } = setup();
  assert.deepEqual(svc.getSettings(), { company_name: 'Northwind', time_zone: 'America/New_York', follow_up_template: SEED_TEMPLATE });
  const people = svc.listPeople();
  assert.deepEqual(people.map((p) => p.name).sort(), ['Ben Cho', 'Dana Ruiz', 'Jo Park', 'Maya Chen', 'Sam Okafor']);
  assert.ok(people.every((p) => p.active));
  assert.deepEqual(people.filter((p) => p.is_admin).map((p) => p.name), ['Dana Ruiz']);
});

test('seed: four customers with domains and MRR; company total is $3,929', () => {
  const { svc } = setup();
  const got = svc.listCustomers().map((c) => [c.name, c.domains, c.mrr_cents, c.archived]);
  assert.deepEqual(got, [
    ['Acme Corp', ['acme.example'], 240000, false],
    ['Harbor Studio', ['harbor.example'], 49000, false],
    ['Olsen & Co', ['olsen.example'], 14900, false],
    ['Ridgeway', ['ridgeway.example'], 89000, false],
  ]);
  assert.equal(svc.totalMrrCents(), 392900);
});

test('seed: feedback F1 to F5 with dates relative to the load day', () => {
  const { db, ids, person } = setup();
  const fb = (k) => db.prepare(`SELECT f.*, c.name AS customer, t.name AS theme, p.name AS captured_by_name
    FROM feedback f JOIN customer c ON c.id = f.customer_id LEFT JOIN theme t ON t.id = f.theme_id
    LEFT JOIN person p ON p.id = f.captured_by WHERE f.id = ?`).get(ids.feedback[k]);
  const expect = {
    F1: ['Acme Corp', 'ticket', 'Priya Shah', 'priya@acme.example', 9, 'linked', 'Single sign-on'],
    F2: ['Acme Corp', 'call', 'Tom Becker', 'tom@acme.example', 4, 'linked', 'Single sign-on'],
    F3: ['Ridgeway', 'email', 'Ella Brooks', 'ella@ridgeway.example', 30, 'linked', 'CSV export'],
    F4: ['Olsen & Co', 'in_app', 'Kim Olsen', 'kim@olsen.example', 6, 'linked', 'Slack alerts'],
    F5: ['Harbor Studio', 'call', 'Rosa Diaz', 'rosa@harbor.example', 1, 'inbox', null],
  };
  for (const [k, [customer, source, from_name, from_email, days, state, theme]] of Object.entries(expect)) {
    const row = fb(k);
    assert.deepEqual([row.customer, row.source, row.from_name, row.from_email, daysBefore(row.received_at), row.state, row.theme],
      [customer, source, from_name, from_email, days, state, theme], k);
  }
  assert.equal(fb('F2').captured_by_name, 'Ben Cho');
  assert.equal(fb('F5').captured_by_name, 'Ben Cho');
  assert.equal(fb('F1').quote, 'We need SSO before we can roll this out to the whole company.');
  assert.ok(person('Ben Cho'));
});

test('seed: themes, owners, status history, votes and the pending Ridgeway follow-up', () => {
  const { db, ids } = setup();
  const theme = (name) => db.prepare('SELECT t.*, p.name AS owner FROM theme t LEFT JOIN person p ON p.id = t.owner_id WHERE t.name = ?').get(name);
  const sso = theme('Single sign-on');
  assert.equal(sso.owner, 'Sam Okafor');
  assert.equal(sso.status, 'planned');
  assert.equal(daysBefore(sso.promoted_at), 3);
  const csv = theme('CSV export');
  assert.equal(csv.owner, 'Maya Chen');
  assert.equal(csv.status, 'shipped');
  assert.equal(daysBefore(csv.promoted_at), 28);
  const slack = theme('Slack alerts');
  assert.equal(slack.promoted_at, null);
  assert.equal(slack.status, null);
  assert.equal(slack.owner_id, null);

  const history = (id) => db.prepare('SELECT from_status, to_status, note, created_at FROM status_change WHERE theme_id = ? ORDER BY created_at').all(id)
    .map((r) => [r.from_status, r.to_status, r.note, daysBefore(r.created_at)]);
  assert.deepEqual(history(sso.id), [
    [null, 'under_review', 'Promoted to the roadmap', 3],
    ['under_review', 'planned', 'Scheduled for this quarter', 2],
  ]);
  assert.deepEqual(history(csv.id), [
    [null, 'under_review', 'Promoted to the roadmap', 28],
    ['under_review', 'in_progress', 'Started', 14],
    ['in_progress', 'shipped', 'Released in version 2.14', 1],
  ]);

  const votes = db.prepare('SELECT t.name AS theme, c.name AS customer FROM vote v JOIN theme t ON t.id = v.theme_id JOIN customer c ON c.id = v.customer_id ORDER BY c.name').all()
    .map((r) => [r.theme, r.customer]);
  assert.deepEqual(votes, [['Single sign-on', 'Acme Corp'], ['Single sign-on', 'Harbor Studio']]);

  const fus = db.prepare('SELECT f.*, c.name AS customer FROM follow_up f JOIN customer c ON c.id = f.customer_id').all();
  assert.equal(fus.length, 1);
  assert.equal(fus[0].customer, 'Ridgeway');
  assert.equal(fus[0].status, 'pending');
  assert.equal(fus[0].theme_id, csv.id);
  assert.equal(fus[0].shipped_change_id, ids.change.csv_shipped);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notification').get().n, 0);
});

test('seed reload resets data and the clock offset, with dates relative to the new day', () => {
  const { db, clock, svc, person } = setup();
  svc.createCustomer(person('Dana Ruiz'), { name: 'Kestrel', domains: 'kestrel.example', mrr: '1200' });
  clock.advance(5 * DAY_MS);
  loadSeed(db, clock);
  assert.equal(clock.offsetMs(), 0);
  assert.equal(svc.listCustomers().length, 4);
  assert.equal(svc.totalMrrCents(), 392900);
});

// ---------- clock (section 13) ----------

test('clock: now() adds the development offset and only moves forward', () => {
  const { clock } = setup();
  assert.equal(clock.nowIso(), new Date(T).toISOString());
  clock.advance(DAY_MS);
  assert.equal(clock.nowIso(), new Date(T + DAY_MS).toISOString());
  assert.throws(() => clock.advance(-1), /forward/);
  clock.resetOffset();
  assert.equal(clock.nowIso(), new Date(T).toISOString());
});

// ---------- customers (R12, R13) ----------

test('R12: only admins create, edit, archive or import customers or change MRR', () => {
  const { svc, person, customer } = setup();
  const jo = person('Jo Park');
  const acme = customer('Acme Corp');
  const refuse = (fn) => assert.throws(fn, (e) => e.status === 403 && e.message === ADMIN_ONLY_ACTION);
  refuse(() => svc.updateCustomer(jo, acme.id, { mrr: '1' }));
  refuse(() => svc.createCustomer(jo, { name: 'Kestrel', domains: '', mrr: '1' }));
  refuse(() => svc.setCustomerArchived(jo, acme.id, true));
  refuse(() => svc.previewImport(jo, 'name,domains,mrr\nK,k.example,1'));
  refuse(() => svc.commitImport(jo, 'name,domains,mrr\nK,k.example,1'));
  assert.equal(customer('Acme Corp').mrr_cents, 240000);
  assert.equal(svc.listCustomers().length, 4);
  assert.throws(() => svc.createCustomer(null, { name: 'X', domains: '', mrr: '1' }), (e) => e.status === 401);
});

test('R12: a domain belongs to only one customer', () => {
  const { svc, person, customer } = setup();
  const dana = person('Dana Ruiz');
  assert.throws(() => svc.createCustomer(dana, { name: 'Acme Two', domains: 'acme.example', mrr: '10' }),
    (e) => e.status === 409 && e.message === 'acme.example already belongs to Acme Corp.');
  assert.throws(() => svc.updateCustomer(dana, customer('Ridgeway').id, { domains: 'ridgeway.example; ACME.example' }),
    { message: 'acme.example already belongs to Acme Corp.' });
  // A customer keeping its own domain is fine.
  assert.equal(svc.updateCustomer(dana, customer('Acme Corp').id, { domains: 'acme.example; acme.io' }).domains.join(), 'acme.example,acme.io');
  assert.equal(svc.listCustomers().length, 4);
});

test('customer names are unique ignoring case', () => {
  const { svc, person } = setup();
  assert.throws(() => svc.createCustomer(person('Dana Ruiz'), { name: 'acme corp', domains: '', mrr: '0' }),
    { message: 'A customer called Acme Corp already exists.' });
});

test('admin creates a customer with no domains, edits MRR, and each change writes a customer_changed event', () => {
  const { db, svc, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const before = db.prepare("SELECT COUNT(*) AS n FROM event WHERE type = 'customer_changed'").get().n;
  const k = svc.createCustomer(dana, { name: 'Kestrel', domains: '', mrr: '' });
  assert.deepEqual([k.domains, k.mrr_cents], [[], 0]);
  const acme = svc.updateCustomer(dana, customer('Acme Corp').id, { mrr: '2500' });
  assert.equal(acme.mrr_cents, 250000);
  assert.equal(acme.name, 'Acme Corp');
  assert.deepEqual(acme.domains, ['acme.example']);
  const events = db.prepare("SELECT * FROM event WHERE type = 'customer_changed' ORDER BY rowid").all().slice(before);
  assert.equal(events.length, 2);
  assert.equal(events[0].actor_id, dana.id);
  assert.deepEqual(JSON.parse(events[1].data).changes, { mrr_cents: { from: 240000, to: 250000 } });
  assert.equal(svc.totalMrrCents(), 392900 + 10000);
});

test('archived customers stay listed but leave the company total', () => {
  const { svc, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const c = svc.setCustomerArchived(dana, customer('Olsen & Co').id, true);
  assert.equal(c.archived, true);
  assert.equal(svc.listCustomers().length, 4);
  assert.equal(svc.totalMrrCents(), 392900 - 14900);
  // Its domain still belongs to it.
  assert.throws(() => svc.createCustomer(dana, { name: 'New', domains: 'olsen.example', mrr: '1' }), /already belongs to Olsen & Co/);
  svc.setCustomerArchived(dana, c.id, false);
  assert.equal(svc.totalMrrCents(), 392900);
});

test('CSV import: preview then import adds Kestrel ($1,200) and Bluebird ($75)', () => {
  const { svc, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const csv = 'name,domains,mrr\nKestrel,kestrel.example,1200\nBluebird,bluebird.example;bluebird.io,75';
  const preview = svc.previewImport(dana, csv);
  assert.deepEqual(preview.rows.map((r) => r.status), ['ready', 'ready']);
  assert.equal(svc.listCustomers().length, 4, 'preview saves nothing');
  const result = svc.commitImport(dana, csv);
  assert.equal(result.created.length, 2);
  assert.equal(customer('Kestrel').mrr_cents, 120000);
  assert.equal(customer('Bluebird').mrr_cents, 7500);
  assert.deepEqual(customer('Bluebird').domains, ['bluebird.example', 'bluebird.io']);
  // Importing the same file again: every row is now a duplicate, so nothing is imported.
  assert.throws(() => svc.commitImport(dana, csv), /No rows are ready/);
});

test('CSV import skips rows with problems and imports the ready ones', () => {
  const { svc, person, customer } = setup();
  const result = svc.commitImport(person('Dana Ruiz'), 'name,domains,mrr\nKestrel,kestrel.example,1200\nCopycat,acme.example,5');
  assert.equal(result.created.length, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(customer('Copycat'), null);
});

// ---------- people ----------

test('people: admins add people with unique lowercase emails; members cannot', () => {
  const { svc, person } = setup();
  const dana = person('Dana Ruiz');
  const lee = svc.createPerson(dana, { name: 'Lee Ng', email: 'Lee@Northwind.example', is_admin: '0' });
  assert.deepEqual([lee.email, lee.is_admin, lee.active], ['lee@northwind.example', false, true]);
  assert.throws(() => svc.createPerson(dana, { name: 'Other', email: 'LEE@northwind.example' }), { message: 'lee@northwind.example is already on the team as Lee Ng.' });
  assert.throws(() => svc.createPerson(person('Jo Park'), { name: 'X', email: 'x@northwind.example' }), (e) => e.status === 403);
  assert.throws(() => svc.updatePerson(person('Jo Park'), person('Jo Park').id, { is_admin: '1' }), (e) => e.status === 403);
  assert.equal(person('Jo Park').is_admin, false);
});

test('people: the last active admin cannot be demoted or deactivated', () => {
  const { svc, person } = setup();
  const dana = person('Dana Ruiz');
  assert.throws(() => svc.updatePerson(dana, dana.id, { is_admin: '0' }), /only active admin/);
  assert.throws(() => svc.updatePerson(dana, dana.id, { active: '0' }), /only active admin/);
  svc.updatePerson(dana, person('Maya Chen').id, { is_admin: '1' });
  const updated = svc.updatePerson(dana, dana.id, { is_admin: '0' });
  assert.equal(updated.is_admin, false);
});

// ---------- settings ----------

test('settings: only admins can change them; values are validated', () => {
  const { svc, person } = setup();
  assert.throws(() => svc.updateSettings(person('Jo Park'), { company_name: 'Hacked' }), (e) => e.status === 403);
  const s = svc.updateSettings(person('Dana Ruiz'), { company_name: 'Northwind Labs', time_zone: 'Europe/Berlin' });
  assert.deepEqual([s.company_name, s.time_zone, s.follow_up_template], ['Northwind Labs', 'Europe/Berlin', SEED_TEMPLATE]);
  assert.throws(() => svc.updateSettings(person('Dana Ruiz'), { time_zone: 'Nowhere/Land' }), /not a time zone/);
  assert.equal(svc.getSettings().time_zone, 'Europe/Berlin');
});

// ---------- sign-in ----------

test('sign-in: an email that does not match an active Person gets "Ask an admin to add you."', () => {
  const { svc, person } = setup();
  assert.throws(() => svc.requestSignIn('stranger@gmail.com', 'http://x'), (e) => e.status === 403 && e.message === NOT_ON_TEAM);
  const dana = person('Dana Ruiz');
  svc.updatePerson(dana, person('Jo Park').id, { active: '0' });
  assert.throws(() => svc.requestSignIn('jo@northwind.example', 'http://x'), { message: NOT_ON_TEAM });
});

test('sign-in: the email link is logged to the outbox, works once and expires after 15 minutes', () => {
  const { db, clock, svc } = setup();
  const { link, person } = svc.requestSignIn('  MAYA@northwind.example ', 'http://app');
  assert.equal(person.name, 'Maya Chen');
  const n = db.prepare('SELECT * FROM notification').get();
  assert.deepEqual([n.kind, n.to_email, n.status], ['sign_in_link', 'maya@northwind.example', 'logged']);
  assert.ok(n.body.includes(link));
  const token = new URL(link).searchParams.get('token');
  const sid = svc.verifySignInToken(token);
  assert.equal(svc.sessionPerson(sid).person.name, 'Maya Chen');
  assert.throws(() => svc.verifySignInToken(token), /expired or was already used/);

  const second = new URL(svc.requestSignIn('maya@northwind.example', 'http://app').link).searchParams.get('token');
  clock.advance(16 * 60 * 1000);
  assert.throws(() => svc.verifySignInToken(second), /expired/);
});

test('sign-in: deactivating a person ends their sessions; a stale session reports not on the team', () => {
  const { db, svc, person } = setup();
  const ben = person('Ben Cho');
  const sid = svc.createSession(ben.id);
  assert.equal(svc.sessionPerson(sid).person.id, ben.id);
  // Simulate a session that survived (e.g. created after deactivation by the dev switcher).
  db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(ben.id);
  assert.equal(svc.sessionPerson(sid).notOnTeam, true);
  db.prepare('UPDATE person SET active = 1 WHERE id = ?').run(ben.id);
  svc.updatePerson(person('Dana Ruiz'), ben.id, { active: '0' });
  assert.deepEqual(svc.sessionPerson(sid), {});
});

// ---------- data model guarantees (section 5) ----------

test('data model: events and status history are append-only', () => {
  const { db } = setup();
  assert.throws(() => db.exec("UPDATE event SET type = 'linked'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM event'), /append-only/);
  assert.throws(() => db.exec("UPDATE status_change SET note = 'Changed note'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM status_change'), /append-only/);
});

test('data model: database constraints back up the rules', () => {
  const { db, ids, customer } = setup();
  // Linked state requires a theme; linking requires a customer.
  assert.throws(() => db.prepare("UPDATE feedback SET state = 'linked', theme_id = NULL WHERE id = ?").run(ids.feedback.F5), /CHECK/);
  // Quotes must be 10 to 3,000 characters.
  assert.throws(() => db.prepare("INSERT INTO feedback (id, customer_id, source, quote, received_at, state, created_at) VALUES ('x', ?, 'call', 'too short', 'now', 'inbox', 'now')").run(customer('Acme Corp').id), /CHECK/);
  // Source must be one of the six.
  assert.throws(() => db.prepare("INSERT INTO feedback (id, customer_id, source, quote, received_at, state, created_at) VALUES ('x', ?, 'fax', 'long enough quote', 'now', 'inbox', 'now')").run(customer('Acme Corp').id), /CHECK/);
  // One vote per account per theme.
  assert.throws(() => db.prepare('INSERT INTO vote (theme_id, customer_id, recorded_by, created_at) SELECT theme_id, customer_id, recorded_by, created_at FROM vote LIMIT 1').run(), /UNIQUE|PRIMARY KEY/);
  // A domain belongs to at most one customer.
  assert.throws(() => db.prepare("INSERT INTO customer_domain (domain, customer_id) VALUES ('acme.example', ?)").run(customer('Ridgeway').id), /UNIQUE|PRIMARY KEY/);
  // Theme names are unique ignoring case.
  assert.throws(() => db.prepare("INSERT INTO theme (id, name, created_by, created_at) SELECT 'x', 'single SIGN-ON', created_by, created_at FROM theme LIMIT 1").run(), /UNIQUE/);
  // MRR is a non-negative integer.
  assert.throws(() => db.prepare('UPDATE customer SET mrr_cents = -1').run(), /CHECK/);
});
