import { DatabaseSync } from 'node:sqlite';
import { seed } from './seed.js';

// Section 5 tables, exactly as specified (string IDs, UTC ISO timestamps).
// Follow, SignInToken and Session are supporting tables the spec's features need
// (following posts, one-time links, signed-in sessions); they hold no business data
// that section 5 defines elsewhere.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS Settings (
  company_name TEXT NOT NULL,
  board_title TEXT NOT NULL,
  from_email TEXT NOT NULL,
  company_domain TEXT NOT NULL,
  posts_per_day_limit INTEGER NOT NULL DEFAULT 5 CHECK (posts_per_day_limit >= 0)
);

CREATE TABLE IF NOT EXISTS TeamMember (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS Account (
  id TEXT PRIMARY KEY,
  company TEXT NOT NULL,
  domain TEXT NOT NULL UNIQUE CHECK (domain = lower(domain)),
  mrr_cents INTEGER NOT NULL DEFAULT 0 CHECK (mrr_cents >= 0)
);

CREATE TABLE IF NOT EXISTS Customer (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  name TEXT,
  account_id TEXT REFERENCES Account(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  unsubscribed_at TEXT
);

CREATE TABLE IF NOT EXISTS Post (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 8 AND 120),
  body TEXT NOT NULL DEFAULT '',
  author_customer_id TEXT REFERENCES Customer(id),
  author_team_id TEXT REFERENCES TeamMember(id),
  status TEXT NOT NULL DEFAULT 'under_review'
    CHECK (status IN ('under_review', 'planned', 'in_progress', 'shipped', 'declined')),
  status_note TEXT,
  merged_into_id TEXT REFERENCES Post(id),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_at TEXT NOT NULL,
  CHECK ((author_customer_id IS NULL) <> (author_team_id IS NULL))
);

CREATE TABLE IF NOT EXISTS Vote (
  post_id TEXT NOT NULL REFERENCES Post(id),
  customer_id TEXT NOT NULL REFERENCES Customer(id),
  created_at TEXT NOT NULL,
  added_by_team_id TEXT REFERENCES TeamMember(id),
  note TEXT,
  PRIMARY KEY (post_id, customer_id)
);
CREATE INDEX IF NOT EXISTS vote_customer ON Vote(customer_id);

CREATE TABLE IF NOT EXISTS Comment (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES Post(id),
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0 CHECK (internal IN (0, 1)),
  created_at TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))
);
CREATE INDEX IF NOT EXISTS comment_post ON Comment(post_id);

CREATE TABLE IF NOT EXISTS StatusChange (
  post_id TEXT NOT NULL REFERENCES Post(id),
  "from" TEXT,
  "to" TEXT NOT NULL,
  note TEXT,
  "by" TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS statuschange_post ON StatusChange(post_id);

CREATE TABLE IF NOT EXISTS ChangelogEntry (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  post_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS Event (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS Notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  error TEXT
);

CREATE TABLE IF NOT EXISTS Follow (
  post_id TEXT NOT NULL REFERENCES Post(id),
  customer_id TEXT NOT NULL REFERENCES Customer(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, customer_id)
);

CREATE TABLE IF NOT EXISTS SignInToken (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  next_path TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX IF NOT EXISTS signintoken_email ON SignInToken(email, created_at);
CREATE INDEX IF NOT EXISTS post_author_customer ON Post(author_customer_id, created_at);

CREATE TABLE IF NOT EXISTS Session (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  customer_id TEXT REFERENCES Customer(id),
  team_member_id TEXT REFERENCES TeamMember(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK ((customer_id IS NULL) <> (team_member_id IS NULL))
);

-- R10: events and status changes are append-only.
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON Event
  BEGIN SELECT RAISE(ABORT, 'Event rows are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON Event
  BEGIN SELECT RAISE(ABORT, 'Event rows are append-only'); END;
CREATE TRIGGER IF NOT EXISTS statuschange_no_update BEFORE UPDATE ON StatusChange
  BEGIN SELECT RAISE(ABORT, 'StatusChange rows are append-only'); END;
CREATE TRIGGER IF NOT EXISTS statuschange_no_delete BEFORE DELETE ON StatusChange
  BEGIN SELECT RAISE(ABORT, 'StatusChange rows are append-only'); END;
`;

const TABLES = [
  'Session', 'SignInToken', 'Follow', 'Notification', 'Event', 'ChangelogEntry',
  'StatusChange', 'Comment', 'Vote', 'Post', 'Customer', 'Account', 'TeamMember', 'Settings',
];

// Phase 2 additions to section 5: Vote.note (R7: where a vote on behalf came from) and
// Comment.hidden (R8: admins hide comments). Databases created by Phase 1 get the columns here.
function migrate(db) {
  const addColumn = (table, column, ddl) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  addColumn('Vote', 'note', 'note TEXT');
  addColumn('Comment', 'hidden', 'hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))');
}

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function isEmpty(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM Settings').get().n === 0;
}

export function ensureSeeded(db) {
  if (isEmpty(db)) seed(db);
}

// Development reset: drop everything (the append-only triggers go with the tables),
// recreate the schema and load the seed again.
export function resetToSeed(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  seed(db);
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getSettings(db) {
  return db.prepare('SELECT * FROM Settings LIMIT 1').get();
}
