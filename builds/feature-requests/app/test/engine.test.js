import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, ensureSeeded, resetToSeed, getSettings } from '../src/db.js';
import { advanceClock, resetClock, now } from '../src/clock.js';
import * as auth from '../src/auth.js';
import * as posts from '../src/posts.js';
import { rankSimilar, titleWords } from '../src/similar.js';
import { setTransport } from '../src/outbox.js';

const BASE = 'http://test.local';
let db;

beforeEach(() => {
  resetClock();
  setTransport(null);
  db = openDb(':memory:');
  ensureSeeded(db);
});

const customerViewer = (email) => auth.signInAs(db, email).viewer;
const votesOf = (n) => posts.listPosts(db).find((p) => p.number === n).votes;
const customerId = (email) => db.prepare('SELECT id FROM Customer WHERE email = ?').get(email).id;
const postId = (n) => db.prepare('SELECT id FROM Post WHERE number = ?').get(n).id;
const linkToken = (r) => new URL(r.link).searchParams.get('token');
const expectError = (fn, status, message) =>
  assert.throws(fn, (e) => e.status === status && (message === undefined || e.message === message));

// ---------- Seed (section 14) ----------

test('seed: settings, team and accounts match section 14', () => {
  const s = getSettings(db);
  assert.equal(s.company_name, 'Quill');
  assert.equal(s.board_title, 'Quill ideas');
  assert.equal(s.company_domain, 'quill.example');
  assert.equal(s.posts_per_day_limit, 5);
  const team = db.prepare('SELECT name, email, role FROM TeamMember ORDER BY email').all().map((r) => ({ ...r }));
  assert.deepEqual(team, [
    { name: 'Nina Shah', email: 'nina@quill.example', role: 'admin' },
    { name: 'Omar Ali', email: 'omar@quill.example', role: 'member' },
  ]);
  const accounts = db.prepare('SELECT company, domain, mrr_cents FROM Account ORDER BY company').all().map((r) => ({ ...r }));
  assert.deepEqual(accounts, [
    { company: 'Acme Books', domain: 'acmebooks.example', mrr_cents: 240000 },
    { company: 'Bluebird', domain: 'bluebird.example', mrr_cents: 90000 },
    { company: 'Harbor Studio', domain: 'harborstudio.example', mrr_cents: 150000 },
    { company: 'Pine Labs', domain: 'pinelabs.example', mrr_cents: 30000 },
  ]);
});

test('seed: board lists the six posts sorted by votes', () => {
  const list = posts.listPosts(db);
  assert.deepEqual(list.map((p) => [p.title, p.votes, p.status]), [
    ['Dark mode', 48, 'planned'],
    ['Export to Word', 31, 'under_review'],
    ['Offline editing', 22, 'planned'],
    ['Comment mentions', 15, 'shipped'],
    ['Native Linux app', 6, 'declined'],
    ['Dark theme please', 3, 'under_review'],
  ]);
});

