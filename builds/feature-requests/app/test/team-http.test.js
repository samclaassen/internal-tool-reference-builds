import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, ensureSeeded } from '../src/db.js';
import { createApp } from '../src/app.js';
import { resetClock } from '../src/clock.js';
import { setTransport } from '../src/outbox.js';

// Phase 2 acceptance checks (section 15), driven over HTTP like a browser or script would.

let server, base;

before(async () => {
  const db = openDb(':memory:');
  ensureSeeded(db);
  server = http.createServer(createApp({ db, dev: true }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(async () => {
  setTransport(null);
  await fetch(`${base}/dev/reset`, { method: 'POST', headers: { Accept: 'application/json' } });
  resetClock();
});

function client() {
  let cookie = '';
  return async (path, { method = 'GET', form, json = false } = {}) => {
    const headers = { Cookie: cookie };
    if (json) headers.Accept = 'application/json';
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      const jar = Object.fromEntries(cookie.split('; ').filter(Boolean).map((p) => p.split('=')));
      if (value === '') delete jar[name]; else jar[name] = value;
      cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const text = await res.text();
    return { status: res.status, text, location: res.headers.get('location'), json: () => JSON.parse(text) };
  };
}

async function signedIn(email) {
  const c = client();
  const r = await c('/dev/login-as', { method: 'POST', form: { email }, json: true });
  assert.equal(r.status, 200);
  return c;
}

async function outbox(kind) {
  const r = await fetch(`${base}/dev/outbox`, { headers: { Accept: 'application/json' } });
  return (await r.json()).outbox.filter((n) => !kind || n.kind === kind);
}

const flashText = (html) => (html.match(/data-testid="flash"[^>]*>([^<]*)</) || [])[1];

test('acceptance: merging Dark theme please into Dark mode gives 50 votes, redirects, and emails its 3 voters', async () => {
  const nina = await signedIn('nina@quill.example');
  const before6 = (await nina('/api/posts/6/voters')).json().voters.map((v) => v.email).sort();
  assert.equal(before6.length, 3);
  const page = await nina('/ideas/6');
  assert.match(page.text, /data-testid="merge-form"/);
  assert.match(page.text, /data-testid="merge-target"/);

  const r = await nina('/ideas/6/merge', { method: 'POST', form: { target: '1' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/ideas/1');
  const landed = await nina('/ideas/1');
  assert.match(flashText(landed.text), /Merged #6 into #1 Dark mode, which now has 50 votes\. Emailed 3 voters/);
  assert.match(landed.text, /data-testid="vote-count">50</);
  assert.match(landed.text, /data-testid="merged-from"/);

  const visitor = client();
  const dup = await visitor('/ideas/6');
  assert.equal(dup.status, 303);
  assert.equal(dup.location, '/ideas/1');
  const board = await visitor('/ideas');
  assert.match(board.text, /data-testid="post-1"[\s\S]*?data-testid="vote-count">50</);
  assert.ok(!board.text.includes('data-testid="post-6"'));

  const sent = await outbox('merged');
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map((n) => n.to_email).sort(), before6);
  assert.ok(sent.every((n) => n.subject === 'Your vote moved to Dark mode'));
});

test('acceptance: merging from the Admin screen works the same way', async () => {
  const omar = await signedIn('omar@quill.example');
  const admin = await omar('/admin');
  assert.match(admin.text, /data-testid="admin-merge-form"/);
  assert.match(admin.text, /data-testid="merge-source"/);
  const r = await omar('/admin/merge', { method: 'POST', form: { from: 'admin', post: '6', target: '1' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin');
  const after = await omar('/admin');
  assert.match(after.text, /data-testid="admin-post-row-1"[\s\S]*?data-testid="admin-post-votes">50</);
  assert.match(after.text, /data-testid="merged-row-6"/);
});

test('acceptance: moving Offline editing to In progress with a note emails each of its 22 voters once, with the note', async () => {
  const nina = await signedIn('nina@quill.example');
  const voters = (await nina('/api/posts/3/voters')).json().voters.map((v) => v.email).sort();
  assert.equal(voters.length, 22);
  const page = await nina('/ideas/3');
  assert.match(page.text, /data-testid="status-select"/);
  assert.match(page.text, /data-testid="status-note-input"/);
  const r = await nina('/ideas/3/status', { method: 'POST', form: { status: 'in_progress', note: 'We started building offline sync.' } });
  assert.equal(r.status, 303);
  const landed = await nina('/ideas/3');
  assert.equal(flashText(landed.text), 'Offline editing is now In progress. Emailed 22 voters and followers.');
  assert.match(landed.text, /data-testid="post-status">In progress</);
  assert.match(landed.text, /data-testid="status-note"[\s\S]*?We started building offline sync\./);
  const sent = await outbox('status_changed');
  assert.equal(sent.length, 22);
  assert.deepEqual(sent.map((n) => n.to_email).sort(), voters);
  assert.ok(sent.every((n) => n.subject === 'In progress: Offline editing' && n.body.includes('We started building offline sync.')));
  // Public visitors see the new status and note too.
  const pub = await client()('/ideas/3');
  assert.match(pub.text, /We started building offline sync\./);
});

test('acceptance: declining a post without a note is refused, on screen and by direct request', async () => {
  const nina = await signedIn('nina@quill.example');
  const direct = await nina('/ideas/2/status', { method: 'POST', form: { status: 'declined', note: '' }, json: true });
  assert.equal(direct.status, 400);
  assert.deepEqual(direct.json(), { error: 'Declining an idea requires a public note explaining why.' });
  const form = await nina('/ideas/2/status', { method: 'POST', form: { status: 'declined' } });
  assert.equal(form.status, 400);
  assert.equal(flashText(form.text), 'Declining an idea requires a public note explaining why.');
  const admin = await nina('/admin/status', { method: 'POST', form: { from: 'admin', post: '2', status: 'declined' } });
  assert.equal(admin.status, 400);
  assert.equal(flashText(admin.text), 'Declining an idea requires a public note explaining why.');
  assert.match(admin.text, /data-testid="admin-posts"/, 'the admin screen is shown with the refusal');
  assert.equal((await nina('/api/posts/2')).json().post.status, 'under_review');
  assert.equal((await outbox('status_changed')).length, 0);
});

test('acceptance: Omar votes on behalf of Kim on Dark mode; "added by Omar Ali"; adding again is refused', async () => {
  const omar = await signedIn('omar@quill.example');
  const page = await omar('/ideas/1');
  for (const id of ['behalf-email', 'behalf-note', 'behalf-submit']) assert.match(page.text, new RegExp(`data-testid="${id}"`));
  const r = await omar('/ideas/1/votes-on-behalf', { method: 'POST', form: { email: 'kim@example.com', note: 'Asked on a support call' } });
  assert.equal(r.status, 303);
  const landed = await omar('/ideas/1');
  assert.match(landed.text, /data-testid="vote-count">49</);
  const row = landed.text.match(/<tr data-testid="voter-row">(?:(?!<\/tr>)[\s\S])*kim@example\.com[\s\S]*?<\/tr>/);
  assert.ok(row, 'Kim is in the voters list');
  assert.match(row[0], /data-testid="voter-added-by">added by Omar Ali</);
  assert.match(row[0], /data-testid="voter-note">Asked on a support call</);

  const again = await omar('/ideas/1/votes-on-behalf', { method: 'POST', form: { email: 'kim@example.com', note: 'Asked on a support call' } });
  assert.equal(again.status, 409);
  assert.equal(flashText(again.text), 'Kim already voted for this idea.');
  const againJson = await omar('/ideas/1/votes-on-behalf', { method: 'POST', form: { email: 'kim@example.com', note: 'x' }, json: true });
  assert.equal(againJson.status, 409);
  assert.deepEqual(againJson.json(), { error: 'Kim already voted for this idea.' });
  const voters = (await omar('/api/posts/1/voters')).json().voters;
  assert.equal(voters.length, 49);
  assert.equal(voters.find((v) => v.email === 'kim@example.com').added_by, 'Omar Ali');
});

test('acceptance: signed in as Kim, internal comments and voters are not visible, and direct requests are refused', async () => {
  const omar = await signedIn('omar@quill.example');
  await omar('/ideas/1/internal-comments', { method: 'POST', form: { body: 'Secret roadmap detail.' } });
  const kim = await signedIn('kim@example.com');
  const page = await kim('/ideas/1');
  assert.equal(page.status, 200);
  const main = page.text.slice(page.text.indexOf('<main>'));
  assert.ok(!main.includes('Secret roadmap detail.'));
  for (const id of ['team-panel', 'voters', 'internal-comments', 'status-form', 'merge-form', 'behalf-form']) {
    assert.ok(!main.includes(`data-testid="${id}"`), `no ${id}`);
  }
  assert.equal((await kim('/api/posts/1/voters')).status, 403);
  assert.equal((await kim('/api/posts/1/internal-comments')).status, 403);
  assert.equal((await kim('/ideas/1/voters', { json: true })).status, 403);
  assert.equal((await kim('/ideas/2/internal-comments', { json: true })).status, 403);
  // Team actions are refused too.
  const status = await kim('/ideas/1/status', { method: 'POST', form: { status: 'shipped' }, json: true });
  assert.equal(status.status, 403);
  assert.deepEqual(status.json(), { error: 'Only the team can change statuses.' });
  const merge = await kim('/ideas/6/merge', { method: 'POST', form: { target: '1' } });
  assert.equal(merge.status, 403);
  assert.equal(flashText(merge.text), 'Only the team can merge ideas.');
  assert.equal((await kim('/ideas/1/internal-comments', { method: 'POST', form: { body: 'hi' }, json: true })).status, 403);
  assert.equal((await kim('/ideas/1/votes-on-behalf', { method: 'POST', form: { email: 'x@y.example', note: 'n' }, json: true })).status, 403);
  assert.equal((await kim('/admin/outbox', { json: true })).status, 403);
  assert.equal((await client()('/ideas/1/status', { method: 'POST', form: { status: 'shipped' }, json: true })).status, 401);
});

test('internal comments: added from the post page and shown only in the team panel', async () => {
  const omar = await signedIn('omar@quill.example');
  const r = await omar('/ideas/2/internal-comments', { method: 'POST', form: { body: 'Acme renewal depends on this.' } });
  assert.equal(r.status, 303);
  const page = await omar('/ideas/2');
  assert.equal(flashText(page.text), 'Internal comment added.');
  assert.match(page.text, /data-testid="internal-comments">[\s\S]*Acme renewal depends on this\./);
  const pub = await client()('/ideas/2');
  assert.ok(!pub.text.includes('Acme renewal depends on this.'));
});

test('hiding: Nina hides a post and a comment; they leave the board and appear under Hidden items', async () => {
  const nina = await signedIn('nina@quill.example');
  const page = await nina('/ideas/6');
  assert.match(page.text, /data-testid="hide-post-button"/);
  assert.equal((await nina('/ideas/6/hide', { method: 'POST', form: {} })).status, 303);
  const pub = client();
  assert.ok(!(await pub('/ideas')).text.includes('data-testid="post-6"'));
  assert.equal((await pub('/ideas/6')).status, 404);

  const comments = (await nina('/api/posts/2')).json().comments;
  const publicId = comments[0].id;
  assert.equal((await nina(`/comments/${publicId}/hide`, { method: 'POST', form: {} })).status, 303);
  const post2 = await pub('/ideas/2');
  assert.ok(!post2.text.includes('data-testid="comment"'));

  const admin = await nina('/admin');
  assert.match(admin.text, /data-testid="hidden-items"/);
  assert.match(admin.text, /data-testid="hidden-post-6"/);
  assert.match(admin.text, new RegExp(`data-testid="hidden-comment-${publicId}"`));

  const unhide = await nina(`/comments/${publicId}/unhide`, { method: 'POST', form: { from: 'admin' } });
  assert.equal(unhide.location, '/admin');
  assert.match((await pub('/ideas/2')).text, /data-testid="comment"/);
});

test('hiding: team members (not admins) are refused with the message on screen', async () => {
  const omar = await signedIn('omar@quill.example');
  const page = await omar('/ideas/6');
  assert.ok(!page.text.includes('data-testid="hide-post-button"'));
  const r = await omar('/ideas/6/hide', { method: 'POST', form: {} });
  assert.equal(r.status, 403);
  assert.equal(flashText(r.text), 'Only admins can hide or unhide posts and comments.');
});

test('section 10: a comment emails followers except the commenter', async () => {
  const ben = await signedIn('ben@bluebird.example');
  await ben('/ideas/2/follow', { method: 'POST', form: {} });
  const kim = await signedIn('kim@example.com');
  await kim('/ideas/2/follow', { method: 'POST', form: {} });
  await kim('/ideas/2/comments', { method: 'POST', form: { body: 'Please, we need this.' } });
  const sent = await outbox('comment');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to_email, 'ben@bluebird.example');
  assert.equal(sent[0].subject, 'New comment on Export to Word');
});

test('Outbox screen: admins see rows with to, subject, kind and status; sign-in links are hidden; members are refused', async () => {
  await client()('/signin', { method: 'POST', form: { email: 'kim@example.com' } });
  const nina = await signedIn('nina@quill.example');
  await nina('/ideas/6/status', { method: 'POST', form: { status: 'planned', note: 'Folding into dark mode work.' } });
  const page = await nina('/admin/outbox');
  assert.equal(page.status, 200);
  const rows = page.text.match(/data-testid="admin-outbox-row"/g) || [];
  assert.equal(rows.length, 4);
  assert.match(page.text, /data-testid="outbox-subject">Planned: Dark theme please</);
  assert.match(page.text, /data-testid="outbox-subject">Your sign-in link for Quill ideas</);
  assert.match(page.text, /token=\[hidden\]/);
  assert.ok(!/token=[A-Za-z0-9_-]{20,}/.test(page.text));
  const filtered = await nina('/admin/outbox?kind=status_changed');
  assert.equal((filtered.text.match(/data-testid="admin-outbox-row"/g) || []).length, 3);
  const api = await nina('/api/admin/outbox', { json: true });
  assert.equal(api.json().outbox.length, 4);

  const omar = await signedIn('omar@quill.example');
  const refused = await omar('/admin/outbox');
  assert.equal(refused.status, 403);
  assert.equal(flashText(refused.text), 'Only admins can see the outbox.');
});

test('Outbox screen: failed emails show the error and can be retried', async () => {
  setTransport(() => { throw new Error('Provider unavailable'); });
  const nina = await signedIn('nina@quill.example');
  const r = await nina('/ideas/6/status', { method: 'POST', form: { status: 'planned' }, json: true });
  assert.equal(r.status, 200, 'a failed email never blocks the status change');
  const page = await nina('/admin/outbox?status=failed');
  assert.equal((page.text.match(/data-testid="admin-outbox-row"/g) || []).length, 3);
  assert.match(page.text, /data-testid="outbox-error">Provider unavailable</);
  const id = page.text.match(/action="\/admin\/outbox\/([A-Za-z0-9_]+)\/retry"/)[1];
  setTransport(() => {});
  const retry = await nina(`/admin/outbox/${id}/retry`, { method: 'POST', form: {}, json: true });
  assert.equal(retry.status, 200);
  assert.equal(retry.json().status, 'sent');
});

test('Admin screen: sortable list of posts with votes, and team-only', async () => {
  const omar = await signedIn('omar@quill.example');
  const page = await omar('/admin?sort=title');
  const order = [...page.text.matchAll(/data-testid="admin-post-row-(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(order, [4, 1, 6, 2, 5, 3]);
  const byVotes = await omar('/admin');
  assert.deepEqual([...byVotes.text.matchAll(/data-testid="admin-post-row-(\d+)"/g)].map((m) => Number(m[1])), [1, 2, 3, 4, 5, 6]);
  const kim = await signedIn('kim@example.com');
  assert.equal((await kim('/admin')).status, 403);
  assert.equal((await kim('/api/admin/posts')).status, 403);
});
