// Phase 3 rules on the server: R14 (search log), R18 (reading never writes), R2 in search and Recently
// changed, admin-only Insights and Export, and the CSV format. Each test starts from a fresh seed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, textOf } from './helpers.js';
import { TABLES } from '../src/db.js';
import { csvField, toCsv } from '../src/insights.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });
beforeEach(async () => {
  const r = await app.client().post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
});

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}
const J = { headers: { accept: 'application/json' } };
const jget = async (c, path) => {
  const r = await c.get(path, J);
  return { status: r.status, body: JSON.parse(r.text) };
};
const row = (sql, ...a) => app.db.prepare(sql).get(...a);
const counts = () => Object.fromEntries(TABLES.map((t) => [t, row(`SELECT COUNT(*) AS n FROM ${t}`).n]));
const logs = () => app.db.prepare('SELECT * FROM search_log ORDER BY created_at, rowid').all();
const q = (s) => `/?q=${encodeURIComponent(s)}`;
const cid = (name) => row('SELECT id FROM collection WHERE name = ?', name).id;

test('R14: each submitted search with a term writes one SearchLog row: the terms, the count, the time, no person', async () => {
  const jo = await as('jo@pinecrest.example');
  const before = logs().length;
  await jo.get(q('How do I get reimbursed for MEALS?'));
  const all = logs();
  assert.equal(all.length, before + 1);
  const last = all.at(-1);
  assert.deepEqual(Object.keys(last).sort(), ['created_at', 'id', 'query', 'result_count']);
  assert.equal(last.query, 'reimbursed meal');
  assert.equal(last.result_count, 1);
  assert.equal(last.created_at, '2026-10-14T13:00:00Z'); // the development clock
  // The same search again is another submission.
  await jo.get(q('reimbursed meals'));
  assert.equal(logs().length, before + 2);
  assert.equal(logs().at(-1).query, 'reimbursed meal');
});

test('R14: the result count is what that person got; hidden cards count as 0 and are never named (section 14)', async () => {
  const jo = await as('jo@pinecrest.example');
  await jo.get(q('discount'));
  assert.deepEqual([logs().at(-1).query, logs().at(-1).result_count], ['discount', 0]);
  const lee = await as('lee@pinecrest.example');
  await lee.get(q('discount'));
  assert.deepEqual([logs().at(-1).query, logs().at(-1).result_count], ['discount', 1]);
  await jo.get(q('laptop'));
  assert.equal(logs().at(-1).result_count, 3);
});

test('R14: no row for an empty box, a query with no terms, or a HEAD request', async () => {
  const jo = await as('jo@pinecrest.example');
  const before = counts();
  for (const path of ['/', '/?q=', '/?q=%20%20', q('the and of'), q('?!'), q('I a')]) {
    const r = await jo.get(path);
    assert.equal(r.status, 200);
  }
  assert.match(textOf((await jo.get(q('the and of'))).text), /Type a word to search for\./);
  await jo.request('HEAD', q('vpn'));
  assert.deepEqual(counts(), before);
});

test('R18: opening Search, Recently changed, Insights, Export and the CSV writes nothing', async () => {
  const before = counts();
  const snapshot = JSON.stringify(app.db.prepare('SELECT * FROM card ORDER BY number').all());
  for (const email of ['jo@pinecrest.example', 'dana@pinecrest.example', 'ben@pinecrest.example']) {
    const c = await as(email);
    for (const path of ['/', '/insights', '/admin/export', '/admin/export/cards.csv', '/collections', '/cards/101']) await c.get(path);
    await c.get('/insights', J);
  }
  assert.deepEqual(counts(), before);
  assert.equal(JSON.stringify(app.db.prepare('SELECT * FROM card ORDER BY number').all()), snapshot);
  // A search writes exactly one SearchLog row and nothing else.
  const jo = await as('jo@pinecrest.example');
  await jo.get(q('vpn'));
  assert.deepEqual(counts(), { ...before, search_log: before.search_log + 1 });
});

test('R18: SearchLog rows are written in one place only (src/search-ops.js; the seed loads its own)', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const writers = readdirSync(src).filter((f) => f.endsWith('.js'))
    .filter((f) => /INSERT\s+INTO\s+search_log|UPDATE\s+search_log/i.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(writers.sort(), ['search-ops.js', 'seed.js']);
});

