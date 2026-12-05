import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, ensureSeeded } from '../src/db.js';
import { resetClock } from '../src/clock.js';
import * as auth from '../src/auth.js';
import * as posts from '../src/posts.js';
import * as team from '../src/team.js';
import { setTransport, listOutbox, retryEmail, redactBody } from '../src/outbox.js';

const BASE = 'http://test.local';
let db;
const opts = { baseUrl: BASE };

beforeEach(() => {
  resetClock();
  setTransport(null);
  db = openDb(':memory:');
  ensureSeeded(db);
});

const as = (email) => auth.signInAs(db, email).viewer;
const nina = () => as('nina@quill.example');
const omar = () => as('omar@quill.example');
const votesOf = (n) => db.prepare('SELECT COUNT(*) AS n FROM Vote v JOIN Post p ON p.id = v.post_id WHERE p.number = ?').get(n).n;
const postRow = (n) => db.prepare('SELECT * FROM Post WHERE number = ?').get(n);
const mail = (kind) => db.prepare('SELECT * FROM Notification WHERE kind = ? ORDER BY rowid').all(kind);
const events = (type) => db.prepare('SELECT * FROM Event WHERE type = ?').all(type).map((e) => ({ ...e, data: JSON.parse(e.data) }));
const expectError = (fn, status, message) =>
  assert.throws(fn, (e) => e.status === status && (message === undefined || e.message === message),
    `expected ${status} ${message ?? ''}`);
const voterEmails = (n) => db.prepare(
  'SELECT c.email FROM Vote v JOIN Post p ON p.id = v.post_id JOIN Customer c ON c.id = v.customer_id WHERE p.number = ? ORDER BY c.email'
).all(n).map((r) => r.email);

// ---------- Section 7: statuses ----------

test('status: Offline editing to In progress with a note emails each of its 22 voters once, with the note', () => {
  const voters = voterEmails(3);
  assert.equal(voters.length, 22);
  const r = team.changeStatus(db, 3, nina(), { status: 'in_progress', note: 'Work started this sprint.' }, opts);
  assert.equal(r.status, 'in_progress');
  assert.equal(r.emails, 22);
  const sent = mail('status_changed');
  assert.equal(sent.length, 22);
  assert.deepEqual(sent.map((m) => m.to_email).sort(), voters);
  for (const m of sent) {
    assert.equal(m.subject, 'In progress: Offline editing');
    assert.ok(m.body.includes('Work started this sprint.'));
    assert.ok(m.body.includes(`${BASE}/unsubscribe?email=`), 'R9: unsubscribe link');
    assert.equal(m.status, 'logged');
  }
  const p = postRow(3);
  assert.equal(p.status, 'in_progress');
  assert.equal(p.status_note, 'Work started this sprint.');
  const sc = db.prepare('SELECT * FROM StatusChange WHERE post_id = ? ORDER BY rowid DESC LIMIT 1').get(p.id);
  assert.equal(sc.from, 'planned');
  assert.equal(sc.to, 'in_progress');
  assert.equal(sc.note, 'Work started this sprint.');
  assert.match(sc.by, /^team:/);
  assert.equal(events('status_changed').length, 1);
});

test('status: subject uses the status label, e.g. "Planned: Dark theme please"', () => {
  team.changeStatus(db, 6, omar(), { status: 'planned' }, opts);
  const sent = mail('status_changed');
  assert.equal(sent.length, 3);
  assert.equal(sent[0].subject, 'Planned: Dark theme please');
  assert.equal(postRow(6).status_note, null);
});

test('status: voters who also follow get one email; followers who did not vote are included', () => {
  const kim = as('kim@example.com');
  posts.follow(db, 6, kim, true);
  const voter = db.prepare(
    'SELECT c.email FROM Vote v JOIN Customer c ON c.id = v.customer_id JOIN Post p ON p.id = v.post_id WHERE p.number = 6 LIMIT 1'
  ).get().email;
  posts.follow(db, 6, as(voter), true);
  const r = team.changeStatus(db, 6, nina(), { status: 'planned' }, opts);
  assert.equal(r.emails, 4);
  const to = mail('status_changed').map((m) => m.to_email);
  assert.equal(new Set(to).size, 4);
  assert.ok(to.includes('kim@example.com'));
});

