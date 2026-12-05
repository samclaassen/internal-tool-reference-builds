// Phase 3 acceptance checks (section 16), in order on the same data from one fresh load of the seed,
// run over HTTP like a person clicking through the app with the development toolbar.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, textOf, rowText } from './helpers.js';

let app;
before(async () => {
  app = await startApp();
  const r = await app.client().post('/dev/reset', { back: '/' });
  assert.equal(r.status, 303);
});
after(async () => { await app.stop(); });

async function as(email) {
  const c = app.client();
  await c.signInAs(email);
  return c;
}
const search = async (c, q) => {
  const r = await c.get(`/?q=${encodeURIComponent(q)}`);
  assert.equal(r.status, 200);
  const list = /<ul class="cards" id="results">([\s\S]*?)<\/ul>/.exec(r.text);
  const cards = list ? [...list[1].matchAll(/<li data-card="(KB-\d+)"/g)].map((m) => m[1]) : [];
  return { cards, text: textOf(r.text), html: r.text };
};
const itemText = (h, kb) => {
  const m = new RegExp(`<li data-card="${kb}"[^>]*>([\\s\\S]*?)</li>`).exec(h);
  return m ? textOf(m[1]) : null;
};

test('1. Recently changed for Jo: KB-104 first, then KB-101, KB-106 tenth, never archived KB-111', async () => {
  const jo = await as('jo@pinecrest.example');
  const r = await jo.get('/');
  assert.equal(r.status, 200);
  const list = /<ul class="cards" id="recently-changed">([\s\S]*?)<\/ul>/.exec(r.text)[1];
  const lines = [...list.matchAll(/<li [^>]*>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]));
  assert.equal(lines.length, 10);
  assert.equal(lines[0], 'KB-104 Who approves software purchases? · Tue 13 Oct · Sam Okafor · Added the $500 yearly limit');
  assert.match(lines[1], /^KB-101 How do I connect to the VPN\? · Tue 13 Oct · Ben Cho · Moved from Cisco AnyConnect to Tailscale$/);
  assert.equal(lines[9], 'KB-106 How many vacation days do I get? · Thu 8 Jan · Ana Lima · Published');
  assert.ok(!lines.some((l) => l.startsWith('KB-111')));
  assert.ok(!lines.some((l) => /KB-10[78]/.test(l))); // not visible to Jo
});

test('2. "vpn not working" returns only KB-101; "password" returns KB-102 then KB-103 with its reason', async () => {
  const jo = await as('jo@pinecrest.example');
  assert.deepEqual((await search(jo, 'vpn not working')).cards, ['KB-101']);
  const pw = await search(jo, 'password');
  assert.deepEqual(pw.cards, ['KB-102', 'KB-103']);
  assert.match(itemText(pw.html, 'KB-103'), /Unverified Review was due Sun 4 Oct\./);
  assert.match(itemText(pw.html, 'KB-102'), /KB-102 How do I reset my laptop password\? · IT & Accounts Verified Verified by Ben Cho on Mon 20 Jul · next review by Sat 16 Jan 2027 Updated Mon 20 Jul/);
});

test('3. "laptop" returns KB-102, KB-101, KB-112; "office" returns KB-103 then KB-109 without KB-110', async () => {
  const jo = await as('jo@pinecrest.example');
  assert.deepEqual((await search(jo, 'laptop')).cards, ['KB-102', 'KB-101', 'KB-112']);
  const office = await search(jo, 'office');
  assert.deepEqual(office.cards, ['KB-103', 'KB-109']);
  assert.doesNotMatch(office.html, /KB-110/);
});

test('4. "How do I get reimbursed for meals?" returns only KB-105, "Wi-Fi" KB-103, "the and of" asks for a word', async () => {
  const jo = await as('jo@pinecrest.example');
  assert.deepEqual((await search(jo, 'How do I get reimbursed for meals?')).cards, ['KB-105']);
  assert.deepEqual((await search(jo, 'Wi-Fi')).cards, ['KB-103']);
  const none = await search(jo, 'the and of');
  assert.deepEqual(none.cards, []);
  assert.match(none.text, /Type a word to search for\./);
});

