import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadSeed, specDateToSeed } from '../src/seed.js';
import { now } from '../src/clock.js';
import { localToUtc, toLocal } from '../src/time.js';
import {
  shiftsTouchingDates, timeOffClashMessage, futureShifts, deactivationMessage,
  parseMoneyToCents, parseHoursToMinutes, fmtMoney, templateDurationMinutes,
} from '../src/rules.js';

const NY = 'America/New_York';
const specToday = localToUtc('2026-10-15', '12:00', NY);

function seeded(realNow = specToday) {
  const db = openDb(':memory:');
  const r = loadSeed(db, realNow);
  return { db, ...r };
}

const person = (db, key) => db.prepare('SELECT * FROM person WHERE id = ?').get(`per_${key}`);

test('seed: settings, positions, eight people with wages and maximums', () => {
  const { db } = seeded();
  assert.deepEqual({ ...db.prepare('SELECT location_name, time_zone, min_rest_minutes FROM settings').get() }, { location_name: 'Harbor Café', time_zone: NY, min_rest_minutes: 600 });
  assert.deepEqual(db.prepare('SELECT name FROM position ORDER BY name').all().map((r) => r.name), ['Barista', 'Kitchen', 'Shift lead']);
  const people = db.prepare('SELECT * FROM person').all();
  assert.equal(people.length, 8);
  assert.equal(person(db, 'ben').max_weekly_minutes, 2100);
  assert.equal(person(db, 'ben').wage_cents, 1750);
  assert.equal(person(db, 'rosa').is_manager, 1);
  assert.equal(people.filter((p) => p.is_manager).length, 1);
  assert.equal(new Set(people.map((p) => p.calendar_token)).size, 8);
  assert.ok(people.every((p) => p.email === `${p.name.split(' ')[0].toLowerCase()}@harborcafe.example`));
  const baristas = db.prepare("SELECT COUNT(*) n FROM person_position WHERE position_id = 'pos_barista'").get().n;
  assert.equal(baristas, 5);
});

