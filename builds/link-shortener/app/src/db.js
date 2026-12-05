'use strict';
// SQLite database (node:sqlite). The domain tables follow section 5 of the spec
// exactly; a few infrastructure tables (sessions, sign-in tokens, dev state) are
// kept separate from the domain model.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SLUG_CHARS = "NOT GLOB '*[^a-z0-9-]*'";

const DOMAIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY CHECK (id = 'settings'),
  short_domain TEXT NOT NULL,
  main_site_url TEXT NOT NULL,
  expired_fallback_url TEXT NOT NULL,
  allowed_destination_domains TEXT NOT NULL DEFAULT '[]', -- JSON array of domains; [] = not set
  time_zone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS utm_values (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('source', 'medium')),
  value TEXT NOT NULL CHECK (length(value) > 0 AND value ${SLUG_CHARS}),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  UNIQUE (kind, value)
);

CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  content TEXT
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL UNIQUE CHECK (length(value) > 0 AND value ${SLUG_CHARS}),
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
);

CREATE TABLE IF NOT EXISTS links (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 3 AND 50 AND slug ${SLUG_CHARS}),
  title TEXT NOT NULL,
  base_url TEXT NOT NULL,
  utm_source TEXT NOT NULL,
  utm_medium TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  utm_term TEXT,
  utm_content TEXT,
  destination_url TEXT NOT NULL CHECK (length(destination_url) <= 2000),
  owner_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'archived')),
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS links_owner ON links(owner_id);
CREATE INDEX IF NOT EXISTS links_campaign ON links(campaign_id);
CREATE INDEX IF NOT EXISTS links_expiry ON links(status, expires_at);

CREATE TABLE IF NOT EXISTS link_changes (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES links(id),
  at TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT
);
CREATE INDEX IF NOT EXISTS link_changes_link ON link_changes(link_id, at);

CREATE TABLE IF NOT EXISTS clicks (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES links(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('click', 'scan', 'preview', 'bot', 'expired')),
  counted INTEGER NOT NULL CHECK (counted IN (0, 1)),
  country TEXT NOT NULL DEFAULT '' CHECK (country = '' OR (length(country) = 2 AND country = upper(country))),
  referrer_domain TEXT NOT NULL DEFAULT '',
  visitor_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS clicks_link_at ON clicks(link_id, at);
CREATE INDEX IF NOT EXISTS clicks_repeat ON clicks(link_id, visitor_hash, at); -- R6 repeat check
CREATE INDEX IF NOT EXISTS clicks_at ON clicks(at); -- reports and the clicks export

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
-- Section 10: the daily job is safe to run twice. Each reminder or digest email
-- carries a key (link + expiry + recipient, or user + week) in its email_queued
-- event, and a key can be queued only once.
CREATE UNIQUE INDEX IF NOT EXISTS events_email_key ON events(json_extract(data, '$.dedupe_key'))
  WHERE type = 'email_queued' AND json_extract(data, '$.dedupe_key') IS NOT NULL;

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT
);

-- R9: link changes, clicks and events are append-only.
CREATE TRIGGER IF NOT EXISTS link_changes_no_update BEFORE UPDATE ON link_changes BEGIN SELECT RAISE(ABORT, 'link_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS link_changes_no_delete BEFORE DELETE ON link_changes BEGIN SELECT RAISE(ABORT, 'link_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS clicks_no_update BEFORE UPDATE ON clicks BEGIN SELECT RAISE(ABORT, 'clicks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS clicks_no_delete BEFORE DELETE ON clicks BEGIN SELECT RAISE(ABORT, 'clicks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
`;

// Infrastructure (not part of the section 5 domain model).
const INFRA_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sign_in_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS dev_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

// Children first, so dropping never trips a foreign key.
const DOMAIN_TABLES = ['notifications', 'events', 'clicks', 'link_changes', 'links', 'presets', 'campaigns', 'utm_values', 'users', 'settings'];

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(DOMAIN_SCHEMA);
  db.exec(INFRA_SCHEMA);
  return db;
}

// Re-entrant transaction helper.
function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

// Development reset: drop and recreate every domain table. DROP TABLE does not
// fire the append-only triggers; this is the only path that removes history.
function recreateDomainTables(db) {
  for (const t of DOMAIN_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec(DOMAIN_SCHEMA);
}

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
}

function isUniqueViolation(err) {
  return err && /UNIQUE constraint failed/i.test(String(err.message));
}

module.exports = { openDb, tx, recreateDomainTables, newId, isUniqueViolation, DOMAIN_TABLES };
