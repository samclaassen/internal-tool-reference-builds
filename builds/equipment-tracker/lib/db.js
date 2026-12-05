'use strict';
// SQLite database (node:sqlite) with the section 5 data model.
const fs = require('node:fs');
const path = require('node:path');

// Silence the one-time "SQLite is experimental" warning so it does not clutter logs.
const originalEmit = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const text = typeof warning === 'string' ? warning : warning && warning.message;
  if (text && text.includes('SQLite is an experimental feature')) return;
  return originalEmit.call(process, warning, ...args);
};
const { DatabaseSync } = require('node:sqlite');

// Application tables, in dependency order (section 5).
const TABLES = ['person', 'settings', 'item_type', 'item', 'assignment', 'asset_check', 'check_response', 'event', 'notification'];

const SCHEMA = `
CREATE TABLE person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL UNIQUE CHECK (length(email) > 0 AND email = lower(email)),
  is_it_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_it_admin IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE settings (
  id TEXT PRIMARY KEY CHECK (id = 'settings'),
  company_name TEXT NOT NULL,
  it_email TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  warranty_notice_days INTEGER NOT NULL DEFAULT 30 CHECK (warranty_notice_days >= 0),
  tag_prefix TEXT NOT NULL DEFAULT 'NW-',
  next_tag_number INTEGER NOT NULL DEFAULT 1 CHECK (next_tag_number >= 1)
);

CREATE TABLE item_type (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE UNIQUE INDEX item_type_name_unique ON item_type (lower(name));

CREATE TABLE item (
  id TEXT PRIMARY KEY,
  tag TEXT NOT NULL UNIQUE,
  type_id TEXT NOT NULL REFERENCES item_type (id),
  make TEXT NOT NULL CHECK (length(make) BETWEEN 1 AND 60),
  model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 80),
  serial_number TEXT CHECK (serial_number IS NULL OR length(serial_number) BETWEEN 1 AND 80),
  purchase_date TEXT,
  cost_cents INTEGER CHECK (cost_cents IS NULL OR (cost_cents >= 0 AND cost_cents <= 10000000)),
  supplier TEXT CHECK (supplier IS NULL OR length(supplier) <= 80),
  warranty_end TEXT,
  status TEXT NOT NULL CHECK (status IN ('in_stock', 'assigned', 'in_repair', 'retired', 'lost')),
  holder_id TEXT REFERENCES person (id),
  location TEXT CHECK (location IS NULL OR length(location) <= 80),
  notes TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  retire_reason TEXT,
  created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((status = 'assigned') = (holder_id IS NOT NULL)),
  CHECK (warranty_end IS NULL OR purchase_date IS NULL OR warranty_end >= purchase_date)
);
-- R4: serial numbers are unique among items that are not retired.
CREATE UNIQUE INDEX item_serial_unique_not_retired ON item (upper(serial_number))
  WHERE serial_number IS NOT NULL AND status <> 'retired';

CREATE TABLE assignment (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES item (id),
  person_id TEXT NOT NULL REFERENCES person (id),
  checked_out_at TEXT NOT NULL,
  checked_out_by TEXT REFERENCES person (id),
  condition_out TEXT CHECK (condition_out IS NULL OR length(condition_out) <= 200),
  checked_in_at TEXT,
  checked_in_by TEXT REFERENCES person (id),
  condition_in TEXT CHECK (condition_in IS NULL OR length(condition_in) <= 200)
);
-- R2: at most one open assignment per item.
CREATE UNIQUE INDEX assignment_one_open_per_item ON assignment (item_id) WHERE checked_in_at IS NULL;

CREATE TABLE asset_check (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  started_by TEXT REFERENCES person (id),
  due_date TEXT NOT NULL,
  closed_at TEXT
);
-- R10: only one check can be open at a time.
CREATE UNIQUE INDEX asset_check_one_open ON asset_check ((closed_at IS NULL)) WHERE closed_at IS NULL;

CREATE TABLE check_response (
  id TEXT PRIMARY KEY,
  check_id TEXT NOT NULL REFERENCES asset_check (id),
  person_id TEXT NOT NULL REFERENCES person (id),
  item_id TEXT NOT NULL REFERENCES item (id),
  answer TEXT NOT NULL DEFAULT 'pending' CHECK (answer IN ('pending', 'have_it', 'dont_have_it')),
  note TEXT,
  answered_at TEXT,
  reminded_at TEXT,
  CHECK (answer <> 'dont_have_it' OR (note IS NOT NULL AND length(note) BETWEEN 5 AND 300)),
  UNIQUE (check_id, person_id, item_id)
);

CREATE TABLE event (
  id TEXT PRIMARY KEY,
  item_id TEXT REFERENCES item (id),
  actor_id TEXT REFERENCES person (id),
  type TEXT NOT NULL CHECK (type IN ('created', 'edited', 'checked_out', 'checked_in', 'sent_to_repair',
    'back_from_repair', 'retired', 'marked_lost', 'found', 'imported', 'problem_reported', 'check_started',
    'check_answered', 'check_closed', 'warranty_reminded')),
  data TEXT CHECK (data IS NULL OR json_valid(data)),
  created_at TEXT NOT NULL
);
CREATE INDEX event_item ON event (item_id, created_at);
-- R13: events are append-only.
CREATE TRIGGER event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'Events are append-only.'); END;
CREATE TRIGGER event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT, 'Events are append-only.'); END;

CREATE TABLE notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  person_id TEXT REFERENCES person (id),
  item_id TEXT REFERENCES item (id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
`;

// Infrastructure, not part of the business data model: development clock offset, session secret.
const META_SCHEMA = 'CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);';

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(META_SCHEMA);
  return db;
}

function hasSchema(db) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
}

function createSchema(db) {
  db.exec(SCHEMA);
}

// Drops every application table (development reset). DROP TABLE does not fire the event triggers.
function dropSchema(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    for (const t of [...TABLES].reverse()) db.exec(`DROP TABLE IF EXISTS ${t};`);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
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

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

module.exports = { openDatabase, hasSchema, createSchema, dropSchema, transaction, getMeta, setMeta, TABLES };
