import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, ensureSeeded } from '../src/db.js';
import { resetClock, advanceClock } from '../src/clock.js';
import * as auth from '../src/auth.js';
import * as posts from '../src/posts.js';
import * as team from '../src/team.js';
import * as accounts from '../src/accounts.js';
import * as changelog from '../src/changelog.js';
import { setTransport } from '../src/outbox.js';

// Phase 3 business logic: accounts import and revenue (section 6, R4), roadmap (sections 7,
// 9, 11) and changelog (R6).

const BASE = 'http://test.local';
const opts = { baseUrl: BASE };
let db;

beforeEach(() => {
  resetClock();
  setTransport(null);
  db = openDb(':memory:');
  ensureSeeded(db);
});

const as = (email) => auth.signInAs(db, email).viewer;
const nina = () => as('nina@quill.example');
const omar = () => as('omar@quill.example');
const postRow = (n) => db.prepare('SELECT * FROM Post WHERE number = ?').get(n);
const revenueOf = (n) => team.adminPosts(db, nina()).find((p) => p.number === n).revenue_cents;
const account = (domain) => db.prepare('SELECT * FROM Account WHERE domain = ?').get(domain);
const mail = (kind) => db.prepare('SELECT * FROM Notification WHERE kind = ? ORDER BY rowid').all(kind);
const events = (type) => db.prepare('SELECT * FROM Event WHERE type = ?').all(type).map((e) => ({ ...e, data: JSON.parse(e.data) }));
const expectError = (fn, status, message) =>
  assert.throws(fn, (e) => e.status === status && (message === undefined || e.message === message),
    `expected ${status} ${message ?? ''}`);
const voterEmails = (n) => db.prepare(
  'SELECT c.email FROM Vote v JOIN Post p ON p.id = v.post_id JOIN Customer c ON c.id = v.customer_id WHERE p.number = ? ORDER BY c.email'
).all(n).map((r) => r.email);

// ---------- Money and CSV helpers ----------

test('money: dollars parse to integer cents and format as "$3,600 a month"', () => {
  assert.equal(accounts.parseDollarsToCents('2400'), 240000);
  assert.equal(accounts.parseDollarsToCents('$2,400'), 240000);
  assert.equal(accounts.parseDollarsToCents('2,400.5'), 240050);
  assert.equal(accounts.parseDollarsToCents('0.07'), 7);
  assert.equal(accounts.parseDollarsToCents(' 500 '), 50000);
  for (const bad of ['', '-5', 'abc', '1,00', '12.345', '1e3', '24,00.00']) assert.equal(accounts.parseDollarsToCents(bad), null, bad);
  assert.equal(accounts.formatMrr(360000), '$3,600 a month');
  assert.equal(accounts.formatMrr(0), '$0 a month');
  assert.equal(accounts.formatMoney(150050), '$1,500.50');
});

test('csv: quoted fields, header detection, blank lines, CRLF and BOM', () => {
  const rows = accounts.parseCsv('﻿company,domain,mrr\r\n"Acme, Books",acmebooks.example,"$2,400"\r\n\r\n"Say ""hi""",hi.example,1\n');
  assert.deepEqual(rows.map((r) => r.cells), [['company', 'domain', 'mrr'], ['Acme, Books', 'acmebooks.example', '$2,400'], ['Say "hi"', 'hi.example', '1']]);
  assert.deepEqual(rows.map((r) => r.line), [1, 2, 4]);
  const parsed = accounts.parseAccountsCsv('Company,Domain,MRR\nAcme,https://www.ACME.example/x,10\n');
  assert.deepEqual(parsed.rows, [{ line: 2, company: 'Acme', domain: 'acme.example', mrr_cents: 1000 }]);
  // No header: company, domain, mrr in that order.
  assert.equal(accounts.parseAccountsCsv('Acme,acme.example,10').rows[0].mrr_cents, 1000);
  // A header may reorder columns or give cents.
  assert.equal(accounts.parseAccountsCsv('domain,mrr_cents,company\nacme.example,1234,Acme').rows[0].mrr_cents, 1234);
});

// ---------- Revenue (section 6, R4) ----------