test('Search results show number, title, collection, trust badge and text, and "Updated …"', async () => {
  const jo = await as('jo@pinecrest.example');
  const r = await jget(jo, q('vpn not working'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.terms, ['vpn', 'not', 'working']);
  assert.deepEqual(r.body.results, [{
    number: 101, title: 'How do I connect to the VPN?', collection: 'IT & Accounts', score: 9,
    trust: 'verified', trust_text: 'Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027', updated: 'Updated Tue 13 Oct',
  }]);
  const page = textOf((await jo.get(q('vpn not working'))).text);
  assert.match(page, /1 card matches "vpn not working"\. KB-101 How do I connect to the VPN\? · IT & Accounts Verified Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027 Updated Tue 13 Oct/);
  const many = textOf((await jo.get(q('laptop'))).text);
  assert.match(many, /3 cards match "laptop"\./);
  const none = await jget(jo, q('parking   pass'));
  assert.equal(none.body.message, 'No cards match "parking pass".');
});

test('Search: typed text is shown as text, never as HTML', async () => {
  const jo = await as('jo@pinecrest.example');
  const r = await jo.get(q('<script>alert(1)</script> "x"'));
  assert.doesNotMatch(r.text, /<script>alert/);
  assert.match(r.text, /No cards match "&lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;x&quot;"\./);
});

test('R2: a published draft appears in search and Recently changed; archiving or narrowing removes it at once', async () => {
  const ana = await as('ana@pinecrest.example');
  const ed = await ana.get('/cards/110/edit');
  assert.equal(ed.status, 200);
  const pub = await ana.post('/cards/110/edit', { action: 'publish', version: '0', verify_now: '1' }, J);
  assert.equal(pub.status, 200, pub.text);
  const jo = await as('jo@pinecrest.example');
  assert.deepEqual((await jget(jo, q('parking pass'))).body.results.map((x) => [x.number, x.score]), [[110, 6]]);
  assert.equal((await jget(jo, '/')).body.recently_changed[0].line, 'KB-110 How do I get a parking pass? · Wed 14 Oct · Ana Lima · Published');

  // Recently changed for Lee includes the Sales playbook card; Jo's never does.
  const lee = await as('lee@pinecrest.example');
  const leeRecent = (await jget(lee, '/')).body.recently_changed.map((x) => x.number);
  assert.ok(leeRecent.includes(107));
  assert.ok(!(await jget(jo, '/')).body.recently_changed.some((x) => x.number === 107 || x.number === 108));

  // Archive it: gone from search and Recently changed.
  await ana.post('/cards/110/archive', {}, J);
  assert.deepEqual((await jget(jo, q('parking pass'))).body.results, []);
  assert.ok(!(await jget(jo, '/')).body.recently_changed.some((x) => x.number === 110));

  // Section 14: narrowing People & Policies to Operations removes its cards for Jo at once.
  const dana = await as('dana@pinecrest.example');
  const ops = row("SELECT id FROM team WHERE name = 'Operations'").id;
  const saved = await dana.post(`/admin/collections/${cid('People & Policies')}`, { name: 'People & Policies', description: '', visibility: 'teams', team_ids: ops }, J);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual((await jget(jo, q('reimbursed'))).body.results, []);
  assert.equal(logs().at(-1).result_count, 0);
  assert.ok(!(await jget(jo, '/')).body.recently_changed.some((x) => [105, 106, 109].includes(x.number)));
  assert.deepEqual((await jget(ana, q('reimbursed'))).body.results.map((x) => x.number), [105]);
});

test('Insights and Export are admin-only on the server', async () => {
  const jo = await as('jo@pinecrest.example');
  for (const path of ['/insights', '/admin/export', '/admin/export/cards.csv']) {
    const r = await jo.get(path);
    assert.equal(r.status, 403, path);
    assert.match(textOf(r.text), /Admins only/);
    assert.doesNotMatch(r.text, /KB-10\d/);
    const j = await jget(jo, path);
    assert.deepEqual([j.status, j.body], [403, { error: 'Admins only' }]);
  }
  // The navigation shows Insights and Admin only to admins.
  assert.doesNotMatch((await jo.get('/')).text, /href="\/insights"/);
  const ben = await as('ben@pinecrest.example');
  assert.match((await ben.get('/')).text, /href="\/insights"/);
  assert.equal((await ben.get('/admin/export/cards.csv')).status, 200);
  // Signed out: no data.
  const anon = app.client();
  assert.equal((await anon.get('/admin/export/cards.csv')).status, 401);
  assert.equal((await anon.get('/insights')).status, 401);
});

test('Insights: Needs review follows trust changes; no-results searches are only the last 30 days, grouped by query', async () => {
  const dana = await as('dana@pinecrest.example');
  const first = (await jget(dana, '/insights')).body;
  assert.deepEqual(first.no_results.map((r) => [r.query, r.count, r.last_text]), [
    ['parking pass', 3, 'Tue 13 Oct'], ['payroll date', 2, 'Tue 13 Oct'], ['dental plan', 1, 'Wed 7 Oct'],
  ]);
  assert.deepEqual(first.score, { verified: 6, total: 10, percent: 60, percentText: '60%' });

  // Ben verifies KB-104: it leaves Needs review and the score goes up.
  const ben = await as('ben@pinecrest.example');
  await ben.post('/cards/104/verify', {}, J);
  const second = (await jget(dana, '/insights')).body;
  assert.deepEqual(second.needs_review.map((g) => [g.owner, g.cards.map((c) => c.number)]), [['Ana Lima', [105]], ['Ben Cho', [103]], ['Kai Brooks', [112]]]);
  assert.equal(second.score.percentText, '70%');
  assert.equal(second.needs_review.find((g) => g.owner === 'Kai Brooks').inactive, true);

  // Queries are grouped by their terms: "PARKING pass" joins "parking pass", while "Parking passes" becomes
  // "parking passe" (section 8 step 3 drops only the final "s"), so it is its own row.
  const jo = await as('jo@pinecrest.example');
  await jo.get(q('Parking passes'));
  assert.equal(logs().at(-1).query, 'parking passe');
  await jo.get(q('PARKING pass'));
  const third = (await jget(dana, '/insights')).body;
  assert.deepEqual(third.no_results[0], { query: 'parking pass', count: 4, last: '2026-10-14T13:00:00Z', last_text: 'Wed 14 Oct' });

  // On Tue 10 Nov only searches from Sun 11 Oct 09:00 on are counted.
  await app.client().post('/dev/clock', { date: '2026-11-10', time: '09:00', back: '/' });
  const later = (await jget(dana, '/insights')).body;
  assert.deepEqual(later.no_results.map((r) => [r.query, r.count]), [['parking pass', 4], ['parking passe', 1], ['payroll date', 1]]);
});

test('Insights: a collection with no published cards shows "–"', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.post('/admin/collections', { name: 'Empty one', visibility: 'everyone' });
  assert.equal(r.status, 303);
  const body = (await jget(dana, '/insights')).body;
  assert.deepEqual(body.by_collection.find((c) => c.name === 'Empty one'), { id: cid('Empty one'), name: 'Empty one', verified: 0, total: 0, percent: null, percentText: '–' });
  assert.equal(body.score.percentText, '60%');
});

