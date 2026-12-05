// Section 12: the /kb Slack command (signature check, person lookup, help, search, post) and account linking.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startApp, textOf } from './helpers.js';
import { slackSignature, verifySlackRequest, excerpt, slackEscape } from '../src/slack.js';

const SECRET = 'dev-signing-secret';
const NOW_MS = Date.parse('2026-10-14T13:00:00Z'); // the seed clock: Wed 14 Oct 2026, 09:00 New York
const NOW_S = NOW_MS / 1000;
const BODY = 'token=x&team_id=T0DEV&channel_id=C0DEV&user_id=U0JO&command=%2Fkb&text=vpn+not+working&response_url=https%3A%2F%2Fhooks.slack.com%2Fx';

// ---------- the signature check (pure) ----------

test('signature: a valid signature passes', () => {
  const ts = String(NOW_S);
  const signature = slackSignature(SECRET, ts, BODY);
  assert.match(signature, /^v0=[0-9a-f]{64}$/);
  assert.equal(verifySlackRequest({ secret: SECRET, timestamp: ts, signature, rawBody: BODY, nowMs: NOW_MS }), true);
  // 4 minutes 59 seconds either way is still within 5 minutes.
  const near = String(NOW_S - 299);
  assert.equal(verifySlackRequest({ secret: SECRET, timestamp: near, signature: slackSignature(SECRET, near, BODY), rawBody: BODY, nowMs: NOW_MS }), true);
});

test('signature: a wrong signature fails', () => {
  const ts = String(NOW_S);
  const check = (signature, rawBody = BODY, secret = SECRET) => verifySlackRequest({ secret, timestamp: ts, signature, rawBody, nowMs: NOW_MS });
  assert.equal(check(slackSignature('another-secret', ts, BODY)), false);
  assert.equal(check(slackSignature(SECRET, ts, BODY), BODY.replace('vpn', 'vpm')), false); // body changed
  assert.equal(check(slackSignature(SECRET, ts, BODY).slice(0, -1)), false); // different length
  assert.equal(check(slackSignature(SECRET, ts, BODY).toUpperCase()), false);
  assert.equal(check(''), false);
  assert.equal(verifySlackRequest({ secret: SECRET, timestamp: ts, signature: undefined, rawBody: BODY, nowMs: NOW_MS }), false);
  assert.equal(check(slackSignature(SECRET, ts, BODY), BODY, null), false); // no signing secret configured
});

test('signature: an old timestamp fails, even when correctly signed', () => {
  for (const ts of [String(NOW_S - 600), String(NOW_S - 301), String(NOW_S + 301)]) {
    assert.equal(verifySlackRequest({ secret: SECRET, timestamp: ts, signature: slackSignature(SECRET, ts, BODY), rawBody: BODY, nowMs: NOW_MS }), false, ts);
  }
  for (const ts of ['', 'abc', `${NOW_S}.5`, undefined]) {
    assert.equal(verifySlackRequest({ secret: SECRET, timestamp: ts, signature: slackSignature(SECRET, String(ts), BODY), rawBody: BODY, nowMs: NOW_MS }), false, String(ts));
  }
});

test('excerpt: the first 300 characters, cut at a space, with "…"; escaping for Slack', () => {
  assert.equal(excerpt('Short\nbody.'), 'Short body.');
  const long = `${'word '.repeat(70)}end`; // 353 characters
  const cut = excerpt(long);
  assert.ok(cut.endsWith('word…'));
  assert.ok([...cut].length <= 301);
  assert.equal(excerpt('x'.repeat(400)), `${'x'.repeat(300)}…`);
  assert.equal(slackEscape('<!channel> & <@U0BEN>'), '&lt;!channel&gt; &amp; &lt;@U0BEN&gt;');
});

// ---------- over HTTP ----------

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
beforeEach(async () => { await app.client().post('/dev/reset', { back: '/' }); });

const logRows = () => app.db.prepare('SELECT COUNT(*) AS n FROM search_log').get().n;