test('status: unsubscribed customers are not emailed', () => {
  const voter = voterEmails(6)[0];
  auth.unsubscribe(db, voter);
  const r = team.changeStatus(db, 6, nina(), { status: 'planned' }, opts);
  assert.equal(r.emails, 2);
  assert.ok(!mail('status_changed').some((m) => m.to_email === voter));
});

test('status: declining without a note is refused; with a note it works', () => {
  expectError(() => team.changeStatus(db, 2, nina(), { status: 'declined' }, opts), 400, team.MSG.declineNeedsNote);
  expectError(() => team.changeStatus(db, 2, nina(), { status: 'declined', note: '   ' }, opts), 400, team.MSG.declineNeedsNote);
  assert.equal(postRow(2).status, 'under_review');
  assert.equal(mail('status_changed').length, 0);
  team.changeStatus(db, 2, nina(), { status: 'declined', note: 'Use PDF export instead.' }, opts);
  assert.equal(postRow(2).status, 'declined');
});

test('status: any status can move to any other, but not to itself; bad statuses are refused', () => {
  team.changeStatus(db, 5, nina(), { status: 'under_review' }, opts); // declined -> under review
  team.changeStatus(db, 5, nina(), { status: 'shipped' }, opts);
  team.changeStatus(db, 5, nina(), { status: 'planned' }, opts);
  assert.equal(postRow(5).status, 'planned');
  expectError(() => team.changeStatus(db, 5, nina(), { status: 'planned' }, opts), 409, 'This idea is already Planned.');
  expectError(() => team.changeStatus(db, 5, nina(), { status: 'done' }, opts), 400, team.MSG.badStatus);
});

test('status: only the team can change statuses', () => {
  expectError(() => team.changeStatus(db, 3, as('kim@example.com'), { status: 'shipped' }, opts), 403, team.MSG.statusTeamOnly);
  expectError(() => team.changeStatus(db, 3, auth.VISITOR, { status: 'shipped' }, opts), 401, team.MSG.statusTeamOnly);
});

test('status: StatusChange rows stay append-only (R10)', () => {
  team.changeStatus(db, 3, nina(), { status: 'shipped' }, opts);
  assert.throws(() => db.exec('DELETE FROM StatusChange'), /append-only/);
});

test('status: a failed email never blocks the change', () => {
  setTransport(() => { throw new Error('SMTP down'); });
  const r = team.changeStatus(db, 6, nina(), { status: 'planned', note: 'Soon.' }, opts);
  assert.equal(r.status, 'planned');
  assert.equal(postRow(6).status, 'planned');
  const sent = mail('status_changed');
  assert.equal(sent.length, 3);
  assert.ok(sent.every((m) => m.status === 'failed' && m.error === 'SMTP down'));
  setTransport(() => {});
  assert.equal(retryEmail(db, sent[0].id), true);
  assert.equal(db.prepare('SELECT status FROM Notification WHERE id = ?').get(sent[0].id).status, 'sent');
  assert.equal(retryEmail(db, sent[0].id), false, 'only failed emails can be retried');
});

// ---------- Section 6: merging ----------

test('merge: Dark theme please into Dark mode gives 50 votes, redirects, and emails its 3 voters', () => {
  const dupVoters = voterEmails(6);
  const r = team.mergePost(db, 6, omar(), { target: '1' }, opts);
  assert.equal(r.number, 1);
  assert.equal(r.votes, 50);
  assert.equal(r.votes_moved, 2);
  assert.equal(r.votes_already_counted, 1);
  assert.equal(votesOf(1), 50);
  assert.equal(votesOf(6), 0);
  assert.equal(postRow(6).merged_into_id, postRow(1).id);
  const view = posts.postView(db, 6, auth.VISITOR);
  assert.equal(view.redirected, true);
  assert.equal(view.post.number, 1);
  assert.equal(view.post.votes, 50);
  assert.ok(!posts.listPosts(db).some((p) => p.number === 6));
  const sent = mail('merged');
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map((m) => m.to_email).sort(), dupVoters);
  assert.ok(sent.every((m) => m.subject === 'Your vote moved to Dark mode'));
  assert.equal(events('post_merged').length, 1);
});

