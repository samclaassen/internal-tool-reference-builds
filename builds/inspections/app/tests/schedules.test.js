'use strict';
// Phase 3 unit tests: section 7 schedule rules (pure), plus the database
// migration that adds the "site closed" status (section 13).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const S = require('../src/schedules');
const { zonedToUtc, localDateStr, localTimeStr } = require('../src/clock');
const { openDb } = require('../src/db');

const TZ = 'America/New_York';
const at = (y, mo, d, hh = 0, mi = 0) => zonedToUtc(y, mo, d, hh, mi, TZ);
const daily = { id: 'd', every: 'daily', due_time: '09:00', active: true };
const monthly6 = { id: 'm', every: 'monthly', day_of_month: 6, due_time: '17:00', active: true };
const weeklyMon = { id: 'w', every: 'weekly', weekday: 1, due_time: '10:00', active: true };
const local = (iso) => `${localDateStr(new Date(iso), TZ)} ${localTimeStr(new Date(iso), TZ)}`;

test('due dates: daily every day, weekly on its ISO weekday, monthly clamped to short months', () => {
  assert.equal(S.isDueDate(daily, '2026-10-15'), true);
  assert.equal(S.isoWeekday('2026-10-15'), 4); // Thursday
  assert.equal(S.isoWeekday('2026-10-18'), 7); // Sunday
  assert.equal(S.isDueDate(weeklyMon, '2026-10-19'), true);
  assert.equal(S.isDueDate(weeklyMon, '2026-10-20'), false);
  assert.equal(S.isDueDate(monthly6, '2026-11-06'), true);
  assert.equal(S.isDueDate(monthly6, '2026-11-07'), false);
  const m31 = { ...monthly6, day_of_month: 31 };
  assert.equal(S.isDueDate(m31, '2026-11-30'), true);
  assert.equal(S.isDueDate(m31, '2026-10-31'), true);
  assert.equal(S.isDueDate(m31, '2026-10-30'), false);
  assert.equal(S.isDueDate(m31, '2027-02-28'), true);
});

test('section 7: daily ones are created at 00:00 that day; weekly and monthly 3 days before; missed at due + 12 h', () => {
  const d = S.occurrence(daily, '2026-10-15', TZ);
  assert.equal(local(d.create_at), '2026-10-15 00:00');
  assert.equal(local(d.due_at), '2026-10-15 09:00');
  assert.equal(local(d.missed_at), '2026-10-15 21:00');
  const m = S.occurrence(monthly6, '2026-11-06', TZ);
  assert.equal(local(m.create_at), '2026-11-03 00:00');
  assert.equal(local(m.due_at), '2026-11-06 17:00');
  assert.equal(local(m.missed_at), '2026-11-07 05:00');
  const w = S.occurrence(weeklyMon, '2026-10-19', TZ);
  assert.equal(local(w.create_at), '2026-10-16 00:00');
  // Across the DST change (Nov 1, 2026), local due times stay put.
  assert.equal(local(S.occurrence(daily, '2026-11-01', TZ).due_at), '2026-11-01 09:00');
  assert.equal(local(S.occurrence(daily, '2026-11-02', TZ).due_at), '2026-11-02 09:00');
});

test('open occurrences: what the job should have created by now', () => {
  const dates = (sch, now) => S.openOccurrences(sch, now, TZ).map((o) => o.date);
  assert.deepEqual(dates(daily, at(2026, 10, 15, 0, 0)), ['2026-10-15']);
  assert.deepEqual(dates(daily, at(2026, 10, 15, 10, 0)), ['2026-10-15']);
  assert.deepEqual(dates(daily, at(2026, 10, 15, 20, 59)), ['2026-10-15']);
  assert.deepEqual(dates(daily, at(2026, 10, 15, 21, 0)), []); // already past its missed time
  assert.deepEqual(dates(daily, at(2026, 10, 14, 23, 59)), []);
  assert.deepEqual(dates(monthly6, at(2026, 11, 2, 23, 59)), []);
  assert.deepEqual(dates(monthly6, at(2026, 11, 3, 0, 0)), ['2026-11-06']);
  assert.deepEqual(dates(monthly6, at(2026, 11, 7, 4, 59)), ['2026-11-06']);
  assert.deepEqual(dates(monthly6, at(2026, 11, 7, 5, 0)), []);
  assert.deepEqual(dates(weeklyMon, at(2026, 10, 16, 0, 0)), ['2026-10-19']);
  assert.deepEqual(dates(weeklyMon, at(2026, 10, 15, 23, 0)), []);
  // A late due time overlaps the next day's creation: both are open.
  const late = { ...daily, due_time: '23:00' };
  assert.deepEqual(dates(late, at(2026, 10, 16, 5, 0)), ['2026-10-15', '2026-10-16']);
  assert.deepEqual(dates({ ...daily, active: false }, at(2026, 10, 15, 10, 0)), []);
});

