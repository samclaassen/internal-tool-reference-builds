// Search (section 8): words, terms, matching and ranking. Pure functions: no database, no clock.
// The caller (src/search-ops.js) passes in the cards the person can see, each with its trust already
// computed (section 6), and writes the SearchLog row (R14).

/** Section 8 "Terms": the stop words. */
export const STOP_WORDS = new Set(('a an and are as at be by can do does for from get how i in is it me my of on or our '
  + 'the to we what when where who why with you your').split(' '));

export const MAX_RESULTS = 20;
export const MAX_LOGGED_QUERY = 200;
export const NO_TERMS_MESSAGE = 'Type a word to search for.';

const len = (s) => [...s].length;

// Hyphens (-, U+2010 hyphen, U+2011 non-breaking hyphen) and apostrophes (', U+2019) between letters or digits.
const JOINERS = /(?<=[\p{L}\p{N}])[-‐‑'’]+(?=[\p{L}\p{N}])/gu;
const SEPARATORS = /[^\p{L}\p{N}]+/u;

/** Steps 1 and 2: lowercase, remove joining hyphens and apostrophes, split, drop words shorter than 2. */
export function rawWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(JOINERS, '')
    .split(SEPARATORS)
    .filter((w) => len(w) >= 2);
}

/** Step 3: a word longer than 3 characters ending in "s", but not "ss", "us" or "is", loses the "s". */
export function stem(word) {
  if (len(word) > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** The one function that turns text into words, for queries and cards alike (section 8 "Words"). */
export function words(text) {
  return rawWords(text).map(stem);
}

/**
 * A query's terms: its words without duplicates and without stop words, in the order typed.
 * A word is a stop word when its lowercase form (before step 3) is in the list, so "does" is dropped
 * rather than becoming "doe".
 */
export function queryTerms(query) {
  const out = [];
  for (const w of rawWords(query)) {
    if (STOP_WORDS.has(w)) continue;
    const t = stem(w);
    if (STOP_WORDS.has(t) || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}

/** The SearchLog query (R14): the terms joined by single spaces, at most 200 characters (whole terms). */
export function loggedQuery(terms) {
  let out = '';
  for (const t of terms) {
    const next = out ? `${out} ${t}` : t;
    if (len(next) > MAX_LOGGED_QUERY) break;
    out = next;
  }
  if (!out && terms.length) out = [...terms[0]].slice(0, MAX_LOGGED_QUERY).join('');
  return out;
}

function wordSet(texts) {
  const set = new Set();
  for (const t of texts) for (const w of words(t)) set.add(w);
  return set;
}

/**
 * Score of one card for the terms: for each term, 3 if it is a word of the title or an alternate question,
 * otherwise 2 if it is a word of a tag, otherwise 1 if it is a word of the body.
 */
export function scoreCard(terms, card) {
  const heading = wordSet([card.title, ...(card.questions || [])]);
  const tags = wordSet(card.tags || []);
  const body = wordSet([card.body || '']);
  let score = 0;
  for (const t of terms) {
    if (heading.has(t)) score += 3;
    else if (tags.has(t)) score += 2;
    else if (body.has(t)) score += 1;
  }
  return score;
}

const byTitle = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/**
 * Search (section 8). The one pure function behind the search box and, later, /kb in Slack.
 *
 * query  the text as typed
 * cards  the cards in collections the person can see (R2):
 *        [{ number, title, questions: [], tags: [], body, status, trust: 'verified' | 'unverified' | null, ... }]
 *        Anything that isn't published is left out here too, so drafts and archived cards never appear.
 *
 * returns { terms, message, results: [{ card, score }] (at most 20), total (matching cards before the cap),
 *           logQuery (the SearchLog query, or null when nothing is logged) }
 * Order: score, highest first; then Verified before Unverified; then title A to Z (then number).
 */
export function searchCards(query, cards) {
  const terms = queryTerms(query);
  if (!terms.length) return { terms, message: NO_TERMS_MESSAGE, results: [], total: 0, logQuery: null };
  const matches = [];
  for (const card of cards) {
    if (card.status !== 'published') continue;
    const score = scoreCard(terms, card);
    if (score > 0) matches.push({ card, score });
  }
  matches.sort((a, b) => (b.score - a.score)
    || ((a.card.trust === 'verified' ? 0 : 1) - (b.card.trust === 'verified' ? 0 : 1))
    || byTitle(a.card.title, b.card.title)
    || a.card.number - b.card.number);
  return { terms, message: '', results: matches.slice(0, MAX_RESULTS), total: matches.length, logQuery: loggedQuery(terms) };
}

/** The query as it is echoed back: "No cards match "parking pass"." */
export function displayQuery(query) {
  return String(query ?? '').replace(/\s+/g, ' ').trim();
}