test('merge: comments and follows move to the target; "#1" is accepted as the target', () => {
  posts.addComment(db, 6, as('kim@example.com'), 'Same as dark mode really.', opts);
  posts.follow(db, 6, as('kim@example.com'), true);
  team.mergePost(db, 6, nina(), { target: '#1' }, opts);
  const view = posts.postView(db, 1, auth.VISITOR);
  assert.ok(view.comments.some((c) => c.body === 'Same as dark mode really.'));
  const kimFollows = db.prepare(
    'SELECT p.number FROM Follow f JOIN Post p ON p.id = f.post_id JOIN Customer c ON c.id = f.customer_id WHERE c.email = ?'
  ).all('kim@example.com').map((r) => r.number);
  assert.deepEqual(kimFollows, [1]);
});

test('merge: a merged post merged again sends votes to the final target (section 13)', () => {
  team.mergePost(db, 6, nina(), { target: '1' }, opts);
  // Merging into #6 follows its redirect to #1.
  const kim = as('kim@example.com');
  const created = posts.createPost(db, kim, { title: 'Night theme for the editor' });
  const r = team.mergePost(db, created.number, nina(), { target: '6' }, opts);
  assert.equal(r.number, 1);
  assert.equal(votesOf(1), 51);
  // Dark mode merged into Offline editing (contrived): #6 now redirects two hops to #3.
  team.mergePost(db, 1, nina(), { target: '3' }, opts);
  assert.equal(posts.postView(db, 6, auth.VISITOR).post.number, 3);
});

test('merge: refusals', () => {
  expectError(() => team.mergePost(db, 6, nina(), { target: '' }, opts), 400, team.MSG.chooseTarget);
  expectError(() => team.mergePost(db, 6, nina(), { target: '6' }, opts), 409, team.MSG.mergeSelf);
  expectError(() => team.mergePost(db, 6, nina(), { target: '99' }, opts), 404, team.MSG.targetNotFound);
  expectError(() => team.mergePost(db, 6, as('kim@example.com'), { target: '1' }, opts), 403, team.MSG.mergeTeamOnly);
  team.mergePost(db, 6, nina(), { target: '1' }, opts);
  expectError(() => team.mergePost(db, 6, nina(), { target: '2' }, opts), 409, 'This idea is already merged into #1 Dark mode.');
  team.setPostHidden(db, 2, nina(), true);
  expectError(() => team.mergePost(db, 3, nina(), { target: '2' }, opts), 409, team.MSG.mergeIntoHidden);
});

// ---------- R7: votes on behalf ----------

test('R7: Omar adds a vote for kim@example.com with a note; it counts and records who added it', () => {
  const r = team.addVoteOnBehalf(db, 1, omar(), { email: 'Kim@Example.com', note: 'Asked on a support call' });
  assert.equal(r.votes, 49);
  const voters = posts.listVoters(db, 1, nina());
  const kim = voters.find((v) => v.email === 'kim@example.com');
  assert.equal(kim.added_by, 'Omar Ali');
  assert.equal(kim.note, 'Asked on a support call');
  expectError(() => team.addVoteOnBehalf(db, 1, omar(), { email: 'kim@example.com', note: 'Again' }), 409, 'Kim already voted for this idea.');
  assert.equal(events('vote_added_on_behalf').length, 1);
});

test('R7 / section 13: voting on behalf of Ana, who already voted, is refused with her name', () => {
  expectError(() => team.addVoteOnBehalf(db, 2, nina(), { email: 'ana@acmebooks.example', note: 'Sales call' }), 409,
    'Ana already voted for this idea.');
});

