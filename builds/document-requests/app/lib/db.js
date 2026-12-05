'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { addDays, isoDate } = require('./engine');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), firm_name TEXT, from_email TEXT, retention_days INTEGER, reminder_first_after_days INTEGER, reminder_every_days INTEGER, reminder_before_due_days INTEGER, max_reminders INTEGER);
CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, role TEXT CHECK (role IN ('admin','staff')), active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, name TEXT, items TEXT);
CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT, contact_name TEXT, contact_email TEXT);
CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, number TEXT UNIQUE, client_id TEXT, title TEXT, owner_id TEXT, watcher_ids TEXT DEFAULT '[]', due_on TEXT, status TEXT CHECK (status IN ('draft','sent','in_progress','submitted','completed','cancelled')), sent_at TEXT, submitted_at TEXT, completed_at TEXT, cancelled_at TEXT, token TEXT, token_revoked INTEGER DEFAULT 0, reminders_sent INTEGER DEFAULT 0, last_reminded_on TEXT, template_id TEXT);
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, request_id TEXT, position INTEGER, label TEXT, help_text TEXT, kind TEXT CHECK (kind IN ('files','text','long_text','choice','date')), options TEXT, required INTEGER, answer_text TEXT, review TEXT DEFAULT 'empty' CHECK (review IN ('empty','answered','accepted','changes_requested')), review_comment TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, item_id TEXT, name TEXT, size INTEGER, type TEXT, storage_key TEXT, uploaded_at TEXT, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS access_codes (id TEXT PRIMARY KEY, request_id TEXT, code_hash TEXT, expires_at TEXT, used_at TEXT, attempts INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS client_sessions (id TEXT PRIMARY KEY, request_id TEXT, browser_token_hash TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, at TEXT, actor TEXT, type TEXT, data TEXT, request_id TEXT);
CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, at TEXT, kind TEXT, to_email TEXT, subject TEXT, body TEXT, status TEXT CHECK (status IN ('queued','sent','failed','logged')), error TEXT, request_id TEXT);
CREATE TABLE IF NOT EXISTS dev (key TEXT PRIMARY KEY, value TEXT);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
`;

const id = (p) => p + '_' + crypto.randomBytes(6).toString('hex');
const token = () => crypto.randomBytes(24).toString('base64url');

function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

const YEAR_END = [
  { label: 'Bank statements, January to December', help_text: 'Every business account, all twelve months, as PDF.', kind: 'files', options: [], required: true },
  { label: 'Credit card statements', help_text: 'Every business card, all twelve months.', kind: 'files', options: [], required: true },
  { label: 'Payroll summary', help_text: 'The year-end summary from your payroll provider.', kind: 'files', options: [], required: true },
  { label: 'Vehicle mileage', help_text: 'Business miles driven this year.', kind: 'text', options: [], required: true },
  { label: 'Any new loans or leases?', help_text: 'Anything signed this year.', kind: 'choice', options: ['Yes', 'No'], required: true },
  { label: 'Loan or lease documents', help_text: 'Only if you answered Yes above.', kind: 'files', options: [], required: false },
  { label: 'Point-of-sale sales report', help_text: 'The annual sales report from your till or POS system.', kind: 'files', options: [], required: true },
  { label: "Owner's draws", help_text: 'Total taken out of the business by the owners this year.', kind: 'text', options: [], required: true },
];
const Q2 = [
  { label: 'Receipts, April to June', help_text: 'Every business receipt for the quarter.', kind: 'files', options: [], required: true },
  { label: 'Anything we should know?', help_text: 'Optional notes for your bookkeeper.', kind: 'long_text', options: [], required: false },
];

function fakePdf(title) {
  return Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%% ${title}\n%%EOF\n`);
}