test('revenue: Export to Word is $3,600 a month, counting Acme Books once', () => {
  assert.equal(revenueOf(2), 360000);
  const view = posts.postView(db, 2, nina());
  assert.equal(view.team.revenue.mrr_cents, 360000);
  assert.deepEqual(view.team.revenue.accounts.map((a) => [a.company, a.voters]), [['Acme Books', 2], ['Bluebird', 1], ['Pine Labs', 1]]);
  // Dark mode: only Ana (Acme Books) is at a known account. Harbor Studio has no voters anywhere.
  assert.equal(revenueOf(1), 240000);
  assert.equal(revenueOf(3), 0);
});

test('revenue: changing Pine Labs to $500 a month makes Export to Word $3,800; the change is an event', () => {
  const pine = account('pinelabs.example');
  const r = accounts.setAccountMrr(db, nina(), pine.id, { mrr: '500' });
  assert.equal(r.mrr_cents, 50000);
  assert.equal(revenueOf(2), 380000);
  const ev = events('account_mrr_changed');
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].data.from, ev[0].data.to], [30000, 50000]);
  expectError(() => accounts.setAccountMrr(db, nina(), pine.id, { mrr: '-1' }), 400, accounts.MSG.badMrr);
  expectError(() => accounts.setAccountMrr(db, nina(), 'acc_nope', { mrr: '1' }), 404);
});

test('revenue: team members see it, customers and visitors never do', () => {
  assert.ok(posts.postView(db, 2, omar()).team.revenue);
  for (const v of [as('kim@example.com'), auth.VISITOR]) {
    const view = posts.postView(db, 2, v);
    assert.equal(view.team, undefined);
    assert.ok(!JSON.stringify(view).includes('mrr'));
    expectError(() => accounts.postRevenue(db, postRow(2).id, v), v.type === 'visitor' ? 401 : 403);
    expectError(() => accounts.listAccounts(db, v), v.type === 'visitor' ? 401 : 403);
  }
});

test('revenue: two voters at the same account count it once', () => {
  // Ben (Bluebird) votes for Offline editing via behalf; revenue counts Bluebird once there.
  team.addVoteOnBehalf(db, 3, omar(), { email: 'ben@bluebird.example', note: 'Sales call' });
  team.addVoteOnBehalf(db, 3, omar(), { email: 'sue@bluebird.example', note: 'Sales call' });
  assert.equal(revenueOf(3), 90000);
});

test('revenue: admin list sorted by revenue puts Export to Word first', () => {
  const list = team.adminPosts(db, nina(), { sort: 'revenue' });
  assert.equal(list[0].title, 'Export to Word');
  assert.equal(list[1].title, 'Dark mode');
  assert.ok(team.ADMIN_SORT_KEYS.includes('revenue'));
});

// ---------- Accounts import ----------

test('import: upserts by domain, keeps other accounts, matches customers by email domain', () => {
  const r = accounts.importAccounts(db, nina(),
    'company,domain,mrr\nPine Labs,pinelabs.example,500\nAcme Books,acmebooks.example,"2,400"\nExample Co,example.com,100\n');
  assert.deepEqual(r, { rows: 3, created: 1, updated: 1, unchanged: 1, customers_matched: 13 });
  assert.equal(account('pinelabs.example').mrr_cents, 50000);
  assert.ok(account('harborstudio.example'), 'accounts not in the file are kept');
  // Kim (kim@example.com) and the other example.com voters now belong to Example Co.
  const kim = db.prepare('SELECT account_id FROM Customer WHERE email = ?').get('kim@example.com');
  assert.equal(kim.account_id, account('example.com').id);
  assert.equal(revenueOf(2), 240000 + 90000 + 50000 + 10000);
  assert.equal(events('accounts_imported').length, 1);
});