test('R7: creates the customer if needed, matched to an account by domain', () => {
  const r = team.addVoteOnBehalf(db, 2, nina(), { email: 'new.person@harborstudio.example', note: 'Trade show', name: 'Pat Doe' });
  assert.equal(r.votes, 32);
  const c = db.prepare('SELECT c.*, a.company FROM Customer c LEFT JOIN Account a ON a.id = c.account_id WHERE email = ?')
    .get('new.person@harborstudio.example');
  assert.equal(c.name, 'Pat Doe');
  assert.equal(c.company, 'Harbor Studio');
  expectError(() => team.addVoteOnBehalf(db, 2, nina(), { email: 'new.person@harborstudio.example', note: 'x' }), 409,
    'Pat already voted for this idea.');
});

test('R7: refusals (customers, no note, bad or team email, closed ideas)', () => {
  expectError(() => team.addVoteOnBehalf(db, 1, as('ben@bluebird.example'), { email: 'kim@example.com', note: 'x' }), 403, team.MSG.behalfTeamOnly);
  expectError(() => team.addVoteOnBehalf(db, 1, omar(), { email: 'kim@example.com', note: ' ' }), 400, team.MSG.behalfNote);
  expectError(() => team.addVoteOnBehalf(db, 1, omar(), { email: 'not-an-email', note: 'x' }), 400, team.MSG.behalfEmail);
  expectError(() => team.addVoteOnBehalf(db, 1, omar(), { email: 'nina@quill.example', note: 'x' }), 400, team.MSG.behalfTeamEmail);
  expectError(() => team.addVoteOnBehalf(db, 5, omar(), { email: 'kim@example.com', note: 'x' }), 409, 'This idea is closed to new votes.');
  assert.equal(votesOf(1), 48);
});

test('R7: a customer can remove a vote added on their behalf', () => {
  team.addVoteOnBehalf(db, 1, omar(), { email: 'kim@example.com', note: 'Call' });
  const r = posts.unvote(db, 1, as('kim@example.com'));
  assert.equal(r.votes, 48);
});

// ---------- R8: internal comments and hiding ----------

test('R8: team members write internal comments; customers never see them and are refused', () => {
  team.addInternalComment(db, 1, omar(), 'Big customer asked again.');
  assert.ok(posts.listInternalComments(db, 1, nina()).some((c) => c.body === 'Big customer asked again.'));
  const kimView = posts.postView(db, 1, as('kim@example.com'));
  assert.equal(kimView.team, undefined);
  assert.ok(!JSON.stringify(kimView).includes('Big customer asked again.'));
  expectError(() => posts.listInternalComments(db, 1, as('kim@example.com')), 403);
  expectError(() => team.addInternalComment(db, 1, as('kim@example.com'), 'hi'), 403, team.MSG.internalWriteTeamOnly);
  expectError(() => team.addInternalComment(db, 1, omar(), '  '), 400);
});

test('R8: internal comments never email followers', () => {
  posts.follow(db, 1, as('kim@example.com'), true);
  team.addInternalComment(db, 1, nina(), 'Internal only.');
  assert.equal(mail('comment').length, 0);
});

test('R8: admins hide and unhide posts; hidden posts leave the board but stay in admin', () => {
  team.setPostHidden(db, 6, nina(), true);
  assert.ok(!posts.listPosts(db).some((p) => p.number === 6));
  expectError(() => posts.postView(db, 6, as('kim@example.com')), 404);
  assert.equal(posts.postView(db, 6, omar()).post.hidden, true);
  assert.deepEqual(team.hiddenItems(db, omar()).posts.map((p) => p.number), [6]);
  assert.ok(team.adminPosts(db, omar()).some((p) => p.number === 6 && p.hidden));
  expectError(() => team.setPostHidden(db, 6, nina(), true), 409);
  team.setPostHidden(db, 6, nina(), false);
  assert.ok(posts.listPosts(db).some((p) => p.number === 6));
});

test('R8: only admins can hide; members and customers are refused', () => {
  expectError(() => team.setPostHidden(db, 6, omar(), true), 403, team.MSG.hideAdminOnly);
  expectError(() => team.setPostHidden(db, 6, as('kim@example.com'), true), 403, team.MSG.hideAdminOnly);
  const c = db.prepare('SELECT id FROM Comment WHERE internal = 0 LIMIT 1').get();
  expectError(() => team.setCommentHidden(db, c.id, omar(), true), 403, team.MSG.hideAdminOnly);
});

