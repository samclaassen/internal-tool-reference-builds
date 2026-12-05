'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/engine');

const item = (o) => ({ required: true, kind: 'files', review: 'empty', answer_text: null, fileCount: 0, ...o });
const r12 = [
  item({ fileCount: 1, review: 'answered' }), item({ fileCount: 1, review: 'accepted' }), item({ fileCount: 1, review: 'accepted' }),
  item({ kind: 'text', answer_text: '12,400', review: 'accepted' }), item({ kind: 'choice', answer_text: 'No', review: 'answered' }),
  item({ required: false }), item({}), item({ kind: 'text' }),
];

test('worked example: R-0012 shows 5 of 7 done and 3 of 7 accepted (43%)', () => {
  const p = E.progress(r12);
  assert.equal(p.clientText, '5 of 7 done');
  assert.equal(p.staffText, '3 of 7 accepted (43%)');
  assert.equal(p.allDone, false);
});
test('optional items never count toward progress', () => {
  const p = E.progress([item({ fileCount: 1 }), item({ required: false, fileCount: 1 })]);
  assert.deepEqual([p.done, p.total], [1, 1]);
});
test('an item with changes requested is not done until the client changes it', () => {
  assert.equal(E.isDoneForClient(item({ fileCount: 1, review: 'changes_requested' }), 1), false);
  assert.equal(E.isDoneForClient(item({ fileCount: 2, review: 'answered' }), 2), true);
});
test('a blank text answer is not done', () => {
  assert.equal(E.isDoneForClient(item({ kind: 'text', answer_text: '   ' }), 0), false);
});
test('overdue only for sent or in-progress requests past their due date', () => {
  assert.equal(E.isOverdue({ status: 'in_progress', due_on: '2026-10-14' }, '2026-10-15'), true);
  assert.equal(E.isOverdue({ status: 'submitted', due_on: '2026-10-14' }, '2026-10-15'), false);
  assert.equal(E.isOverdue({ status: 'sent', due_on: '2026-10-15' }, '2026-10-15'), false);
});
test('overdue requests sort first, then by status', () => {
  const rows = [{ number: 'R-1', status: 'sent', due_on: '2026-10-30' }, { number: 'R-2', status: 'sent', due_on: '2026-10-01' }, { number: 'R-3', status: 'in_progress', due_on: '2026-10-30' }];
  assert.deepEqual(E.sortRequests(rows, '2026-10-15').map((r) => r.number), ['R-2', 'R-3', 'R-1']);
});
test('new request numbers follow the highest existing number', () => {
  assert.equal(E.nextNumber(['R-0009', 'R-0013', 'R-0011']), 'R-0014');
});
test('R6: staff see requests they own or watch; admins see all', () => {
  const r = { owner_id: 'sam' };
  assert.equal(E.canSee({ id: 'ivy', role: 'staff', active: 1 }, r, []), false);
  assert.equal(E.canSee({ id: 'ivy', role: 'staff', active: 1 }, r, ['ivy']), true);
  assert.equal(E.canSee({ id: 'maya', role: 'admin', active: 1 }, r, []), true);
  assert.equal(E.canSee({ id: 'sam', role: 'staff', active: 0 }, r, []), false);
});
test('only the owner or an admin manages a request', () => {
  assert.equal(E.canManage({ id: 'ivy', role: 'staff', active: 1 }, { owner_id: 'sam' }), false);
  assert.equal(E.canManage({ id: 'sam', role: 'staff', active: 1 }, { owner_id: 'sam' }), true);
});
test('dates print as "Oct 30" and add across months', () => {
  assert.equal(E.shortDate('2026-10-30'), 'Oct 30');
  assert.equal(E.addDays('2026-07-24', 90), '2026-10-22');
  assert.equal(E.daysBetween('2026-10-12', '2026-10-15'), 3);
});
