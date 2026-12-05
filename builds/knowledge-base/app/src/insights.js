// Insights (section 10, screen 6) and the Cards CSV (screen 10). Reads only: nothing here writes (R18).
// Trust and scores are computed per request from section 6 (R12). Callers check that the person is an admin.
import { getPerson } from './admin-ops.js';
import { cardLists, kb, openFlags, trustOf } from './card-ops.js';
import { verificationScore } from './trust.js';
import { isoZ } from './time.js';

const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/** Every published card with its collection and trust. */
function publishedWithTrust(db, { today, timeZone }) {
  const collections = db.prepare('SELECT * FROM collection ORDER BY name COLLATE NOCASE').all();
  const byId = new Map(collections.map((c) => [c.id, c]));
  const cards = db.prepare("SELECT * FROM card WHERE status = 'published' ORDER BY number").all()
    .map((card) => {
      const collection = byId.get(card.collection_id);
      return { card, collection, t: trustOf(db, card, { today, timeZone, collection }) };
    });
  return { collections, cards };
}

/**
 * The Insights data:
 *   score         overall verification score of every published card
 *   byCollection  [{ id, name, ...score }] for every collection, A to Z
 *   needsReview   unverified published cards grouped by owner: [{ ownerName, inactive, cards: [{ number, title, collectionName, reason }] }],
 *                 owners A to Z, cards by number
 *   noResults     SearchLog rows with result_count 0 from the last 30 days, grouped by query:
 *                 [{ query, count, last }] by count, then most recent, then query A to Z
 */
export function insightsData(db, clock) {
  const today = clock.today();
  const timeZone = clock.timeZone();
  const { collections, cards } = publishedWithTrust(db, { today, timeZone });
  const isVerified = (x) => x.t.trust === 'verified';

  const score = verificationScore(cards.filter(isVerified).length, cards.length);
  const byCollection = collections.map((c) => {
    const mine = cards.filter((x) => x.collection.id === c.id);
    return { id: c.id, name: c.name, ...verificationScore(mine.filter(isVerified).length, mine.length) };
  });

  const groups = new Map();
  for (const x of cards) {
    if (x.t.trust !== 'unverified') continue;
    const key = x.card.owner_id || '';
    if (!groups.has(key)) {
      const owner = x.card.owner_id ? getPerson(db, x.card.owner_id) : null;
      groups.set(key, { ownerId: key || null, ownerName: owner ? owner.name : 'No owner', inactive: !!owner && !owner.active, cards: [] });
    }
    groups.get(key).cards.push({ number: x.card.number, title: x.card.title, collectionName: x.collection.name, reason: x.t.text });
  }
  const needsReview = [...groups.values()].sort((a, b) => byName(a.ownerName, b.ownerName));

  // "The last 30 days": searches at or after this moment 30 days ago.
  const since = isoZ(clock.nowMs() - 30 * 24 * 60 * 60 * 1000);
  const noResults = db.prepare(`SELECT query, COUNT(*) AS count, MAX(created_at) AS last FROM search_log
    WHERE result_count = 0 AND created_at >= ?
    GROUP BY query ORDER BY count DESC, last DESC, query`).all(since)
    .map((r) => ({ query: r.query, count: r.count, last: r.last }));

  return { today, timeZone, since, score, byCollection, needsReview, noResults };
}

// ---------- Cards CSV (screen 10) ----------

export const CSV_COLUMNS = ['number', 'title', 'collection', 'status', 'trust', 'trust_reason', 'owner', 'owner_email',
  'review_interval_days', 'verified_at', 'verified_by', 'verified_until', 'version', 'updated_at', 'updated_by',
  'open_flags', 'tags', 'questions'];

/** One CSV field: quoted when it has a comma, a quote or a line break; quotes are doubled. */
export function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows, columns = CSV_COLUMNS) {
  return [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/** One row per card in any status, ordered by number (screen 10). */
export function cardsCsvRows(db, clock) {
  const today = clock.today();
  const timeZone = clock.timeZone();
  const collections = new Map(db.prepare('SELECT * FROM collection').all().map((c) => [c.id, c]));
  const people = new Map(db.prepare('SELECT * FROM person').all().map((p) => [p.id, p]));
  const name = (id) => (id && people.get(id) ? people.get(id).name : '');
  return db.prepare('SELECT * FROM card ORDER BY number').all().map((card) => {
    const collection = collections.get(card.collection_id);
    const t = trustOf(db, card, { today, timeZone, collection });
    const owner = card.owner_id ? people.get(card.owner_id) : null;
    const { questions, tags } = cardLists(card);
    return {
      number: kb(card.number),
      title: card.title,
      collection: collection ? collection.name : '',
      status: card.status,
      trust: t.trust || '',
      trust_reason: t.trust === 'unverified' ? t.text : '',
      owner: owner ? owner.name : '',
      owner_email: owner ? owner.email : '',
      review_interval_days: card.review_interval_days ?? '',
      verified_at: card.verified_at || '',
      verified_by: name(card.verified_by),
      verified_until: card.verified_until || '',
      version: card.version,
      updated_at: card.updated_at || '',
      updated_by: name(card.updated_by),
      open_flags: openFlags(db, card.id).length,
      tags: tags.join('|'),
      questions: questions.join(' | '),
    };
  });
}

export function cardsCsvFilename(today) {
  return `cards-${today}.csv`;
}
