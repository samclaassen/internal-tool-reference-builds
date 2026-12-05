import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { todayIn } from './dates.js';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), org_name TEXT NOT NULL, time_zone TEXT NOT NULL,
  due_days_high INTEGER NOT NULL DEFAULT 0, due_days_medium INTEGER NOT NULL DEFAULT 3, due_days_low INTEGER NOT NULL DEFAULT 7, pm_lead_days INTEGER NOT NULL DEFAULT 7);
CREATE TABLE IF NOT EXISTS person (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK (role IN ('admin','technician')), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS location (id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS asset (id TEXT PRIMARY KEY, location_id TEXT NOT NULL REFERENCES location(id), name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', make_model TEXT NOT NULL DEFAULT '', serial TEXT NOT NULL DEFAULT '', qr_code TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS request (id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, location_id TEXT NOT NULL REFERENCES location(id), asset_id TEXT REFERENCES asset(id), title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', photos TEXT NOT NULL DEFAULT '[]',
  requester_name TEXT NOT NULL, requester_email TEXT NOT NULL, status_token TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK (status IN ('new','converted','declined')), decline_reason TEXT, work_order_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_order (id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', location_id TEXT NOT NULL REFERENCES location(id), asset_id TEXT REFERENCES asset(id),
  priority TEXT NOT NULL CHECK (priority IN ('high','medium','low')), assignee_id TEXT REFERENCES person(id), due_on TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','in_progress','on_hold','done')),
  hold_reason TEXT, completion_note TEXT, completed_at TEXT, request_id TEXT, schedule_id TEXT, created_by TEXT, created_at TEXT NOT NULL, next_due_flag TEXT);
CREATE TABLE IF NOT EXISTS checklist_template (id TEXT PRIMARY KEY, name TEXT NOT NULL, items TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS checklist_item (work_order_id TEXT NOT NULL REFERENCES work_order(id), position INTEGER NOT NULL, label TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('check','number','pass_fail')), unit TEXT, min REAL, max REAL,
  value TEXT, done INTEGER NOT NULL DEFAULT 0, flagged INTEGER NOT NULL DEFAULT 0, na_reason TEXT, PRIMARY KEY (work_order_id, position));
CREATE TABLE IF NOT EXISTS schedule (id TEXT PRIMARY KEY, title TEXT NOT NULL, asset_id TEXT REFERENCES asset(id), location_id TEXT NOT NULL REFERENCES location(id), checklist_template_id TEXT REFERENCES checklist_template(id),
  every_n INTEGER NOT NULL, every_unit TEXT NOT NULL CHECK (every_unit IN ('days','weeks','months')), mode TEXT NOT NULL CHECK (mode IN ('fixed','after_completion')), next_due_on TEXT NOT NULL, assignee_id TEXT REFERENCES person(id), priority TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS time_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id TEXT NOT NULL REFERENCES work_order(id), person_id TEXT NOT NULL REFERENCES person(id), minutes INTEGER NOT NULL CHECK (minutes > 0), note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS part_used (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id TEXT NOT NULL REFERENCES work_order(id), name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0), unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0));
CREATE TABLE IF NOT EXISTS comment (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_id TEXT NOT NULL REFERENCES work_order(id), author_id TEXT NOT NULL REFERENCES person(id), body TEXT NOT NULL, photos TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, public INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS event (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event WHEN (SELECT allow_event_delete FROM dev_state WHERE id = 1) = 0 BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TABLE IF NOT EXISTS notification (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')), error TEXT);
CREATE TABLE IF NOT EXISTS counter (name TEXT PRIMARY KEY, next INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session (token TEXT PRIMARY KEY, person_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_token (token TEXT PRIMARY KEY, person_id TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS digest_log (person_id TEXT NOT NULL, on_date TEXT NOT NULL, PRIMARY KEY (person_id, on_date));
CREATE TABLE IF NOT EXISTS dev_state (id INTEGER PRIMARY KEY CHECK (id = 1), clock_offset_days INTEGER NOT NULL DEFAULT 0, allow_event_delete INTEGER NOT NULL DEFAULT 0);
`;

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS dev_state (id INTEGER PRIMARY KEY CHECK (id = 1), clock_offset_days INTEGER NOT NULL DEFAULT 0, allow_event_delete INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO dev_state (id) VALUES (1);`);
  db.exec(SCHEMA);
  return db;
}

export const id = (p) => p + '_' + crypto.randomBytes(6).toString('hex');
export const token = (n = 18) => crypto.randomBytes(n).toString('base64url');

// Section 11: every "now" read goes through this one function.
export function nowMs(db) {
  const off = db.prepare('SELECT clock_offset_days FROM dev_state WHERE id = 1').get()?.clock_offset_days || 0;
  return Date.now() + off * 86400000;
}
export const nowIso = (db) => new Date(nowMs(db)).toISOString();
export function settings(db) { return db.prepare('SELECT * FROM settings WHERE id = 1').get(); }
export function today(db) { return todayIn(settings(db).time_zone, nowMs(db)); }

// R9: sequential numbers, never reused (the counter only moves forward).
export function nextNumber(db, name) {
  const row = db.prepare('SELECT next FROM counter WHERE name = ?').get(name);
  db.prepare('UPDATE counter SET next = next + 1 WHERE name = ?').run(name);
  return `${name}-${String(row.next).padStart(4, '0')}`;
}

// R10: append-only event log.
export function logEvent(db, actor, type, data = {}) {
  db.prepare('INSERT INTO event (at, actor, type, data) VALUES (?, ?, ?, ?)').run(nowIso(db), actor, type, JSON.stringify(data));
}

// Outbox: write first, then "send". With no provider configured the status is 'logged'. A failure never throws.
export function queueEmail(db, kind, to, subject, body) {
  const r = db.prepare("INSERT INTO notification (at, kind, to_email, subject, body, status) VALUES (?, ?, ?, ?, ?, 'queued')").run(nowIso(db), kind, to, subject, body);
  const nid = r.lastInsertRowid;
  try {
    if (!process.env.EMAIL_PROVIDER_URL) {
      db.prepare("UPDATE notification SET status = 'logged' WHERE id = ?").run(nid);
    } else {
      // A real provider call would go here; kept synchronous-free for the build test.
      db.prepare("UPDATE notification SET status = 'failed', error = 'provider not implemented' WHERE id = ?").run(nid);
    }
  } catch (e) {
    try { db.prepare("UPDATE notification SET status = 'failed', error = ? WHERE id = ?").run(String(e.message || e), nid); } catch {}
  }
  return nid;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