test('seed: voters at known accounts match section 14', () => {
  const known = db.prepare(
    `SELECT p.number, a.company, c.email FROM Vote v JOIN Post p ON p.id = v.post_id
     JOIN Customer c ON c.id = v.customer_id JOIN Account a ON a.id = c.account_id ORDER BY p.number, a.company`
  ).all().map((r) => `${r.number}:${r.company}`);
  assert.deepEqual(known, ['1:Acme Books', '2:Acme Books', '2:Acme Books', '2:Bluebird', '2:Pine Labs']);
  const ana = customerId('ana@acmebooks.example');
  const anaVotes = db.prepare('SELECT p.number FROM Vote v JOIN Post p ON p.id = v.post_id WHERE customer_id = ? ORDER BY p.number').all(ana).map((r) => r.number);
  assert.deepEqual(anaVotes, [1, 2]);
  assert.equal(db.prepare('SELECT name FROM Customer WHERE id = ?').get(ana).name, 'Ana Lopez');
  const ben = customerId('ben@bluebird.example');
  assert.deepEqual(db.prepare('SELECT p.number FROM Vote v JOIN Post p ON p.id = v.post_id WHERE customer_id = ?').all(ben).map((r) => r.number), [2]);
  const kim = db.prepare('SELECT * FROM Customer WHERE email = ?').get('kim@example.com');
  assert.equal(kim.account_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Vote WHERE customer_id = ?').get(kim.id).n, 0);
});

test('seed: exactly one Dark theme please voter also voted for Dark mode', () => {
  const overlap = db.prepare(
    `SELECT COUNT(*) AS n FROM Vote a JOIN Vote b ON a.customer_id = b.customer_id
     WHERE a.post_id = ? AND b.post_id = ?`
  ).get(postId(6), postId(1)).n;
  assert.equal(overlap, 1);
});

test('seed: statuses, declined note, shipped 14 days ago and the changelog link', () => {
  const linux = db.prepare('SELECT * FROM Post WHERE number = 5').get();
  assert.equal(linux.status_note, "We're focusing on the web app for now.");
  const shipped = db.prepare(`SELECT at FROM StatusChange WHERE post_id = ? AND "to" = 'shipped'`).get(postId(4));
  const days = (now().getTime() - Date.parse(shipped.at)) / 86400_000;
  assert.ok(Math.abs(days - 14) < 0.01);
  const entry = db.prepare('SELECT * FROM ChangelogEntry').get();
  assert.equal(entry.title, 'Mentions in comments');
  assert.deepEqual(JSON.parse(entry.post_ids), [postId(4)]);
});

test('reset to seed restores a fresh board', () => {
  posts.vote(db, 2, customerViewer('kim@example.com'));
  assert.equal(votesOf(2), 32);
  resetToSeed(db);
  assert.equal(votesOf(2), 31);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Session').get().n, 0);
});

// ---------- R1: sign-in ----------

test('R1: a sign-in link is emailed through the outbox and logged', () => {
  const r = auth.requestSignIn(db, '  Kim@Example.com ', { baseUrl: BASE });
  const n = db.prepare('SELECT * FROM Notification WHERE id = ?').get(r.notificationId);
  assert.equal(n.to_email, 'kim@example.com');
  assert.equal(n.subject, 'Your sign-in link for Quill ideas');
  assert.equal(n.status, 'logged');
  assert.ok(n.body.includes(`${BASE}/signin/verify?token=`));
  assert.ok(n.body.includes(`${BASE}/unsubscribe?email=`), 'R9: every email has an unsubscribe link');
});

test('R1: a link works once', () => {
  const r = auth.requestSignIn(db, 'kim@example.com', { baseUrl: BASE });
  const out = auth.consumeSignIn(db, linkToken(r));
  assert.equal(out.viewer.type, 'customer');
  assert.equal(out.viewer.email, 'kim@example.com');
  assert.equal(auth.viewerFromSession(db, out.sessionToken).email, 'kim@example.com');
  expectError(() => auth.consumeSignIn(db, linkToken(r)), 410, auth.MSG.linkUsed);
});

test('R1: a link is valid for 15 minutes', () => {
  const early = auth.requestSignIn(db, 'kim@example.com', { baseUrl: BASE });
  const late = auth.requestSignIn(db, 'kim@example.com', { baseUrl: BASE });
  advanceClock(14);
  assert.equal(auth.consumeSignIn(db, linkToken(early)).viewer.email, 'kim@example.com');
  advanceClock(1);
  expectError(() => auth.consumeSignIn(db, linkToken(late)), 410, auth.MSG.linkExpired);
});

test('R1: unknown or garbage tokens are refused', () => {
  expectError(() => auth.consumeSignIn(db, 'nope'), 400, auth.MSG.linkInvalid);
  expectError(() => auth.consumeSignIn(db, undefined), 400, auth.MSG.linkInvalid);
});

test('R1: invalid emails are refused', () => {
  expectError(() => auth.requestSignIn(db, 'not-an-email', { baseUrl: BASE }), 400, auth.MSG.badEmail);
});

test('R1: team emails sign in to the admin area, never as a board customer', () => {
  const r = auth.requestSignIn(db, 'omar@quill.example', { baseUrl: BASE });
  const out = auth.consumeSignIn(db, linkToken(r));
  assert.equal(out.viewer.type, 'team');
  assert.equal(out.viewer.name, 'Omar Ali');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Customer WHERE email LIKE ?').get('%@quill.example').n, 0);
});

test('R1: company-domain emails that are not active team members are refused', () => {
  expectError(() => auth.requestSignIn(db, 'someone@quill.example', { baseUrl: BASE }), 403);
  db.prepare("UPDATE TeamMember SET active = 0 WHERE email = 'omar@quill.example'").run();
  expectError(() => auth.requestSignIn(db, 'omar@quill.example', { baseUrl: BASE }), 403);
  expectError(() => auth.signInAs(db, 'omar@quill.example'), 403);
});

test('R1: a new customer is created on first sign-in and matched to an account by domain', () => {
  const r = auth.requestSignIn(db, 'zoe@harborstudio.example', { baseUrl: BASE });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Customer WHERE email = ?').get('zoe@harborstudio.example').n, 0);
  auth.consumeSignIn(db, linkToken(r));
  const c = db.prepare('SELECT c.*, a.company FROM Customer c LEFT JOIN Account a ON a.id = c.account_id WHERE email = ?')
    .get('zoe@harborstudio.example');
  assert.equal(c.company, 'Harbor Studio');
});

test('sessions expire and sign out ends them', () => {
  const { sessionToken } = auth.signInAs(db, 'kim@example.com');
  assert.equal(auth.viewerFromSession(db, sessionToken).type, 'customer');
  auth.signOut(db, sessionToken);
  assert.equal(auth.viewerFromSession(db, sessionToken).type, 'visitor');
  const again = auth.signInAs(db, 'kim@example.com').sessionToken;
  advanceClock(auth.SESSION_DAYS * 24 * 60 + 1);
  assert.equal(auth.viewerFromSession(db, again).type, 'visitor');
});

// ---------- Voting (section 6) ----------

test('voting: Kim votes for Export to Word, which goes to 32; she can remove it', () => {
  const kim = customerViewer('kim@example.com');
  assert.deepEqual(posts.vote(db, 2, kim), { number: 2, votes: 32, voted: true });
  assert.equal(votesOf(2), 32);
  assert.equal(posts.listPosts(db, { viewer: kim }).find((p) => p.number === 2).voted, true);
  assert.deepEqual(posts.unvote(db, 2, kim), { number: 2, votes: 31, voted: false });
});

test('voting: at most once per post', () => {
  const kim = customerViewer('kim@example.com');
  posts.vote(db, 2, kim);
  expectError(() => posts.vote(db, 2, kim), 409, posts.MSG.alreadyVoted);
  assert.equal(votesOf(2), 32);
  const ana = customerViewer('ana@acmebooks.example');
  expectError(() => posts.vote(db, 2, ana), 409, posts.MSG.alreadyVoted);
});

test('voting: declined and shipped ideas are closed to new votes', () => {
  const kim = customerViewer('kim@example.com');
  expectError(() => posts.vote(db, 5, kim), 409, 'This idea is closed to new votes.');
  expectError(() => posts.vote(db, 4, kim), 409, 'This idea is closed to new votes.');
  expectError(() => posts.vote(db, 5, auth.VISITOR), 409, 'This idea is closed to new votes.');
  assert.equal(votesOf(5), 6);
});

test('voting: existing voters may still remove a vote on a closed idea', () => {
  const voterEmail = db.prepare('SELECT c.email FROM Vote v JOIN Customer c ON c.id = v.customer_id WHERE v.post_id = ? LIMIT 1').get(postId(5)).email;
  const voter = customerViewer(voterEmail);
  assert.equal(posts.unvote(db, 5, voter).votes, 5);
});

test('voting: visitors must sign in, team members cannot vote as themselves', () => {
  expectError(() => posts.vote(db, 2, auth.VISITOR), 401, posts.MSG.signInToVote);
  expectError(() => posts.unvote(db, 2, auth.VISITOR), 401, posts.MSG.signInToVote);
  const nina = auth.signInAs(db, 'nina@quill.example').viewer;
  expectError(() => posts.vote(db, 2, nina), 403, posts.MSG.teamCantVote);
  expectError(() => posts.unvote(db, 1, customerViewer('kim@example.com')), 409, posts.MSG.notVoted);
});

test('voting writes events (R10) that cannot be edited or deleted', () => {
  const kim = customerViewer('kim@example.com');
  posts.vote(db, 2, kim);
  const ev = db.prepare("SELECT * FROM Event WHERE type = 'vote_added'").get();
  assert.equal(ev.actor, `customer:${kim.id}`);
  assert.equal(JSON.parse(ev.data).number, 2);
  assert.throws(() => db.prepare('UPDATE Event SET type = ?').run('x'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM Event').run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM StatusChange').run(), /append-only/);
});

test('unknown post numbers are not found', () => {
  expectError(() => posts.postView(db, 999, auth.VISITOR), 404, posts.MSG.notFound);
  expectError(() => posts.vote(db, 'abc', customerViewer('kim@example.com')), 404);
});

// ---------- Board (screen 1) ----------

test('board: sort by newest, filter by status, search', () => {
  assert.equal(posts.listPosts(db, { sort: 'newest' })[0].title, 'Dark theme please');
  assert.deepEqual(posts.listPosts(db, { status: 'planned' }).map((p) => p.title), ['Dark mode', 'Offline editing']);
  assert.deepEqual(posts.listPosts(db, { q: 'word' }).map((p) => p.title), ['Export to Word']);
  assert.deepEqual(posts.listPosts(db, { q: 'DARK' }).map((p) => p.number), [1, 6]);
  assert.deepEqual(posts.listPosts(db, { q: '100%_' }), []);
});

test('board: merged and hidden posts are left out, and merged links follow to the final target', () => {
  db.prepare('UPDATE Post SET merged_into_id = ? WHERE number = 6').run(postId(1));
  db.prepare('UPDATE Post SET hidden = 1 WHERE number = 3').run();
  assert.deepEqual(posts.listPosts(db).map((p) => p.number), [1, 2, 4, 5]);
  const view = posts.postView(db, 6, auth.VISITOR);
  assert.equal(view.redirected, true);
  assert.equal(view.post.number, 1);
  expectError(() => posts.postView(db, 3, auth.VISITOR), 404);
  const nina = auth.signInAs(db, 'nina@quill.example').viewer;
  assert.equal(posts.postView(db, 3, nina).post.hidden, true);
});

// ---------- New idea (screen 3, R5) ----------

test('R5: "export word" suggests Export to Word first', () => {
  const s = posts.similarPosts(db, 'export word');
  assert.equal(s[0].title, 'Export to Word');
  assert.equal(s[0].number, 2);
});

test('R5: similar-post matching uses title words, prefixes and plurals', () => {
  assert.deepEqual(posts.similarPosts(db, 'dark').map((p) => p.number), [1, 6]);
  assert.equal(posts.similarPosts(db, 'expo')[0].number, 2);
  assert.equal(posts.similarPosts(db, 'mention people in comments')[0].number, 4);
  assert.equal(posts.similarPosts(db, 'linux apps')[0].number, 5);
  assert.deepEqual(posts.similarPosts(db, 'please add the'), []);
  assert.deepEqual(posts.similarPosts(db, ''), []);
  assert.deepEqual(titleWords('Add support for Exports to Word'), ['export', 'word']);
  assert.deepEqual(rankSimilar('zzz', [{ number: 1, title: 'Dark mode', votes: 1 }]), []);
});

test('R5: titles must be 8 to 120 characters', () => {
  const kim = customerViewer('kim@example.com');
  expectError(() => posts.createPost(db, kim, { title: '1234567' }), 400, posts.MSG.titleLength);
  expectError(() => posts.createPost(db, kim, { title: '   short  ' }), 400, posts.MSG.titleLength);
  expectError(() => posts.createPost(db, kim, { title: 'x'.repeat(121) }), 400, posts.MSG.titleLength);
  assert.equal(posts.createPost(db, kim, { title: '12345678' }).number, 7);
  assert.equal(posts.createPost(db, kim, { title: 'y'.repeat(120) }).number, 8);
});

test('posting a new idea votes for it automatically', () => {
  const kim = customerViewer('kim@example.com');
  const p = posts.createPost(db, kim, { title: 'Word count goals', body: 'Set a target per document.' });
  assert.deepEqual(p, { number: 7, title: 'Word count goals', votes: 1 });
  const view = posts.postView(db, 7, kim);
  assert.equal(view.post.status, 'under_review');
  assert.equal(view.post.votes, 1);
  assert.equal(view.viewer_state.voted, true);
  assert.equal(view.post.body, 'Set a target per document.');
});

test('R5: at most posts_per_day_limit new posts per customer per day', () => {
  const kim = customerViewer('kim@example.com');
  for (let i = 1; i <= 5; i++) posts.createPost(db, kim, { title: `Kim idea number ${i}` });
  expectError(() => posts.createPost(db, kim, { title: 'Kim idea number 6' }), 429,
    "You've reached the daily limit of 5 new ideas. You can post another in 24 hours.");
  // Another customer is unaffected.
  posts.createPost(db, customerViewer('ben@bluebird.example'), { title: 'Ben idea number 1' });
  advanceClock(24 * 60 + 1);
  assert.equal(posts.createPost(db, kim, { title: 'Kim idea number 6' }).votes, 1);
});

test('posting requires sign-in; team posts start with no votes', () => {
  expectError(() => posts.createPost(db, auth.VISITOR, { title: 'Visitor idea here' }), 401, posts.MSG.signInToPost);
  const omar = auth.signInAs(db, 'omar@quill.example').viewer;
  const p = posts.createPost(db, omar, { title: 'Idea from a support call' });
  assert.equal(p.votes, 0);
  const row = db.prepare('SELECT * FROM Post WHERE number = ?').get(p.number);
  assert.equal(row.author_team_id, omar.id);
  assert.equal(row.author_customer_id, null);
});

// ---------- Post page (screen 2) and R9 ----------

test('R9: visitors and customers see counts but no voters, emails or internal comments', () => {
  for (const viewer of [auth.VISITOR, customerViewer('kim@example.com')]) {
    const view = posts.postView(db, 2, viewer);
    assert.equal(view.post.votes, 31);
    assert.equal(view.team, undefined);
    const text = JSON.stringify(view);
    assert.ok(!text.includes('@'), 'no email addresses');
    assert.ok(!text.includes('Raj Mehta') && !text.includes('Ana Lopez'), 'no voter names');
    assert.ok(!text.includes('Internal:'), 'no internal comments');
    assert.equal(view.comments.length, 1);
    expectError(() => posts.listVoters(db, 2, viewer), 403, posts.MSG.votersTeamOnly);
    expectError(() => posts.listInternalComments(db, 2, viewer), 403, posts.MSG.internalTeamOnly);
  }
});

test('R9: the team sees voters and internal comments', () => {
  const nina = auth.signInAs(db, 'nina@quill.example').viewer;
  const view = posts.postView(db, 2, nina);
  assert.equal(view.team.voters.length, 31);
  assert.ok(view.team.voters.some((v) => v.email === 'ana@acmebooks.example' && v.company === 'Acme Books'));
  assert.equal(view.team.internal_comments.length, 1);
  assert.equal(posts.listVoters(db, 2, nina).length, 31);
});

test('post page shows the status with its latest note', () => {
  const view = posts.postView(db, 5, auth.VISITOR);
  assert.equal(view.post.status, 'declined');
  assert.equal(view.post.status_note, "We're focusing on the web app for now.");
  assert.ok(view.post.status_changed_at);
  assert.equal(view.post.closed, true);
});

test('follow and unfollow', () => {
  const kim = customerViewer('kim@example.com');
  posts.follow(db, 2, kim, true);
  posts.follow(db, 2, kim, true); // idempotent
  assert.equal(posts.postView(db, 2, kim).viewer_state.following, true);
  posts.follow(db, 2, kim, false);
  assert.equal(posts.postView(db, 2, kim).viewer_state.following, false);
  expectError(() => posts.follow(db, 2, auth.VISITOR), 401, posts.MSG.signInToFollow);
  expectError(() => posts.follow(db, 2, auth.signInAs(db, 'nina@quill.example').viewer), 403);
});

test('public comments', () => {
  const kim = customerViewer('kim@example.com');
  expectError(() => posts.addComment(db, 2, kim, '   '), 400, posts.MSG.emptyComment);
  expectError(() => posts.addComment(db, 2, auth.VISITOR, 'hi'), 401, posts.MSG.signInToComment);
  posts.addComment(db, 2, kim, 'Me too, please.');
  const view = posts.postView(db, 2, auth.VISITOR);
  assert.deepEqual(view.comments.map((c) => [c.author_name, c.body]).at(-1), ['Kim', 'Me too, please.']);
});

test('a failed email never blocks the action that caused it', () => {
  setTransport(() => { throw new Error('SMTP down'); });
  const r = auth.requestSignIn(db, 'kim@example.com', { baseUrl: BASE });
  const n = db.prepare('SELECT * FROM Notification WHERE id = ?').get(r.notificationId);
  assert.equal(n.status, 'failed');
  assert.equal(n.error, 'SMTP down');
  assert.equal(auth.consumeSignIn(db, linkToken(r)).viewer.email, 'kim@example.com');
});

test('unsubscribe sets unsubscribed_at for customers only', () => {
  auth.unsubscribe(db, 'kim@example.com');
  assert.ok(db.prepare('SELECT unsubscribed_at FROM Customer WHERE email = ?').get('kim@example.com').unsubscribed_at);
  assert.equal(auth.unsubscribe(db, 'nina@quill.example').team, true);
});