test('seed: weeks, shifts, hours and labor match section 14', () => {
  const { db, currentMonday, nextMonday } = seeded();
  assert.equal(currentMonday, '2026-10-12');
  assert.equal(nextMonday, '2026-10-19');
  const weeks = db.prepare('SELECT * FROM week ORDER BY week_start').all();
  assert.deepEqual(weeks.map((w) => [w.week_start, w.status]), [['2026-10-12', 'published'], ['2026-10-19', 'draft']]);
  const draft = db.prepare("SELECT s.*, p.wage_cents FROM shift s LEFT JOIN person p ON p.id = s.person_id WHERE week_id = 'wk_next'").all();
  assert.equal(draft.length, 24);
  const minutes = draft.reduce((a, s) => a + (Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60000, 0);
  assert.equal(minutes / 60, 192);
  // Labor (R6): assigned shifts at the person's wage, open shift at the average Barista wage ($18.00).
  const avgBarista = db.prepare("SELECT AVG(wage_cents) a FROM person p JOIN person_position pp ON pp.person_id = p.id WHERE pp.position_id = 'pos_barista' AND p.active = 1").get().a;
  assert.equal(avgBarista, 1800);
  const cost = (s) => Math.round(((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60000) * (s.wage_cents ?? avgBarista) / 60);
  assert.equal(draft.reduce((a, s) => a + cost(s), 0), 379200);
  const monday = draft.filter((s) => toLocal(new Date(s.starts_at), NY).date === '2026-10-19');
  assert.equal(monday.reduce((a, s) => a + cost(s), 0), 63200);
  const open = draft.filter((s) => !s.person_id);
  assert.equal(open.length, 1);
  assert.equal(toLocal(new Date(open[0].starts_at), NY).date, '2026-10-24');
  assert.equal(cost(open[0]), 14400);
  // Published week: same shifts, but Saturday's weekend shift is Jo's instead of open,
  // with a swap waiting for Lee.
  const pub = db.prepare("SELECT * FROM shift WHERE week_id = 'wk_current'").all();
  assert.equal(pub.length, 24);
  assert.ok(pub.every((s) => s.person_id));
  const req = db.prepare('SELECT r.*, s.starts_at FROM shift_request r JOIN shift s ON s.id = r.shift_id').get();
  assert.equal(req.kind, 'swap');
  assert.equal(req.status, 'pending_target');
  assert.equal(req.requested_by, 'per_jo');
  assert.equal(req.target_person_id, 'per_lee');
  assert.deepEqual({ ...toLocal(new Date(req.starts_at), NY) }, { date: '2026-10-17', time: '08:00', weekday: 6 });
  // Ben: 32 hours in the draft week, 35 maximum
  const benMin = draft.filter((s) => s.person_id === 'per_ben').reduce((a, s) => a + (Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60000, 0);
  assert.equal(benMin, 32 * 60);
});

test('seed: availability, time off, templates', () => {
  const { db } = seeded();
  const jo = db.prepare("SELECT * FROM availability WHERE person_id = 'per_jo'").all();
  assert.equal(jo.length, 1);
  assert.deepEqual([jo[0].weekday, jo[0].start_time, jo[0].end_time, jo[0].note], [2, '00:00', '24:00', 'classes']);
  const kai = db.prepare("SELECT * FROM time_off WHERE person_id = 'per_kai'").get();
  assert.deepEqual([kai.start_date, kai.end_date, kai.status], ['2026-10-24', '2026-10-25', 'approved']);
  const tpl = db.prepare('SELECT name, start_time, end_time, weekdays FROM template ORDER BY name').all().map((t) => [t.name, t.start_time, t.end_time, JSON.parse(t.weekdays).length]);
  assert.deepEqual(tpl, [['Closing', '14:00', '22:00', 5], ['Kitchen', '07:00', '15:00', 7], ['Opening', '06:00', '14:00', 5], ['Shift lead', '10:00', '18:00', 5], ['Weekend barista', '08:00', '16:00', 2]]);
});

test('seed: dates are relative to today and the clock is Thursday 09:00 team time', () => {
  const { db, currentMonday, nextMonday } = seeded(new Date('2026-11-07T09:03:00Z')); // a Saturday
  assert.equal(currentMonday, '2026-11-02');
  assert.equal(nextMonday, '2026-11-09');
  assert.equal(specDateToSeed('2026-10-24', currentMonday), '2026-11-14');
  const l = toLocal(now(), NY);
  assert.equal(l.date, '2026-11-05');
  assert.equal(l.time, '09:00');
  const kai = db.prepare("SELECT * FROM time_off WHERE person_id = 'per_kai'").get();
  assert.deepEqual([kai.start_date, kai.end_date], ['2026-11-14', '2026-11-15']);
  // Shifts keep their local times across the DST change (Nov 1, 2026).
  const opening = db.prepare("SELECT starts_at FROM shift WHERE id = 'shf_next_opening_1'").get();
  assert.equal(toLocal(new Date(opening.starts_at), NY).time, '06:00');
});

test('R5: approving time off that clashes with shifts gives the spec message', () => {
  const { db } = seeded();
  const ben = person(db, 'ben');
  const clashes = shiftsTouchingDates(db, ben.id, '2026-10-19', '2026-10-19', NY);
  assert.equal(clashes.length, 1);
  assert.equal(timeOffClashMessage(ben, clashes, NY), 'Ben has 1 shift on Oct 19. Reassign it first.');
  assert.equal(shiftsTouchingDates(db, ben.id, '2026-11-02', '2026-11-02', NY).length, 0);
  const many = shiftsTouchingDates(db, ben.id, '2026-10-19', '2026-10-20', NY);
  assert.equal(timeOffClashMessage(ben, many, NY), 'Ben has 2 shifts on Oct 19 and Oct 20. Reassign them first.');
  // Draft and published weeks both count
  assert.equal(shiftsTouchingDates(db, ben.id, '2026-10-12', '2026-10-25', NY).length, 8);
});

test('R5: a shift crossing midnight touches both dates', () => {
  const { db } = seeded();
  db.prepare("INSERT INTO shift (id, week_id, position_id, starts_at, ends_at, person_id) VALUES ('x', 'wk_next', 'pos_barista', ?, ?, 'per_lee')")
    .run(localToUtc('2026-10-25', '22:00', NY).toISOString(), localToUtc('2026-10-26', '06:00', NY).toISOString());
  const lee = person(db, 'lee');
  assert.equal(shiftsTouchingDates(db, lee.id, '2026-10-26', '2026-10-26', NY).length, 1);
  assert.equal(timeOffClashMessage(lee, shiftsTouchingDates(db, lee.id, '2026-10-26', '2026-10-26', NY), NY), 'Lee has 1 shift on Oct 25. Reassign it first.');
});

test('R8: Ana has future shifts, so deactivating her is refused', () => {
  const { db } = seeded();
  const ana = person(db, 'ana');
  const fut = futureShifts(db, ana.id, now().toISOString());
  // Thursday 09:00: this week's Thursday closing is still ahead, plus Wed and Thu next week
  assert.equal(fut.length, 3);
  assert.equal(deactivationMessage(ana, fut, NY), 'Ana has 3 future shifts (Thu Oct 15, Wed Oct 21 and Thu Oct 22). Reassign or open them before deactivating Ana.');
  // A person with no future shifts can be deactivated
  db.prepare("UPDATE shift SET person_id = NULL WHERE person_id = 'per_ana'").run();
  assert.equal(deactivationMessage(ana, futureShifts(db, ana.id, now().toISOString()), NY), null);
});

test('parsing money, hours and template lengths', () => {
  assert.equal(parseMoneyToCents('17.50'), 1750);
  assert.equal(parseMoneyToCents('$19'), 1900);
  assert.equal(parseMoneyToCents('17.5'), 1750);
  assert.equal(parseMoneyToCents('abc'), null);
  assert.equal(parseMoneyToCents('-3'), null);
  assert.equal(fmtMoney(379200), '$3,792.00');
  assert.equal(parseHoursToMinutes('35'), 2100);
  assert.equal(parseHoursToMinutes('37.5'), 2250);
  assert.equal(parseHoursToMinutes('37.1'), null);
  assert.equal(templateDurationMinutes('22:00', '06:00'), 480);
  assert.equal(templateDurationMinutes('06:00', '14:00'), 480);
});

test('events are append-only', () => {
  const { db } = seeded();
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE event SET type = 'x'").run(), /append-only/);
});
