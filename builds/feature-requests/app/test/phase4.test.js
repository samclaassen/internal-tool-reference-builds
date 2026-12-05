import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, ensureSeeded } from '../src/db.js';
import { resetClock, advanceClock } from '../src/clock.js';
import * as auth from '../src/auth.js';
import * as posts from '../src/posts.js';
import * as team from '../src/team.js';
import * as accounts from '../src/accounts.js';
import * as exp from '../src/exports.js';
import { formatWait, slidingWindow, signInAllowance, dailyPostAllowance } from '../src/limits.js';
import { setTransport } from '../src/outbox.js';

// Phase 4 business logic: CSV exports (section 12), the posting limit (R5) and the
// sign-in link limit (section 13).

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
const events = (type) => db.prepare('SELECT * FROM Event WHERE type = ?').all(type).map((e) => ({ ...e, data: JSON.parse(e.data) }));
const expectError = (fn, status, message) =>
  assert.throws(fn, (e) => e.status === status && (message === undefined || e.message === message),
    `expected ${status} ${message ?? ''}`);
const rowsOf = (csv) => accounts.parseCsv(csv).map((r) => r.cells);
const tokens = (email) => db.prepare('SELECT COUNT(*) AS n FROM SignInToken WHERE email = ?').get(email).n;
const signInMails = (email) => db.prepare("SELECT COUNT(*) AS n FROM Notification WHERE kind = 'sign_in' AND to_email = ?").get(email).n;

// ---------- Helpers ----------

test('formatWait rounds up to whole minutes and reads naturally', () => {
  assert.equal(formatWait(0), '1 minute');
  assert.equal(formatWait(1), '1 minute');
  assert.equal(formatWait(60_000), '1 minute');
  assert.equal(formatWait(60_001), '2 minutes');
  assert.equal(formatWait(52 * 60_000), '52 minutes');
  assert.equal(formatWait(60 * 60_000), '1 hour');
  assert.equal(formatWait(3 * 3600_000 + 12 * 60_000), '3 hours 12 minutes');
  assert.equal(formatWait(24 * 3600_000), '24 hours');
});

test('slidingWindow: allows under the limit and says when the oldest counted item frees a slot', () => {
  const at = new Date('2026-10-15T12:00:00.000Z');
  const mins = (m) => new Date(at.getTime() - m * 60_000).toISOString();
  const opt = { limit: 3, windowMs: 3600_000, at };
  assert.deepEqual(slidingWindow([mins(10), mins(20)], opt), { allowed: true, used: 2, limit: 3, remaining: 1, retryAfterMs: 0 });
  // Items older than the window don't count.
  assert.equal(slidingWindow([mins(10), mins(20), mins(60), mins(90)], opt).allowed, true);
  const full = slidingWindow([mins(5), mins(50), mins(30)], opt);
  assert.equal(full.allowed, false);
  assert.equal(full.retryAfterMs, 10 * 60_000, 'the item from 50 minutes ago leaves in 10 minutes');
  // Over the limit (e.g. the limit was lowered): enough items must leave to get under it.
  const over = slidingWindow([mins(5), mins(50), mins(30), mins(40)], opt);
  assert.equal(over.retryAfterMs, 20 * 60_000, 'the two oldest must leave; the second (40 minutes ago) leaves in 20');
  assert.deepEqual(slidingWindow([], { ...opt, limit: 0 }), { allowed: false, used: 0, limit: 0, remaining: 0, retryAfterMs: null });
});

