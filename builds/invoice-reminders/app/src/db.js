// SQLite database (node:sqlite DatabaseSync) with the data model from spec section 5.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

export const TABLES = [
  'daily_run', 'reminder_sent', 'payment', 'note', 'import_run', 'event', 'notification',
  'invoice', 'customer', 'step', 'template', 'person', 'settings', 'dev_clock',
];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY CHECK (id = 'settings'),
  company_name TEXT NOT NULL,
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  reply_to TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/New_York',
  send_time TEXT NOT NULL DEFAULT '09:00',
  sending_enabled INTEGER NOT NULL DEFAULT 0 CHECK (sending_enabled IN (0, 1)),
  account_owner_cc_on_final INTEGER NOT NULL DEFAULT 1 CHECK (account_owner_cc_on_final IN (0, 1))
);

CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS customer (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_email TEXT,
  cc_emails TEXT NOT NULL DEFAULT '',
  account_owner_id TEXT REFERENCES person(id),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  paused_reason TEXT,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS invoice (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES customer(id),
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('open', 'paid', 'disputed', 'written_off')),
  pay_link TEXT,
  dispute_reason TEXT,
  promise_date TEXT,
  not_in_latest_import INTEGER NOT NULL DEFAULT 0 CHECK (not_in_latest_import IN (0, 1)),
  last_imported_at TEXT
);

CREATE TABLE IF NOT EXISTS payment (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoice(id),
  date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  note TEXT,
  recorded_by TEXT REFERENCES person(id)
);

CREATE TABLE IF NOT EXISTS template (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS step (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  offset_days INTEGER NOT NULL,
  template_id TEXT NOT NULL REFERENCES template(id),
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS notification (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  cc TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'logged', 'held')),
  error TEXT
);

CREATE TABLE IF NOT EXISTS reminder_sent (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoice(id),
  step_id TEXT NOT NULL REFERENCES step(id),
  notification_id TEXT REFERENCES notification(id),
  sent_on TEXT NOT NULL,
  UNIQUE (invoice_id, step_id)
);

CREATE TABLE IF NOT EXISTS note (
  id TEXT PRIMARY KEY,
  invoice_id TEXT REFERENCES invoice(id),
  customer_id TEXT REFERENCES customer(id),
  at TEXT NOT NULL,
  by_id TEXT REFERENCES person(id),
  kind TEXT NOT NULL CHECK (kind IN ('note', 'call', 'promise', 'dispute', 'pause', 'payment', 'import')),
  text TEXT NOT NULL,
  CHECK ((invoice_id IS NULL) <> (customer_id IS NULL))
);

CREATE TABLE IF NOT EXISTS import_run (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  by_id TEXT REFERENCES person(id),
  file_name TEXT NOT NULL,
  new_count INTEGER NOT NULL,
  updated_count INTEGER NOT NULL,
  unchanged_count INTEGER NOT NULL,
  error_count INTEGER NOT NULL,
  missing_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

-- One row per daily reminder run (spec section 6). The primary key on run_date
-- makes the run happen at most once a day, however often the job is called or
-- Run is pressed. result holds what was sent and skipped, for Today's run.
CREATE TABLE IF NOT EXISTS daily_run (
  run_date TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  emails INTEGER NOT NULL,
  invoices INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  sending_enabled INTEGER NOT NULL CHECK (sending_enabled IN (0, 1)),
  result TEXT NOT NULL
);

-- Development clock offset (not part of the business data model).
CREATE TABLE IF NOT EXISTS dev_clock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  offset_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS invoice_customer ON invoice(customer_id);
CREATE INDEX IF NOT EXISTS note_invoice ON note(invoice_id);
CREATE INDEX IF NOT EXISTS note_customer ON note(customer_id);
CREATE INDEX IF NOT EXISTS reminder_invoice ON reminder_sent(invoice_id);
CREATE INDEX IF NOT EXISTS payment_invoice ON payment(invoice_id);
CREATE INDEX IF NOT EXISTS reminder_sent_on ON reminder_sent(sent_on);
CREATE INDEX IF NOT EXISTS notification_at ON notification(at);

-- Notes and events are append-only (spec section 5, R10).
CREATE TRIGGER IF NOT EXISTS note_no_update BEFORE UPDATE ON note
  BEGIN SELECT RAISE(ABORT, 'notes are append-only'); END;
CREATE TRIGGER IF NOT EXISTS note_no_delete BEFORE DELETE ON note
  BEGIN SELECT RAISE(ABORT, 'notes are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
  BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

/** Drop and recreate every table (used only by the development reset). */
export function recreateSchema(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
}

export function tx(db, fn) {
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

export function newId(prefix) {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM settings WHERE id = ?').get('settings');
}

export function writeEvent(db, { at, actor, type, data }) {
  db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)')
    .run(newId('evt'), at, actor || 'system', type, JSON.stringify(data || {}));
}

export function writeNote(db, { invoiceId = null, customerId = null, at, byId = null, kind, text }) {
  db.prepare('INSERT INTO note (id, invoice_id, customer_id, at, by_id, kind, text) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(newId('note'), invoiceId, customerId, at, byId, kind, text);
}
