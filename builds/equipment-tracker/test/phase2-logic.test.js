'use strict';
// Pure Phase 2 logic: the section 6 transition table, refusal messages, action input validation, item names.
const test = require('node:test');
const assert = require('node:assert/strict');
const { ACTIONS, statusRefusal, isAllowed, validateActionInput, actionByPath } = require('../lib/lifecycle');
const { itemName, itemLabel, collectFirstMessage } = require('../lib/names');

const item = (status, over = {}) => ({ tag: 'NW-0001', status, holder_name: status === 'assigned' ? 'Lee Park' : null, ...over });

test('lifecycle: the section 6 table', () => {
  const table = Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, [a.from.join(','), a.to]]));
  assert.deepEqual(table, {
    check_out: ['in_stock', 'assigned'],
    check_in: ['assigned', 'in_stock'],
    send_to_repair: ['in_stock,assigned', 'in_repair'],
    back_from_repair: ['in_repair', 'in_stock'],
    retire: ['in_stock,in_repair', 'retired'],
    mark_lost: ['in_stock,assigned,in_repair', 'lost'],
    found: ['lost', 'in_stock'],
    report_problem: ['assigned', 'assigned'],
  });
  // Every other change of status is refused: retired allows nothing.
  for (const a of Object.keys(ACTIONS)) assert.equal(isAllowed(a, 'retired'), false, a);
  assert.equal(actionByPath('check-out'), 'check_out');
  assert.equal(actionByPath('mark-lost'), 'mark_lost');
  assert.equal(actionByPath('edit'), null);
});

test('lifecycle: refusal messages', () => {
  assert.equal(statusRefusal('check_out', item('assigned', { tag: 'NW-0002', holder_name: 'Jo Park' })), 'NW-0002 is assigned to Jo Park. Check it in first.');
  assert.equal(statusRefusal('check_out', item('in_stock')), null);
  assert.equal(statusRefusal('retire', item('assigned')), "Can't retire NW-0001: it is assigned to Lee Park. Only items that are in stock or in repair can be retired.");
  assert.equal(statusRefusal('mark_lost', item('lost')), "Can't mark lost NW-0001: it is lost. Only items that are in stock, assigned or in repair can be marked lost.");
  assert.equal(statusRefusal('check_in', item('in_stock')), "Can't check in NW-0001: it is in stock. Only items that are assigned can be checked in.");
  assert.match(statusRefusal('report_problem', item('in_repair')), /Problems can be reported only for items someone holds/);
});

test('lifecycle: action input validation', () => {
  assert.deepEqual(validateActionInput('check_out', { person_id: 'p1', condition_out: ' New ' }), { values: { person_id: 'p1', condition_out: 'New' }, errors: [] });
  assert.deepEqual(validateActionInput('check_out', { person_id: '', condition_out: 'x'.repeat(201) }).errors, ['Choose who gets the item.', 'Condition can be at most 200 characters.']);
  assert.deepEqual(validateActionInput('check_in', {}).errors, []);
  assert.deepEqual(validateActionInput('send_to_repair', {}).errors, []);
  assert.deepEqual(validateActionInput('retire', { reason: 'Old' }).errors, ['Reason must be at least 5 characters.']);
  assert.deepEqual(validateActionInput('retire', { reason: 'Battery failure' }).values, { reason: 'Battery failure' });
  for (const a of ['back_from_repair', 'mark_lost', 'found', 'report_problem']) {
    assert.match(validateActionInput(a, { note: '   ' }).errors[0], /Note is required/);
    assert.deepEqual(validateActionInput(a, { note: 'Battery drains in two hours' }).errors, []);
    assert.match(validateActionInput(a, { note: 'x'.repeat(301) }).errors[0], /at most 300/);
  }
});

test('names: model alone, make in front of a model that starts with a size', () => {
  assert.equal(itemName({ make: 'Apple', model: 'MacBook Pro 14' }), 'MacBook Pro 14');
  assert.equal(itemName({ make: 'Dell', model: '27 monitor' }), 'Dell 27 monitor');
  assert.equal(itemName({ make: 'Apple', model: 'iPhone 15' }), 'iPhone 15');
  assert.equal(itemLabel({ tag: 'NW-0004', make: 'Apple', model: 'MacBook Pro 14' }), 'NW-0004 MacBook Pro 14');
  assert.equal(
    collectFirstMessage({ name: 'Jo Park' }, [{ tag: 'NW-0002', make: 'Apple', model: 'MacBook Air 13' }, { tag: 'NW-0003', make: 'Dell', model: '27 monitor' }]),
    'Collect 2 items from Jo Park first: NW-0002 MacBook Air 13, NW-0003 Dell 27 monitor.',
  );
  assert.equal(collectFirstMessage({ name: 'Lee Park' }, [{ tag: 'NW-0001', make: 'Apple', model: 'MacBook Pro 14' }]), 'Collect 1 item from Lee Park first: NW-0001 MacBook Pro 14.');
});
