import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { now, setOffsetProvider, localDate, addDaysToDate, atLocal } from './time.js';

export function id(prefix) { return `${prefix}_${crypto.randomBytes(6).toString('hex')}`; }
export function secret(bytes = 24) { return crypto.randomBytes(bytes).toString('base64url'); }
export function code() { // invite and badge codes: random, unique, easy to type
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(8)) s += a[b % a.length];
  return s;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), office_name TEXT, address TEXT, time_zone TEXT,
  retention_days INTEGER DEFAULT 90, auto_sign_out_time TEXT DEFAULT '19:00', privacy_notice TEXT,
  reception_email TEXT, badge_size TEXT DEFAULT '62 × 100 mm', slack_webhook_url TEXT,
  dev_clock_offset_ms INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS person (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('admin','staff')), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS device (id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS document (id TEXT PRIMARY KEY, title TEXT NOT NULL, active_version INTEGER NOT NULL, re_sign_after_days INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS document_version (document_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
  published_at TEXT NOT NULL, PRIMARY KEY (document_id, version));
CREATE TABLE IF NOT EXISTS visit_type (id TEXT PRIMARY KEY, name TEXT NOT NULL, requires_host INTEGER NOT NULL,
  document_id TEXT, prints_badge INTEGER NOT NULL, asks_company INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS invite (id TEXT PRIMARY KEY, visitor_name TEXT NOT NULL, visitor_email TEXT NOT NULL, company TEXT,
  host_id TEXT NOT NULL, visit_type_id TEXT NOT NULL, expected_at TEXT NOT NULL, code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('expected','arrived','cancelled','no_show')), anonymized_at TEXT);
CREATE TABLE IF NOT EXISTS visit (id TEXT PRIMARY KEY, visitor_name TEXT NOT NULL, visitor_email TEXT, company TEXT,
  visit_type_id TEXT NOT NULL, host_id TEXT, invite_id TEXT, signed_in_at TEXT NOT NULL, signed_out_at TEXT,
  sign_out_method TEXT CHECK (sign_out_method IN ('kiosk','badge','host','admin','auto')), badge_code TEXT NOT NULL UNIQUE,
  anonymized_at TEXT);
CREATE TABLE IF NOT EXISTS signature (id TEXT PRIMARY KEY, visit_id TEXT NOT NULL, visitor_email TEXT, document_id TEXT NOT NULL,
  version INTEGER NOT NULL, typed_name TEXT, signed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS event (id TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, data TEXT);
CREATE TABLE IF NOT EXISTS notification (id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL, subject TEXT NOT NULL,
  body TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')), error TEXT);
CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('person','device')), subject_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS docv_no_update BEFORE UPDATE ON document_version BEGIN SELECT RAISE(ABORT, 'document versions are never edited'); END;
CREATE TRIGGER IF NOT EXISTS sig_no_delete BEFORE DELETE ON signature BEGIN SELECT RAISE(ABORT, 'signatures are never deleted'); END;
`;

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  setOffsetProvider(() => {
    try { return db.prepare('SELECT dev_clock_offset_ms AS o FROM settings WHERE id = 1').get()?.o || 0; } catch { return 0; }
  });
  return db;
}

export const seedHooks = [];
export function settings(db) { return db.prepare('SELECT * FROM settings WHERE id = 1').get(); }

export function logEvent(db, actor, type, data = {}) {
  db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?,?,?,?,?)')
    .run(id('ev'), now().toISOString(), actor, type, JSON.stringify(data));
}

const NDA_V1 = `# Mutual non-disclosure agreement (version 1)

Anything you see or hear during your visit to Harbor & Pine Architects is confidential. Do not share drawings, client names or project details.`;
const NDA_V2 = `# Mutual non-disclosure agreement (version 2)

Anything you see or hear during your visit to Harbor & Pine Architects, including drawings, models, client names and project details, is confidential for two years. We keep what you tell us about your work confidential in the same way.`;
const SAFETY_V1 = `# Site safety rules (version 1)

Wear the hard hat and boots provided in the model shop. Report every incident to reception. Know the two fire exits on this floor.`;

// Reset to seed data (section 14). Dates are relative to today in the office time zone.
export function seed(db) {
  db.exec(`DROP TRIGGER IF EXISTS event_no_delete; DROP TRIGGER IF EXISTS sig_no_delete;`);
  for (const t of ['session', 'notification', 'event', 'signature', 'visit', 'invite', 'visit_type', 'document_version', 'document', 'device', 'person', 'settings']) db.exec(`DELETE FROM ${t}`);
  db.exec(SCHEMA);
  const tz = 'America/Chicago';
  db.prepare(`INSERT INTO settings (id, office_name, address, time_zone, retention_days, auto_sign_out_time, privacy_notice, reception_email, badge_size, slack_webhook_url, dev_clock_offset_ms)
    VALUES (1,?,?,?,?,?,?,?,?,?,0)`).run('Harbor & Pine Architects', '400 W Lake St, Chicago', tz, 90, '19:00',
    'We keep your name, company, email and the documents you sign for 90 days so we know who is in the building, then we delete them. Ask reception if you want them deleted sooner.',
    'reception@harborpine.example', '62 × 100 mm', null);

  const P = {};
  for (const [key, name, role] of [['kim', 'Kim Olsen', 'admin'], ['raj', 'Raj Patel', 'staff'], ['lena', 'Lena Fox', 'staff'], ['tom', 'Tom Reed', 'staff']]) {
    P[key] = id('per');
    db.prepare('INSERT INTO person (id, name, email, role, active) VALUES (?,?,?,?,1)').run(P[key], name, `${key}@harborpine.example`, role);
  }
  db.prepare('INSERT INTO device (id, name, token, active) VALUES (?,?,?,1)').run('dev_reception', 'Reception iPad', secret(32));

  const t = now();
  const today = localDate(t, tz);
  const day = (n) => addDaysToDate(today, n);
  const at = (n, hhmm) => atLocal(day(n), hhmm, tz).toISOString();

  const nda = 'doc_nda', safety = 'doc_safety';
  db.prepare('INSERT INTO document VALUES (?,?,?,?)').run(nda, 'Mutual NDA', 2, 365);
  db.prepare('INSERT INTO document VALUES (?,?,?,?)').run(safety, 'Site safety rules', 1, 30);
  db.prepare('INSERT INTO document_version VALUES (?,?,?,?)').run(nda, 1, NDA_V1, at(-400, '09:00'));
  db.prepare('INSERT INTO document_version VALUES (?,?,?,?)').run(nda, 2, NDA_V2, at(-200, '09:00'));
  db.prepare('INSERT INTO document_version VALUES (?,?,?,?)').run(safety, 1, SAFETY_V1, at(-200, '09:00'));

  const T = { guest: 'vt_guest', interview: 'vt_interview', contractor: 'vt_contractor', delivery: 'vt_delivery' };
  const vt = db.prepare('INSERT INTO visit_type VALUES (?,?,?,?,?,?,1)');
  vt.run(T.guest, 'Guest', 1, nda, 1, 1);
  vt.run(T.interview, 'Interview', 1, null, 1, 0);
  vt.run(T.contractor, 'Contractor', 1, safety, 1, 1);
  vt.run(T.delivery, 'Delivery', 0, null, 0, 1);

  const addVisit = (v) => {
    const vid = id('vis');
    db.prepare(`INSERT INTO visit (id, visitor_name, visitor_email, company, visit_type_id, host_id, invite_id, signed_in_at, signed_out_at, sign_out_method, badge_code)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(vid, v.name, v.email || null, v.company || null, v.type, v.host || null, null, v.in, v.out || null, v.method || null, code());
    if (v.sign) db.prepare('INSERT INTO signature VALUES (?,?,?,?,?,?,?)').run(id('sig'), vid, v.email || null, v.sign.doc, v.sign.version, v.name, v.sign.at);
    return vid;
  };
  addVisit({ name: 'Omar Haddad', company: 'Brightwire Electrical', type: T.contractor, host: P.kim, in: at(0, '08:30'), sign: { doc: safety, version: 1, at: at(0, '08:31') } });
  addVisit({ name: 'Ana Ruiz', email: 'ana@bluebird.example', company: 'Bluebird', type: T.guest, host: P.raj, in: at(0, '09:12'), sign: { doc: nda, version: 2, at: at(0, '09:13') } });
  addVisit({ name: 'Jo Park', type: T.interview, host: P.lena, in: at(0, '10:00'), out: at(0, '11:05'), method: 'kiosk' });
  // Yesterday: three visits, one signed out automatically at 19:00. The spec does not name them.
  addVisit({ name: 'Leo Grant', email: 'leo@northfield.example', company: 'Northfield Homes', type: T.guest, host: P.raj, in: at(-1, '09:30'), out: at(-1, '10:40'), method: 'kiosk', sign: { doc: nda, version: 2, at: at(-1, '09:31') } });
  addVisit({ name: 'Nina Brooks', type: T.interview, host: P.tom, in: at(-1, '13:00'), out: at(-1, '14:10'), method: 'host' });
  addVisit({ name: 'Carl Weber', company: 'Brightwire Electrical', type: T.contractor, host: P.kim, in: at(-1, '15:00'), out: at(-1, '19:00'), method: 'auto', sign: { doc: safety, version: 1, at: at(-1, '15:01') } });
  // Older
  addVisit({ name: 'Sam Ortiz', email: 'sam@ortizdesign.example', company: 'Ortiz Design', type: T.guest, host: P.tom, in: at(-91, '10:00'), out: at(-91, '11:00'), method: 'kiosk', sign: { doc: nda, version: 2, at: at(-91, '10:01') } });
  addVisit({ name: 'Priya Shah', email: 'priya@shahlegal.example', company: 'Shah Legal', type: T.guest, host: P.lena, in: at(-89, '10:00'), out: at(-89, '11:00'), method: 'kiosk', sign: { doc: nda, version: 2, at: at(-89, '10:01') } });

  const inv = db.prepare('INSERT INTO invite VALUES (?,?,?,?,?,?,?,?,?,NULL)');
  inv.run(id('inv'), 'Mark Bell', 'mark@clientco.example', 'Clientco', P.lena, T.guest, at(0, '14:00'), code(), 'expected');
  inv.run(id('inv'), 'Dev Gupta', 'dev@vendorly.example', 'Vendorly', P.tom, T.guest, at(0, '16:00'), code(), 'expected');
  inv.run(id('inv'), 'Sara Kim', 'sara@example.com', null, P.raj, T.interview, at(1, '10:00'), code(), 'expected');
  for (const hook of seedHooks) hook(db);
  logEvent(db, 'system', 'seed.loaded', { today });
  return { today };
}
