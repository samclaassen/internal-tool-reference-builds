'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Section 5 data model. Every table and column from the spec, and nothing
// else, except the infrastructure tables at the bottom (sessions, app_meta).
const DATA_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  action_due_days_high INTEGER NOT NULL DEFAULT 1,
  action_due_days_normal INTEGER NOT NULL DEFAULT 7
);
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','inspector')),
  site_ids TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS site (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  manager_id TEXT
);
-- One row per template version: (id, version) is the key, so inspections
-- keep the exact version they used (R1).
CREATE TABLE IF NOT EXISTS template (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','published','archived')),
  sections TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (id, version)
);
CREATE TABLE IF NOT EXISTS schedule (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  every TEXT NOT NULL CHECK (every IN ('daily','weekly','monthly')),
  weekday INTEGER,
  day_of_month INTEGER,
  due_time TEXT NOT NULL,
  assignee_id TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS inspection (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  site_id TEXT NOT NULL,
  inspector_id TEXT,
  schedule_id TEXT,
  due_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  -- site_closed: section 13 edge case (a manager marks a scheduled inspection
  -- "site closed"; it counts as neither completed nor missed).
  status TEXT NOT NULL CHECK (status IN ('due','in_progress','completed','missed','site_closed')),
  score_percent INTEGER,
  signature TEXT
);
CREATE INDEX IF NOT EXISTS inspection_site ON inspection(site_id);
CREATE INDEX IF NOT EXISTS inspection_schedule ON inspection(schedule_id, due_at);
CREATE TABLE IF NOT EXISTS answer (
  inspection_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  value TEXT,
  not_applicable INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  photos TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (inspection_id, question_id)
);
CREATE TABLE IF NOT EXISTS action (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  inspection_id TEXT,
  question_id TEXT,
  site_id TEXT NOT NULL,
  title TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('high','normal')),
  assignee_id TEXT,
  due_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','done')),
  done_note TEXT,
  done_photos TEXT NOT NULL DEFAULT '[]',
  done_at TEXT
);
CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);
-- R10: events are never edited or deleted.
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')),
  error TEXT
);
`;

// Infrastructure only (not business data): sign-in sessions and the dev clock offset.
const INFRA_SCHEMA = `
CREATE TABLE IF NOT EXISTS session (
  token_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT);
`;

const DATA_TABLES = ['settings', 'person', 'site', 'template', 'schedule', 'inspection', 'answer', 'action', 'event', 'notification'];

function norm(params) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

class Db {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.depth = 0;
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.createSchema();
  }
  createSchema() {
    this.migrate();
    this.raw.exec(DATA_SCHEMA);
    this.raw.exec(INFRA_SCHEMA);
  }
  // Phase 3: databases made before the "site_closed" status existed get their
  // inspection table rebuilt with the wider status check (data is kept).
  migrate() {
    const row = this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'inspection'").get();
    if (!row || String(row.sql).includes('site_closed')) return;
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      this.raw.exec('DROP INDEX IF EXISTS inspection_site; DROP INDEX IF EXISTS inspection_schedule; ALTER TABLE inspection RENAME TO inspection_pre_phase3;');
      this.raw.exec(DATA_SCHEMA);
      this.raw.exec('INSERT INTO inspection SELECT * FROM inspection_pre_phase3; DROP TABLE inspection_pre_phase3;');
      this.raw.exec('COMMIT');
    } catch (e) {
      try { this.raw.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
  }
  all(sql, ...p) { return this.raw.prepare(sql).all(...norm(p)); }
  get(sql, ...p) { return this.raw.prepare(sql).get(...norm(p)); }
  run(sql, ...p) { return this.raw.prepare(sql).run(...norm(p)); }
  exec(sql) { return this.raw.exec(sql); }
  tx(fn) {
    if (this.depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const r = fn();
      this.depth--;
      this.raw.exec('COMMIT');
      return r;
    } catch (e) {
      this.depth--;
      try { this.raw.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
  }
  // Used only by the development "reset to seed data" control.
  dropData() {
    for (const t of DATA_TABLES) this.raw.exec(`DROP TABLE IF EXISTS ${t}`);
    this.raw.exec(DATA_SCHEMA);
  }
  close() { this.raw.close(); }
}

function openDb(file) { return new Db(file); }

module.exports = { openDb, Db, DATA_TABLES };
