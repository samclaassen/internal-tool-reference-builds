import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { localToUtc, iso, parts, addDays, weekday, mondayOf } from './time.mjs';

export const id = (p = '') => p + randomBytes(6).toString('hex');
export const token = () => randomBytes(16).toString('hex');

const SCHEMA = `
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  office_name TEXT NOT NULL, time_zone TEXT NOT NULL,
  office_open TEXT NOT NULL, office_close TEXT NOT NULL, office_days TEXT NOT NULL,
  check_in_window_minutes INTEGER NOT NULL, room_max_minutes INTEGER NOT NULL,
  room_advance_days INTEGER NOT NULL, desk_advance_days INTEGER NOT NULL, release_strikes INTEGER NOT NULL
);
CREATE TABLE person (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  active INTEGER NOT NULL DEFAULT 1,
  calendar_token TEXT NOT NULL UNIQUE
);
CREATE TABLE grp (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE group_member (group_id TEXT NOT NULL REFERENCES grp(id), person_id TEXT NOT NULL REFERENCES person(id), PRIMARY KEY (group_id, person_id));
CREATE TABLE floor (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
CREATE TABLE space (
  id TEXT PRIMARY KEY, floor_id TEXT NOT NULL REFERENCES floor(id),
  kind TEXT NOT NULL CHECK (kind IN ('room','desk')), name TEXT NOT NULL UNIQUE,
  capacity INTEGER, features TEXT NOT NULL DEFAULT '', zone TEXT,
  restricted_to_group_id TEXT REFERENCES grp(id), display_token TEXT UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE block (id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES space(id), starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, reason TEXT NOT NULL, CHECK (ends_at > starts_at));
CREATE TABLE series (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES space(id), person_id TEXT NOT NULL REFERENCES person(id),
  title TEXT NOT NULL, weekday INTEGER NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  first_date TEXT NOT NULL, last_date TEXT NOT NULL, released_in_a_row INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('active','ended'))
);
CREATE TABLE booking (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES space(id), person_id TEXT REFERENCES person(id), -- null when made at the room display
  title TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, series_id TEXT REFERENCES series(id),
  status TEXT NOT NULL CHECK (status IN ('booked','checked_in','released','cancelled')),
  checked_in_at TEXT, released_at TEXT, created_by TEXT NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX booking_space_time ON booking(space_id, starts_at);
CREATE TABLE event (id TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE notification (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, kind TEXT NOT NULL, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  attachment TEXT, status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','logged')), error TEXT
);
CREATE TABLE session (token TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES person(id));
CREATE TABLE dev_clock (id INTEGER PRIMARY KEY CHECK (id = 1), offset_ms INTEGER NOT NULL);

-- R1: no overlaps, enforced by the database for bookings that are booked or checked in, and for blocks.
CREATE TRIGGER booking_no_overlap_insert BEFORE INSERT ON booking
WHEN NEW.status IN ('booked','checked_in')
BEGIN
  SELECT RAISE(ABORT, 'OVERLAP') WHERE EXISTS (
    SELECT 1 FROM booking b WHERE b.space_id = NEW.space_id AND b.status IN ('booked','checked_in')
      AND b.starts_at < NEW.ends_at AND b.ends_at > NEW.starts_at)
  OR EXISTS (SELECT 1 FROM block k WHERE k.space_id = NEW.space_id AND k.starts_at < NEW.ends_at AND k.ends_at > NEW.starts_at);
END;
CREATE TRIGGER booking_no_overlap_update BEFORE UPDATE OF space_id, starts_at, ends_at, status ON booking
WHEN NEW.status IN ('booked','checked_in')
BEGIN
  SELECT RAISE(ABORT, 'OVERLAP') WHERE EXISTS (
    SELECT 1 FROM booking b WHERE b.id <> NEW.id AND b.space_id = NEW.space_id AND b.status IN ('booked','checked_in')
      AND b.starts_at < NEW.ends_at AND b.ends_at > NEW.starts_at)
  OR EXISTS (SELECT 1 FROM block k WHERE k.space_id = NEW.space_id AND k.starts_at < NEW.ends_at AND k.ends_at > NEW.starts_at);
END;
CREATE TRIGGER block_no_overlap_insert BEFORE INSERT ON block
BEGIN
  SELECT RAISE(ABORT, 'OVERLAP') WHERE EXISTS (
    SELECT 1 FROM booking b WHERE b.space_id = NEW.space_id AND b.status IN ('booked','checked_in')
      AND b.starts_at < NEW.ends_at AND b.ends_at > NEW.starts_at)
  OR EXISTS (SELECT 1 FROM block k WHERE k.space_id = NEW.space_id AND k.starts_at < NEW.ends_at AND k.ends_at > NEW.starts_at);
END;
-- R4: a released or cancelled booking never comes back.
CREATE TRIGGER booking_final_status BEFORE UPDATE OF status ON booking
WHEN OLD.status IN ('released','cancelled') AND NEW.status <> OLD.status
BEGIN SELECT RAISE(ABORT, 'FINAL'); END;
-- R10: events are append-only.
CREATE TRIGGER event_no_update BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY'); END;
CREATE TRIGGER event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY'); END;
`;