test('import: any invalid row refuses the whole file with line numbers', () => {
  const csv = 'company,domain,mrr\nPine Labs,pinelabs.example,500\n,nodomain,abc\nDup,pinelabs.example,1\nQuill,quill.example,1\n';
  expectError(() => accounts.importAccounts(db, nina(), csv), 400,
    'Nothing was imported. Line 3: the company name is missing. Line 3: "nodomain" isn\'t a valid domain. ' +
    'Line 3: "abc" isn\'t a valid mrr; use dollars a month, like 2400 or 2,400.00. ' +
    'Line 4: pinelabs.example is already on line 2. Line 5: quill.example is your team\'s own domain.');
  assert.equal(account('pinelabs.example').mrr_cents, 30000, 'nothing changed');
  expectError(() => accounts.importAccounts(db, nina(), '  \n'), 400, accounts.MSG.emptyCsv);
  expectError(() => accounts.importAccounts(db, nina(), 'name,website\nA,a.example'), 400, accounts.MSG.badHeader);
});

test('import and MRR edits are admin only', () => {
  expectError(() => accounts.importAccounts(db, omar(), 'A,a.example,1'), 403, accounts.MSG.importAdminOnly);
  expectError(() => accounts.importAccounts(db, as('kim@example.com'), 'A,a.example,1'), 403);
  expectError(() => accounts.setAccountMrr(db, omar(), account('pinelabs.example').id, { mrr: '1' }), 403, accounts.MSG.editAdminOnly);
  assert.equal(accounts.listAccounts(db, omar()).length, 4, 'members can see accounts');
});

// ---------- Roadmap ----------

test('roadmap: Planned has Dark mode and Offline editing, Shipped has Comment mentions; no declined or under review', () => {
  const r = changelog.roadmap(db);
  assert.deepEqual(r.planned.map((c) => c.title), ['Dark mode', 'Offline editing']);
  assert.deepEqual(r.in_progress, []);
  assert.deepEqual(r.shipped.map((c) => c.title), ['Comment mentions']);
  const all = [...r.planned, ...r.in_progress, ...r.shipped].map((c) => c.title);
  for (const t of ['Native Linux app', 'Export to Word', 'Dark theme please']) assert.ok(!all.includes(t));
});

test('roadmap: shipped posts leave after 90 days; status changes move cards; hidden and merged posts never show', () => {
  team.changeStatus(db, 3, nina(), { status: 'in_progress' }, opts);
  let r = changelog.roadmap(db);
  assert.deepEqual(r.in_progress.map((c) => c.number), [3]);
  advanceClock(75 * 24 * 60); // Comment mentions shipped 14 days ago: now 89 days
  assert.deepEqual(changelog.roadmap(db).shipped.map((c) => c.number), [4]);
  advanceClock(2 * 24 * 60); // 91 days
  assert.deepEqual(changelog.roadmap(db).shipped, []);
  team.setPostHidden(db, 1, nina(), true);
  assert.ok(!changelog.roadmap(db).planned.some((c) => c.number === 1));
  team.mergePost(db, 6, nina(), { target: 3 }, opts);
  r = changelog.roadmap(db);
  assert.ok(![...r.planned, ...r.in_progress].some((c) => c.number === 6));
});

// ---------- Changelog (R6) ----------

test('changelog: the seed entry is published and links Comment mentions', () => {
  const entries = changelog.publishedEntries(db);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, 'Mentions in comments');
  assert.deepEqual(entries[0].posts.map((p) => p.number), [4]);
});

test('changelog: publishing an entry linking shipped Offline editing emails each of its 22 voters once', () => {
  const voters = voterEmails(3);
  team.changeStatus(db, 3, nina(), { status: 'shipped', note: 'Out today.' }, opts);
  assert.equal(mail('status_changed').length, 22);
  const draft = changelog.saveDraft(db, omar(), null, { title: 'Offline editing', body: 'Write anywhere.', posts: ['3'] });
  assert.equal(draft.published_at, null);
  assert.equal(draft.recipients, 22);
  assert.equal(changelog.publishedEntries(db).length, 1, 'drafts are not public');
  expectError(() => changelog.publishEntry(db, omar(), draft.id, opts), 403, changelog.MSG.publishAdminOnly);
  const r = changelog.publishEntry(db, nina(), draft.id, opts);
  assert.equal(r.emails, 22);
  const sent = mail('changelog');
  assert.deepEqual(sent.map((m) => m.to_email).sort(), voters);
  for (const m of sent) {
    assert.equal(m.subject, 'New in Quill: Offline editing');
    assert.ok(m.body.includes('Write anywhere.'));
    assert.ok(m.body.includes(`${BASE}/unsubscribe?email=`));
  }
  assert.equal(mail('status_changed').length, 22, 'the status emails are separate and unchanged');
  const pub = changelog.publishedEntries(db);
  assert.equal(pub[0].title, 'Offline editing', 'newest first');
  assert.deepEqual(pub[0].posts.map((p) => p.number), [3]);
  expectError(() => changelog.publishEntry(db, nina(), draft.id, opts), 409, changelog.MSG.alreadyPublished);
  expectError(() => changelog.saveDraft(db, nina(), draft.id, { title: 'x' }), 409, changelog.MSG.publishedReadOnly);
  assert.equal(events('changelog_published').length, 1);
});

