'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const D = require('./dates');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'America/Chicago',
  notice_reminder_days TEXT NOT NULL DEFAULT '[60,30,7]',
  expiry_reminder_days TEXT NOT NULL DEFAULT '[90,30]'
);
CREATE TABLE IF NOT EXISTS dev_clock (id INTEGER PRIMARY KEY CHECK (id = 1), offset_ms INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('admin','member')), active INTEGER NOT NULL DEFAULT 1,
  calendar_token TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS counterparty (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('customer','supplier','landlord','insurer','other')), contact_email TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS contract (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  counterparty_id TEXT NOT NULL REFERENCES counterparty(id), type TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES person(id), confidential INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '',
  annual_value_cents INTEGER NOT NULL DEFAULT 0, start_date TEXT NOT NULL, end_date TEXT,
  auto_renew INTEGER NOT NULL DEFAULT 0, renewal_term_months INTEGER, notice_days INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ending','ended')),
  decision TEXT NOT NULL DEFAULT 'none' CHECK (decision IN ('none','renew','renegotiate','cancel')),
  decision_note TEXT NOT NULL DEFAULT '', notice_sent_on TEXT, late_notice INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS document (
  id TEXT PRIMARY KEY, contract_id TEXT NOT NULL REFERENCES contract(id), label TEXT NOT NULL,
  storage_key TEXT NOT NULL, filename TEXT NOT NULL, size_bytes INTEGER NOT NULL, uploaded_at TEXT NOT NULL, uploaded_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminder_sent (
  contract_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('notice','expiry')), days_before INTEGER NOT NULL,
  for_date TEXT NOT NULL, sent_on TEXT NOT NULL, UNIQUE (contract_id, kind, days_before, for_date)
);
CREATE TABLE IF NOT EXISTS term (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, contract_id TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT,
  how TEXT NOT NULL CHECK (how IN ('signed','auto_renewed','extended'))
);
CREATE TABLE IF NOT EXISTS event (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, contract_id TEXT, data TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS notification (
  id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')), error TEXT
);
CREATE TABLE IF NOT EXISTS job_run (id INTEGER PRIMARY KEY AUTOINCREMENT, run_date TEXT NOT NULL, at TEXT NOT NULL, trigger TEXT NOT NULL, summary TEXT NOT NULL);
-- R10: events and terms are append-only.
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event WHEN (SELECT allow FROM reset_guard) = 0 BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS term_no_update BEFORE UPDATE ON term BEGIN SELECT RAISE(ABORT, 'terms are append-only'); END;
CREATE TRIGGER IF NOT EXISTS term_no_delete BEFORE DELETE ON term WHEN (SELECT allow FROM reset_guard) = 0 BEGIN SELECT RAISE(ABORT, 'terms are append-only'); END;
`;

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('CREATE TABLE IF NOT EXISTS reset_guard (allow INTEGER NOT NULL); INSERT INTO reset_guard SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM reset_guard);');
  db.exec(SCHEMA);
  return db;
}

// Seed data (section 14). Dates are written for today = 2026-10-15 and shifted by whole days
// so that the same relationships hold relative to the real today.
const SEED_TODAY = '2026-10-15';
const PEOPLE = [
  ['p_grace', 'Grace Kim', 'grace@harborlogistics.example', 'admin'],
  ['p_omar', 'Omar Ali', 'omar@harborlogistics.example', 'member'],
  ['p_priya', 'Priya Nair', 'priya@harborlogistics.example', 'member'],
  ['p_ben', 'Ben Cole', 'ben@harborlogistics.example', 'member'],
];
const COUNTERPARTIES = [
  ['cp_acme', 'Acme Corp', 'customer', 'legal@acme.example'],
  ['cp_zendesk', 'Zendesk', 'supplier', 'billing@zendesk.example'],
  ['cp_bluebird', 'Bluebird Ltd', 'other', 'contracts@bluebird.example'],
  ['cp_fleetway', 'Fleetway Leasing', 'supplier', 'accounts@fleetway.example'],
  ['cp_sparkle', 'Sparkle Services', 'supplier', 'hello@sparkle.example'],
  ['cp_lakeside', 'Lakeside Properties', 'landlord', 'leasing@lakeside.example'],
];
// number, title, counterparty, type, owner, value cents, start, end, auto_renew, term months, notice days, confidential, sent reminders [kind, days_before]
const CONTRACTS = [
  ['C-001', 'Acme master services agreement', 'cp_acme', 'Customer agreement', 'p_omar', 12000000, '2026-02-01', '2027-01-31', 1, 12, 90, 0, [['notice', 60], ['notice', 30]]],
  ['C-002', 'Zendesk subscription', 'cp_zendesk', 'Software', 'p_ben', 228000, '2025-12-16', '2026-12-15', 1, 12, 30, 0, [['notice', 60]]],
  ['C-003', 'Bluebird NDA', 'cp_bluebird', 'NDA', 'p_omar', 0, '2025-03-01', '2027-03-01', 0, null, 0, 0, []],
  ['C-004', 'Van lease', 'cp_fleetway', 'Lease', 'p_priya', 1440000, '2023-11-01', '2026-10-31', 0, null, 0, 0, [['expiry', 90], ['expiry', 30]]],
  ['C-005', 'Office cleaning', 'cp_sparkle', 'Services', 'p_priya', 960000, '2025-01-01', null, 0, null, 30, 0, []],
  ['C-006', 'Warehouse lease', 'cp_lakeside', 'Lease', 'p_grace', 9600000, '2024-01-01', '2028-12-31', 0, null, 0, 1, []],
];

function seed(db, todayIso) {
  const shift = D.daysBetween(SEED_TODAY, todayIso);
  const sh = (s) => (s ? D.addDays(s, shift) : null);
  db.exec('BEGIN');
  try {
    db.exec('UPDATE reset_guard SET allow = 1');
    for (const t of ['notification', 'event', 'term', 'reminder_sent', 'document', 'contract', 'counterparty', 'person', 'settings', 'dev_clock', 'job_run']) db.exec(`DELETE FROM ${t}`);
    db.exec("DELETE FROM sqlite_sequence");
    db.exec('UPDATE reset_guard SET allow = 0');
    db.prepare('INSERT INTO settings (id, company_name, time_zone, notice_reminder_days, expiry_reminder_days) VALUES (1, ?, ?, ?, ?)')
      .run('Harbor Logistics', 'America/Chicago', '[60,30,7]', '[90,30]');
    db.prepare('INSERT INTO dev_clock (id, offset_ms) VALUES (1, 0)').run();
    const ip = db.prepare('INSERT INTO person (id, name, email, role, active, calendar_token) VALUES (?, ?, ?, ?, 1, ?)');
    for (const [id, name, email, role] of PEOPLE) ip.run(id, name, email, role, 'cal-' + id.slice(2) + '-' + Math.random().toString(36).slice(2, 10));
    const ic = db.prepare('INSERT INTO counterparty (id, name, kind, contact_email) VALUES (?, ?, ?, ?)');
    for (const row of COUNTERPARTIES) ic.run(...row);
    const ik = db.prepare(`INSERT INTO contract (id, number, title, counterparty_id, type, owner_id, confidential, tags, annual_value_cents, start_date, end_date, auto_renew, renewal_term_months, notice_days)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const it = db.prepare("INSERT INTO term (contract_id, start_date, end_date, how) VALUES (?, ?, ?, 'signed')");
    const ir = db.prepare('INSERT INTO reminder_sent (contract_id, kind, days_before, for_date, sent_on) VALUES (?, ?, ?, ?, ?)');
    const ie = db.prepare("INSERT INTO event (at, actor, type, contract_id, data) VALUES (?, 'seed', 'contract.created', ?, ?)");
    const now = new Date().toISOString();
    for (const [num, title, cp, type, owner, cents, start, end, ar, months, notice, conf, sent] of CONTRACTS) {
      const id = 'ct_' + num.slice(2);
      const s = sh(start); const e = sh(end);
      ik.run(id, num, title, cp, type, owner, conf, '', cents, s, e, ar, months, notice);
      it.run(id, s, e);
      ie.run(now, id, JSON.stringify({ number: num, title }));
      for (const [kind, n] of sent) {
        const forDate = kind === 'notice' ? D.addDays(e, -notice) : e;
        ir.run(id, kind, n, forDate, D.addDays(forDate, -n));
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { open, seed, SEED_TODAY };
