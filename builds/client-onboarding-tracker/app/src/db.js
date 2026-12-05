// SQLite database (node:sqlite) with the data model from section 5.
// All timestamps are UTC ISO-8601 strings; dates are YYYY-MM-DD; IDs are UUID strings;
// booleans are INTEGER 0/1.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const TABLES = [
  'client_link',
  'notification',
  'event',
  'handoff',
  'task',
  'project',
  'template_task',
  'template',
  'person',
  'settings',
];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL CHECK (length(company_name) >= 1),
  time_zone TEXT NOT NULL DEFAULT 'UTC',
  last_digest_on TEXT NULL
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) >= 1),
  title TEXT NULL,
  email TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS person_email_ci ON person (lower(email));

CREATE TABLE IF NOT EXISTS template (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NULL CHECK (description IS NULL OR length(description) <= 500),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS template_name_ci ON template (lower(name));

CREATE TABLE IF NOT EXISTS template_task (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES template (id),
  stage TEXT NOT NULL CHECK (stage IN ('kickoff', 'setup', 'training')),
  position INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description TEXT NULL CHECK (description IS NULL OR length(description) <= 1000),
  default_owner_id TEXT NULL REFERENCES person (id),
  offset_days INTEGER NOT NULL CHECK (offset_days BETWEEN 0 AND 365),
  visible_to_client INTEGER NOT NULL DEFAULT 1 CHECK (visible_to_client IN (0, 1))
);
CREATE INDEX IF NOT EXISTS template_task_template ON template_task (template_id, stage, position);

CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL CHECK (length(client_name) BETWEEN 1 AND 80),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  template_id TEXT NOT NULL REFERENCES template (id),
  template_name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES person (id),
  created_by_id TEXT NOT NULL REFERENCES person (id),
  start_date TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('kickoff', 'setup', 'training', 'live')),
  status TEXT NOT NULL CHECK (status IN ('active', 'on_hold', 'cancelled')),
  stage_started_at TEXT NOT NULL,
  on_hold_since TEXT NULL,
  hold_reason TEXT NULL,
  cancelled_at TEXT NULL,
  cancel_reason TEXT NULL,
  live_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS project_client_name_ci
  ON project (lower(client_name), lower(name)) WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project (id),
  template_task_id TEXT NULL, -- plain reference: template tasks may later be removed (R9)
  stage TEXT NOT NULL CHECK (stage IN ('kickoff', 'setup', 'training')),
  position INTEGER NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description TEXT NULL CHECK (description IS NULL OR length(description) <= 1000),
  visible_to_client INTEGER NOT NULL DEFAULT 1 CHECK (visible_to_client IN (0, 1)),
  owner_id TEXT NOT NULL REFERENCES person (id),
  due_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'done', 'skipped')),
  skip_reason TEXT NULL,
  closed_at TEXT NULL,
  closed_by_id TEXT NULL REFERENCES person (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (status <> 'skipped' OR skip_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS task_project ON task (project_id, stage, position);
CREATE INDEX IF NOT EXISTS task_owner ON task (owner_id, status);

CREATE TABLE IF NOT EXISTS handoff (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project (id),
  from_stage TEXT NOT NULL CHECK (from_stage IN ('kickoff', 'setup', 'training')),
  to_stage TEXT NOT NULL CHECK (to_stage IN ('setup', 'training', 'live')),
  from_owner_id TEXT NOT NULL REFERENCES person (id),
  to_owner_id TEXT NOT NULL REFERENCES person (id),
  note TEXT NULL CHECK (note IS NULL OR length(note) <= 1000),
  by_id TEXT NOT NULL REFERENCES person (id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS handoff_created ON handoff (created_at);

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project (id),
  task_id TEXT NULL REFERENCES task (id),
  actor_id TEXT NULL REFERENCES person (id),
  created_at TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'project_created', 'project_updated', 'owner_changed', 'task_added', 'task_updated',
    'task_completed', 'task_reopened', 'task_skipped', 'task_unskipped', 'dates_shifted',
    'handed_off', 'put_on_hold', 'resumed', 'cancelled', 'reassigned', 'commented',
    'link_created', 'link_revoked')),
  comment TEXT NULL,
  data TEXT NULL CHECK (data IS NULL OR json_valid(data))
);
CREATE INDEX IF NOT EXISTS event_project ON event (project_id, created_at);
-- The activity log is append-only (R14).
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
  BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
  BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;

CREATE TABLE IF NOT EXISTS client_link (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project (id),
  token TEXT NOT NULL UNIQUE,
  created_by_id TEXT NOT NULL REFERENCES person (id),
  created_at TEXT NOT NULL,
  revoked_at TEXT NULL,
  last_viewed_at TEXT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_link_one_active ON client_link (project_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person (id),
  project_id TEXT NULL REFERENCES project (id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'project_created', 'stage_started', 'handed_off', 'owner_changed', 'task_assigned',
    'went_live', 'on_hold', 'resumed', 'cancelled', 'commented', 'digest')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'logged', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sent_at TEXT NULL,
  error TEXT NULL
);
CREATE INDEX IF NOT EXISTS notification_status ON notification (status, created_at);
`;

export function openDb(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

/**
 * Delete all data by dropping and recreating every table (events are append-only, so
 * rows are never DELETEd). Tables are dropped child-first. Call inside a transaction so
 * a failed reseed leaves the old data in place.
 */
export function dropAndRecreate(db) {
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec(SCHEMA);
}

/** Run fn inside a transaction (BEGIN IMMEDIATE). Nested calls join the outer transaction. */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}