/** A request as Slack sends it. */
async function slack(fields, { secret = SECRET, ageSeconds = 0, signature } = {}) {
  const rawBody = new URLSearchParams({ command: '/kb', team_id: 'T0DEV', channel_id: 'C0DEV', response_url: 'https://hooks.slack.com/x', ...fields }).toString();
  const ts = String(Math.floor(app.clock.nowMs() / 1000) - ageSeconds);
  const res = await fetch(`${app.base}/api/slack/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': ts, 'x-slack-signature': signature ?? slackSignature(secret, ts, rawBody) },
    body: rawBody,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, type: res.headers.get('content-type') };
}

test('HTTP: a valid signature gets 200 JSON and writes one SearchLog row', async () => {
  const before = logRows();
  const r = await slack({ user_id: 'U0JO', text: 'vpn not working' });
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/json/);
  assert.equal(r.json.response_type, 'ephemeral');
  assert.match(r.json.text, /^1 card matches "vpn not working":\nKB-101 How do I connect to the VPN\? · Verified · http/);
  assert.equal(logRows(), before + 1);
  assert.deepEqual({ ...app.db.prepare('SELECT query, result_count FROM search_log ORDER BY created_at DESC, rowid DESC LIMIT 1').get() }, { query: 'vpn not working', result_count: 1 });
});

test('HTTP: a wrong signature gets 401 and does nothing (no SearchLog row)', async () => {
  const before = logRows();
  for (const opts of [{ secret: 'not-the-secret' }, { signature: 'v0=deadbeef' }, { signature: '' }]) {
    const r = await slack({ user_id: 'U0JO', text: 'payroll date' }, opts);
    assert.equal(r.status, 401);
    assert.equal(r.text, 'Unauthorized');
  }
  // No signature headers at all.
  const bare = await fetch(`${app.base}/api/slack/command`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'user_id=U0JO&text=payroll+date' });
  assert.equal(bare.status, 401);
  assert.equal(logRows(), before);
});

test('HTTP: an old timestamp gets 401 and does nothing (no SearchLog row)', async () => {
  const before = logRows();
  assert.equal((await slack({ user_id: 'U0JO', text: 'payroll date' }, { ageSeconds: 600 })).status, 401);
  assert.equal((await slack({ user_id: 'U0JO', text: 'payroll date' }, { ageSeconds: 301 })).status, 401);
  assert.equal((await slack({ user_id: 'U0JO', text: 'payroll date' }, { ageSeconds: -301 })).status, 401);
  assert.equal((await slack({ user_id: 'U0JO', text: 'payroll date' }, { ageSeconds: 290 })).status, 200);
  assert.equal(logRows(), before + 1);
});

test('person lookup: unknown, missing and inactive Slack users get the "isn\'t linked" reply and nothing is logged', async () => {
  const before = logRows();
  const notLinked = "Your Slack account isn't linked to the knowledge base. Ask an admin to link it in Admin → People.";
  app.db.prepare("UPDATE person SET active = 0 WHERE email = 'tom@pinecrest.example'").run();
  for (const fields of [{ user_id: 'U0NOBODY', text: 'vpn' }, { text: 'vpn' }, { user_id: 'U0TOM', text: 'vpn' }, { user_id: 'u0jo', text: 'vpn' }]) {
    const r = await slack(fields);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { response_type: 'ephemeral', text: notLinked });
  }
  assert.equal(logRows(), before);
});

test('help: empty text or "help" gets the usage text, ephemeral, and is not logged', async () => {
  const before = logRows();
  for (const text of ['', '   ', 'help', 'HELP', ' Help ']) {
    const r = await slack({ user_id: 'U0JO', text });
    assert.deepEqual(r.json, { response_type: 'ephemeral', text: 'Try /kb how do I connect to the VPN, or /kb post KB-101.' });
  }
  const noTerms = await slack({ user_id: 'U0JO', text: 'the and of' });
  assert.deepEqual(noTerms.json, { response_type: 'ephemeral', text: 'Type a word to search for.' });
  assert.equal(logRows(), before);
});

test('search: plural header, at most 3 lines, Unverified shown, R2 for hidden collections, logged with the count', async () => {
  const r = await slack({ user_id: 'U0JO', text: 'laptop' });
  const lines = r.json.text.split('\n');
  assert.equal(lines[0], '3 cards match "laptop":');
  assert.equal(lines.length, 4);
  assert.match(lines[1], /^KB-102 How do I reset my laptop password\? · Verified · /);
  assert.match(lines[2], /^KB-101 /);
  assert.match(lines[3], /^KB-112 How do I set up two-factor sign-in\? · Unverified · /);
  // Jo can't see Sales playbook: logged with 0 results (section 14).
  const d = await slack({ user_id: 'U0JO', text: 'discount' });
  assert.equal(d.json.text, 'No cards match "discount".');
  const lee = await slack({ user_id: 'U0LEE', text: 'discount' });
  assert.match(lee.json.text, /^1 card matches "discount":\nKB-107 What discount can we offer on annual plans\? · Verified · /);
  const rows = app.db.prepare("SELECT result_count FROM search_log WHERE query = 'discount' ORDER BY rowid").all().map((x) => x.result_count);
  assert.deepEqual(rows, [0, 1]);
  // The query is echoed as typed, escaped for Slack.
  const odd = await slack({ user_id: 'U0JO', text: 'zebra <!channel>' });
  assert.equal(odd.json.text, 'No cards match "zebra &lt;!channel&gt;".');
});

test('post: KB-101, 101 and kb-101 post in_channel with four lines; drafts, archived, hidden and unknown cards are "not found"', async () => {
  for (const text of ['post KB-101', 'post 101', 'POST kb-101', 'Post  KB-101']) {
    const r = await slack({ user_id: 'U0JO', text });
    assert.equal(r.json.response_type, 'in_channel', text);
    const lines = r.json.text.split('\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], 'KB-101 How do I connect to the VPN?');
    assert.equal(lines[1], 'Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027');
    assert.equal(lines[3], 'http://localhost:3000/cards/101');
  }
  const unverified = await slack({ user_id: 'U0JO', text: 'post KB-103' });
  assert.equal(unverified.json.text.split('\n')[1], 'Review was due Sun 4 Oct.');
  // Ana edits People & Policies, but a draft is never posted.
  assert.deepEqual((await slack({ user_id: 'U0ANA', text: 'post KB-110' })).json, { response_type: 'ephemeral', text: 'No card KB-110 found.' });
  assert.deepEqual((await slack({ user_id: 'U0BEN', text: 'post KB-111' })).json, { response_type: 'ephemeral', text: 'No card KB-111 found.' });
  assert.deepEqual((await slack({ user_id: 'U0JO', text: 'post KB-150' })).json, { response_type: 'ephemeral', text: 'No card KB-150 found.' });
  // Hidden from Jo: not found, so the reply doesn't reveal it exists (R2).
  assert.deepEqual((await slack({ user_id: 'U0JO', text: 'post KB-107' })).json, { response_type: 'ephemeral', text: 'No card KB-107 found.' });
  // Visible to Ana, but Finance isn't visible to everyone.
  assert.deepEqual((await slack({ user_id: 'U0ANA', text: 'post 108' })).json, { response_type: 'ephemeral', text: "KB-108 is in a collection not everyone can see, so it can't be posted to a channel." });
  // Posting is not a search.
  const before = logRows();
  await slack({ user_id: 'U0JO', text: 'post KB-101' });
  assert.equal(logRows(), before);
});

test('post: a long body is cut at a space with "…", and Slack control characters in cards are escaped', async () => {
  const long = `<!channel> Read this & that. ${'Every sentence here adds a few more words. '.repeat(10)}`;
  app.db.prepare('UPDATE card SET body = ? WHERE number = 101').run(long);
  const r = await slack({ user_id: 'U0JO', text: 'post KB-101' });
  const lines = r.json.text.split('\n');
  assert.equal(lines.length, 4);
  assert.ok(lines[2].startsWith('&lt;!channel&gt; Read this &amp; that. Every sentence'));
  assert.ok(lines[2].endsWith('…'));
  assert.doesNotMatch(lines[2], /<!channel>/);
  assert.doesNotMatch(lines[2], / …$/);
});

test('the endpoint only accepts POST and runs before sign-in', async () => {
  const r = await fetch(`${app.base}/api/slack/command`);
  assert.equal(r.status, 405);
});

// ---------- Link Slack accounts (setup step 3) ----------

test('Link Slack accounts: no token gives the message; non-admins are refused', async () => {
  const jo = app.client();
  await jo.signInAs('jo@pinecrest.example');
  assert.equal((await jo.post('/admin/people/link-slack', {})).status, 403);
  const dana = app.client();
  await dana.signInAs('dana@pinecrest.example');
  const r = await dana.post('/admin/people/link-slack', {}, { headers: { accept: 'application/json' } });
  assert.deepEqual([r.status, JSON.parse(r.text)], [400, { error: "Slack isn't configured. Set SLACK_BOT_TOKEN first." }]);
});

test('Link Slack accounts: users.lookupByEmail for each active person without an ID; stores user.id or the error', async () => {
  const calls = [];
  const fake = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, email: url.searchParams.get('email'), auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    const email = url.searchParams.get('email');
    if (email === 'maya@pinecrest.example') res.end(JSON.stringify({ ok: true, user: { id: 'U0MAYA', name: 'maya' } }));
    else if (email === 'zed@pinecrest.example') res.end(JSON.stringify({ ok: true, user: { id: 'U0JO' } })); // already Jo's
    else res.end(JSON.stringify({ ok: false, error: 'users_not_found' }));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const slackApp = await startApp({ SLACK_BOT_TOKEN: 'xoxb-test-token', SLACK_API_BASE: `http://127.0.0.1:${fake.address().port}/api` });
  try {
    await slackApp.client().post('/dev/reset', { back: '/' });
    const team = slackApp.db.prepare("SELECT id FROM team WHERE name = 'Design'").get().id;
    const ins = slackApp.db.prepare('INSERT INTO person (id, name, email, team_id, is_admin, active) VALUES (?, ?, ?, ?, 0, 1)');
    ins.run('p-omar', 'Omar Diaz', 'omar@pinecrest.example', team);
    ins.run('p-zed', 'Zed Young', 'zed@pinecrest.example', team);
    const dana = slackApp.client();
    await dana.signInAs('dana@pinecrest.example');
    const r = await dana.post('/admin/people/link-slack', {});
    assert.equal(r.status, 200);
    assert.match(textOf(r.text), /Linked 1 of 3 people\. Not linked: Omar Diaz \(users_not_found\), Zed Young \(U0JO is already linked to Jo Park\.\)\./);
    // Only active people without an ID were looked up (not Kai, who is inactive), with the bot token.
    assert.deepEqual(calls.map((c) => c.email).sort(), ['maya@pinecrest.example', 'omar@pinecrest.example', 'zed@pinecrest.example']);
    for (const c of calls) {
      assert.equal(c.method, 'GET');
      assert.equal(c.path, '/api/users.lookupByEmail');
      assert.equal(c.auth, 'Bearer xoxb-test-token');
    }
    const p = (email) => slackApp.db.prepare('SELECT slack_user_id, slack_lookup_error FROM person WHERE email = ?').get(email);
    assert.deepEqual({ ...p('maya@pinecrest.example') }, { slack_user_id: 'U0MAYA', slack_lookup_error: null });
    assert.deepEqual({ ...p('omar@pinecrest.example') }, { slack_user_id: null, slack_lookup_error: 'users_not_found' });
    // The People screen shows the ID, or the lookup error.
    const people = await dana.get('/admin/people');
    const row = (email) => textOf((new RegExp(`<tr data-person="${email}">([\\s\\S]*?)</tr>`).exec(people.text) || [])[1] || '');
    assert.match(row('maya@pinecrest.example'), /U0MAYA/);
    assert.match(row('omar@pinecrest.example'), /users_not_found/);
    assert.match(row('kai@pinecrest.example'), /not linked/);
    // Maya can now use /kb.
    const rawBody = new URLSearchParams({ user_id: 'U0MAYA', text: 'help' }).toString();
    const ts = String(Math.floor(slackApp.clock.nowMs() / 1000));
    const res = await fetch(`${slackApp.base}/api/slack/command`, { method: 'POST', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignature('dev-signing-secret', ts, rawBody) }, body: rawBody });
    assert.equal((await res.json()).text, 'Try /kb how do I connect to the VPN, or /kb post KB-101.');
    // Running it again only looks up the people still without an ID.
    calls.length = 0;
    await dana.post('/admin/people/link-slack', {});
    assert.deepEqual(calls.map((c) => c.email).sort(), ['omar@pinecrest.example', 'zed@pinecrest.example']);
  } finally {
    await slackApp.stop();
    await new Promise((r) => fake.close(r));
  }
});

test('SLACK_SIGNING_SECRET, when set, replaces the development secret', async () => {
  const other = await startApp({ SLACK_SIGNING_SECRET: 'real-secret' });
  try {
    await other.client().post('/dev/reset', { back: '/' });
    const rawBody = new URLSearchParams({ user_id: 'U0JO', text: 'help' }).toString();
    const ts = String(Math.floor(other.clock.nowMs() / 1000));
    const send = (secret) => fetch(`${other.base}/api/slack/command`, { method: 'POST', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignature(secret, ts, rawBody) }, body: rawBody });
    assert.equal((await send('dev-signing-secret')).status, 401);
    assert.equal((await send('real-secret')).status, 200);
    // The toolbar's tester signs with the configured secret.
    const t = await other.client().post('/dev/slack-test', { user_id: 'U0JO', text: 'help', mode: 'signed', back: '/' }, { headers: { accept: 'application/json' } });
    assert.equal(JSON.parse(t.text).status, 200);
  } finally {
    await other.stop();
  }
});