function seed(db, storageDir, nowMs) {
  for (const t of ['settings', 'staff', 'templates', 'clients', 'requests', 'items', 'files', 'access_codes', 'client_sessions', 'notifications']) db.exec(`DELETE FROM ${t}`);
  db.exec('DROP TRIGGER IF EXISTS events_no_delete; DELETE FROM events;');
  db.exec(SCHEMA);
  fs.rmSync(storageDir, { recursive: true, force: true });
  fs.mkdirSync(storageDir, { recursive: true });
  const today = isoDate(nowMs);
  const at = (days, hh = '10:00') => addDays(today, days) + 'T' + hh + ':00.000Z';

  db.prepare('INSERT INTO settings VALUES (1, ?, ?, 90, 3, 4, 2, 6)').run('Ledger & Co', 'documents@ledgerco.example');
  const staff = [['st_maya', 'Maya Ortiz', 'maya@ledgerco.example', 'admin'], ['st_sam', 'Sam Lee', 'sam@ledgerco.example', 'staff'], ['st_ivy', 'Ivy Chen', 'ivy@ledgerco.example', 'staff']];
  for (const s of staff) db.prepare('INSERT INTO staff VALUES (?, ?, ?, ?, 1)').run(...s);
  db.prepare('INSERT INTO templates VALUES (?, ?, ?)').run('tp_yearend', 'Year-end 2026', JSON.stringify(YEAR_END));
  db.prepare('INSERT INTO templates VALUES (?, ?, ?)').run('tp_q2', 'Q2 receipts', JSON.stringify(Q2));
  const clients = [['cl_bluebird', 'Bluebird Bakery', 'Ana Lopez', 'ana@bluebirdbakery.example'], ['cl_pine', 'Pine Dental', 'Dr. Lee Park', 'office@pinedental.example'], ['cl_harbor', 'Harbor Studio', 'Jo Harbor', 'jo@harborstudio.example']];
  for (const c of clients) db.prepare('INSERT INTO clients VALUES (?, ?, ?, ?)').run(...c);

  const insReq = db.prepare(`INSERT INTO requests (id, number, client_id, title, owner_id, watcher_ids, due_on, status, sent_at, submitted_at, completed_at, token, reminders_sent, last_reminded_on, template_id) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insItem = db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insFile = db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
  const insEv = db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)');
  const ev = (rid, when, actor, type, data) => insEv.run(id('ev'), when, actor, type, JSON.stringify(data || {}), rid);
  const addFile = (itemId, name, when) => {
    const key = id('blob');
    const buf = fakePdf(name);
    fs.writeFileSync(path.join(storageDir, key), buf);
    insFile.run(id('fi'), itemId, name, buf.length, 'application/pdf', key, when);
  };

  // answers: label -> {answer|files, review}
  function makeRequest(rid, number, clientId, title, ownerId, dueOn, status, sentAt, submittedAt, completedAt, remindersSent, lastReminded, tpl, tplItems, answers) {
    insReq.run(rid, number, clientId, title, ownerId, dueOn, status, sentAt, submittedAt, completedAt, token(), remindersSent, lastReminded, tpl);
    ev(rid, at(-60), 'st_' + ownerId.slice(3), 'created', { template: tpl });
    if (sentAt) ev(rid, sentAt, ownerId, 'sent', {});
    tplItems.forEach((t, i) => {
      const a = answers[i] || {};
      const iid = rid + '_i' + (i + 1);
      insItem.run(iid, rid, i + 1, t.label, t.help_text, t.kind, JSON.stringify(t.options || []), t.required ? 1 : 0, a.answer ?? null, a.review || (a.answer || a.files ? 'answered' : 'empty'), null, a.when || sentAt);
      for (const f of a.files || []) addFile(iid, f, a.when);
      if (a.answer || a.files) ev(rid, a.when, 'client', a.files ? 'file_uploaded' : 'answered', { item: t.label });
      if (a.review === 'accepted') ev(rid, a.reviewedAt || a.when, ownerId, 'item_accepted', { item: t.label });
    });
    if (submittedAt) ev(rid, submittedAt, 'client', 'submitted', {});
    if (completedAt) ev(rid, completedAt, ownerId, 'completed', {});
  }

  // R-0009 Harbor Studio, Q2 receipts, completed 83 days ago (Jul 24 when today is Oct 15).
  const c9 = at(-83, '15:00');
  makeRequest('rq_0009', 'R-0009', 'cl_harbor', 'Q2 receipts', 'st_sam', addDays(today, -92), 'completed', at(-106), at(-86), c9, 0, null, 'tp_q2', Q2, [
    { files: ['receipts-april.pdf', 'receipts-may.pdf', 'receipts-june.pdf', 'receipts-fuel.pdf'], review: 'accepted', when: at(-87), reviewedAt: c9 },
    { answer: 'Two of the June receipts are for the new oven.', review: 'answered', when: at(-87) },
  ]);
  // R-0011 Harbor Studio, submitted 2 days ago, everything required done, nothing reviewed.
  makeRequest('rq_0011', 'R-0011', 'cl_harbor', 'Year-end 2026', 'st_sam', addDays(today, 15), 'submitted', at(-14), at(-2, '16:00'), null, 3, addDays(today, -3), 'tp_yearend', YEAR_END, [
    { files: ['harbor-bank-2026.pdf'], when: at(-5) },
    { files: ['harbor-card-2026.pdf'], when: at(-5) },
    { files: ['harbor-payroll-2026.pdf'], when: at(-5) },
    { answer: '3,150 business miles', when: at(-4) },
    { answer: 'No', when: at(-4) },
    {},
    { files: ['harbor-pos-2026.pdf'], when: at(-3) },
    { answer: '$24,000', when: at(-3) },
  ]);
  // R-0012 Bluebird Bakery, sent 10 days ago, due in 15 days, in progress: 5 of 7 done, 3 accepted.
  makeRequest('rq_0012', 'R-0012', 'cl_bluebird', 'Year-end 2026', 'st_sam', addDays(today, 15), 'in_progress', at(-10), null, null, 2, addDays(today, -3), 'tp_yearend', YEAR_END, [
    { files: ['bluebird-bank-jan-dec-2026.pdf'], when: at(-8) },
    { files: ['bluebird-credit-card-2026.pdf'], review: 'accepted', when: at(-8), reviewedAt: at(-6) },
    { files: ['bluebird-payroll-summary-2026.pdf'], review: 'accepted', when: at(-8), reviewedAt: at(-6) },
    { answer: '12,400 business miles', review: 'accepted', when: at(-7), reviewedAt: at(-6) },
    { answer: 'No', when: at(-7) },
  ]);
  // R-0013 Pine Dental, sent 3 days ago, due in 15 days, not started.
  makeRequest('rq_0013', 'R-0013', 'cl_pine', 'Year-end 2026', 'st_ivy', addDays(today, 15), 'sent', at(-3, '14:00'), null, null, 0, null, 'tp_yearend', YEAR_END, []);
}

module.exports = { open, seed, id, token };
