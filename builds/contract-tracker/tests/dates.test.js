'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../lib/dates');
const K = require('../lib/keydates');

const S = { notice_reminder_days: [60, 30, 7], expiry_reminder_days: [90, 30] };
const acme = { end_date: '2027-01-31', auto_renew: 1, notice_days: 90, renewal_term_months: 12 };
const zendesk = { end_date: '2026-12-15', auto_renew: 1, notice_days: 30, renewal_term_months: 12 };
const bluebird = { end_date: '2027-03-01', auto_renew: 0, notice_days: 0 };
const van = { end_date: '2026-10-31', auto_renew: 0, notice_days: 0 };
const cleaning = { end_date: null, auto_renew: 0, notice_days: 30 };

test('isIsoDate accepts real dates only', () => {
  assert.ok(D.isIsoDate('2026-02-28'));
  assert.ok(!D.isIsoDate('2026-02-30'));
  assert.ok(!D.isIsoDate('2026-2-3'));
  assert.ok(!D.isIsoDate(''));
});
test('addDays crosses months and years', () => {
  assert.equal(D.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(D.addDays('2027-01-31', -90), '2026-11-02');
});
test('addDays is not affected by daylight saving', () => {
  assert.equal(D.addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(D.addDays('2026-03-08', 1), '2026-03-09');
});
test('daysBetween counts calendar days', () => {
  assert.equal(D.daysBetween('2026-10-15', '2026-10-31'), 16);
  assert.equal(D.daysBetween('2026-10-31', '2026-10-15'), -16);
});
test('addMonths keeps the day of month', () => assert.equal(D.addMonths('2026-12-15', 12), '2027-12-15'));
test('addMonths clamps to the last day of a shorter month', () => {
  assert.equal(D.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(D.addMonths('2028-01-31', 1), '2028-02-29');
});
test('addMonths over many months', () => assert.equal(D.addMonths('2026-02-01', 60), '2031-02-01'));
test('fmt and fmtShort', () => {
  assert.equal(D.fmt('2026-11-02'), 'Nov 2, 2026');
  assert.equal(D.fmtShort('2026-11-15'), 'Nov 15');
  assert.equal(D.fmt(null), '');
});
test('weekday and weekend', () => {
  assert.equal(D.weekday('2026-10-15'), 'Thursday');
  assert.equal(D.weekday('2026-11-15'), 'Sunday');
  assert.ok(D.isWeekend('2026-11-15'));
  assert.ok(!D.isWeekend('2026-11-02'));
});
test('dateInZone uses the company time zone', () => {
  const ms = Date.parse('2026-10-16T03:00:00Z'); // 22:00 on Oct 15 in Chicago
  assert.equal(D.dateInZone(ms, 'America/Chicago'), '2026-10-15');
  assert.equal(D.dateInZone(ms, 'UTC'), '2026-10-16');
  assert.equal(D.hourInZone(ms, 'America/Chicago'), 22);
});

test('notice deadline: Acme is Nov 2, 2026', () => assert.equal(K.noticeDeadline(acme), '2026-11-02'));
test('notice deadline: Zendesk is Nov 15, 2026', () => assert.equal(K.noticeDeadline(zendesk), '2026-11-15'));
test('no notice deadline for contracts that do not auto-renew or are evergreen', () => {
  assert.equal(K.noticeDeadline(bluebird), null);
  assert.equal(K.noticeDeadline(cleaning), null);
});
test('evergreen key date label', () => assert.equal(K.keyDate(cleaning, '2026-10-15').label, "Ends with 30 days' notice"));
test('expiry label within a month counts days', () => assert.equal(K.keyDate(van, '2026-10-15').label, 'Expires in 16 days (Oct 31, 2026)'));
test('expiry label further out shows the date', () => assert.equal(K.keyDate(bluebird, '2026-10-15').label, 'Expires Mar 1, 2027'));
test('notice deadline label and passed state', () => {
  assert.equal(K.keyDate(acme, '2026-10-15').label, 'Notice deadline Nov 2, 2026');
  assert.equal(K.keyDate(acme, '2026-11-02').passed, false);
  assert.equal(K.keyDate(acme, '2026-11-03').passed, true);
  assert.match(K.keyDate(acme, '2026-11-03').label, /^Notice deadline already passed/);
});
test('notice longer than the term: deadline before the start shows passed from day one', () => {
  const c = { start_date: '2026-10-15', end_date: '2026-12-31', auto_renew: 1, notice_days: 120, renewal_term_months: 12 };
  assert.ok(K.noticeDeadline(c) < c.start_date);
  assert.equal(K.keyDate(c, '2026-10-15').passed, true);
});
test('reminder schedule for Acme: Sep 3, Oct 3, Oct 26; admins on the 7-day one', () => {
  const r = K.reminderSchedule(acme, S);
  assert.deepEqual(r.map((x) => x.on), ['2026-09-03', '2026-10-03', '2026-10-26']);
  assert.deepEqual(r.map((x) => x.cc_admins), [false, false, true]);
});
test('reminder schedule for Zendesk: Sep 16, Oct 16, Nov 8', () => assert.deepEqual(K.reminderSchedule(zendesk, S).map((x) => x.on), ['2026-09-16', '2026-10-16', '2026-11-08']));
test('expiry reminders for Bluebird: Dec 1, Jan 30', () => assert.deepEqual(K.reminderSchedule(bluebird, S).map((x) => x.on), ['2026-12-01', '2027-01-30']));
test('expiry reminders for the Van lease: Aug 2, Oct 1', () => assert.deepEqual(K.reminderSchedule(van, S).map((x) => x.on), ['2026-08-02', '2026-10-01']));
test('no reminders for evergreen contracts', () => assert.deepEqual(K.reminderSchedule(cleaning, S), []));
