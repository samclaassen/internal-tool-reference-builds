import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, ensureSeeded } from '../src/db.js';
import { createApp } from '../src/app.js';
import { resetClock } from '../src/clock.js';
import { setTransport } from '../src/outbox.js';

// Phase 3 acceptance checks (section 15), driven over HTTP like a browser or script would.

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
  return async (path, { method = 'GET', form, json = false, raw, contentType } = {}) => {
    const headers = { Cookie: cookie };
    if (json) headers.Accept = 'application/json';
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = form instanceof URLSearchParams ? form.toString() : new URLSearchParams(form).toString();
    } else if (raw !== undefined) {
      headers['Content-Type'] = contentType;
      body = raw;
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
const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const rowOf = (html, testid) => (html.match(new RegExp(`<tr data-testid="${testid}"[\\s\\S]*?</tr>`)) || [])[0];

test('acceptance: Export to Word shows $3,600 a month; changing Pine Labs to $500 makes it $3,800', async () => {
  const nina = await signedIn('nina@quill.example');
  const page = await nina('/ideas/2');
  assert.match(page.text, /data-testid="post-revenue" data-cents="360000">\$3,600 a month</);
  assert.equal((page.text.match(/data-testid="revenue-account-row">Acme Books/g) || []).length, 1, 'Acme Books counted once');
  const admin = await nina('/admin');
  assert.match(rowOf(admin.text, 'admin-post-row-2'), /data-testid="admin-post-revenue" data-cents="360000">\$3,600 a month</);

  const accountsPage = await nina('/admin/accounts');
  const pineRow = rowOf(accountsPage.text, 'account-row-pinelabs.example');
  assert.match(pineRow, /data-testid="account-mrr" data-cents="30000">\$300 a month</);
  assert.match(pineRow, /data-testid="account-mrr-input"/);
  const id = pineRow.match(/data-account-id="([^"]+)"/)[1];
  const r = await nina(`/admin/accounts/${id}/mrr`, { method: 'POST', form: { mrr: '500' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin/accounts');
  const after = await nina('/admin/accounts');
  assert.equal(flashText(after.text), 'Pine Labs is now $500 a month.');
  assert.match(rowOf(after.text, 'account-row-pinelabs.example'), /\$500 a month/);
  assert.match((await nina('/ideas/2')).text, /data-testid="post-revenue" data-cents="380000">\$3,800 a month</);
  const api = (await nina('/api/admin/posts')).json().posts.find((p) => p.number === 2);
  assert.equal(api.revenue_cents, 380000);
});

test('acceptance: sorting the admin list by revenue puts Export to Word first', async () => {
  const omar = await signedIn('omar@quill.example');
  const page = await omar('/admin?sort=revenue');
  assert.match(page.text, /data-testid="admin-sort"[\s\S]*?<option value="revenue" selected>/);
  const order = [...page.text.matchAll(/data-testid="admin-post-row-(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(order[0], 2);
  assert.equal(order[1], 1);
  const api = (await omar('/api/admin/posts?sort=revenue')).json().posts;
  assert.equal(api[0].title, 'Export to Word');
});

test('acceptance: the roadmap shows Planned and Shipped posts, and no declined or under-review posts', async () => {
  const page = await client()('/roadmap');
  assert.equal(page.status, 200);
  const col = (key) => (page.text.match(new RegExp(`data-testid="roadmap-column-${key}"[\\s\\S]*?</section>`)) || [''])[0];
  assert.match(col('planned'), /data-testid="roadmap-card-1"[\s\S]*Dark mode/);
  assert.match(col('planned'), /data-testid="roadmap-card-3"[\s\S]*Offline editing/);
  assert.match(col('shipped'), /data-testid="roadmap-card-4"[\s\S]*Comment mentions/);
  assert.match(col('in_progress'), /data-testid="roadmap-empty-in_progress"/);
  for (const n of [2, 5, 6]) assert.ok(!page.text.includes(`data-testid="roadmap-card-${n}"`));
  for (const t of ['Native Linux app', 'Export to Word', 'Dark theme please']) assert.ok(!page.text.includes(t));
  const api = (await client()('/api/roadmap')).json();
  assert.deepEqual(api.planned.map((c) => c.number), [1, 3]);
  assert.deepEqual(api.shipped.map((c) => c.number), [4]);
});

test('acceptance: Offline editing shipped, then a changelog entry linking it appears on /changelog and emails its 22 voters once', async () => {
  const nina = await signedIn('nina@quill.example');
  const voters = (await nina('/api/posts/3/voters')).json().voters.map((v) => v.email).sort();
  assert.equal(voters.length, 22);
  await nina('/ideas/3/status', { method: 'POST', form: { status: 'shipped', note: 'Offline editing is live.' } });
  assert.equal((await outbox('status_changed')).length, 22);

  const editor = await nina('/admin/changelog');
  for (const id of ['changelog-editor', 'changelog-title', 'changelog-body', 'changelog-post-picker', 'changelog-post-option-3', 'changelog-save', 'changelog-publish']) {
    assert.match(editor.text, new RegExp(`data-testid="${id}"`), id);
  }
  const form = new URLSearchParams({ title: 'Offline editing', body: 'Keep writing without a connection.', intent: 'publish' });
  form.append('posts', '3');
  const r = await nina('/admin/changelog', { method: 'POST', form });
  assert.equal(r.status, 303);
  const landed = await nina('/admin/changelog');
  assert.equal(unescape(flashText(landed.text)), 'Published "Offline editing". Emailed 22 voters.');

  const pub = await client()('/changelog');
  const first = pub.text.match(/data-testid="changelog-entry"[\s\S]*?<\/article>/)[0];
  assert.match(first, /data-testid="changelog-entry-title">Offline editing</);
  assert.match(first, /data-testid="changelog-entry-post-3"/);
  assert.match(pub.text, /Mentions in comments/);

  const sent = await outbox('changelog');
  assert.equal(sent.length, 22);
  assert.deepEqual(sent.map((n) => n.to_email).sort(), voters);
  assert.ok(sent.every((n) => n.subject === 'New in Quill: Offline editing'));
  assert.equal((await outbox('status_changed')).length, 22, 'status emails unchanged');
});

test('changelog: draft then publish from the list; linking an unshipped idea is refused on screen and by JSON', async () => {
  const omar = await signedIn('omar@quill.example');
  const refused = await omar('/admin/changelog', { method: 'POST', form: { title: 'Soon', posts: '3' } });
  assert.equal(refused.status, 400);
  assert.equal(unescape(flashText(refused.text)), "Only shipped ideas can be linked from the changelog. #3 Offline editing isn't shipped yet.");
  assert.match(refused.text, /data-testid="changelog-title" value="Soon"|value="Soon"[^>]*data-testid="changelog-title"/);
  const refusedJson = await omar('/api/admin/changelog', { method: 'POST', form: { title: 'Soon', posts: '3' }, json: true });
  assert.equal(refusedJson.status, 400);

  const saved = await omar('/admin/changelog', { method: 'POST', form: { title: 'Mentions, part two', body: 'More.', posts: '4', intent: 'save' } });
  assert.equal(saved.status, 303);
  const id = saved.location.split('/').pop();
  const draftPage = await omar(saved.location);
  assert.equal(flashText(draftPage.text), 'Draft saved.');
  assert.ok(!draftPage.text.includes('data-testid="changelog-publish"'), 'members cannot publish');
  const memberPublish = await omar(`/admin/changelog/${id}/publish`, { method: 'POST', form: {}, json: true });
  assert.equal(memberPublish.status, 403);
  assert.deepEqual(memberPublish.json(), { error: 'Only admins can publish changelog entries.' });
  assert.ok(!(await client()('/changelog')).text.includes('Mentions, part two'));

  const nina = await signedIn('nina@quill.example');
  const list = await nina('/admin/changelog');
  assert.match(list.text, /data-testid="changelog-draft-row"[\s\S]*?Mentions, part two[\s\S]*?data-testid="changelog-draft-recipients">15 voters/);
  const pub = await nina(`/admin/changelog/${id}/publish`, { method: 'POST', form: {} });
  assert.equal(pub.status, 303);
  assert.equal((await outbox('changelog')).length, 15);
  const again = await nina(`/admin/changelog/${id}/publish`, { method: 'POST', form: {} });
  assert.equal(again.status, 409);
  assert.equal(flashText(again.text), 'This entry is already published.');
});

test('accounts import: CSV form and text/csv; refusals keep the pasted CSV; members and customers are refused', async () => {
  const nina = await signedIn('nina@quill.example');
  const page = await nina('/admin/accounts');
  for (const id of ['accounts-import-form', 'accounts-import-csv', 'accounts-import-file', 'accounts-import-submit', 'accounts']) {
    assert.match(page.text, new RegExp(`data-testid="${id}"`), id);
  }
  const ok = await nina('/admin/accounts/import', { method: 'POST', form: { csv: 'company,domain,mrr\nHarbor Studio,harborstudio.example,"1,500"\nNorthwind,northwind.example,750\n' } });
  assert.equal(ok.status, 303);
  const after = await nina('/admin/accounts');
  assert.equal(flashText(after.text), 'Imported 2 accounts: 1 new, 0 updated, 1 unchanged. 0 customers were matched to a different account.');
  assert.match(rowOf(after.text, 'account-row-northwind.example'), /\$750 a month/);

  const bad = await nina('/admin/accounts/import', { method: 'POST', form: { csv: 'Acme,acmebooks.example,lots' } });
  assert.equal(bad.status, 400);
  assert.equal(unescape(flashText(bad.text)), 'Nothing was imported. Line 1: "lots" isn\'t a valid mrr; use dollars a month, like 2400 or 2,400.00.');
  assert.match(bad.text, /Acme,acmebooks.example,lots<\/textarea>/);

  const csv = await nina('/api/admin/accounts/import', { method: 'POST', raw: 'Pine Labs,pinelabs.example,500', contentType: 'text/csv', json: true });
  assert.equal(csv.status, 200);
  assert.equal(csv.json().updated, 1);
  assert.equal((await nina('/api/posts/2')).json().team.revenue.mrr_cents, 380000);

  const omar = await signedIn('omar@quill.example');
  const memberPage = await omar('/admin/accounts');
  assert.match(memberPage.text, /data-testid="accounts-readonly"/);
  const refused = await omar('/admin/accounts/import', { method: 'POST', form: { csv: 'A,a.example,1' } });
  assert.equal(refused.status, 403);
  assert.equal(flashText(refused.text), 'Only admins can import accounts.');

  const kim = await signedIn('kim@example.com');
  assert.equal((await kim('/api/admin/accounts')).status, 403);
  assert.equal((await kim('/api/admin/accounts/import', { method: 'POST', form: { csv: 'A,a.example,1' } })).status, 403);
});

test('privacy: customers and visitors never see revenue or MRR on the post page or in JSON', async () => {
  const kim = await signedIn('kim@example.com');
  for (const c of [kim, client()]) {
    const page = await c('/ideas/2');
    const main = page.text.slice(page.text.indexOf('<main>'));
    assert.ok(!main.includes('post-revenue') && !main.includes('$3,600') && !main.includes('a month'));
    const api = await c('/api/posts/2');
    assert.ok(!api.text.includes('mrr') && !api.text.includes('revenue'));
    assert.ok(!(await c('/ideas')).text.includes('a month'));
    assert.notEqual((await c('/api/admin/posts')).status, 200);
    assert.notEqual((await c('/api/admin/changelog')).status, 200);
  }
  // The roadmap and changelog are public.
  assert.equal((await client()('/changelog')).status, 200);
  assert.equal((await client()('/api/changelog')).json().entries[0].title, 'Mentions in comments');
});
