import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, ensureSeeded } from '../src/db.js';
import { createApp } from '../src/app.js';
import { resetClock } from '../src/clock.js';
import { setTransport } from '../src/outbox.js';
import { parseCsv } from '../src/accounts.js';

// Phase 4 acceptance checks (section 15), driven over HTTP like a browser or script would.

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
    return { status: res.status, text, headers: res.headers, location: res.headers.get('location'), json: () => JSON.parse(text) };
  };
}

async function signedIn(email) {
  const c = client();
  const r = await c('/dev/login-as', { method: 'POST', form: { email }, json: true });
  assert.equal(r.status, 200);
  return c;
}

const flashText = (html) => {
  const m = html.match(/data-testid="flash"[^>]*>([^<]*)</);
  return m ? m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') : undefined;
};
const csvRows = (text) => parseCsv(text).map((r) => r.cells);

function assertCsvDownload(r, filenamePattern) {
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
  const cd = r.headers.get('content-disposition');
  assert.match(cd, /^attachment; filename="[^"]+\.csv"$/);
  assert.match(cd, filenamePattern);
}

test('acceptance: the posts export lists all six posts with votes, status and revenue; the voter export lists each voter with company and MRR', async () => {
  const nina = await signedIn('nina@quill.example');
  const admin = await nina('/admin');
  assert.match(admin.text, /href="\/admin\/export\/posts\.csv\?sort=votes"[^>]*data-testid="export-posts-csv"/);

  const r = await nina('/admin/export/posts.csv');
  assertCsvDownload(r, /filename="quill-ideas-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.ok(r.text.includes('\r\n'), 'CRLF line endings');
  const rows = csvRows(r.text);
  assert.deepEqual(rows[0], ['Number', 'Title', 'Status', 'Votes', 'Revenue (USD a month)', 'Created (UTC)', 'Last status change (UTC)']);
  assert.deepEqual(rows.slice(1).map((c) => [c[1], c[2], c[3], c[4]]), [
    ['Dark mode', 'Planned', '48', '2400.00'],
    ['Export to Word', 'Under review', '31', '3600.00'],
    ['Offline editing', 'Planned', '22', '0.00'],
    ['Comment mentions', 'Shipped', '15', '0.00'],
    ['Native Linux app', 'Declined', '6', '0.00'],
    ['Dark theme please', 'Under review', '3', '0.00'],
  ]);

  const page = await nina('/ideas/2');
  assert.match(page.text, /href="\/ideas\/2\/voters\.csv"[^>]*data-testid="export-voters-csv"/);
  const v = await nina('/ideas/2/voters.csv');
  assertCsvDownload(v, /filename="quill-idea-2-export-to-word-voters-\d{4}-\d{2}-\d{2}\.csv"/);
  const voters = csvRows(v.text);
  assert.deepEqual(voters[0], ['Email', 'Company', 'MRR (USD a month)', 'Voted at (UTC)', 'Added by']);
  assert.equal(voters.length - 1, 31);
  const known = voters.slice(1).filter((c) => c[1]).map((c) => [c[0], c[1], c[2]]).sort();
  assert.deepEqual(known, [
    ['ana@acmebooks.example', 'Acme Books', '2400.00'],
    ['ben@bluebird.example', 'Bluebird', '900.00'],
    ['lee@pinelabs.example', 'Pine Labs', '300.00'],
    ['raj@acmebooks.example', 'Acme Books', '2400.00'],
  ]);
});

test('exports: members can download; the admin sort carries over; /api paths work too', async () => {
  const omar = await signedIn('omar@quill.example');
  const r = await omar('/admin/export/posts.csv?sort=revenue');
  assertCsvDownload(r, /quill-ideas-/);
  assert.equal(csvRows(r.text)[1][1], 'Export to Word');
  const admin = await omar('/admin?sort=revenue');
  assert.match(admin.text, /href="\/admin\/export\/posts\.csv\?sort=revenue"/);
  assertCsvDownload(await omar('/api/admin/export/posts.csv'), /quill-ideas-/);
  assertCsvDownload(await omar('/api/posts/2/voters.csv'), /idea-2-/);
  // A vote on behalf shows who added it.
  await omar('/ideas/1/votes-on-behalf', { method: 'POST', form: { email: 'kim@example.com', note: 'Asked on a support call' }, json: true });
  const kim = csvRows((await omar('/ideas/1/voters.csv')).text).find((c) => c[0] === 'kim@example.com');
  assert.equal(kim[4], 'Omar Ali');
});

test('exports: customers and visitors are refused, by JSON and on screen; no export controls for them', async () => {
  const kim = await signedIn('kim@example.com');
  const j = await kim('/admin/export/posts.csv', { json: true });
  assert.equal(j.status, 403);
  assert.deepEqual(j.json(), { error: 'Only the team can export ideas.' });
  const h = await kim('/admin/export/posts.csv');
  assert.equal(h.status, 403);
  assert.match(h.headers.get('content-type'), /text\/html/);
  assert.equal(flashText(h.text), 'Only the team can export ideas.');
  const v = await kim('/ideas/2/voters.csv');
  assert.equal(v.status, 403);
  assert.equal(flashText(v.text), 'Only the team can export voters.');
  assert.ok(!v.text.slice(v.text.indexOf('<main>')).includes('ana@acmebooks.example'));
  const page = await kim('/ideas/2');
  assert.ok(!page.text.includes('export-voters-csv'));

  const anon = client();
  const a = await anon('/api/posts/2/voters.csv');
  assert.equal(a.status, 401);
  assert.deepEqual(a.json(), { error: 'Only the team can export voters.' });
  const ah = await anon('/ideas/2/voters.csv');
  assert.equal(ah.status, 401);
  assert.equal(flashText(ah.text), 'Only the team can export voters.');
  assert.match(ah.text, /data-testid="export-signin-link"/);
  assert.equal((await (await signedIn('nina@quill.example'))('/ideas/99/voters.csv', { json: true })).status, 404);
});

test("acceptance: Kim's sixth new idea in one day is refused with a message about the daily limit", async () => {
  const kim = await signedIn('kim@example.com');
  const fresh = await kim('/ideas/new');
  assert.match(fresh.text, /data-testid="daily-limit-remaining">5</);
  for (let i = 1; i <= 5; i++) {
    const r = await kim('/ideas', { method: 'POST', form: { title: `Kim's idea number ${i}`, body: 'Details' } });
    assert.equal(r.status, 303, `idea ${i} is posted`);
  }
  const form = await kim('/ideas', { method: 'POST', form: { title: "Kim's idea number 6", body: 'Details' } });
  assert.equal(form.status, 429);
  const msg = "You've reached the daily limit of 5 new ideas. You can post another in 24 hours.";
  assert.equal(flashText(form.text), msg);
  assert.match(form.text, /value="Kim&#39;s idea number 6"/, 'the typed title is kept');
  const direct = await kim('/api/posts', { method: 'POST', form: { title: "Kim's idea number 6" }, json: true });
  assert.equal(direct.status, 429);
  assert.deepEqual(direct.json(), { error: msg });
  assert.equal(direct.headers.get('retry-after'), String(24 * 3600));
  const board = await kim('/api/posts');
  assert.equal(board.json().posts.length, 11, 'six seed posts plus five of Kim');
  const page = await kim('/ideas/new');
  assert.match(page.text, /data-testid="daily-limit-reached">You&#39;ve reached the daily limit/);

  await kim('/dev/clock', { method: 'POST', form: { minutes: String(24 * 60) }, json: true });
  const later = await kim('/ideas', { method: 'POST', form: { title: "Kim's idea number 6" }, json: true });
  assert.equal(later.status, 201);
});

test('acceptance: a sixth sign-in link request for the same email within an hour is refused', async () => {
  const c = client();
  for (let i = 1; i <= 5; i++) {
    const r = await c('/signin', { method: 'POST', form: { email: 'kim@example.com' } });
    assert.equal(r.status, 200, `link ${i} is sent`);
    assert.match(r.text, /data-testid="check-email"/);
  }
  const sixth = await c('/signin', { method: 'POST', form: { email: 'Kim@Example.com' } });
  assert.equal(sixth.status, 429);
  // All five links went out moments ago, so the wait rounds up to an hour.
  assert.equal(flashText(sixth.text),
    'Too many sign-in links for kim@example.com: we send at most 5 an hour. Try again in 1 hour, or use a link you already have.');
  assert.match(sixth.text, /data-testid="signin-form"/);
  const direct = await client()('/api/signin', { method: 'POST', form: { email: 'kim@example.com' }, json: true });
  assert.equal(direct.status, 429);
  assert.match(direct.json().error, /^Too many sign-in links for kim@example\.com: we send at most 5 an hour\./);
  assert.ok(Number(direct.headers.get('retry-after')) > 0);
  const outbox = (await (await fetch(`${base}/dev/outbox`, { headers: { Accept: 'application/json' } })).json()).outbox;
  assert.equal(outbox.filter((n) => n.kind === 'sign_in' && n.to_email === 'kim@example.com').length, 5);

  // Another email is unaffected; an hour later Kim can request again.
  assert.equal((await c('/signin', { method: 'POST', form: { email: 'ben@bluebird.example' } })).status, 200);
  await c('/dev/clock', { method: 'POST', form: { minutes: '60' }, json: true });
  assert.equal((await c('/signin', { method: 'POST', form: { email: 'kim@example.com' } })).status, 200);
});