test('csv writer: RFC 4180 quoting, CRLF rows and formula-injection guard', () => {
  assert.equal(exp.csvCell('Dark mode'), 'Dark mode');
  assert.equal(exp.csvCell('Export, to "Word"'), '"Export, to ""Word"""');
  assert.equal(exp.csvCell('two\nlines'), '"two\nlines"');
  assert.equal(exp.csvCell(' padded'), '" padded"');
  assert.equal(exp.csvCell(48), '48');
  assert.equal(exp.csvCell(null), '');
  assert.equal(exp.csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(exp.csvCell('+1 for this'), "'+1 for this");
  assert.equal(exp.csvCell('-dark'), "'-dark");
  assert.equal(exp.csvCell('@everyone'), "'@everyone");
  assert.equal(exp.toCsv(['a', 'b'], [[1, 'x,y'], [2, '']]), 'a,b\r\n1,"x,y"\r\n2,\r\n');
  assert.equal(exp.centsToDecimal(360000), '3600.00');
  assert.equal(exp.centsToDecimal(5), '0.05');
  assert.equal(exp.centsToDecimal(0), '0.00');
  assert.equal(exp.centsToDecimal(null), '');
  assert.equal(exp.slug('Export to Word!'), 'export-to-word');
  assert.equal(exp.slug('Tomás & Co'), 'tomas-co');
  assert.equal(exp.slug('***'), 'export');
});

// ---------- Section 12: posts export ----------

test('posts export: all six posts with number, title, status, votes, revenue, created and last status change', () => {
  const r = exp.exportPostsCsv(db, nina());
  assert.match(r.filename, /^quill-ideas-\d{4}-\d{2}-\d{2}\.csv$/);
  const rows = rowsOf(r.csv);
  assert.deepEqual(rows[0], exp.POSTS_HEADER);
  const body = rows.slice(1);
  assert.equal(body.length, 6);
  assert.deepEqual(body.map((c) => [c[0], c[1], c[2], c[3], c[4]]), [
    ['1', 'Dark mode', 'Planned', '48', '2400.00'],
    ['2', 'Export to Word', 'Under review', '31', '3600.00'],
    ['3', 'Offline editing', 'Planned', '22', '0.00'],
    ['4', 'Comment mentions', 'Shipped', '15', '0.00'],
    ['5', 'Native Linux app', 'Declined', '6', '0.00'],
    ['6', 'Dark theme please', 'Under review', '3', '0.00'],
  ]);
  for (const c of body) assert.match(c[5], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'created is ISO 8601 UTC');
  const last = Object.fromEntries(body.map((c) => [c[1], c[6]]));
  assert.match(last['Comment mentions'], /^\d{4}-/, 'shipped post has a last status change');
  assert.match(last['Native Linux app'], /^\d{4}-/);
  const rowFor = (n) => db.prepare('SELECT MAX(s.at) AS at FROM StatusChange s JOIN Post p ON p.id = s.post_id WHERE p.number = ?').get(n).at || '';
  for (const c of body) assert.equal(c[6], rowFor(Number(c[0])));
  assert.equal(events('posts_exported').length, 1);
  assert.equal(events('posts_exported')[0].data.rows, 6);
});

test('posts export: members can export; customers and visitors are refused', () => {
  assert.equal(rowsOf(exp.exportPostsCsv(db, omar()).csv).length, 7);
  expectError(() => exp.exportPostsCsv(db, as('kim@example.com')), 403, exp.MSG.postsTeamOnly);
  expectError(() => exp.exportPostsCsv(db, auth.VISITOR), 401, exp.MSG.postsTeamOnly);
  assert.equal(events('posts_exported').length, 1, 'refusals log no export');
});

test('posts export: follows the admin sort, reflects merges, hidden posts and current MRR', () => {
  const byRevenue = rowsOf(exp.exportPostsCsv(db, nina(), { sort: 'revenue' }).csv).slice(1);
  assert.equal(byRevenue[0][1], 'Export to Word');
  assert.equal(rowsOf(exp.exportPostsCsv(db, nina(), { sort: 'nonsense' }).csv)[1][1], 'Dark mode', 'unknown sort falls back to votes');

  team.mergePost(db, 6, nina(), { target: 1 }, opts);
  team.setPostHidden(db, 5, nina(), true);
  const pine = db.prepare("SELECT id FROM Account WHERE domain = 'pinelabs.example'").get().id;
  accounts.setAccountMrr(db, nina(), pine, { mrr: '500' });
  const rows = rowsOf(exp.exportPostsCsv(db, nina()).csv).slice(1);
  assert.deepEqual(rows.map((c) => c[1]), ['Dark mode', 'Export to Word', 'Offline editing', 'Comment mentions', 'Native Linux app'],
    'merged duplicate left out; hidden post kept');
  assert.equal(rows[0][3], '50');
  assert.equal(rows[1][4], '3800.00');
});

// ---------- Section 12: voters export ----------

test("voters export: Export to Word lists each voter with email, company, MRR, voted at and added by", () => {
  const r = exp.exportVotersCsv(db, 2, omar());
  assert.match(r.filename, /^quill-idea-2-export-to-word-voters-\d{4}-\d{2}-\d{2}\.csv$/);
  const rows = rowsOf(r.csv);
  assert.deepEqual(rows[0], exp.VOTERS_HEADER);
  const body = rows.slice(1);
  assert.equal(body.length, 31);
  const by = Object.fromEntries(body.map((c) => [c[0], c]));
  assert.deepEqual(by['ana@acmebooks.example'].slice(1, 3), ['Acme Books', '2400.00']);
  assert.deepEqual(by['raj@acmebooks.example'].slice(1, 3), ['Acme Books', '2400.00']);
  assert.deepEqual(by['ben@bluebird.example'].slice(1, 3), ['Bluebird', '900.00']);
  assert.deepEqual(by['lee@pinelabs.example'].slice(1, 3), ['Pine Labs', '300.00']);
  assert.equal(body.filter((c) => c[1] !== '').length, 4, 'only four voters are at known accounts');
  for (const c of body) {
    assert.match(c[3], /^\d{4}-\d{2}-\d{2}T/);
    if (!c[1]) assert.equal(c[2], '', 'no account, no MRR');
  }
  const times = body.map((c) => c[3]);
  assert.deepEqual(times, [...times].sort(), 'oldest vote first');
  assert.deepEqual(events('voters_exported').map((e) => e.data.rows), [31]);
});

test('voters export: votes on behalf show who added them; customers and visitors are refused', () => {
  team.addVoteOnBehalf(db, 2, omar(), { email: 'kim@example.com', note: 'Asked on a support call' });
  const rows = rowsOf(exp.exportVotersCsv(db, 2, nina()).csv).slice(1);
  const kim = rows.find((c) => c[0] === 'kim@example.com');
  assert.deepEqual([kim[1], kim[2], kim[4]], ['', '', 'Omar Ali']);
  assert.equal(rows.filter((c) => c[4]).length, 1, 'self votes have no "added by"');
  expectError(() => exp.exportVotersCsv(db, 2, as('ana@acmebooks.example')), 403, exp.MSG.votersTeamOnly);
  expectError(() => exp.exportVotersCsv(db, 2, auth.VISITOR), 401, exp.MSG.votersTeamOnly);
  expectError(() => exp.exportVotersCsv(db, 99, nina()), 404);
});

test('voters export: a merged post exports its final target; revenue follows a changed email domain', () => {
  team.mergePost(db, 6, nina(), { target: 1 }, opts);
  const r = exp.exportVotersCsv(db, 6, nina());
  assert.equal(r.number, 1);
  assert.equal(r.redirected, true);
  assert.equal(rowsOf(r.csv).length - 1, 50);
  // Section 13: Ben moves to Harbor Studio; his vote stays and the export shows his current account.
  db.prepare("UPDATE Customer SET email = 'ben@harborstudio.example' WHERE email = 'ben@bluebird.example'").run();
  auth.findOrCreateCustomer(db, 'ben@harborstudio.example');
  const ben = rowsOf(exp.exportVotersCsv(db, 2, nina()).csv).find((c) => c[0] === 'ben@harborstudio.example');
  assert.deepEqual(ben.slice(1, 3), ['Harbor Studio', '1500.00']);
});

// ---------- R5: posting limit ----------

test('R5: the sixth new idea in a day is refused with the daily limit message, then allowed after 24 hours', () => {
  const kim = as('kim@example.com');
  for (let i = 1; i <= 5; i++) {
    posts.createPost(db, kim, { title: `Kim idea number ${i}` });
    advanceClock(60);
  }
  // First post was 5 hours ago, so a slot frees in 19 hours.
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 6' }), 429,
    "You've reached the daily limit of 5 new ideas. You can post another in 19 hours.");
  try { posts.createPost(db, kim, { title: 'Kim idea number 6' }); } catch (e) { assert.equal(e.retryAfterSeconds, 19 * 3600); }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM Post WHERE title = 'Kim idea number 6'").get().n, 0);
  assert.equal(posts.postingAllowance(db, kim).allowed, false);

  advanceClock(19 * 60 - 1);
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 6' }), 429);
  advanceClock(2);
  assert.equal(posts.createPost(db, kim, { title: 'Kim idea number 6' }).votes, 1);
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 7' }), 429, "You've reached the daily limit of 5 new ideas. You can post another in 59 minutes.");
});

