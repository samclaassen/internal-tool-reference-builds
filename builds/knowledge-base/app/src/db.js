// SQLite database (node:sqlite) and the data model from section 5 of the blueprint.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Booleans are INTEGER 0/1. Timestamps are UTC ISO 8601 text ("2026-10-13T14:00:00Z").
// Dates are YYYY-MM-DD text in the team time zone. Lists (questions, tags) and event data are JSON text.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL CHECK (length(company_name) BETWEEN 1 AND 60),
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  last_daily_run_at TEXT
);

CREATE TABLE IF NOT EXISTS team (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 40)
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) > 0),
  team_id TEXT NOT NULL REFERENCES team(id),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  slack_user_id TEXT UNIQUE,
  slack_lookup_error TEXT
);

CREATE TABLE IF NOT EXISTS collection (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  description TEXT CHECK (description IS NULL OR length(description) <= 300),
  visibility TEXT NOT NULL CHECK (visibility IN ('everyone', 'teams'))
);

CREATE TABLE IF NOT EXISTS collection_team (
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL REFERENCES team(id),
  UNIQUE (collection_id, team_id)
);

CREATE TABLE IF NOT EXISTS collection_editor (
  collection_id TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES person(id),
  UNIQUE (collection_id, person_id)
);

CREATE TABLE IF NOT EXISTS card (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE CHECK (number >= 101),
  collection_id TEXT NOT NULL REFERENCES collection(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 5 AND 120),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 5000),
  questions TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  owner_id TEXT REFERENCES person(id),
  review_interval_days INTEGER DEFAULT 90 CHECK (review_interval_days IS NULL OR review_interval_days IN (30, 90, 180, 365)),
  verified_at TEXT,
  verified_by TEXT REFERENCES person(id),
  verified_until TEXT,
  needs_verification TEXT CHECK (needs_verification IS NULL OR needs_verification IN ('not_verified', 'edited', 'restored')),
  needs_verification_by TEXT REFERENCES person(id),
  needs_verification_at TEXT,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  updated_by TEXT REFERENCES person(id),
  updated_at TEXT,
  archived_by TEXT REFERENCES person(id),
  archived_at TEXT,
  reminder_sent_for TEXT,
  overdue_sent_for TEXT,
  CHECK (status = 'draft' OR owner_id IS NOT NULL),
  CHECK (status = 'draft' OR length(body) BETWEEN 1 AND 5000),
  CHECK (status = 'draft' OR version >= 1)
);

CREATE TABLE IF NOT EXISTS card_version (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES card(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  questions TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  change_note TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL REFERENCES person(id),
  published_at TEXT NOT NULL,
  UNIQUE (card_id, number)
);

CREATE TABLE IF NOT EXISTS flag (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES card(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_at TEXT,
  resolved_by TEXT REFERENCES person(id),
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('verified', 'archived', 'withdrawn'))
);
-- At most one open flag per person per card.
CREATE UNIQUE INDEX IF NOT EXISTS flag_one_open ON flag(card_id, person_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS follow (
  card_id TEXT NOT NULL REFERENCES card(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  UNIQUE (card_id, person_id)
);

CREATE TABLE IF NOT EXISTS card_event (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES card(id),
  actor_id TEXT REFERENCES person(id),
  created_at TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('created', 'published', 'updated', 'verified', 'flagged', 'flag_withdrawn', 'owner_changed', 'archived', 'restored')),
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS search_log (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL CHECK (length(query) <= 200),
  result_count INTEGER NOT NULL CHECK (result_count >= 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('verify_request', 'card_updated', 'flagged', 'flag_resolved', 'review_due', 'review_overdue')),
  person_id TEXT NOT NULL REFERENCES person(id),
  to_email TEXT NOT NULL,
  card_id TEXT REFERENCES card(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'logged', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

-- Internal bookkeeping that is not part of the domain model:
-- next_card_number (R5: numbers are never reused, even after a draft is deleted) and
-- dev_clock (the development clock, section 13; ignored in production).
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Versions are never changed or deleted (R6).
CREATE TRIGGER IF NOT EXISTS card_version_no_update BEFORE UPDATE ON card_version
BEGIN SELECT RAISE(ABORT, 'Card versions are never changed.'); END;
CREATE TRIGGER IF NOT EXISTS card_version_no_delete BEFORE DELETE ON card_version
BEGIN SELECT RAISE(ABORT, 'Card versions are never deleted.'); END;

-- Events are append-only, except when a draft is deleted (R19).
CREATE TRIGGER IF NOT EXISTS card_event_no_update BEFORE UPDATE ON card_event
BEGIN SELECT RAISE(ABORT, 'Card events are never edited.'); END;
CREATE TRIGGER IF NOT EXISTS card_event_no_delete BEFORE DELETE ON card_event
WHEN (SELECT status FROM card WHERE id = OLD.card_id) IS NOT 'draft'
BEGIN SELECT RAISE(ABORT, 'Card events are only deleted with a deleted draft.'); END;
`;

export const TABLES = [
  'notification', 'search_log', 'card_event', 'follow', 'flag', 'card_version', 'card',
  'collection_editor', 'collection_team', 'collection', 'person', 'team', 'settings', 'app_meta',
];

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

/** Drop everything and recreate the empty schema ("deletes every row", section 13). */
export function wipe(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
}

/** Run fn inside a transaction; roll back if it throws. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get() || { company_name: 'Knowledge Base', time_zone: 'America/New_York', last_daily_run_at: null };
}
