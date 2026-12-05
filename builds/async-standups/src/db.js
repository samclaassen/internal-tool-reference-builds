'use strict';
// SQLite database (node:sqlite). Section 5 data model.
// Conventions: ids are UUID strings; timestamps are UTC ISO 8601 strings
// ("2026-10-14T13:50:00Z", fixed width so they sort as text); report and
// out-of-office dates are plain "YYYY-MM-DD"; times of day are "HH:MM";
// booleans are 0/1; lists (days, options) are JSON arrays.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS standup (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  paused_at TEXT,
  visibility TEXT NOT NULL CHECK (visibility IN ('team','members')),
  timing TEXT NOT NULL CHECK (timing IN ('local','fixed')),
  time_zone TEXT NOT NULL,
  days TEXT NOT NULL,
  prompt_time TEXT NOT NULL,
  due_time TEXT NOT NULL,
  reminder_minutes INTEGER CHECK (reminder_minutes IS NULL OR reminder_minutes BETWEEN 15 AND 480),
  summary_time TEXT,
  slack_webhook_url TEXT,
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS standup_name_nocase ON standup (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS question (
  id TEXT PRIMARY KEY,
  standup_id TEXT NOT NULL REFERENCES standup(id),
  position INTEGER NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK (kind IN ('text','choice','blocker')),
  required INTEGER NOT NULL CHECK (required IN (0,1)),
  options TEXT,
  archived_at TEXT,
  CHECK (kind <> 'blocker' OR required = 1)
);
CREATE INDEX IF NOT EXISTS question_standup ON question (standup_id, position);

CREATE TABLE IF NOT EXISTS member (
  id TEXT PRIMARY KEY,
  standup_id TEXT NOT NULL REFERENCES standup(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  reports INTEGER NOT NULL DEFAULT 0 CHECK (reports IN (0,1)),
  is_manager INTEGER NOT NULL DEFAULT 0 CHECK (is_manager IN (0,1)),
  email_summary INTEGER NOT NULL DEFAULT 0 CHECK (email_summary IN (0,1)),
  joined_at TEXT NOT NULL,
  removed_at TEXT,
  UNIQUE (standup_id, person_id)
);

CREATE TABLE IF NOT EXISTS check_in (
  id TEXT PRIMARY KEY,
  standup_id TEXT NOT NULL REFERENCES standup(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  report_date TEXT NOT NULL,
  schedule_zone TEXT NOT NULL,
  prompt_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  closes_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','on_time','late','missed','away')),
  prompted_at TEXT,
  reminded_at TEXT,
  nudged_at TEXT,
  nudged_by TEXT REFERENCES person(id),
  submitted_at TEXT,
  edited_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (standup_id, person_id, report_date)
);

CREATE TABLE IF NOT EXISTS answer (
  id TEXT PRIMARY KEY,
  check_in_id TEXT NOT NULL REFERENCES check_in(id),
  question_id TEXT NOT NULL REFERENCES question(id),
  question_text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text','choice','blocker')),
  text TEXT CHECK (text IS NULL OR length(text) <= 2000),
  choice TEXT,
  blocker_action TEXT CHECK (blocker_action IS NULL OR blocker_action IN ('none','blocked','still_blocked','unblocked','blocked_other')),
  blocker_text TEXT,
  UNIQUE (check_in_id, question_id)
);

CREATE TABLE IF NOT EXISTS blocker (
  id TEXT PRIMARY KEY,
  standup_id TEXT NOT NULL REFERENCES standup(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  opened_check_in_id TEXT REFERENCES check_in(id),
  opened_on TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  last_reported_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','resolved')),
  resolved_at TEXT,
  resolved_by TEXT REFERENCES person(id),
  resolved_check_in_id TEXT REFERENCES check_in(id),
  resolution_note TEXT CHECK (resolution_note IS NULL OR length(resolution_note) <= 300)
);
CREATE UNIQUE INDEX IF NOT EXISTS blocker_one_open ON blocker (standup_id, person_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS out_of_office (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  note TEXT CHECK (note IS NULL OR length(note) <= 100),
  created_at TEXT NOT NULL,
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('email','slack')),
  kind TEXT NOT NULL CHECK (kind IN ('prompt','reminder','nudge','report_post','blocker_opened','blocker_resolved','summary')),
  standup_id TEXT REFERENCES standup(id),
  person_id TEXT REFERENCES person(id),
  "to" TEXT NOT NULL,
  check_in_id TEXT REFERENCES check_in(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','logged','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS summary_run (
  id TEXT PRIMARY KEY,
  standup_id TEXT NOT NULL REFERENCES standup(id),
  report_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (standup_id, report_date)
);

-- Infrastructure, not part of the domain model: the development clock and
-- the session-signing secret.
CREATE TABLE IF NOT EXISTS app_setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

// Domain tables in an order that is safe for deleting rows.
const DOMAIN_TABLES = [
  'notification', 'summary_run', 'answer', 'blocker', 'check_in', 'out_of_office',
  'member', 'question', 'standup', 'person',
];

function defaultDbPath() {
  return process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db');
}

function openDb(dbPath = defaultDbPath()) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

// Run fn inside one write transaction; roll back on any throw.
function tx(db, fn) {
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

function newId() { return crypto.randomUUID(); }

function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM app_setting WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setSetting(db, key, value) {
  db.prepare('INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
function deleteSetting(db, key) {
  db.prepare('DELETE FROM app_setting WHERE key = ?').run(key);
}

module.exports = { openDb, tx, newId, getSetting, setSetting, deleteSetting, DOMAIN_TABLES, defaultDbPath };
