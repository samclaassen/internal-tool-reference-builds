// Database setup: node:sqlite, schema from section 5 of the spec.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Data model (section 5). Table and column names follow the spec.
// Infrastructure tables that are not part of the business model:
//   app_setting (development clock offset, company name) and session (sign-in sessions).
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS location (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
  code TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(code) > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
  default_location_id TEXT REFERENCES location(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS supplier (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL CHECK (lead_time_days >= 0)
);

CREATE TABLE IF NOT EXISTS item (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(sku) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  unit TEXT NOT NULL CHECK (length(trim(unit)) > 0),
  barcode TEXT UNIQUE,
  photo TEXT,
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  reorder_point INTEGER NOT NULL CHECK (reorder_point >= 0),
  reorder_qty INTEGER NOT NULL CHECK (reorder_qty >= 0),
  supplier_id TEXT REFERENCES supplier(id),
  low_alerted INTEGER NOT NULL DEFAULT 0 CHECK (low_alerted IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
);

CREATE TABLE IF NOT EXISTS purchase_order (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id TEXT NOT NULL REFERENCES supplier(id),
  status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'partially_received', 'received', 'cancelled')),
  expected_date TEXT,
  sent_at TEXT,
  closed_short INTEGER NOT NULL DEFAULT 0 CHECK (closed_short IN (0, 1)),
  notes TEXT,
  created_by TEXT REFERENCES person(id)
);

CREATE TABLE IF NOT EXISTS po_line (
  id TEXT PRIMARY KEY,
  po_id TEXT NOT NULL REFERENCES purchase_order(id),
  item_id TEXT NOT NULL REFERENCES item(id),
  qty_ordered INTEGER NOT NULL CHECK (qty_ordered > 0),
  qty_received INTEGER NOT NULL DEFAULT 0 CHECK (qty_received >= 0 AND qty_received <= qty_ordered),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0)
);

CREATE TABLE IF NOT EXISTS "count" (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  location_id TEXT NOT NULL REFERENCES location(id),
  status TEXT NOT NULL CHECK (status IN ('open', 'submitted', 'approved', 'cancelled')),
  started_at TEXT NOT NULL,
  started_by TEXT REFERENCES person(id),
  submitted_by TEXT REFERENCES person(id),
  approved_by TEXT REFERENCES person(id)
);

CREATE TABLE IF NOT EXISTS count_line (
  count_id TEXT NOT NULL REFERENCES "count"(id),
  item_id TEXT NOT NULL REFERENCES item(id),
  expected INTEGER NOT NULL,
  counted INTEGER,
  changed_during_count INTEGER NOT NULL DEFAULT 0 CHECK (changed_during_count IN (0, 1)),
  PRIMARY KEY (count_id, item_id)
);

-- Append-only: the on-hand quantity is the sum of movements (R2).
CREATE TABLE IF NOT EXISTS movement (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES item(id),
  location_id TEXT NOT NULL REFERENCES location(id),
  -- Zero is allowed only for an opening balance (an item that starts empty at a location).
  quantity INTEGER NOT NULL CHECK (quantity <> 0 OR type = 'opening'),
  type TEXT NOT NULL CHECK (type IN ('opening', 'receive', 'use', 'move', 'adjust', 'count')),
  reason TEXT CHECK (reason IS NULL OR reason IN ('Damaged', 'Lost', 'Found', 'Correction', 'Opening balance')),
  po_line_id TEXT REFERENCES po_line(id),
  count_id TEXT REFERENCES "count"(id),
  transfer_id TEXT,
  person_id TEXT REFERENCES person(id),
  CHECK (type <> 'adjust' OR reason IS NOT NULL),
  CHECK (type <> 'move' OR transfer_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS movement_item_location ON movement(item_id, location_id);
CREATE INDEX IF NOT EXISTS movement_location ON movement(location_id);
CREATE INDEX IF NOT EXISTS movement_at ON movement(at);

-- R1 safety net: no movement may take a location below zero. The application checks first (inside
-- the same write transaction) to give a friendly message; this trigger makes it impossible regardless.
CREATE TRIGGER IF NOT EXISTS movement_no_negative BEFORE INSERT ON movement
WHEN NEW.quantity < 0 AND COALESCE((SELECT SUM(quantity) FROM movement
       WHERE item_id = NEW.item_id AND location_id = NEW.location_id), 0) + NEW.quantity < 0
BEGIN SELECT RAISE(ABORT, 'No negative stock (R1)'); END;

CREATE TRIGGER IF NOT EXISTS movement_no_update BEFORE UPDATE ON movement
BEGIN SELECT RAISE(ABORT, 'Movements are permanent (R2)'); END;
CREATE TRIGGER IF NOT EXISTS movement_no_delete BEFORE DELETE ON movement
BEGIN SELECT RAISE(ABORT, 'Movements are permanent (R2)'); END;

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT,
  type TEXT NOT NULL,
  data TEXT
);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'Events are permanent (R2)'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'Events are permanent (R2)'); END;

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT
);

CREATE TABLE IF NOT EXISTS app_setting (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

// Business tables, in an order that is safe to drop (children first).
export const BUSINESS_TABLES = [
  'movement', 'count_line', '"count"', 'po_line', 'purchase_order', 'event', 'notification',
  'item', 'supplier', 'person', 'location',
];

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

// Drop every business table and recreate the schema. DROP TABLE does not fire
// the append-only triggers, so this is the one place history is wiped (development reset only).
export function recreateBusinessTables(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    for (const t of BUSINESS_TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  db.exec(SCHEMA);
}

// Run fn inside one write transaction (BEGIN IMMEDIATE takes the write lock up front).
// Nested calls join the outer transaction.
const depth = new WeakMap();
export function transaction(db, fn) {
  const d = depth.get(db) || 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try { return fn(); } finally { depth.set(db, d); }
  }
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  } finally {
    depth.set(db, 0);
  }
}