test('5. "discount": no cards for Jo, KB-107 for Lee', async () => {
  const jo = await as('jo@pinecrest.example');
  const r = await search(jo, 'discount');
  assert.deepEqual(r.cards, []);
  assert.match(r.text, /No cards match "discount"\./);
  const lee = await as('lee@pinecrest.example');
  assert.deepEqual((await search(lee, 'discount')).cards, ['KB-107']);
});

test('6. Insights for Dana: scores, Needs review by owner, Searches with no results', async () => {
  const dana = await as('dana@pinecrest.example');
  const r = await dana.get('/insights');
  assert.equal(r.status, 200);
  const t = textOf(r.text);
  assert.match(textOf(/<p class="score" id="score-overall">([\s\S]*?)<\/p>/.exec(r.text)[1]), /^60% · 6 of 10 verified \(60%\)$/);
  assert.equal(rowText(r.text, 'collection', 'IT & Accounts'), 'IT & Accounts 2 of 5 40%');
  assert.equal(rowText(r.text, 'collection', 'People & Policies'), 'People & Policies 2 of 3 67%');
  assert.equal(rowText(r.text, 'collection', 'Sales playbook'), 'Sales playbook 1 of 1 100%');
  assert.equal(rowText(r.text, 'collection', 'Finance'), 'Finance 1 of 1 100%');

  const review = /<div id="needs-review">([\s\S]*?)<\/div>\s*<h2>/.exec(r.text)[1];
  const groups = [...review.matchAll(/<section class="panel" data-owner="([^"]+)">([\s\S]*?)<\/section>/g)]
    .map((m) => [textOf(m[2]).split(' (')[0], [...m[2].matchAll(/<li data-card="(KB-\d+)"/g)].map((x) => x[1])]);
  assert.deepEqual(groups, [['Ana Lima', ['KB-105']], ['Ben Cho', ['KB-103', 'KB-104']], ['Kai Brooks', ['KB-112']]]);
  assert.match(textOf(review), /Kai Brooks \(inactive\)/);
  assert.match(textOf(review), /KB-103 What is the office Wi-Fi password\? · IT & Accounts Review was due Sun 4 Oct\./);

  const noRes = /<table class="list" id="no-results">([\s\S]*?)<\/table>/.exec(r.text)[1];
  const rows = [...noRes.matchAll(/<tr data-query="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => textOf(m[2]));
  assert.deepEqual(rows, ['parking pass 3 Tue 13 Oct', 'payroll date 2 Tue 13 Oct', 'discount 1 Wed 14 Oct', 'dental plan 1 Wed 7 Oct']);
  // People are never shown in the no-results list.
  for (const name of ['Jo Park', 'Lee Park', 'Dana Ruiz']) assert.doesNotMatch(textOf(noRes), new RegExp(name));
  assert.match(t, /Searches with no results/);
});

test('7. Ben: "shared drive" finds nothing (KB-111 is archived); Dana exports the Cards CSV', async () => {
  const ben = await as('ben@pinecrest.example');
  const r = await search(ben, 'shared drive');
  assert.deepEqual(r.cards, []);
  assert.match(r.text, /No cards match "shared drive"\./);

  const dana = await as('dana@pinecrest.example');
  const page = await dana.get('/admin/export');
  assert.equal(page.status, 200);
  assert.match(textOf(page.text), /Cards CSV/);
  const csv = await dana.get('/admin/export/cards.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="cards-2026-10-14.csv"');
  const lines = csv.text.trimEnd().split('\r\n');
  assert.equal(lines.length, 13); // header and 12 cards
  const header = lines[0].split(',');
  const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [header[i], v])));
  assert.deepEqual(rows.map((x) => x.number), Array.from({ length: 12 }, (_, i) => `KB-${101 + i}`));
  const byNo = Object.fromEntries(rows.map((x) => [x.number, x]));
  assert.equal(byNo['KB-103'].trust, 'unverified');
  assert.equal(byNo['KB-103'].trust_reason, 'Review was due Sun 4 Oct.');
  assert.equal(byNo['KB-103'].verified_until, '2026-10-04');
  assert.equal(byNo['KB-101'].verified_at, '2026-10-13T14:00:00Z');
  assert.equal(byNo['KB-110'].status, 'draft');
  assert.equal(byNo['KB-110'].trust, '');
  assert.equal(byNo['KB-110'].version, '0');
});
