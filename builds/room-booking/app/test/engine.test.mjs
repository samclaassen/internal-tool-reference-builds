import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localToUtc, parts, fmtDay, mondayOf, addDays, daysBetween } from '../lib/time.mjs';
import { checkRoom, checkDesk, weeklyDates, hoursMessage, lengthMessage } from '../lib/rules.mjs';
import { checkInWindow, releaseDeadline } from '../lib/checkin.mjs';
import { roomWeekStats, pct, totals, csvLine } from '../lib/report.mjs';
import { openDb, seed } from '../lib/db.mjs';
import { calendar } from '../lib/ics.mjs';

const TZ = 'America/Chicago';
const S = { time_zone: TZ, office_open: '07:00', office_close: '20:00', office_days: [1, 2, 3, 4, 5], check_in_window_minutes: 10, room_max_minutes: 240, room_advance_days: 30, desk_advance_days: 14, release_strikes: 3 };
const NOW = localToUtc('2026-10-15', '08:00', TZ);
const atlas = { id: 's_atlas', name: 'Atlas', kind: 'room', active: 1 };
const boardroom = { id: 's_board', name: 'Boardroom', kind: 'room', active: 1, restricted_to_group_id: 'g' };
const noClash = () => null;
const check = (over) => checkRoom({ s: S, space: atlas, oneOff: true, nowMs: NOW, canBookRestricted: true, groupName: 'Leadership', clash: noClash, ...over });
const at = (d, t) => localToUtc(d, t, TZ);