test('next occurrence for the Schedules screen', () => {
  assert.equal(S.nextOccurrence(monthly6, at(2026, 10, 15, 10, 0), TZ).date, '2026-11-06');
  assert.equal(S.nextOccurrence(daily, at(2026, 10, 15, 10, 0), TZ).date, '2026-10-15');
  assert.equal(S.nextOccurrence(daily, at(2026, 10, 15, 21, 30), TZ).date, '2026-10-16');
});

test('missed: a due or started scheduled inspection at due time + 12 h; never a hand-started or finished one', () => {
  const due = { schedule_id: 'd', status: 'due', due_at: at(2026, 10, 15, 9, 0).toISOString() };
  assert.equal(S.isPastMissedTime(due, at(2026, 10, 15, 20, 59)), false);
  assert.equal(S.isPastMissedTime(due, at(2026, 10, 15, 21, 0)), true);
  assert.equal(S.isPastMissedTime({ ...due, status: 'in_progress' }, at(2026, 10, 15, 21, 1)), true);
  assert.equal(S.isPastMissedTime({ ...due, status: 'completed' }, at(2026, 10, 16)), false);
  assert.equal(S.isPastMissedTime({ ...due, status: 'site_closed' }, at(2026, 10, 16)), false);
  assert.equal(S.isPastMissedTime({ ...due, schedule_id: null }, at(2026, 10, 16)), false);
});

test('schedule form validation and descriptions', () => {
  let r = S.readScheduleInput({ every: 'weekly', weekday: '8', due_time: '25:00' });
  assert.ok(r.errors.some((e) => /day of the week/.test(e)));
  assert.ok(r.errors.some((e) => /HH:MM/.test(e)));
  r = S.readScheduleInput({ every: 'monthly', day_of_month: '0', due_time: '9:30' });
  assert.ok(r.errors.some((e) => /day of the month/.test(e)));
  r = S.readScheduleInput({ every: 'monthly', day_of_month: '31', due_time: '9:30', active: '1' });
  assert.deepEqual(r.errors, []);
  assert.equal(r.input.due_time, '09:30');
  assert.equal(r.input.weekday, null);
  assert.equal(r.input.active, true);
  r = S.readScheduleInput({ every: 'hourly', due_time: '09:00' });
  assert.ok(r.errors.some((e) => /how often/.test(e)));
  assert.equal(S.describe(daily), 'Every day at 09:00');
  assert.equal(S.describe(weeklyMon), 'Every Monday at 10:00');
  assert.equal(S.describe(monthly6), 'Monthly on the 6th at 17:00');
  assert.match(S.describe({ ...monthly6, day_of_month: 31 }), /31st \(or the last day of shorter months\)/);
});

test('migration: an older database gains the "site_closed" status and keeps its inspections', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-mig-'));
  const file = path.join(dir, 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE inspection (id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, template_id TEXT NOT NULL, template_version INTEGER NOT NULL,
    site_id TEXT NOT NULL, inspector_id TEXT, schedule_id TEXT, due_at TEXT, started_at TEXT, completed_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('due','in_progress','completed','missed')), score_percent INTEGER, signature TEXT);
    CREATE INDEX inspection_site ON inspection(site_id);
    INSERT INTO inspection VALUES ('i1','I-0001','t',1,'s',NULL,'sch','2026-10-15T13:00:00.000Z',NULL,NULL,'due',NULL,NULL);`);
  old.close();
  const db = openDb(file);
  assert.equal(db.get("SELECT number FROM inspection WHERE id = 'i1'").number, 'I-0001');
  db.run("UPDATE inspection SET status = 'site_closed' WHERE id = 'i1'");
  assert.equal(db.get("SELECT status FROM inspection WHERE id = 'i1'").status, 'site_closed');
  assert.throws(() => db.run("UPDATE inspection SET status = 'bogus' WHERE id = 'i1'"));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
