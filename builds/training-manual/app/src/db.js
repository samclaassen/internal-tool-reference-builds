'use strict';
// Real SQLite database (node:sqlite). Tables follow section 5 of the spec exactly;
// the only extra table is dev_state, which holds the development clock offset.
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  due_soon_days INTEGER NOT NULL DEFAULT 2,
  verification_default_days INTEGER NOT NULL DEFAULT 180
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  manager_id TEXT REFERENCES person(id),
  start_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS role (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS person_role (
  person_id TEXT NOT NULL REFERENCES person(id),
  role_id TEXT NOT NULL REFERENCES role(id),
  PRIMARY KEY (person_id, role_id)
);

CREATE TABLE IF NOT EXISTS subject (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('process', 'policy')),
  owner_id TEXT NOT NULL REFERENCES person(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  assign_to_all INTEGER NOT NULL DEFAULT 0 CHECK (assign_to_all IN (0, 1)),
  open_to_everyone INTEGER NOT NULL DEFAULT 0 CHECK (open_to_everyone IN (0, 1)),
  due_days INTEGER NOT NULL DEFAULT 14,
  verify_every_days INTEGER NOT NULL DEFAULT 180,
  verified_at TEXT,
  verified_by TEXT REFERENCES person(id),
  version INTEGER,
  pass_mark INTEGER CHECK (pass_mark IS NULL OR (pass_mark BETWEEN 0 AND 100))
);

CREATE TABLE IF NOT EXISTS step (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subject(id),
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS question (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subject(id),
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  options TEXT NOT NULL CHECK (json_valid(options) AND json_array_length(options) BETWEEN 2 AND 5),
  correct_option INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS role_assignment (
  subject_id TEXT NOT NULL REFERENCES subject(id),
  role_id TEXT NOT NULL REFERENCES role(id),
  PRIMARY KEY (subject_id, role_id)
);

CREATE TABLE IF NOT EXISTS person_assignment (
  subject_id TEXT NOT NULL REFERENCES subject(id),
  person_id TEXT NOT NULL REFERENCES person(id),
  assigned_at TEXT NOT NULL,
  due_on TEXT NOT NULL,
  PRIMARY KEY (subject_id, person_id)
);

-- step_id deliberately has no foreign key: reads of a deleted step stay in history (section 13).
CREATE TABLE IF NOT EXISTS step_read (
  person_id TEXT NOT NULL REFERENCES person(id),
  step_id TEXT NOT NULL,
  read_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quiz_attempt (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  subject_id TEXT NOT NULL REFERENCES subject(id),
  at TEXT NOT NULL,
  answers TEXT NOT NULL,
  score_percent INTEGER NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0, 1))
);

CREATE TABLE IF NOT EXISTS signature (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person(id),
  subject_id TEXT NOT NULL REFERENCES subject(id),
  version INTEGER NOT NULL,
  typed_name TEXT NOT NULL,
  signed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS policy_version (
  subject_id TEXT NOT NULL REFERENCES subject(id),
  version INTEGER NOT NULL,
  published_at TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  requires_resign INTEGER NOT NULL DEFAULT 0 CHECK (requires_resign IN (0, 1)),
  PRIMARY KEY (subject_id, version)
);

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT
);

CREATE TABLE IF NOT EXISTS dev_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_step_subject ON step(subject_id, position);
CREATE INDEX IF NOT EXISTS idx_step_read_person ON step_read(person_id, step_id);
CREATE INDEX IF NOT EXISTS idx_pa_person ON person_assignment(person_id);
CREATE INDEX IF NOT EXISTS idx_event_type ON event(type);
`;

// R9 / R10: training records and events are append-only, enforced by the database.
const APPEND_ONLY = ['step_read', 'quiz_attempt', 'signature', 'event'];
function appendOnlyTriggers() {
  return APPEND_ONLY.map((t) => `
CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t}
BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t}
BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`).join('\n');
}

const TABLES = ['dev_state', 'notification', 'event', 'policy_version', 'signature', 'quiz_attempt',
  'step_read', 'person_assignment', 'role_assignment', 'question', 'step', 'subject',
  'person_role', 'role', 'person', 'settings'];

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  createSchema(db);
  return db;
}

function createSchema(db) {
  db.exec(SCHEMA);
  db.exec(appendOnlyTriggers());
}

// Used only by "reset to seed data" (development). Dropping a table drops its triggers.
function dropAll(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  createSchema(db);
}

function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, createSchema, dropAll, tx, TABLES };