test('localToUtc converts Chicago wall time in daylight time and standard time', () => {
  assert.equal(new Date(at('2026-10-15', '10:00')).toISOString(), '2026-10-15T15:00:00.000Z');
  assert.equal(new Date(at('2026-11-03', '15:00')).toISOString(), '2026-11-03T21:00:00.000Z');
});
test('a weekly time keeps its local time across the daylight saving change', () => {
  assert.equal(parts(at('2026-10-27', '15:00'), TZ).time, '15:00');
  assert.equal(parts(at('2026-11-03', '15:00'), TZ).time, '15:00');
});
test('fmtDay and mondayOf', () => {
  assert.equal(fmtDay('2026-10-16'), 'Fri Oct 16');
  assert.equal(fmtDay('2026-10-27'), 'Tue Oct 27');
  assert.equal(mondayOf('2026-10-15'), '2026-10-12');
  assert.equal(mondayOf('2026-10-18'), '2026-10-12');
  assert.equal(daysBetween('2026-10-15', addDays('2026-10-15', 31)), 31);
});
test('rule 1: office hours, office days and 15-minute steps', () => {
  assert.equal(check({ startMs: at('2026-10-15', '19:30'), endMs: at('2026-10-15', '20:30') }).message, hoursMessage(S));
  assert.equal(hoursMessage(S), 'Rooms can be booked from 07:00 to 20:00, Monday to Friday, in 15-minute steps.');
  assert.equal(check({ startMs: at('2026-10-17', '10:00'), endMs: at('2026-10-17', '11:00') }).rule, 1);
  assert.equal(check({ startMs: at('2026-10-15', '10:10'), endMs: at('2026-10-15', '11:00') }).rule, 1);
  assert.equal(check({ startMs: at('2026-10-15', '06:45'), endMs: at('2026-10-15', '07:30') }).rule, 1);
  assert.equal(check({ startMs: at('2026-10-15', '19:00'), endMs: at('2026-10-15', '20:00') }), null);
});
test('rule 2: at most 4 hours', () => {
  const r = check({ startMs: at('2026-10-15', '09:00'), endMs: at('2026-10-15', '14:00') });
  assert.equal(r.rule, 2);
  assert.equal(r.message, 'Rooms can be booked for up to 4 hours.');
  assert.equal(check({ startMs: at('2026-10-15', '09:00'), endMs: at('2026-10-15', '13:00') }), null);
  assert.equal(lengthMessage({ room_max_minutes: 90 }), 'Rooms can be booked for up to 90 minutes.');
});
test('rule 3: up to 30 days ahead for one-off bookings only, never in the past', () => {
  assert.equal(check({ startMs: at('2026-11-16', '10:00'), endMs: at('2026-11-16', '11:00') }).message, 'Rooms can be booked up to 30 days ahead.');
  assert.equal(check({ startMs: at('2026-11-13', '10:00'), endMs: at('2026-11-13', '11:00') }), null);
  assert.equal(check({ oneOff: false, startMs: at('2026-12-08', '15:00'), endMs: at('2026-12-08', '16:00') }), null);
  assert.equal(check({ startMs: at('2026-10-14', '10:00'), endMs: at('2026-10-14', '11:00') }).rule, 3);
});
test('rule 4: restricted room', () => {
  const r = check({ space: boardroom, canBookRestricted: false, startMs: at('2026-10-15', '15:00'), endMs: at('2026-10-15', '16:00') });
  assert.equal(r.message, 'Only Leadership can book the Boardroom.');
  assert.equal(check({ space: boardroom, canBookRestricted: true, startMs: at('2026-10-15', '15:00'), endMs: at('2026-10-15', '16:00') }), null);
});
test('rule 5: overlap with a booking or a block, and the order of the rules', () => {
  const clash = () => ({ kind: 'booking', startMs: at('2026-10-15', '10:00'), endMs: at('2026-10-15', '11:00'), personName: 'Omar Ali' });
  assert.equal(check({ clash, startMs: at('2026-10-15', '10:30'), endMs: at('2026-10-15', '11:30') }).message, 'Atlas is booked 10:00 to 11:00 by Omar Ali.');
  const block = () => ({ kind: 'block', reason: 'Maintenance' });
  assert.equal(check({ space: { ...atlas, name: 'Cedar' }, clash: block, oneOff: false, startMs: at('2026-10-27', '15:00'), endMs: at('2026-10-27', '16:00') }).message, 'Cedar is blocked: maintenance');
  // Length is reported before the overlap.
  assert.equal(check({ clash, startMs: at('2026-10-15', '09:00'), endMs: at('2026-10-15', '14:00') }).rule, 2);
});
test('desk rules: one desk per person per day, office days, 14 days ahead', () => {
  assert.equal(checkDesk({ s: S, date: '2026-10-16', nowMs: NOW, mine: 'B4', deskName: 'A2' }), 'You already have desk B4 on Fri Oct 16.');
  assert.equal(checkDesk({ s: S, date: '2026-10-16', nowMs: NOW, takenBy: 'Omar Ali', deskName: 'A1' }), 'Desk A1 is taken by Omar Ali on Fri Oct 16.');
  assert.equal(checkDesk({ s: S, date: '2026-10-17', nowMs: NOW, deskName: 'A1' }), 'Desks can be booked for office days only.');
  assert.equal(checkDesk({ s: S, date: '2026-10-30', nowMs: NOW, deskName: 'A1' }), 'Desks can be booked up to 14 days ahead.');
  assert.equal(checkDesk({ s: S, date: '2026-10-16', nowMs: NOW, deskName: 'A1' }), null);
});
test('weekly dates: 8 Tuesdays from Oct 20 to Dec 8', () => {
  const d = weeklyDates('2026-10-20', '2026-12-08');
  assert.equal(d.length, 8);
  assert.equal(d[1], '2026-10-27');
});
test('check-in window and release deadline', () => {
  const start = at('2026-10-15', '10:00');
  const w = checkInWindow(start, 10);
  assert.equal(parts(w.opens, TZ).time, '09:45');
  assert.equal(parts(w.closes, TZ).time, '10:10');
  assert.equal(parts(releaseDeadline(start, 10), TZ).time, '10:10');
});
test('utilisation and no-show rate (R9)', () => {
  const h = (n) => n * 3600000;
  const birch = [...Array(6)].map((_, i) => ({ startsMs: 0, endsMs: h(13 / 6), status: 'checked_in' })).concat([{ startsMs: 0, endsMs: h(0.5), status: 'released' }, { startsMs: 0, endsMs: h(2.5), status: 'released' }, { startsMs: 0, endsMs: h(1), status: 'cancelled' }]);
  const r = roomWeekStats(birch, 65);
  assert.equal(r.bookings, 8);
  assert.equal(r.released, 2);
  assert.equal(pct(r.utilisation), 20);
  assert.equal(pct(4 / 65), 6);
  assert.equal(pct(totals([{ bookings: 10, released: 0 }, { bookings: 8, released: 2 }, { bookings: 5, released: 1 }]).noShow), 13);
  assert.equal(csvLine(['Cedar & Co', 'a,b', 'say "hi"']), 'Cedar & Co,"a,b","say ""hi"""');
});
test('ics: confirmed and cancelled events', () => {
  const b = { id: 'b1', title: 'Client call prep', space_name: 'Atlas', starts_at: '2026-10-15T15:00:00.000Z', ends_at: '2026-10-15T16:00:00.000Z', status: 'booked' };
  const ics = calendar([b, { ...b, id: 'b2', status: 'cancelled' }], '2026-10-15T13:00:00.000Z');
  assert.match(ics, /^BEGIN:VCALENDAR/);
  assert.match(ics, /DTSTART:20261015T150000Z/);
  assert.match(ics, /STATUS:CONFIRMED/);
  assert.match(ics, /STATUS:CANCELLED/);
});