test('R5: merged and hidden posts still count; other customers and the team are not limited', () => {
  const kim = as('kim@example.com');
  for (let i = 1; i <= 5; i++) posts.createPost(db, kim, { title: `Kim idea number ${i}` });
  team.mergePost(db, 7, nina(), { target: 1 }, opts);
  team.setPostHidden(db, 8, nina(), true);
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 6' }), 429);
  assert.equal(posts.createPost(db, as('ben@bluebird.example'), { title: 'Ben idea number 1' }).votes, 1);
  for (let i = 1; i <= 6; i++) posts.createPost(db, omar(), { title: `Support call idea ${i}` });
  assert.equal(posts.postingAllowance(db, omar()), null);
  // Votes (including automatic ones) don't use up the posting allowance.
  posts.vote(db, 3, as('ben@bluebird.example'));
  assert.equal(dailyPostAllowance(db, as('ben@bluebird.example').id, 5).remaining, 4);
});

test('R5: the limit comes from Settings.posts_per_day_limit; 0 turns customer posting off', () => {
  const kim = as('kim@example.com');
  assert.deepEqual({ ...posts.postingAllowance(db, kim), retryAfterMs: 0 },
    { allowed: true, used: 0, limit: 5, remaining: 5, retryAfterMs: 0, message: null });
  db.prepare('UPDATE Settings SET posts_per_day_limit = 2').run();
  posts.createPost(db, kim, { title: 'Kim idea number 1' });
  assert.equal(posts.postingAllowance(db, kim).remaining, 1);
  posts.createPost(db, kim, { title: 'Kim idea number 2' });
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 3' }), 429,
    "You've reached the daily limit of 2 new ideas. You can post another in 24 hours.");
  db.prepare('UPDATE Settings SET posts_per_day_limit = 0').run();
  expectError(() => posts.createPost(db, as('ben@bluebird.example'), { title: 'Ben idea number 1' }), 403, posts.MSG.postingOff);
  assert.equal(posts.postingAllowance(db, kim).message, posts.MSG.postingOff);
});