test('CSV: fields with commas, quotes or line breaks are quoted; tags join with "|", questions with " | "', async () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a, b'), '"a, b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('two\nlines'), '"two\nlines"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(0), '0');
  assert.equal(toCsv([{ a: 'x,y', b: '' }], ['a', 'b']), 'a,b\r\n"x,y",\r\n');

  const ben = await as('ben@pinecrest.example');
  const made = await ben.post(`/collections/${cid('IT & Accounts')}/cards`, {
    action: 'publish', title: 'Printers, scanners and "the" fax?', body: 'Line one, with a comma.\nLine "two".',
    questions: 'Where is the printer?\nHow do I scan, fax?', tags: 'printer, office-kit', review_interval_days: 'never', verify_now: '1',
  }, J);
  assert.equal(made.status, 200, made.text);
  const dana = await as('dana@pinecrest.example');
  const csv = (await dana.get('/admin/export/cards.csv')).text;
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(csv.startsWith('number,title,collection,status,trust,trust_reason,owner,owner_email,review_interval_days,verified_at,verified_by,verified_until,version,updated_at,updated_by,open_flags,tags,questions\r\n'));
  const line = csv.split('\r\nKB-113,')[1];
  assert.equal(line, '"Printers, scanners and ""the"" fax?",IT & Accounts,published,verified,,Ben Cho,ben@pinecrest.example,,2026-10-14T13:00:00Z,Ben Cho,,1,2026-10-14T13:00:00Z,Ben Cho,0,printer|office-kit,"Where is the printer? | How do I scan, fax?"\r\n');
  assert.ok(!csv.includes('Line one')); // the body is not a column
  // KB-105's open flag is counted; KB-111 (archived) has an empty trust.
  assert.match(csv, /\r\nKB-105,[^\r\n]*,1,expenses\|reimbursement,How do I get reimbursed\?\r\n/);
  assert.match(csv, /\r\nKB-111,Where is the old shared drive\?,IT & Accounts,archived,,,Ben Cho,/);
});
