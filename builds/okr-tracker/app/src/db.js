'use strict';
// SQLite database (node:sqlite). Tables follow section 5 of the blueprint.
// app_meta is infrastructure only (development clock offset, session secret).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY CHECK (id = 'settings'),
  company_name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  reminder_day TEXT NOT NULL DEFAULT 'Monday',
  reminder_time TEXT NOT NULL DEFAULT '09:00',
  summary_day TEXT NOT NULL DEFAULT 'Friday',
  summary_time TEXT NOT NULL DEFAULT '16:00'
);
CREATE TABLE IF NOT EXISTS team (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  lead_id TEXT
);
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  team_id TEXT REFERENCES team(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
CREATE TABLE IF NOT EXISTS cycle (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planning','active','closed')),
  closed_at TEXT,
  closed_by TEXT REFERENCES person(id)
);
CREATE TABLE IF NOT EXISTS objective (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycle(id),
  level TEXT NOT NULL CHECK (level IN ('company','team')),
  team_id TEXT REFERENCES team(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL REFERENCES person(id),
  aligned_to_id TEXT REFERENCES objective(id),
  final_score INTEGER,
  carried_from_id TEXT,
  CHECK ((level = 'company' AND team_id IS NULL AND aligned_to_id IS NULL) OR (level = 'team' AND team_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS key_result (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES objective(id),
  title TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES person(id),
  metric TEXT NOT NULL CHECK (metric IN ('number','percent','currency','milestone')),
  unit TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL CHECK (direction IN ('increase','decrease')),
  start_x100 INTEGER NOT NULL,
  target_x100 INTEGER NOT NULL,
  current_x100 INTEGER NOT NULL,
  confidence TEXT CHECK (confidence IS NULL OR confidence IN ('on_track','at_risk','off_track')),
  last_check_in_at TEXT,
  final_progress_bp INTEGER,
  position INTEGER NOT NULL,
  CHECK (target_x100 <> start_x100)
);
CREATE TABLE IF NOT EXISTS check_in (
  id TEXT PRIMARY KEY,
  key_result_id TEXT NOT NULL,
  at TEXT NOT NULL,
  by_id TEXT NOT NULL,
  value_x100 INTEGER NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('on_track','at_risk','off_track')),
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 3 AND 1000)
);
CREATE TABLE IF NOT EXISTS target_change (
  id TEXT PRIMARY KEY,
  key_result_id TEXT NOT NULL,
  at TEXT NOT NULL,
  by_id TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('start','target')),
  old_x100 INTEGER NOT NULL,
  new_x100 INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 300)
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
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')),
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_objective_cycle ON objective(cycle_id);
CREATE INDEX IF NOT EXISTS idx_kr_objective ON key_result(objective_id);
CREATE INDEX IF NOT EXISTS idx_checkin_kr ON check_in(key_result_id, at);

-- Append-only tables: check-ins, target changes and events are never edited or deleted (R4, R10).
CREATE TRIGGER IF NOT EXISTS check_in_no_update BEFORE UPDATE ON check_in BEGIN SELECT RAISE(ABORT, 'check-ins are append-only'); END;
CREATE TRIGGER IF NOT EXISTS check_in_no_delete BEFORE DELETE ON check_in WHEN (SELECT value FROM app_meta WHERE key = 'allow_reset') IS NOT '1' BEGIN SELECT RAISE(ABORT, 'check-ins are append-only'); END;
CREATE TRIGGER IF NOT EXISTS target_change_no_update BEFORE UPDATE ON target_change BEGIN SELECT RAISE(ABORT, 'target changes are append-only'); END;
CREATE TRIGGER IF NOT EXISTS target_change_no_delete BEFORE DELETE ON target_change WHEN (SELECT value FROM app_meta WHERE key = 'allow_reset') IS NOT '1' BEGIN SELECT RAISE(ABORT, 'target changes are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event WHEN (SELECT value FROM app_meta WHERE key = 'allow_reset') IS NOT '1' BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

const META = `CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT);`;

const DATA_TABLES = ['notification', 'event', 'target_change', 'check_in', 'key_result', 'objective', 'cycle', 'person', 'team', 'settings'];

function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(META);
  db.exec(SCHEMA);
  return db;
}

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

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

/** Wipe every data table (development reset only). */
function wipeData(db) {
  // Tables are listed children first, so foreign keys stay satisfied.
  setMeta(db, 'allow_reset', '1');
  try {
    for (const t of DATA_TABLES) db.exec(`DELETE FROM ${t};`);
  } finally {
    setMeta(db, 'allow_reset', '0');
  }
}

module.exports = { openDb, newId, getMeta, setMeta, transaction, wipeData };
