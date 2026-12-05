// Database: real SQLite via node:sqlite. Schema follows section 5 of the blueprint.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export function newId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

// Tables in drop order (children first).
const TABLES = [
  'notification_attempt', 'session', 'login_token', 'notification', 'event', 'follow_up', 'status_change',
  'vote', 'feedback', 'theme', 'customer_domain', 'customer', 'settings', 'person', 'app_meta',
];

export const SCHEMA = `
-- Person
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND email LIKE '%_@_%'),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- Settings (one row)
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL CHECK (length(trim(company_name)) BETWEEN 1 AND 60),
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  follow_up_template TEXT NOT NULL CHECK (length(trim(follow_up_template)) BETWEEN 1 AND 2000)
);

-- Customer (an account)
CREATE TABLE IF NOT EXISTS customer (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 80),
  mrr_cents INTEGER NOT NULL DEFAULT 0 CHECK (mrr_cents >= 0 AND typeof(mrr_cents) = 'integer'),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
);

-- Customer.domains: the list of email domains. A domain belongs to at most one customer (PRIMARY KEY).
CREATE TABLE IF NOT EXISTS customer_domain (
  domain TEXT PRIMARY KEY CHECK (domain = lower(domain) AND instr(domain, '@') = 0),
  customer_id TEXT NOT NULL REFERENCES customer(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS customer_domain_customer ON customer_domain(customer_id);

-- Theme
CREATE TABLE IF NOT EXISTS theme (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (name = trim(name) AND length(name) BETWEEN 3 AND 80),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  promoted_at TEXT,
  owner_id TEXT REFERENCES person(id),
  status TEXT CHECK (status IN ('under_review', 'planned', 'in_progress', 'shipped', 'not_planned')),
  CHECK (promoted_at IS NULL OR owner_id IS NOT NULL),
  CHECK ((promoted_at IS NULL) = (status IS NULL))
);

-- Feedback
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customer(id),
  source TEXT NOT NULL CHECK (source IN ('email', 'call', 'ticket', 'chat', 'in_app', 'other')),
  from_name TEXT CHECK (from_name IS NULL OR length(from_name) <= 100),
  from_email TEXT CHECK (from_email IS NULL OR (from_email = lower(from_email) AND from_email LIKE '%_@_%')),
  quote TEXT NOT NULL CHECK (quote = trim(quote) AND length(quote) BETWEEN 10 AND 3000),
  received_at TEXT NOT NULL,
  captured_by TEXT REFERENCES person(id),
  external_id TEXT UNIQUE CHECK (external_id IS NULL OR length(external_id) BETWEEN 1 AND 200),
  state TEXT NOT NULL DEFAULT 'inbox' CHECK (state IN ('inbox', 'linked', 'dismissed')),
  theme_id TEXT REFERENCES theme(id),
  dismiss_reason TEXT CHECK (dismiss_reason IS NULL OR length(dismiss_reason) BETWEEN 5 AND 300),
  created_at TEXT NOT NULL,
  CHECK ((state = 'linked') = (theme_id IS NOT NULL)),
  CHECK ((state = 'dismissed') = (dismiss_reason IS NOT NULL)),
  CHECK (state <> 'linked' OR customer_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS feedback_theme ON feedback(theme_id);
CREATE INDEX IF NOT EXISTS feedback_customer ON feedback(customer_id);

-- Vote (one per customer account per theme)
CREATE TABLE IF NOT EXISTS vote (
  theme_id TEXT NOT NULL REFERENCES theme(id),
  customer_id TEXT NOT NULL REFERENCES customer(id),
  recorded_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (theme_id, customer_id)
);

-- StatusChange (append-only)
CREATE TABLE IF NOT EXISTS status_change (
  id TEXT PRIMARY KEY,
  theme_id TEXT NOT NULL REFERENCES theme(id),
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('under_review', 'planned', 'in_progress', 'shipped', 'not_planned')),
  to_status TEXT NOT NULL CHECK (to_status IN ('under_review', 'planned', 'in_progress', 'shipped', 'not_planned')),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 5 AND 500),
  actor_id TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS status_change_no_update BEFORE UPDATE ON status_change
BEGIN SELECT RAISE(ABORT, 'status history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS status_change_no_delete BEFORE DELETE ON status_change
BEGIN SELECT RAISE(ABORT, 'status history is append-only'); END;

-- FollowUp
CREATE TABLE IF NOT EXISTS follow_up (
  id TEXT PRIMARY KEY,
  theme_id TEXT NOT NULL REFERENCES theme(id),
  shipped_change_id TEXT NOT NULL REFERENCES status_change(id),
  customer_id TEXT NOT NULL REFERENCES customer(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'emailed', 'contacted', 'cancelled')),
  done_by TEXT REFERENCES person(id),
  done_at TEXT,
  note TEXT CHECK (note IS NULL OR length(note) <= 300),
  UNIQUE (shipped_change_id, customer_id)
);

-- Event (activity log; append-only, never updated or deleted)
-- feedback_id has no foreign key on purpose: R14 deletes feedback but its feedback_deleted event keeps the id.
CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES person(id),
  feedback_id TEXT,
  theme_id TEXT REFERENCES theme(id),
  type TEXT NOT NULL CHECK (type IN ('captured', 'inbound_received', 'customer_assigned', 'linked', 'unlinked',
    'dismissed', 'restored', 'theme_created', 'vote_added', 'vote_removed', 'promoted', 'status_changed',
    'owner_changed', 'follow_up_emailed', 'follow_up_contacted', 'feedback_deleted', 'customer_changed')),
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_theme ON event(theme_id);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

-- Notification (outbox)
CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  person_id TEXT REFERENCES person(id),
  theme_id TEXT REFERENCES theme(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

-- Supporting tables for sign-in and the development clock (not part of the business data model).
CREATE TABLE IF NOT EXISTS login_token (
  token_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS session (
  id_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
-- How many times the scheduled job has retried a notification (section 10: up to 5 retries). Support table, not business data.
CREATE TABLE IF NOT EXISTS notification_attempt (
  notification_id TEXT PRIMARY KEY REFERENCES notification(id),
  retries INTEGER NOT NULL DEFAULT 0 CHECK (retries >= 0),
  last_attempt_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

export function dropAll(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
}

// Run fn inside a transaction. Nested calls join the outer transaction.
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

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
