'use strict';
// SQLite database (node:sqlite). Section 5 data model, with every hour amount
// stored as integer minutes. Two support tables are added for the app itself:
// app_setting (the development clock) and session (sign-in cookies).

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DAY_CHECK = (col, def) =>
  `${col} INTEGER NOT NULL DEFAULT ${def} CHECK (${col} BETWEEN 0 AND 1440 AND ${col} % 15 = 0)`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  email TEXT NOT NULL UNIQUE CHECK (length(email) >= 1 AND email = lower(email)),
  title TEXT CHECK (title IS NULL OR length(title) <= 60),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'planner', 'member')),
  on_schedule INTEGER NOT NULL DEFAULT 1 CHECK (on_schedule IN (0, 1)),
  ${DAY_CHECK('mon_minutes', 480)},
  ${DAY_CHECK('tue_minutes', 480)},
  ${DAY_CHECK('wed_minutes', 480)},
  ${DAY_CHECK('thu_minutes', 480)},
  ${DAY_CHECK('fri_minutes', 480)},
  ${DAY_CHECK('sat_minutes', 0)},
  ${DAY_CHECK('sun_minutes', 0)},
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40)
);
CREATE UNIQUE INDEX IF NOT EXISTS skill_name_nocase ON skill (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS person_skill (
  person_id TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skill(id) ON DELETE CASCADE,
  UNIQUE (person_id, skill_id)
);

CREATE TABLE IF NOT EXISTS holiday (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL UNIQUE CHECK (date(date) = date),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60)
);

CREATE TABLE IF NOT EXISTS time_off (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  start_date TEXT NOT NULL CHECK (date(start_date) = start_date),
  end_date TEXT NOT NULL CHECK (date(end_date) = end_date),
  part_day_minutes INTEGER CHECK (part_day_minutes IS NULL OR (part_day_minutes BETWEEN 15 AND 1440 AND part_day_minutes % 15 = 0)),
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  CHECK (end_date >= start_date),
  CHECK (julianday(end_date) - julianday(start_date) + 1 <= 366)
);

CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  client TEXT CHECK (client IS NULL OR length(client) <= 80),
  status TEXT NOT NULL CHECK (status IN ('tentative', 'confirmed', 'closed', 'lost')),
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  status_changed_by TEXT REFERENCES person(id),
  status_changed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS project_name_nocase ON project (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS phase (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  budget_minutes INTEGER CHECK (budget_minutes IS NULL OR (budget_minutes BETWEEN 60 AND 6000000 AND budget_minutes % 60 = 0)),
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS phase_name_nocase ON phase (project_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS booking (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  phase_id TEXT NOT NULL REFERENCES phase(id),
  first_week TEXT NOT NULL CHECK (date(first_week) = first_week AND strftime('%w', first_week) = '1'),
  last_week TEXT NOT NULL CHECK (date(last_week) = last_week AND strftime('%w', last_week) = '1'),
  unit TEXT NOT NULL CHECK (unit IN ('per_day', 'per_week')),
  minutes INTEGER NOT NULL CHECK (minutes % 15 = 0 AND minutes >= 15 AND minutes <= (CASE unit WHEN 'per_day' THEN 1440 ELSE 10080 END)),
  tentative INTEGER NOT NULL CHECK (tentative IN (0, 1)),
  note TEXT CHECK (note IS NULL OR length(note) <= 200),
  created_by TEXT NOT NULL REFERENCES person(id),
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES person(id),
  updated_at TEXT NOT NULL,
  CHECK (last_week >= first_week),
  CHECK ((julianday(last_week) - julianday(first_week)) / 7 + 1 <= 52)
);

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES person(id),
  kind TEXT NOT NULL CHECK (kind IN ('over_capacity', 'booking_added', 'booking_changed', 'booking_removed', 'project_confirmed', 'time_off_added', 'time_off_removed')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'logged', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

-- Support tables (not part of section 5).
CREATE TABLE IF NOT EXISTS app_setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  token TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

// Section 5 tables, children first (delete order).
const DATA_TABLES = ['notification', 'booking', 'phase', 'project', 'time_off', 'holiday', 'person_skill', 'skill', 'person'];

function openDatabase(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

/** Run fn inside a write transaction; rolls back on any thrown error. */
function transaction(db, fn) {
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

module.exports = { openDatabase, transaction, DATA_TABLES };
