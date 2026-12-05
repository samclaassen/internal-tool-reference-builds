// Search and Recently changed against the database (section 8, section 10 screen 1).
// runSearch is the only place in the app that writes a SearchLog row (R14, R18).
import { randomUUID } from 'node:crypto';
import { getCollection } from './admin-ops.js';
import { canSeeCollectionId, cardLists, trustOf, visibleCollections } from './card-ops.js';
import { searchCards } from './search.js';

/** The search inputs for a person: published cards in collections they can see (R2), with trust (section 6). */
export function searchableCards(db, person, { today, timeZone }) {
  const out = [];
  for (const collection of visibleCollections(db, person)) {
    for (const card of db.prepare("SELECT * FROM card WHERE collection_id = ? AND status = 'published'").all(collection.id)) {
      const t = trustOf(db, card, { today, timeZone, collection });
      out.push({
        number: card.number,
        title: card.title,
        body: card.body,
        status: card.status,
        ...cardLists(card),
        trust: t.trust,
        trustText: t.text,
        dueSoon: t.dueSoon,
        collectionName: collection.name,
        collectionId: collection.id,
        updatedAt: card.updated_at,
      });
    }
  }
  return out;
}

/**
 * Run a submitted search for a person. When the query has at least one term, writes one SearchLog row with
 * the terms and the number of results the person got, and never who searched (R14).
 * Pass { log: false } to search without logging (not used by any screen).
 */
export function runSearch(db, clock, person, query, { log = true } = {}) {
  const result = searchCards(query, searchableCards(db, person, { today: clock.today(), timeZone: clock.timeZone() }));
  if (log && result.logQuery) {
    db.prepare('INSERT INTO search_log (id, query, result_count, created_at) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), result.logQuery, result.results.length, clock.nowIso());
  }
  return result;
}

/**
 * Recently changed (screen 1): the 10 most recently published versions of cards that are published now and
 * that the person can see, newest first. Reads only.
 */
export function recentlyChanged(db, person, limit = 10) {
  const rows = db.prepare(`SELECT v.number AS version, v.title, v.change_note, v.published_at, p.name AS author_name,
      c.number, c.collection_id
    FROM card_version v
    JOIN card c ON c.id = v.card_id
    JOIN person p ON p.id = v.author_id
    WHERE c.status = 'published'
    ORDER BY v.published_at DESC, c.number DESC, v.number DESC`).all();
  const seen = new Map();
  const out = [];
  for (const r of rows) {
    if (!seen.has(r.collection_id)) {
      const collection = getCollection(db, r.collection_id);
      seen.set(r.collection_id, !!collection && canSeeCollectionId(db, person, collection));
    }
    if (!seen.get(r.collection_id)) continue;
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}
