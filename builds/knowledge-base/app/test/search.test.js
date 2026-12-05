// Section 8: words, terms, matching and ranking, as one pure function (src/search.js).
// One test per row of the worked examples, run on the seed cards (section 15) as each person can see them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { words, rawWords, stem, queryTerms, loggedQuery, scoreCard, searchCards, STOP_WORDS, MAX_RESULTS } from '../src/search.js';
import { openDb } from '../src/db.js';
import { loadSeed } from '../src/seed.js';
import { createClock } from '../src/clock.js';
import { searchableCards } from '../src/search-ops.js';
import { publishCard } from '../src/card-ops.js';

function seeded() {
  const db = openDb(':memory:');
  loadSeed(db);
  const clock = createClock(db, { dev: true });
  const person = (name) => db.prepare('SELECT * FROM person WHERE name = ?').get(name);
  const cardsFor = (name) => searchableCards(db, person(name), { today: clock.today(), timeZone: clock.timeZone() });
  return { db, clock, person, cardsFor };
}

/** The search as the person sees it: [number, score] in order. */
function run(cards, query) {
  const r = searchCards(query, cards);
  return { ...r, list: r.results.map(({ card, score }) => [card.number, score]) };
}

// ---------- Words ----------

test('words: lowercase, hyphens and apostrophes between letters or digits are removed', () => {
  assert.deepEqual(words('Wi-Fi'), ['wifi']);
  assert.deepEqual(words("isn't"), ['isnt']);
  assert.deepEqual(words('It isn’t on the Wi‑Fi'), ['it', 'isnt', 'on', 'the', 'wifi']); // typographic apostrophe, non-breaking hyphen
  assert.deepEqual(words('two-factor sign-in'), ['twofactor', 'signin']);
  assert.deepEqual(words('re-re-reset'), ['rerereset']);
  assert.deepEqual(words("laptop's"), ['laptop']); // "laptops", then step 3
  assert.deepEqual(words('- dash -start end- '), ['dash', 'start', 'end']); // not between letters: a separator
  assert.deepEqual(words("'quoted'"), ['quoted']);
});

test('words: split on everything that is not a letter or digit, drop words shorter than 2', () => {
  assert.deepEqual(words('How do I connect to the VPN?'), ['how', 'do', 'connect', 'to', 'the', 'vpn']);
  assert.deepEqual(words('Under $500 a year: your team lead approves.'), ['under', '500', 'year', 'your', 'team', 'lead', 'approve']);
  assert.deepEqual(words('tailscale.com/download'), ['tailscale', 'com', 'download']);
  assert.deepEqual(words('**Bold** and `code`_x_'), ['bold', 'and', 'code']);
  assert.deepEqual(words('2fa 2 x'), ['2fa']);
  assert.deepEqual(words('Café Ünïcode'), ['café', 'ünïcode']);
  assert.deepEqual(words(''), []);
  assert.deepEqual(words(null), []);
});

test('words: a word longer than 3 characters ending in "s", but not "ss", "us" or "is", loses the "s"', () => {
  assert.equal(stem('expenses'), 'expense');
  assert.equal(stem('meals'), 'meal');
  assert.equal(stem('pass'), 'pass');
  assert.equal(stem('status'), 'status');
  assert.equal(stem('analysis'), 'analysis');
  assert.equal(stem('bus'), 'bus');
  assert.equal(stem('gas'), 'gas'); // 3 characters: not longer than 3
  assert.equal(stem('rooms'), 'room');
  assert.equal(stem('passes'), 'passe'); // only the final "s"
  assert.deepEqual(words('Meals PASS expenses'), ['meal', 'pass', 'expense']);
});

// ---------- Terms ----------

test('terms: words without duplicates and without stop words', () => {
  assert.equal(STOP_WORDS.size, 36);
  assert.deepEqual(queryTerms('How do I get reimbursed for meals?'), ['reimbursed', 'meal']);
  assert.deepEqual(queryTerms('vpn VPN Vpn not working'), ['vpn', 'not', 'working']);
  assert.deepEqual(queryTerms('meal meals'), ['meal']);
  assert.deepEqual(queryTerms('the and of'), []);
  assert.deepEqual(queryTerms('   '), []);
  assert.deepEqual(queryTerms('?!'), []);
  // "does" is a stop word as typed (step 3 would otherwise turn it into "doe").
  assert.deepEqual(queryTerms('Does it expire?'), ['expire']);
  assert.deepEqual(rawWords('Does'), ['does']);
});

test('a query with no terms shows "Type a word to search for." and is not logged', () => {
  const r = searchCards('the and of', [{ number: 1, title: 'The and of', questions: [], tags: [], body: '', status: 'published', trust: 'verified' }]);
  assert.equal(r.message, 'Type a word to search for.');
  assert.deepEqual(r.results, []);
  assert.equal(r.logQuery, null);
});

test('the logged query is the terms joined by single spaces, at most 200 characters', () => {
  assert.equal(loggedQuery(queryTerms('  How do   I get  reimbursed for MEALS? ')), 'reimbursed meal');
  const many = Array.from({ length: 60 }, (_, i) => `word${i}x`);
  const q = loggedQuery(many);
  assert.ok(q.length <= 200);
  assert.ok(many.join(' ').startsWith(q));
  assert.ok(!q.endsWith(' '));
  assert.equal(loggedQuery(['x'.repeat(250)]).length, 200);
});

// ---------- Matching and ranking ----------

