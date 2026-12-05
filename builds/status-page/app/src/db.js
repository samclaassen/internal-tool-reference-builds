// Database: a real SQLite file through node:sqlite (DatabaseSync).
// Tables follow section 5 of the blueprint. Timestamps are ISO 8601 strings in UTC.
// List-valued fields (component_statuses, components, component_ids, data) are JSON text.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const COMPONENT_STATUSES = [
  'operational',
  'degraded_performance',
  'partial_outage',
  'major_outage',
  'under_maintenance',
];
export const INCIDENT_STATUSES = ['draft', 'investigating', 'identified', 'monitoring', 'resolved'];
export const UPDATE_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'];
export const IMPACTS = ['none', 'minor', 'major', 'critical'];
export const MAINTENANCE_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'];
export const NOTIFICATION_STATUSES = ['queued', 'sent', 'failed', 'logged'];

const inList = (col, values) => `${col} IN (${values.map((v) => `'${v}'`).join(', ')})`;

// Section 5 data model. Dropped and recreated by "Reset to seed data".
export const DATA_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  page_name TEXT NOT NULL,
  company_name TEXT NOT NULL,
  logo TEXT,
  time_zone TEXT NOT NULL DEFAULT 'America/Chicago',
  support_url TEXT,
  from_email TEXT
);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (${inList('role', ['admin', 'responder'])}),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS component_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  components TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS components (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  group_id TEXT REFERENCES component_groups(id),
  position INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'operational' CHECK (${inList('status', COMPONENT_STATUSES)}),
  created_at TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  automation_token TEXT NOT NULL,
  auto_publish INTEGER NOT NULL DEFAULT 0 CHECK (auto_publish IN (0, 1)),
  template_id TEXT REFERENCES templates(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (${inList('status', INCIDENT_STATUSES)}),
  impact TEXT NOT NULL DEFAULT 'minor' CHECK (${inList('impact', IMPACTS)}),
  started_at TEXT,
  resolved_at TEXT,
  postmortem TEXT,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS incident_updates (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (${inList('status', UPDATE_STATUSES)}),
  message TEXT NOT NULL CHECK (length(message) BETWEEN 10 AND 2000),
  component_statuses TEXT NOT NULL DEFAULT '[]',
  notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1)),
  published_at TEXT,
  author_id TEXT
);

CREATE TABLE IF NOT EXISTS maintenances (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  components TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (${inList('status', MAINTENANCE_STATUSES)}),
  notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1))
);

CREATE TABLE IF NOT EXISTS status_changes (
  id TEXT PRIMARY KEY,
  component_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (${inList('status', COMPONENT_STATUSES)}),
  at TEXT NOT NULL,
  incident_id TEXT,
  maintenance_id TEXT,
  actor TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS status_changes_component_at ON status_changes (component_id, at);

CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  all_components INTEGER NOT NULL DEFAULT 1 CHECK (all_components IN (0, 1)),
  component_ids TEXT NOT NULL DEFAULT '[]',
  confirm_token TEXT,
  confirmed_at TEXT,
  manage_token TEXT NOT NULL UNIQUE,
  unsubscribed_at TEXT,
  created_ip TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (${inList('status', NOTIFICATION_STATUSES)}),
  error TEXT
);

-- Outbox support tables (Phase 3). They sit next to the section 5 Notification table and are wiped
-- with it by "Reset to seed data". notification_meta: when the email was written, its headers
-- (List-Unsubscribe), a dedupe key (once per update, R9) and delivery attempts. email_attempts: every
-- send attempt to a provider (three failures in a row unsubscribe the address, section 13).
-- subscribe_attempts: R8 rate limit (5 subscribe attempts per IP address per hour).
CREATE TABLE IF NOT EXISTS notification_meta (
  notification_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  ref TEXT,
  to_email TEXT NOT NULL,
  headers TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  claimed_until INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_meta_ref ON notification_meta (ref, to_email) WHERE ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS email_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id TEXT NOT NULL,
  to_email TEXT NOT NULL,
  at TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  error TEXT
);
CREATE INDEX IF NOT EXISTS email_attempts_to ON email_attempts (to_email, id);

CREATE TABLE IF NOT EXISTS subscribe_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS subscribe_attempts_ip ON subscribe_attempts (ip, at);

-- R2 and R12: StatusChange and Event rows are append-only.
CREATE TRIGGER IF NOT EXISTS status_changes_no_update BEFORE UPDATE ON status_changes
BEGIN SELECT RAISE(ABORT, 'status_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS status_changes_no_delete BEFORE DELETE ON status_changes
BEGIN SELECT RAISE(ABORT, 'status_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
`;

// Infrastructure tables that are not part of the business data model.
// They survive "Reset to seed data" (so the dev clock is reset explicitly, and sessions stay valid
// for team members who still exist after the reset).
export const INFRA_SCHEMA = `
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sign_in_tokens (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
`;

const DATA_TABLES = [
  'subscribe_attempts',
  'email_attempts',
  'notification_meta',
  'notifications',
  'events',
  'subscribers',
  'status_changes',
  'incident_updates',
  'incidents',
  'maintenances',
  'components',
  'templates',
  'component_groups',
  'team_members',
  'settings',
];

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(INFRA_SCHEMA);
  db.exec(DATA_SCHEMA);
  return db;
}

// Drops every business table (including the append-only ones) and recreates them empty.
// Only used by "Reset to seed data".
export function recreateDataTables(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    for (const t of DATA_TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
    db.exec(DATA_SCHEMA);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

// Runs fn in a transaction. Nested calls use savepoints, so rule functions can call each other.
const depth = new WeakMap();
export function transaction(db, fn) {
  const d = depth.get(db) || 0;
  const sp = `sp_${d}`;
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth.set(db, d + 1);
  try {
    const result = fn();
    depth.set(db, d);
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    depth.set(db, d);
    if (d === 0) db.exec('ROLLBACK');
    else db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

export function getState(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setState(db, key, value) {
  db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, String(value));
}