export function openDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  const has = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'").get();
  if (!has) { db.exec(SCHEMA); db.prepare('INSERT INTO dev_clock VALUES (1, 0)').run(); }
  return db;
}

/** Drop everything and recreate (used by "reset to seed data"; the database file stays in place). */
export function resetSchema(db) {
  db.exec('PRAGMA foreign_keys = OFF;');
  const objs = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table','trigger') AND name NOT LIKE 'sqlite_%'").all();
  for (const o of objs.filter((o) => o.type === 'trigger')) db.exec(`DROP TRIGGER IF EXISTS "${o.name}"`);
  for (const o of objs.filter((o) => o.type === 'table')) db.exec(`DROP TABLE IF EXISTS "${o.name}"`);
  db.exec(SCHEMA);
  db.exec('PRAGMA foreign_keys = ON;');
  db.prepare('INSERT INTO dev_clock VALUES (1, 0)').run();
}

/** One function for "now": real time plus the development clock offset (section 11). */
export function nowMs(db) {
  const row = db.prepare('SELECT offset_ms FROM dev_clock WHERE id = 1').get();
  return Date.now() + (row ? Number(row.offset_ms) : 0);
}

export function settings(db) {
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  return { ...s, office_days: s.office_days.split(',').map(Number) };
}

export function logEvent(db, actor, type, data, at) {
  db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?,?,?,?,?)')
    .run(id('ev_'), iso(at), actor, type, JSON.stringify(data));
}

