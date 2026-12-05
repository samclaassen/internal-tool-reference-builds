'use strict';
// SQLite database (node:sqlite). Schema follows section 5 of the spec.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const EVENT_TYPES = [
  'entry_added', 'entry_edited', 'entry_deleted', 'submitted', 'withdrawn', 'approved',
  'rejected', 'approval_withdrawn', 'budget_warning', 'reminded', 'project_changed',
];

const WEEKDAY_LIST = "'Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY DEFAULT 'settings' CHECK (id = 'settings'),
  company_name TEXT NOT NULL CHECK (length(company_name) BETWEEN 1 AND 80),
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  reminder_weekday TEXT NOT NULL DEFAULT 'Friday' CHECK (reminder_weekday IN (${WEEKDAY_LIST})),
  reminder_time TEXT NOT NULL DEFAULT '15:00'
    CHECK (reminder_time GLOB '[0-2][0-9]:[0-5][0-9]' AND reminder_time <= '23:59')
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND email LIKE '%_@_%'),
  manager_id TEXT REFERENCES person(id) CHECK (manager_id IS NULL OR manager_id <> id),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  weekly_capacity_minutes INTEGER NOT NULL DEFAULT 2400 CHECK (weekly_capacity_minutes BETWEEN 0 AND 10080)
);

CREATE TABLE IF NOT EXISTS client (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
);

CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  client_id TEXT REFERENCES client(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  owner_id TEXT NOT NULL REFERENCES person(id),
  billable INTEGER NOT NULL CHECK (billable IN (0, 1)),
  rate_cents INTEGER CHECK (rate_cents IS NULL OR rate_cents BETWEEN 0 AND 100000),
  budget_minutes INTEGER CHECK (budget_minutes IS NULL OR budget_minutes > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  warned_80_at TEXT,
  warned_100_at TEXT,
  CHECK (billable = 0 OR rate_cents IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_name_unique_in_client ON project (ifnull(client_id, ''), lower(name));

CREATE TABLE IF NOT EXISTS assignment (
  project_id TEXT NOT NULL REFERENCES project(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  PRIMARY KEY (project_id, person_id)
);

CREATE TABLE IF NOT EXISTS week (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  week_start TEXT NOT NULL CHECK (date(week_start) = week_start AND strftime('%w', week_start) = '1'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved')),
  submitted_at TEXT,
  approved_at TEXT,
  approved_by TEXT REFERENCES person(id),
  approver_id TEXT REFERENCES person(id),
  empty_note TEXT CHECK (empty_note IS NULL OR length(empty_note) BETWEEN 5 AND 200),
  reminded_on TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (person_id, week_start)
);

CREATE TABLE IF NOT EXISTS entry (
  id TEXT PRIMARY KEY,
  week_id TEXT NOT NULL REFERENCES week(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  project_id TEXT NOT NULL REFERENCES project(id),
  date TEXT NOT NULL CHECK (date(date) = date),
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 15 AND 1440 AND minutes % 15 = 0),
  note TEXT CHECK (note IS NULL OR length(note) <= 300),
  rate_cents INTEGER CHECK (rate_cents IS NULL OR rate_cents >= 0)
);
CREATE INDEX IF NOT EXISTS entry_by_week ON entry (week_id);
CREATE INDEX IF NOT EXISTS entry_by_project ON entry (project_id);
CREATE INDEX IF NOT EXISTS entry_by_person_date ON entry (person_id, date);

-- R4: an entry's date must fall inside its week, and belong to the week's person.
CREATE TRIGGER IF NOT EXISTS entry_in_week_insert BEFORE INSERT ON entry
WHEN NOT EXISTS (SELECT 1 FROM week w WHERE w.id = NEW.week_id AND w.person_id = NEW.person_id
                 AND NEW.date BETWEEN w.week_start AND date(w.week_start, '+6 days'))
BEGIN SELECT RAISE(ABORT, 'Entry date must fall inside its week'); END;
CREATE TRIGGER IF NOT EXISTS entry_in_week_update BEFORE UPDATE OF week_id, person_id, date ON entry
WHEN NOT EXISTS (SELECT 1 FROM week w WHERE w.id = NEW.week_id AND w.person_id = NEW.person_id
                 AND NEW.date BETWEEN w.week_start AND date(w.week_start, '+6 days'))
BEGIN SELECT RAISE(ABORT, 'Entry date must fall inside its week'); END;

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES person(id),
  week_id TEXT REFERENCES week(id),
  project_id TEXT REFERENCES project(id),
  type TEXT NOT NULL CHECK (type IN (${EVENT_TYPES.map((t) => `'${t}'`).join(', ')})),
  data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_by_time ON event (created_at);
-- R14: events are append-only.
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  person_id TEXT REFERENCES person(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

-- Development only: offset applied by the single clock function.
CREATE TABLE IF NOT EXISTS dev_clock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  offset_ms INTEGER NOT NULL DEFAULT 0
);
`;

// Data tables in drop order (children first). dev_clock survives a reset.
const DATA_TABLES = ['event', 'notification', 'entry', 'week', 'assignment', 'project', 'client', 'person', 'settings'];

function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

/** Run fn inside a transaction; rolls back on throw. */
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

/** Drop and recreate every data table (used by "reset to seed data"). */
function recreateDataTables(db) {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (const t of DATA_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
    db.exec(SCHEMA);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function isEmpty(db) {
  return !db.prepare('SELECT 1 FROM settings').get();
}

module.exports = { openDb, tx, recreateDataTables, isEmpty, EVENT_TYPES, SCHEMA };