test('scoring: 3 for the title or an alternate question, else 2 for a tag, else 1 for the body, summed over terms', () => {
  const card = { title: 'How do I submit an expense?', questions: ['How do I get reimbursed?'], tags: ['expenses', 'reimbursement'], body: 'Meals are reimbursed. Upload to Brex.' };
  assert.equal(scoreCard(['expense'], card), 3); // title (and a tag): 3, not 5
  assert.equal(scoreCard(['reimbursement'], card), 2);
  assert.equal(scoreCard(['brex'], card), 1);
  assert.equal(scoreCard(['reimbursed', 'meal'], card), 4);
  assert.equal(scoreCard(['nothing'], card), 0);
  assert.equal(scoreCard(['reimburse'], card), 0); // whole words only
});

test('ranking: score, then Verified before Unverified, then title A to Z; at most 20; drafts and archived never', () => {
  const mk = (number, title, trust, status = 'published', body = '') => ({ number, title, questions: [], tags: [], body, status, trust });
  const cards = [
    mk(1, 'beta zebra', 'unverified'),
    mk(2, 'alpha zebra', 'unverified'),
    mk(3, 'Gamma zebra', 'verified'),
    mk(4, 'zebra in a draft', null, 'draft'),
    mk(5, 'archived zebra', null, 'archived'),
    mk(6, 'Delta', 'verified', 'published', 'a zebra in the body'),
  ];
  assert.deepEqual(searchCards('zebra', cards).results.map((r) => r.card.number), [3, 2, 1, 6]);
  const lots = Array.from({ length: 25 }, (_, i) => mk(100 + i, `Zebra ${String(i).padStart(2, '0')}`, 'verified'));
  const r = searchCards('zebra', lots);
  assert.equal(r.results.length, MAX_RESULTS);
  assert.equal(r.total, 25);
  assert.equal(r.results[0].card.number, 100);
});

// ---------- Worked examples (signed in as Jo Park unless noted) ----------

test('worked example: "vpn not working" → KB-101 (9)', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'vpn not working');
  assert.deepEqual(r.terms, ['vpn', 'not', 'working']);
  assert.deepEqual(r.list, [[101, 9]]);
});

test('worked example: "password" → KB-102 (3), KB-103 (3): the verified card first', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'password');
  assert.deepEqual(r.terms, ['password']);
  assert.deepEqual(r.list, [[102, 3], [103, 3]]);
  assert.equal(r.results[0].card.trust, 'verified');
  assert.equal(r.results[1].card.trust, 'unverified');
  assert.equal(r.results[1].card.trustText, 'Review was due Sun 4 Oct.');
});

test('worked example: "laptop" → KB-102 (3), KB-101 (1), KB-112 (1)', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'laptop');
  assert.deepEqual(r.terms, ['laptop']);
  assert.deepEqual(r.list, [[102, 3], [101, 1], [112, 1]]);
});

test('worked example: "office" → KB-103 (3), KB-109 (2); draft KB-110 not shown', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'office');
  assert.deepEqual(r.terms, ['office']);
  assert.deepEqual(r.list, [[103, 3], [109, 2]]);
  // Even Ana, who edits the collection and created the draft, never gets it in search.
  assert.deepEqual(run(seeded().cardsFor('Ana Lima'), 'office').list, [[103, 3], [109, 2]]);
});

test('worked example: "How do I get reimbursed for meals?" → KB-105 (4)', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'How do I get reimbursed for meals?');
  assert.deepEqual(r.terms, ['reimbursed', 'meal']);
  assert.deepEqual(r.list, [[105, 4]]);
});

test('worked example: "Wi-Fi" → KB-103 (3)', () => {
  const r = run(seeded().cardsFor('Jo Park'), 'Wi-Fi');
  assert.deepEqual(r.terms, ['wifi']);
  assert.deepEqual(r.list, [[103, 3]]);
});

test('worked example: "discount" → none for Jo; KB-107 (3) for Lee Park', () => {
  const s = seeded();
  const jo = run(s.cardsFor('Jo Park'), 'discount');
  assert.deepEqual(jo.terms, ['discount']);
  assert.deepEqual(jo.list, []);
  assert.equal(jo.logQuery, 'discount');
  assert.deepEqual(run(s.cardsFor('Lee Park'), 'discount').list, [[107, 3]]);
});

test('worked example: "parking pass" → none while KB-110 is a draft; KB-110 (6) once published', () => {
  const s = seeded();
  const before = run(s.cardsFor('Jo Park'), 'parking pass');
  assert.deepEqual(before.terms, ['parking', 'pass']);
  assert.deepEqual(before.list, []);
  publishCard(s.db, s.clock, s.person('Ana Lima'), 110, { version: '0', verify_now: '1' });
  assert.deepEqual(run(s.cardsFor('Jo Park'), 'parking pass').list, [[110, 6]]);
});

test('search inputs: only published cards in collections the person can see (R2)', () => {
  const s = seeded();
  const nums = (name) => s.cardsFor(name).map((c) => c.number).sort((a, b) => a - b);
  assert.deepEqual(nums('Jo Park'), [101, 102, 103, 104, 105, 106, 109, 112]);
  assert.deepEqual(nums('Lee Park'), [101, 102, 103, 104, 105, 106, 107, 109, 112]);
  assert.deepEqual(nums('Dana Ruiz'), [101, 102, 103, 104, 105, 106, 107, 108, 109, 112]);
  // Archived KB-111 is in Ben's own collection but never searchable.
  assert.deepEqual(run(s.cardsFor('Ben Cho'), 'shared drive').list, []);
});
