'use strict';
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

// Data model: section 5 of the blueprint. All IDs are strings, timestamps are
// UTC ISO strings, calendar dates are "YYYY-MM-DD" in the company time zone.
// Additions beyond section 5 (documented in README):
//   persons.pronouns           - used for sentences like "Leo hasn't submitted his self review yet."
//   app_settings, sessions     - infrastructure (dev clock offset, sign-in sessions)
//   reminders_sent             - Phase 4: which reminder emails went out (makes the job idempotent)
const SCHEMA = `
CREATE TABLE IF NOT EXISTS persons (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  title TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  manager_id TEXT REFERENCES persons(id),
  start_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  pronouns TEXT NOT NULL DEFAULT 'they' CHECK (pronouns IN ('he','she','they'))
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  questions TEXT NOT NULL DEFAULT '[]'   -- JSON list of {id,text,kind,audience,required}
);

CREATE TABLE IF NOT EXISTS cycles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES templates(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','closed')),
  start_date_cutoff TEXT NOT NULL,
  self_due TEXT NOT NULL,
  peer_due TEXT NOT NULL,
  manager_due TEXT NOT NULL,
  release_on TEXT NOT NULL,
  share_peer_feedback INTEGER NOT NULL DEFAULT 1 CHECK (share_peer_feedback IN (0,1)),
  peer_min_for_sharing INTEGER NOT NULL DEFAULT 2,
  launched_at TEXT,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycles(id),
  employee_id TEXT NOT NULL REFERENCES persons(id),
  manager_id TEXT NOT NULL REFERENCES persons(id),
  self_status TEXT NOT NULL DEFAULT 'not_started' CHECK (self_status IN ('not_started','draft','submitted')),
  manager_status TEXT NOT NULL DEFAULT 'not_started' CHECK (manager_status IN ('not_started','draft','submitted')),
  self_submitted_at TEXT,
  manager_submitted_at TEXT,
  overall_rating INTEGER CHECK (overall_rating BETWEEN 1 AND 5),
  calibrated_rating INTEGER CHECK (calibrated_rating BETWEEN 1 AND 5),
  calibration_reason TEXT,
  released_at TEXT,
  acknowledged_at TEXT,
  acknowledgement_comment TEXT,
  UNIQUE (cycle_id, employee_id)
);

CREATE TABLE IF NOT EXISTS answers (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(id),
  author_id TEXT NOT NULL REFERENCES persons(id),
  section TEXT NOT NULL CHECK (section IN ('self','manager','peer')),
  question_id TEXT NOT NULL,
  text TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  updated_at TEXT NOT NULL,
  UNIQUE (review_id, author_id, section, question_id)
);

CREATE TABLE IF NOT EXISTS peer_requests (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(id),
  peer_id TEXT NOT NULL REFERENCES persons(id),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','declined','submitted','peer_declined')),
  decided_by TEXT REFERENCES persons(id),
  reason TEXT,
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged')),
  error TEXT
);

-- R9: one row per reminder email, so the daily job is safe to run twice.
CREATE TABLE IF NOT EXISTS reminders_sent (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycles(id),
  step TEXT NOT NULL CHECK (step IN ('self','peer','manager')),
  due_date TEXT NOT NULL,
  reminder TEXT NOT NULL CHECK (reminder IN ('due_in_3','due_today')),
  person_id TEXT NOT NULL REFERENCES persons(id),
  notification_id TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE (cycle_id, step, due_date, reminder, person_id)
);

CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES persons(id),
  created_at TEXT NOT NULL
);
`;

const TABLES = ['sessions', 'app_settings', 'reminders_sent', 'notifications', 'events', 'peer_requests', 'answers', 'reviews', 'cycles', 'templates', 'persons'];

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

// Development reset only: drops every table (including the append-only events
// table) and recreates the schema.
function dropAll(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
}

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, dropAll, newId, tx, SCHEMA };