/** Seed data from section 14, with dates relative to today in the office time zone. */
export function seed(db) {
  resetSchema(db);
  const tz = 'America/Chicago';
  const now = nowMs(db);
  const today = parts(now, tz).date;
  db.prepare(`INSERT INTO settings VALUES (1, 'Cedar & Co', ?, '07:00', '20:00', '1,2,3,4,5', 10, 240, 30, 14, 3)`).run(tz);

  const people = {};
  for (const [key, name, role] of [['grace', 'Grace Lee', 'admin'], ['omar', 'Omar Ali', 'member'], ['priya', 'Priya Nair', 'member'], ['ben', 'Ben Cole', 'member'], ['zoe', 'Zoe Hart', 'member']]) {
    people[key] = 'p_' + key;
    db.prepare('INSERT INTO person VALUES (?,?,?,?,1,?)').run(people[key], name, `${key}@cedarco.example`, role, token());
  }
  db.prepare("INSERT INTO grp VALUES ('g_leadership', 'Leadership')").run();
  db.prepare("INSERT INTO group_member VALUES ('g_leadership', ?)").run(people.zoe);

  db.prepare("INSERT INTO floor VALUES ('f_2', 'Floor 2', 2)").run();
  db.prepare("INSERT INTO floor VALUES ('f_3', 'Floor 3', 3)").run();
  const sp = {};
  const room = (key, floor, name, cap, features, restricted = null) => {
    sp[key] = 's_' + key;
    db.prepare("INSERT INTO space (id, floor_id, kind, name, capacity, features, restricted_to_group_id, display_token, active) VALUES (?,?,'room',?,?,?,?,?,1)")
      .run(sp[key], floor, name, cap, features, restricted, token());
  };
  room('atlas', 'f_3', 'Atlas', 10, 'Screen,Whiteboard');
  room('boardroom', 'f_3', 'Boardroom', 14, 'Screen', 'g_leadership');
  room('birch', 'f_2', 'Birch', 6, 'Screen');
  room('cedar', 'f_2', 'Cedar', 4, '');
  room('phone', 'f_2', 'Phone booth', 1, '');
  for (const [zone, floor] of [['A', 'f_2'], ['B', 'f_3']]) {
    for (let i = 1; i <= 6; i++) {
      sp[zone + i] = 's_desk_' + zone + i;
      db.prepare("INSERT INTO space (id, floor_id, kind, name, features, zone, active) VALUES (?,?,'desk',?,'',?,1)").run(sp[zone + i], floor, zone + i, zone);
    }
  }

  const at = (date, time) => iso(localToUtc(date, time, tz));
  const book = (space, person, title, date, start, end, status, extra = {}) => {
    const bid = id('b_');
    const startIso = at(date, start);
    db.prepare(`INSERT INTO booking (id, space_id, person_id, title, starts_at, ends_at, series_id, status, checked_in_at, released_at, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(bid, sp[space], people[person], title, startIso, at(date, end), extra.series ?? null, status,
      status === 'checked_in' ? startIso : null,
      status === 'released' ? iso(localToUtc(date, start, tz) + 10 * 60000) : null, people[person]);
    return bid;
  };

  // Block: Cedar, the Tuesday after next (Tuesday Oct 27 when today is Thursday Oct 15), all day, "Maintenance".
  const thisMonday = mondayOf(today);
  const tuesdayAfterNext = addDays(thisMonday, 15);
  db.prepare('INSERT INTO block VALUES (?,?,?,?,?)').run(id('k_'), sp.cedar, at(tuesdayAfterNext, '00:00'), at(addDays(tuesdayAfterNext, 1), '00:00'), 'Maintenance');

  // Today.
  book('atlas', 'omar', 'Client call prep', today, '10:00', '11:00', 'booked');
  book('boardroom', 'zoe', 'Board prep', today, '13:00', '14:00', 'booked');
  book('birch', 'priya', 'Design review', today, '14:00', '15:00', 'booked');

  // Series: Ben, Birch, Tuesdays 09:00-09:30 "Sales sync", 12 weeks from the Tuesday four weeks before this week's Tuesday... see build notes.
  const firstTuesday = addDays(thisMonday, 1 - 21); // Sep 22 when today is Oct 15
  const lastTuesday = addDays(firstTuesday, 77);
  const seriesId = 'sr_salessync';
  db.prepare(`INSERT INTO series VALUES (?,?,?,?,2,'09:00','09:30',?,?,2,'active')`).run(seriesId, sp.birch, people.ben, 'Sales sync', firstTuesday, lastTuesday);
  for (let w = 0; w < 12; w++) {
    const d = addDays(firstTuesday, 7 * w);
    const status = w < 2 ? 'checked_in' : w < 4 ? 'released' : 'booked';
    book('birch', 'ben', 'Sales sync', d, '09:00', '09:30', status, { series: seriesId });
  }

  // Desks tomorrow (the next office day).
  const tomorrow = addDays(today, 1);
  book('A1', 'omar', 'Desk', tomorrow, '07:00', '20:00', 'booked');
  book('B2', 'priya', 'Desk', tomorrow, '07:00', '20:00', 'booked');

  // Last week (Monday to Friday): totals from section 14.
  const lm = addDays(thisMonday, -7);
  const day = (n) => addDays(lm, n);
  const who = ['omar', 'priya', 'ben', 'zoe', 'grace'];
  // Atlas: 10 bookings, 26 hours, none released.
  const atlas = [[0, '09:00', '11:30'], [0, '14:00', '16:30'], [1, '09:00', '11:30'], [1, '14:00', '16:30'], [2, '09:00', '12:00'], [2, '14:00', '16:30'],
    [3, '09:00', '11:30'], [3, '14:00', '16:30'], [4, '09:00', '12:00'], [4, '14:00', '16:30']];
  atlas.forEach(([n, s, e], i) => book('atlas', who[i % 5], 'Team meeting', day(n), s, e, 'checked_in'));
  // Birch: 8 bookings, 16 hours; 2 released (Sales sync on Tuesday, 0.5 h, part of the series above, and a 2.5-hour workshop).
  const birch = [[0, '10:00', '12:00'], [0, '14:00', '16:00'], [1, '13:00', '15:00'], [3, '09:00', '11:30'], [3, '14:00', '16:30'], [4, '10:00', '12:00']];
  birch.forEach(([n, s, e], i) => book('birch', who[(i + 1) % 5], 'Planning', day(n), s, e, 'checked_in'));
  book('birch', 'priya', 'Workshop', day(2), '13:00', '15:30', 'released');
  // Cedar: 5 bookings, 5 hours, 1 released.
  for (let n = 0; n < 5; n++) book('cedar', who[n], 'One-to-one', day(n), '11:00', '12:00', n === 2 ? 'released' : 'checked_in');

  logEvent(db, 'system', 'seed.loaded', { today }, now);
  return { today };
}