// Database-level guarantees and the seed.
function freshDb() {
  const db = openDb(join(mkdtempSync(join(tmpdir(), 'rb-')), 'test.db'));
  seed(db);
  return db;
}
test('R1: the database refuses overlapping bookings (insert and update) and blocks over bookings', () => {
  const db = freshDb();
  const ins = db.prepare("INSERT INTO booking (id, space_id, person_id, title, starts_at, ends_at, status, created_by) VALUES (?, 's_atlas', 'p_ben', 't', ?, ?, ?, 'p_ben')");
  ins.run('x1', '2030-01-07T15:00:00.000Z', '2030-01-07T16:00:00.000Z', 'booked');
  assert.throws(() => ins.run('x2', '2030-01-07T15:30:00.000Z', '2030-01-07T16:30:00.000Z', 'booked'), /OVERLAP/);
  ins.run('x3', '2030-01-07T15:30:00.000Z', '2030-01-07T16:30:00.000Z', 'cancelled');
  assert.throws(() => db.prepare("UPDATE booking SET status = 'booked' WHERE id = 'x3'").run(), /OVERLAP|FINAL/);
  ins.run('x4', '2030-01-07T16:00:00.000Z', '2030-01-07T17:00:00.000Z', 'booked');
  assert.throws(() => db.prepare("UPDATE booking SET starts_at = '2030-01-07T15:45:00.000Z' WHERE id = 'x4'").run(), /OVERLAP/);
  assert.throws(() => db.prepare("INSERT INTO block VALUES ('k9', 's_atlas', '2030-01-07T14:00:00.000Z', '2030-01-07T15:30:00.000Z', 'x')").run(), /OVERLAP/);
});
test('R4 and R10: released bookings never come back; events are append-only', () => {
  const db = freshDb();
  const rel = db.prepare("SELECT id FROM booking WHERE status = 'released' LIMIT 1").get();
  assert.throws(() => db.prepare("UPDATE booking SET status = 'booked' WHERE id = ?").run(rel.id), /FINAL/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /APPEND_ONLY/);
  assert.throws(() => db.prepare("UPDATE event SET type = 'x'").run(), /APPEND_ONLY/);
});
test('seed: last week adds up to Atlas 40%, Birch 20%, Cedar 6%, no-show 3 of 23', () => {
  const db = freshDb();
  const today = parts(Date.now(), TZ).date;
  const mon = addDays(mondayOf(today), -7);
  const from = new Date(at(mon, '00:00')).toISOString(), to = new Date(at(addDays(mon, 7), '00:00')).toISOString();
  const rows = db.prepare("SELECT s.name, b.starts_at, b.ends_at, b.status FROM booking b JOIN space s ON s.id = b.space_id WHERE s.kind = 'room' AND b.starts_at >= ? AND b.starts_at < ?").all(from, to);
  const by = (n) => roomWeekStats(rows.filter((r) => r.name === n).map((r) => ({ startsMs: Date.parse(r.starts_at), endsMs: Date.parse(r.ends_at), status: r.status })), 65);
  assert.equal(pct(by('Atlas').utilisation), 40);
  assert.equal(pct(by('Birch').utilisation), 20);
  assert.equal(pct(by('Cedar').utilisation), 6);
  const all = ['Atlas', 'Birch', 'Cedar', 'Boardroom', 'Phone booth'].map(by);
  assert.equal(all.reduce((n, r) => n + r.bookings, 0), 23);
  assert.equal(all.reduce((n, r) => n + r.released, 0), 3);
});
test('seed: Ben\'s Sales sync has 12 Tuesdays, 2 released in a row', () => {
  const db = freshDb();
  const sr = db.prepare("SELECT * FROM series WHERE title = 'Sales sync'").get();
  assert.equal(sr.released_in_a_row, 2);
  const n = db.prepare('SELECT status, count(*) AS n FROM booking WHERE series_id = ? GROUP BY status ORDER BY status').all(sr.id);
  assert.deepEqual(n.map((r) => [r.status, r.n]), [['booked', 8], ['checked_in', 2], ['released', 2]]);
});
