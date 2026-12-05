import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { nowIso } from './clock.js';

// Domain tables: section 5 of the spec, one table per entity, same field names.
const DOMAIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  location_name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  min_rest_minutes INTEGER NOT NULL DEFAULT 600 CHECK (min_rest_minutes >= 0)
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  phone TEXT,
  is_manager INTEGER NOT NULL DEFAULT 0 CHECK (is_manager IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  wage_cents INTEGER NOT NULL DEFAULT 0 CHECK (wage_cents >= 0),
  max_weekly_minutes INTEGER NOT NULL DEFAULT 2400 CHECK (max_weekly_minutes >= 0),
  calendar_token TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS position (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS person_position (
  person_id TEXT NOT NULL REFERENCES person(id),
  position_id TEXT NOT NULL REFERENCES position(id),
  PRIMARY KEY (person_id, position_id)
);

CREATE TABLE IF NOT EXISTS availability (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS time_off (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'declined')),
  reason TEXT,
  decided_by TEXT REFERENCES person(id),
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS template (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position_id TEXT NOT NULL REFERENCES position(id),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  weekdays TEXT NOT NULL -- JSON list of weekday numbers, 1 is Monday
);

CREATE TABLE IF NOT EXISTS week (
  id TEXT PRIMARY KEY,
  week_start TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at TEXT,
  published_by TEXT REFERENCES person(id)
);

CREATE TABLE IF NOT EXISTS shift (
  id TEXT PRIMARY KEY,
  week_id TEXT NOT NULL REFERENCES week(id),
  position_id TEXT NOT NULL REFERENCES position(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  person_id TEXT REFERENCES person(id),
  note TEXT,
  override_note TEXT,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS shift_person ON shift(person_id, starts_at);
CREATE INDEX IF NOT EXISTS shift_week ON shift(week_id);

CREATE TABLE IF NOT EXISTS shift_request (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('claim', 'swap', 'drop')),
  shift_id TEXT NOT NULL REFERENCES shift(id),
  requested_by TEXT NOT NULL REFERENCES person(id),
  target_person_id TEXT REFERENCES person(id),
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending_target', 'pending_manager', 'approved', 'declined', 'cancelled')),
  decided_by TEXT REFERENCES person(id),
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_id TEXT,
  type TEXT NOT NULL,
  shift_id TEXT,
  week_id TEXT,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
`;

// Infrastructure tables (not part of the product data model): sign-in
// sessions and development-only state such as the clock offset.
const INFRA_SCHEMA = `
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dev_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const DOMAIN_TABLES = [
  'shift_request', 'shift', 'week', 'template', 'time_off', 'availability',
  'person_position', 'position', 'person', 'settings', 'event', 'notification',
];

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(DOMAIN_SCHEMA);
  db.exec(INFRA_SCHEMA);
  return db;
}

// Development reset: drop and recreate every domain table (sessions survive,
// so the signed-in seed person stays signed in).
export function recreateDomainTables(db) {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of DOMAIN_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(DOMAIN_SCHEMA);
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function newId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

export function newToken() {
  return randomBytes(24).toString('base64url');
}

// R9: every change writes an event. Events are never edited or deleted
// (enforced by triggers above).
export function logEvent(db, { actor_id = null, type, shift_id = null, week_id = null, data = {} }) {
  db.prepare('INSERT INTO event (id, at, actor_id, type, shift_id, week_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('evt'), nowIso(), actor_id, type, shift_id, week_id, JSON.stringify(data));
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get();
}

export function getDevState(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM dev_state WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setDevState(db, key, value) {
  db.prepare('INSERT INTO dev_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
