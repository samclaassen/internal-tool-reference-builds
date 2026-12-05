import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmountToCents, formatCents, checkPayment } from '../src/money.js';
import {
  isValidYMD, addDays, daysBetween, weekday, stepDate, nextBusinessDay, zonedTimeToUtc, ymdInTz, isValidTimeZone,
} from '../src/dates.js';
import { parseCsv, CsvError } from '../src/csv.js';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { esc, html, raw } from '../src/html.js';

test('R1: amounts parse to integer cents without floating point', () => {
  assert.equal(parseAmountToCents('900.00'), 90000);
  assert.equal(parseAmountToCents('12000'), 1200000);
  assert.equal(parseAmountToCents('0.1'), 10);
  assert.equal(parseAmountToCents('19.99'), 1999);
  assert.equal(parseAmountToCents(' 3500.00 '), 350000);
  assert.equal(parseAmountToCents('0.29'), 29);
  for (const bad of ['', '-5.00', '$900', '1,200.00', '1.234', 'abc', '1e3', '.5', '5.']) {
    assert.equal(parseAmountToCents(bad), null, bad);
  }
});

test('money formats as dollars and cents', () => {
  assert.equal(formatCents(3180000), '$31,800.00');
  assert.equal(formatCents(5), '$0.05');
  assert.equal(formatCents(0), '$0.00');
});

test('R1: a payment larger than the balance is refused and balances never go below zero', () => {
  assert.deepEqual(checkPayment(250000, 250000), { ok: true, newBalance: 0, paid: true });
  assert.deepEqual(checkPayment(1200000, 100000), { ok: true, newBalance: 1100000, paid: false });
  const big = checkPayment(1200000, 2000000);
  assert.equal(big.ok, false);
  assert.match(big.error, /\$20,000\.00 is more than the balance of \$12,000\.00/);
  assert.equal(checkPayment(100, 0).ok, false);
  assert.equal(checkPayment(100, -1).ok, false);
  assert.equal(checkPayment(100, 1.5).ok, false);
});

test('R1: the database refuses negative balances', () => {
  const db = openDb(':memory:');
  db.exec("INSERT INTO person VALUES ('p','P','p@x.example','admin',1)");
  db.exec("INSERT INTO customer (id, name) VALUES ('c','C')");
  assert.throws(() => db.exec(`INSERT INTO invoice (id, number, customer_id, issue_date, due_date, amount_cents, balance_cents, status)
    VALUES ('i','N','c','2026-01-01','2026-01-31',100,-1,'open')`), /CHECK/);
  assert.throws(() => db.exec(`INSERT INTO invoice (id, number, customer_id, issue_date, due_date, amount_cents, balance_cents, status)
    VALUES ('i','N','c','2026-01-01','2026-01-31',100,50,'closed')`), /CHECK/);
});

test('calendar dates', () => {
  assert.ok(isValidYMD('2026-10-15'));
  assert.ok(!isValidYMD('2026-02-30'));
  assert.ok(!isValidYMD('2026-10-5'));
  assert.ok(!isValidYMD(''));
  assert.equal(addDays('2026-10-15', 3), '2026-10-18');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(daysBetween('2026-08-31', '2026-10-15'), 45);
  assert.equal(weekday('2026-10-15'), 4); // Thursday
  assert.equal(nextBusinessDay('2026-10-17'), '2026-10-19');
  // INV-1041 is due Sunday Oct 18: its "Due today" step falls on Monday Oct 19.
  assert.equal(stepDate('2026-10-18', 0), '2026-10-19');
  assert.equal(stepDate('2026-10-18', -3), '2026-10-15');
  // Olsen & Co's Final notice: Aug 31 + 30 = Wed Sep 30.
  assert.equal(stepDate('2026-08-31', 30), '2026-09-30');
});

test('time zone conversions handle daylight saving time', () => {
  assert.equal(zonedTimeToUtc('2026-10-15', '10:00', 'America/New_York').toISOString(), '2026-10-15T14:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-12-15', '10:00', 'America/New_York').toISOString(), '2026-12-15T15:00:00.000Z');
  assert.equal(ymdInTz(new Date('2026-10-16T02:00:00Z'), 'America/New_York'), '2026-10-15');
  assert.ok(isValidTimeZone('Europe/London'));
  assert.ok(!isValidTimeZone('Mars/Olympus'));
});

test('the dev clock offsets every now() read and can be set or moved by days', () => {
  const db = openDb(':memory:');
  const clock = createClock(db, { dev: true });
  clock.setLocal('2026-10-15', '10:00', 'America/New_York');
  assert.equal(clock.today('America/New_York'), '2026-10-15');
  assert.ok(Math.abs(clock.now().getTime() - Date.parse('2026-10-15T14:00:00Z')) < 2000);
  clock.moveDays(2, 'America/New_York');
  assert.equal(clock.today('America/New_York'), '2026-10-17');
  clock.moveDays(30, 'America/New_York'); // across the DST change, same local time
  assert.equal(clock.today('America/New_York'), '2026-11-16');
  assert.ok(Math.abs(clock.now().getTime() - Date.parse('2026-11-16T15:00:00Z')) < 2000);
  clock.realTime();
  assert.equal(clock.offsetMs(), 0);
  // The offset is stored in the database, so a new clock on the same db sees it.
  clock.setLocal('2026-10-15', '10:00', 'America/New_York');
  assert.equal(createClock(db, { dev: true }).today('America/New_York'), '2026-10-15');
  // In production the offset is ignored and cannot be changed.
  const prod = createClock(db, { dev: false });
  assert.equal(prod.offsetMs(), 0);
  assert.throws(() => prod.setOffset(1000));
});

test('CSV parser handles quotes, commas, CRLF and BOM', () => {
  const recs = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""",3\r\n\r\nlast,,\n');
  assert.equal(recs.length, 3);
  assert.deepEqual(recs[0].fields, ['a', 'b', 'c']);
  assert.deepEqual(recs[1].fields, ['x, y', 'say "hi"', '3']);
  assert.deepEqual(recs[2].fields, ['last', '', '']);
  assert.equal(recs[2].line, 4);
  assert.throws(() => parseCsv('a,"b\n'), CsvError);
});

test('HTML is escaped by default', () => {
  assert.equal(esc('<b>"&\''), '&lt;b&gt;&quot;&amp;&#39;');
  assert.equal(String(html`<p>${'<x>'}${raw('<i>')}</p>`), '<p>&lt;x&gt;<i></p>');
});