test('changelog: a voter of several linked posts gets one email', () => {
  // Ana voted for Dark mode and Export to Word; ship both and link both.
  team.changeStatus(db, 1, nina(), { status: 'shipped' }, opts);
  team.changeStatus(db, 2, nina(), { status: 'shipped' }, opts);
  const r = changelog.saveAndPublish(db, nina(), null, { title: 'Dark mode and Word export', body: '', posts: '1, #2' }, opts);
  const expected = new Set([...voterEmails(1), ...voterEmails(2)]);
  assert.equal(r.emails, expected.size);
  const sent = mail('changelog').map((m) => m.to_email);
  assert.equal(sent.length, new Set(sent).size);
  assert.equal(sent.filter((e) => e === 'ana@acmebooks.example').length, 1);
});

test('changelog: only shipped, visible posts can be linked; unsubscribed voters get no email', () => {
  expectError(() => changelog.saveDraft(db, nina(), null, { title: 'Soon', posts: [3] }), 400,
    "Only shipped ideas can be linked from the changelog. #3 Offline editing isn't shipped yet.");
  expectError(() => changelog.saveDraft(db, nina(), null, { title: 'X', posts: [99] }), 400, 'Idea #99 was not found.');
  expectError(() => changelog.saveDraft(db, nina(), null, { title: '  ' }), 400, changelog.MSG.titleRequired);
  expectError(() => changelog.saveDraft(db, as('kim@example.com'), null, { title: 'Hi' }), 403);
  // A draft whose linked idea is moved off Shipped can't be published.
  team.changeStatus(db, 3, nina(), { status: 'shipped' }, opts);
  const d = changelog.saveDraft(db, nina(), null, { title: 'Offline', posts: [3] });
  team.changeStatus(db, 3, nina(), { status: 'in_progress' }, opts);
  expectError(() => changelog.publishEntry(db, nina(), d.id, opts), 400);
  team.changeStatus(db, 3, nina(), { status: 'shipped' }, opts);
  auth.unsubscribe(db, voterEmails(3)[0]);
  assert.equal(changelog.publishEntry(db, nina(), d.id, opts).emails, 21);
  assert.ok(changelog.pickablePosts(db, nina()).every((p) => p.status === 'shipped'));
});

test('changelog: drafts can be edited and deleted; refused publish-in-one-step saves nothing', () => {
  const d = changelog.saveDraft(db, omar(), null, { title: 'Draft one', body: 'a' });
  const e = changelog.saveDraft(db, omar(), d.id, { title: 'Draft two', body: 'b', posts: [4] });
  assert.equal(e.title, 'Draft two');
  assert.deepEqual(e.posts.map((p) => p.number), [4]);
  changelog.deleteDraft(db, omar(), d.id);
  expectError(() => changelog.getEntry(db, omar(), d.id), 404);
  const before = db.prepare('SELECT COUNT(*) AS n FROM ChangelogEntry').get().n;
  expectError(() => changelog.saveAndPublish(db, omar(), null, { title: 'Nope' }, opts), 403);
  expectError(() => changelog.saveAndPublish(db, nina(), null, { title: 'Nope', posts: [3] }, opts), 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ChangelogEntry').get().n, before);
  const seeded = changelog.publishedEntries(db)[0];
  expectError(() => changelog.deleteDraft(db, nina(), seeded.id), 409, changelog.MSG.publishedReadOnly);
});