// ---------- Section 13: sign-in link limit ----------

test('section 13: a sixth sign-in link for the same email within an hour is refused, and sends nothing', () => {
  for (let i = 0; i < 5; i++) {
    auth.requestSignIn(db, 'kim@example.com', opts);
    advanceClock(5);
  }
  // First link was 25 minutes ago: a slot frees in 35 minutes.
  expectError(() => auth.requestSignIn(db, 'kim@example.com', opts), 429,
    'Too many sign-in links for kim@example.com: we send at most 5 an hour. Try again in 35 minutes, or use a link you already have.');
  expectError(() => auth.requestSignIn(db, '  KIM@Example.com ', opts), 429, undefined);
  assert.equal(tokens('kim@example.com'), 5);
  assert.equal(signInMails('kim@example.com'), 5);
  // Another email is unaffected.
  auth.requestSignIn(db, 'ben@bluebird.example', opts);
  // Refused requests don't extend the wait: 35 minutes later the oldest link has left the window.
  advanceClock(34);
  expectError(() => auth.requestSignIn(db, 'kim@example.com', opts), 429);
  advanceClock(1);
  auth.requestSignIn(db, 'kim@example.com', opts);
  assert.equal(tokens('kim@example.com'), 6);
  expectError(() => auth.requestSignIn(db, 'kim@example.com', opts), 429,
    'Too many sign-in links for kim@example.com: we send at most 5 an hour. Try again in 5 minutes, or use a link you already have.');
});

test('section 13: used links still count, team emails are limited too, and a used link keeps working once', () => {
  const first = auth.requestSignIn(db, 'kim@example.com', opts);
  auth.consumeSignIn(db, new URL(first.link).searchParams.get('token'));
  for (let i = 0; i < 4; i++) auth.requestSignIn(db, 'kim@example.com', opts);
  expectError(() => auth.requestSignIn(db, 'kim@example.com', opts), 429);
  assert.equal(signInAllowance(db, 'kim@example.com').used, 5);

  let last;
  for (let i = 0; i < 5; i++) last = auth.requestSignIn(db, 'omar@quill.example', opts);
  expectError(() => auth.requestSignIn(db, 'omar@quill.example', opts), 429);
  // Links already sent still work.
  assert.equal(auth.consumeSignIn(db, new URL(last.link).searchParams.get('token')).viewer.type, 'team');
  // The development switcher is not rate limited (it sends no link).
  assert.equal(auth.signInAs(db, 'kim@example.com').viewer.email, 'kim@example.com');
});
