'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/schedule');
const settings = { reminder_first_after_days: 3, reminder_every_days: 4, reminder_before_due_days: 2, max_reminders: 6 };
const r13 = { status: 'sent', sent_at: '2026-10-12T14:00:00.000Z', due_on: '2026-10-30', reminders_sent: 0, last_reminded_on: null };

test('worked example: R-0013 gets reminders on Oct 15, 19, 23, 27, 28 and 30, six in all', () => {
  assert.deepEqual(S.plannedReminders(r13, settings, '2026-10-12', '2026-11-30'), ['2026-10-15', '2026-10-19', '2026-10-23', '2026-10-27', '2026-10-28', '2026-10-30']);
});
test('running twice on the same day sends once', () => {
  assert.equal(S.reminderDue(r13, settings, '2026-10-15'), true);
  assert.equal(S.reminderDue({ ...r13, reminders_sent: 1, last_reminded_on: '2026-10-15' }, settings, '2026-10-15'), false);
});
test('never more than max_reminders', () => {
  assert.equal(S.reminderDue({ ...r13, reminders_sent: 6 }, settings, '2026-10-30'), false);
});
test('no reminders once the request is submitted, completed or cancelled', () => {
  for (const status of ['draft', 'submitted', 'completed', 'cancelled']) assert.equal(S.reminderDue({ ...r13, status }, settings, '2026-10-15'), false);
});
test('reminders continue after the due date until the cap', () => {
  const late = { ...r13, due_on: '2026-10-16' };
  assert.deepEqual(S.plannedReminders(late, settings, '2026-10-12', '2026-12-31'), ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-19', '2026-10-23', '2026-10-27']);
});
test('R-0012 seed (sent Oct 5, 2 reminders, last Oct 12) gets none on Oct 15 and its next on Oct 16', () => {
  const r12 = { status: 'in_progress', sent_at: '2026-10-05T10:00:00.000Z', due_on: '2026-10-30', reminders_sent: 2, last_reminded_on: '2026-10-12' };
  assert.equal(S.reminderDue(r12, settings, '2026-10-15'), false);
  assert.equal(S.reminderDue(r12, settings, '2026-10-16'), true);
});
test('changes email subject uses the label up to its first comma', () => {
  assert.equal(S.shortLabel('Bank statements, January to December'), 'Bank statements');
  assert.equal(S.shortLabel('Payroll summary'), 'Payroll summary');
});