test('R8: hidden comments disappear from the board and stay visible to the team', () => {
  const c = db.prepare('SELECT id FROM Comment WHERE internal = 0 LIMIT 1').get();
  assert.equal(posts.listPosts(db).find((p) => p.number === 2).comments, 1);
  team.setCommentHidden(db, c.id, nina(), true);
  assert.equal(posts.postView(db, 2, auth.VISITOR).comments.length, 0);
  assert.equal(posts.listPosts(db).find((p) => p.number === 2).comments, 0);
  const teamView = posts.postView(db, 2, omar());
  assert.equal(teamView.comments.length, 1);
  assert.equal(teamView.comments[0].hidden, true);
  assert.equal(team.hiddenItems(db, omar()).comments.length, 1);
  team.setCommentHidden(db, c.id, nina(), false);
  assert.equal(posts.postView(db, 2, auth.VISITOR).comments.length, 1);
  expectError(() => team.setCommentHidden(db, 'com_nope', nina(), true), 404, team.MSG.commentNotFound);
});

// ---------- Section 10: comment emails ----------

test('section 10: a new comment emails followers except the commenter', () => {
  const kim = as('kim@example.com');
  const ben = as('ben@bluebird.example');
  posts.follow(db, 2, kim, true);
  posts.follow(db, 2, ben, true);
  const r = posts.addComment(db, 2, kim, 'We need this for our publisher.', opts);
  assert.equal(r.emails, 1);
  const sent = mail('comment');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to_email, 'ben@bluebird.example');
  assert.equal(sent[0].subject, 'New comment on Export to Word');
  assert.ok(sent[0].body.includes('We need this for our publisher.'));
  posts.addComment(db, 2, nina(), 'Thanks, noted.', opts);
  assert.equal(mail('comment').length, 3, 'a team comment emails both followers');
});

// ---------- Admin data and outbox ----------

test('admin list: all unmerged posts with votes, sortable', () => {
  assert.deepEqual(team.adminPosts(db, omar()).map((p) => p.number), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(team.adminPosts(db, omar(), { sort: 'title' }).map((p) => p.title)[0], 'Comment mentions');
  team.mergePost(db, 6, nina(), { target: '1' }, opts);
  assert.ok(!team.adminPosts(db, omar()).some((p) => p.number === 6));
  assert.deepEqual(team.mergedPosts(db, omar()), [{ number: 6, title: 'Dark theme please', into_number: 1, into_title: 'Dark mode' }]);
  expectError(() => team.adminPosts(db, as('kim@example.com')), 403);
});

test('outbox: filter by kind, and sign-in links are redacted for the admin screen', () => {
  auth.requestSignIn(db, 'kim@example.com', opts);
  team.changeStatus(db, 6, nina(), { status: 'planned' }, opts);
  assert.equal(listOutbox(db, { kind: 'status_changed' }).length, 3);
  assert.equal(listOutbox(db, { kind: 'sign_in' }).length, 1);
  const body = redactBody(listOutbox(db, { kind: 'sign_in' })[0].body);
  assert.ok(body.includes('/signin/verify?token=[hidden]'));
  assert.ok(!/token=[A-Za-z0-9_-]{20,}/.test(body));
});

test('migration: a Phase 1 database gains Vote.note and Comment.hidden', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fr-migrate-'));
  const file = join(dir, 'phase1.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE Vote (post_id TEXT NOT NULL, customer_id TEXT NOT NULL, created_at TEXT NOT NULL,
      added_by_team_id TEXT, PRIMARY KEY (post_id, customer_id));
      CREATE TABLE Comment (id TEXT PRIMARY KEY, post_id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL,
      internal INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`);
    old.close();
    const migrated = openDb(file);
    const cols = (t) => migrated.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    assert.ok(cols('Vote').includes('note'));
    assert.ok(cols('Comment').includes('hidden'));
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
