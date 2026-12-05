import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Data model from section 5 of the blueprint. All IDs are strings; timestamps are
// UTC ISO-8601 strings; dates are 'YYYY-MM-DD' calendar dates in the team time zone.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) > 0),
  title TEXT,
  manager_id TEXT REFERENCES person(id),
  is_people_team INTEGER NOT NULL DEFAULT 0 CHECK (is_people_team IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  start_date TEXT CHECK (start_date IS NULL OR start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  it_owner_id TEXT REFERENCES person(id),
  people_owner_id TEXT REFERENCES person(id),
  digest_hour INTEGER NOT NULL DEFAULT 8 CHECK (digest_hour BETWEEN 0 AND 23)
);

CREATE TABLE IF NOT EXISTS template (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 80),
  kind TEXT NOT NULL CHECK (kind IN ('base', 'add_on')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS template_task (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES template(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  owner_role TEXT NOT NULL CHECK (owner_role IN ('manager', 'it', 'people', 'buddy', 'new_hire')),
  offset_days INTEGER NOT NULL CHECK (offset_days BETWEEN -60 AND 120),
  is_check_in INTEGER NOT NULL DEFAULT 0 CHECK (is_check_in IN (0, 1)),
  position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS template_task_by_template ON template_task(template_id, position);

CREATE TABLE IF NOT EXISTS onboarding (
  id TEXT PRIMARY KEY,
  new_hire_id TEXT NOT NULL REFERENCES person(id),
  manager_id TEXT NOT NULL REFERENCES person(id),
  buddy_id TEXT REFERENCES person(id),
  start_date TEXT NOT NULL,
  title TEXT,
  template_names TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'in_progress', 'completed', 'cancelled')),
  cancel_reason TEXT,
  created_by TEXT REFERENCES person(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY,
  onboarding_id TEXT NOT NULL REFERENCES onboarding(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  owner_role TEXT NOT NULL CHECK (owner_role IN ('manager', 'it', 'people', 'buddy', 'new_hire')),
  owner_id TEXT NOT NULL REFERENCES person(id),
  offset_days INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  is_check_in INTEGER NOT NULL DEFAULT 0 CHECK (is_check_in IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped')),
  done_at TEXT,
  done_by TEXT REFERENCES person(id),
  skip_reason TEXT CHECK (skip_reason IS NULL OR length(skip_reason) BETWEEN 3 AND 200),
  check_in_note TEXT CHECK (check_in_note IS NULL OR (is_check_in = 1 AND length(check_in_note) BETWEEN 5 AND 2000))
);
CREATE INDEX IF NOT EXISTS task_by_onboarding ON task(onboarding_id);
CREATE INDEX IF NOT EXISTS task_by_owner ON task(owner_id, status);

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  onboarding_id TEXT NOT NULL REFERENCES onboarding(id),
  actor_id TEXT REFERENCES person(id),
  type TEXT NOT NULL CHECK (type IN ('created', 'start_date_moved', 'task_done', 'task_reopened', 'task_skipped',
    'task_reassigned', 'buddy_set', 'cancelled', 'completed', 'reminded')),
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_by_onboarding ON event(onboarding_id, created_at);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('digest', 'pre_start', 'assigned', 'cancelled')),
  to_email TEXT NOT NULL,
  person_id TEXT REFERENCES person(id),
  onboarding_id TEXT REFERENCES onboarding(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS digest_run (
  person_id TEXT NOT NULL REFERENCES person(id),
  date TEXT NOT NULL,
  PRIMARY KEY (person_id, date)
);
`;

// Infrastructure tables (not part of the business data model): sign-in sessions and
// small key/value app state such as the development clock offset. They survive a reset.
export const INFRA_SCHEMA = `
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

// Children first so dropping never trips a foreign key.
const DATA_TABLES = ['digest_run', 'notification', 'event', 'task', 'onboarding', 'template_task', 'template', 'settings', 'person'];

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  db.exec(INFRA_SCHEMA);
  return db;
}

export function tx(db, fn) {
  if (db.isTransaction) return fn();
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

/** Drop and recreate every business table (used by "Reset to seed data"). Call inside tx. */
export function recreateDataTables(db) {
  db.exec('PRAGMA defer_foreign_keys = ON');
  for (const t of DATA_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec(SCHEMA);
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function getState(db, key) {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setState(db, key, value) {
  db.prepare('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get() ?? null;
}
