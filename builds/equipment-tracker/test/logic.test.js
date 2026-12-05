'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const dates = require('../lib/dates');
const { parseCost, formatCents, centsToInput } = require('../lib/money');
const { formatTag, isValidTagPrefix } = require('../lib/tags');
const { warrantyState } = require('../lib/warranty');
const { computeTotals } = require('../lib/totals');
const { filterItems } = require('../lib/filter');
const { validateItemInput, validateTypeName, validateSettingsInput, normalizeEmail } = require('../lib/validate');
const { resolveSignIn, signValue, verifySigned, parseCookies, ASK_IT } = require('../lib/auth');
const { html, raw } = require('../lib/html');

test('dates: real calendar dates only', () => {
  assert.equal(dates.isValidDate('2026-10-13'), true);
  assert.equal(dates.isValidDate('2024-02-29'), true);
  assert.equal(dates.isValidDate('2026-02-29'), false);
  assert.equal(dates.isValidDate('2026-13-01'), false);
  assert.equal(dates.isValidDate('2026-1-1'), false);
  assert.equal(dates.isValidDate('13/10/2026'), false);
  assert.equal(dates.isValidDate(''), false);
});

test('dates: arithmetic and formatting', () => {
  assert.equal(dates.addDays('2026-10-13', 20), '2026-11-02');
  assert.equal(dates.addDays('2026-10-13', 153), '2027-03-15');
  assert.equal(dates.addDays('2026-10-13', -13), '2026-09-30');
  assert.equal(dates.addDays('2026-10-13', 89), '2027-01-10');
  assert.equal(dates.daysBetween('2026-10-13', '2026-11-02'), 20);
  assert.equal(dates.formatDate('2026-11-02'), 'Nov 2, 2026');
  assert.equal(dates.formatDateWithWeekday('2026-10-13'), 'Tue Oct 13, 2026');
});

test('dates: time zones', () => {
  assert.equal(dates.isValidTimeZone('America/New_York'), true);
  assert.equal(dates.isValidTimeZone('Mars/Base'), false);
  assert.equal(dates.isValidTimeZone(''), false);
  // 02:30 UTC on Oct 14 is still Oct 13 in New York.
  assert.equal(dates.dateInTimeZone(Date.UTC(2026, 9, 14, 2, 30), 'America/New_York'), '2026-10-13');
  const ms = dates.zonedTimeToUtcMs('2026-10-13', 9, 0, 'America/New_York');
  assert.equal(new Date(ms).toISOString(), '2026-10-13T13:00:00.000Z');
  const winter = dates.zonedTimeToUtcMs('2026-01-13', 9, 0, 'America/New_York');
  assert.equal(new Date(winter).toISOString(), '2026-01-13T14:00:00.000Z');
});

test('money: parse costs as integer cents within $0 to $100,000', () => {
  assert.deepEqual(parseCost(''), { cents: null });
  assert.deepEqual(parseCost('2399'), { cents: 239900 });
  assert.deepEqual(parseCost('$2,399'), { cents: 239900 });
  assert.deepEqual(parseCost('1,299.5'), { cents: 129950 });
  assert.deepEqual(parseCost('0'), { cents: 0 });
  assert.deepEqual(parseCost('100000'), { cents: 10000000 });
  assert.ok(parseCost('100000.01').error);
  assert.ok(parseCost('-5').error);
  assert.ok(parseCost('12.345').error);
  assert.ok(parseCost('abc').error);
  assert.ok(parseCost('1,2,3').error);
});

test('money: format cents', () => {
  assert.equal(formatCents(905300), '$9,053');
  assert.equal(formatCents(129950), '$1,299.50');
  assert.equal(formatCents(0), '$0');
  assert.equal(centsToInput(129905), '1299.05');
  assert.equal(centsToInput(null), '');
});

test('tags: prefix plus a 4-digit zero-padded number (R1)', () => {
  assert.equal(formatTag('NW-', 9), 'NW-0009');
  assert.equal(formatTag('NW-', 42), 'NW-0042');
  assert.equal(formatTag('IT', 10000), 'IT10000');
  assert.throws(() => formatTag('NW-', 0));
  assert.equal(isValidTagPrefix('NW-'), true);
  assert.equal(isValidTagPrefix(''), false);
  assert.equal(isValidTagPrefix('A B'), false);
  assert.equal(isValidTagPrefix('x/y'), false);
});

test('warranty states (R7) with the worked examples', () => {
  const today = '2026-10-13';
  assert.equal(warrantyState('2026-11-02', today, 30).state, 'ending_soon');
  assert.equal(warrantyState('2026-11-02', today, 30).label, 'Ending soon (20 days)');
  assert.equal(warrantyState('2027-03-15', today, 30).state, 'covered');
  assert.equal(warrantyState('2026-09-30', today, 30).state, 'expired');
  assert.equal(warrantyState('2027-01-10', today, 30).state, 'covered');
  assert.equal(warrantyState(null, today, 30).label, 'No warranty date');
  // Boundaries: today counts as Ending soon; exactly notice days away is Ending soon; one more is Covered.
  assert.equal(warrantyState(today, today, 30).state, 'ending_soon');
  assert.equal(warrantyState('2026-10-12', today, 30).state, 'expired');
  assert.equal(warrantyState('2026-11-12', today, 30).state, 'ending_soon');
  assert.equal(warrantyState('2026-11-13', today, 30).state, 'covered');
  // T+123 (Feb 13, 2027) is 30 days before Mar 15, 2027.
  assert.equal(warrantyState('2027-03-15', '2027-02-13', 30).state, 'ending_soon');
});

test('totals (R9): retired and lost items excluded, missing costs count as $0', () => {
  const items = [
    { status: 'assigned', cost_cents: 100, warranty_end: '2026-11-02' },
    { status: 'in_stock', cost_cents: null, warranty_end: null },
    { status: 'retired', cost_cents: 500, warranty_end: '2026-10-20' },
    { status: 'lost', cost_cents: 700, warranty_end: '2026-10-20' },
    { status: 'in_repair', cost_cents: 50, warranty_end: '2028-01-01' },
  ];
  const t = computeTotals(items, '2026-10-13', 30);
  assert.equal(t.itemCount, 5);
  assert.equal(t.companyValueCents, 150);
  assert.equal(t.costUnknownCount, 1);
  assert.equal(t.endingSoonCount, 1);
});

test('filters: search by tag, model, serial and holder; filter by type, status, warranty, location', () => {
  const rows = [
    { tag: 'NW-0001', make: 'Apple', model: 'MacBook Pro 14', serial_number: 'C02XK1', holder_name: 'Lee Park', type_id: 'l', status: 'assigned', warranty_end: '2026-11-02', location: 'Home' },
    { tag: 'NW-0003', make: 'Dell', model: '27 monitor', serial_number: 'CN0D27A', holder_name: 'Jo Park', type_id: 'm', status: 'assigned', warranty_end: '2027-03-15', location: null },
    { tag: 'NW-0004', make: 'Apple', model: 'MacBook Pro 14', serial_number: 'C02ZQ3', holder_name: null, type_id: 'l', status: 'in_stock', warranty_end: null, location: 'Storage room' },
  ];
  const f = (q) => filterItems(rows, q, '2026-10-13', 30).map((r) => r.tag);
  assert.deepEqual(f({ q: 'nw-0003' }), ['NW-0003']);
  assert.deepEqual(f({ q: 'macbook' }), ['NW-0001', 'NW-0004']);
  assert.deepEqual(f({ q: 'c02zq3' }), ['NW-0004']);
  assert.deepEqual(f({ q: 'park' }), ['NW-0001', 'NW-0003']);
  assert.deepEqual(f({ q: 'Dell 27' }), ['NW-0003']);
  assert.deepEqual(f({ type: 'm' }), ['NW-0003']);
  assert.deepEqual(f({ status: 'in_stock' }), ['NW-0004']);
  assert.deepEqual(f({ warranty: 'ending_soon' }), ['NW-0001']);
  assert.deepEqual(f({ warranty: 'none' }), ['NW-0004']);
  assert.deepEqual(f({ location: 'Home' }), ['NW-0001']);
  assert.deepEqual(f({ location: '__none__' }), ['NW-0003']);
  assert.deepEqual(f({}), ['NW-0001', 'NW-0003', 'NW-0004']);
});

const TYPES = [{ id: 't1', name: 'Laptop', active: 1 }, { id: 't2', name: 'Old', active: 0 }];
const good = { type_id: 't1', make: 'Apple', model: 'MacBook Pro 14', serial_number: ' X1 ', purchase_date: '2026-01-01', cost: '2,399', supplier: '', warranty_end: '2029-01-01', location: 'Home', notes: '' };

test('validation (R6): a good item', () => {
  const { values, errors } = validateItemInput(good, { types: TYPES });
  assert.deepEqual(errors, []);
  assert.equal(values.serial_number, 'X1');
  assert.equal(values.cost_cents, 239900);
  assert.equal(values.supplier, null);
  assert.equal(values.notes, null);
});

test('validation (R6): warranty end before purchase date is refused', () => {
  const { errors } = validateItemInput({ ...good, warranty_end: '2025-12-31' }, { types: TYPES });
  assert.deepEqual(errors, ["Warranty end can't be before the purchase date."]);
  // Same day is allowed.
  assert.deepEqual(validateItemInput({ ...good, warranty_end: '2026-01-01' }, { types: TYPES }).errors, []);
});

test('validation (R6): lengths, dates, cost, type', () => {
  const bad = validateItemInput({ type_id: 't2', make: '', model: 'x'.repeat(81), serial_number: 's'.repeat(81), purchase_date: '2026-02-30', cost: '100001', supplier: 'y'.repeat(81), warranty_end: 'soon', location: 'z'.repeat(81), notes: 'n'.repeat(1001) }, { types: TYPES });
  assert.deepEqual(bad.errors, [
    'The type Old is no longer in use. Choose another type.',
    'Make is required.',
    'Model can be at most 80 characters.',
    'Serial number can be at most 80 characters.',
    'Purchase date must be a real date (YYYY-MM-DD).',
    'Cost must be between $0 and $100,000.',
    'Supplier can be at most 80 characters.',
    'Warranty end must be a real date (YYYY-MM-DD).',
    'Location can be at most 80 characters.',
    'Notes can be at most 1,000 characters.',
  ]);
  assert.deepEqual(validateItemInput({ ...good, type_id: '' }, { types: TYPES }).errors, ['Choose a type.']);
  // An existing item may keep an inactive type.
  assert.deepEqual(validateItemInput({ ...good, type_id: 't2' }, { types: TYPES, currentTypeId: 't2' }).errors, []);
  assert.deepEqual(validateItemInput({ ...good, make: 'm'.repeat(60) }, { types: TYPES }).errors, []);
  assert.deepEqual(validateItemInput({ ...good, make: 'm'.repeat(61) }, { types: TYPES }).errors, ['Make can be at most 60 characters.']);
});

test('validation: type names are unique, case-insensitively', () => {
  assert.deepEqual(validateTypeName('laptop', TYPES).errors, ['A type called Laptop already exists.']);
  assert.deepEqual(validateTypeName('Laptop', TYPES, 't1').errors, []);
  assert.deepEqual(validateTypeName('  ', TYPES).errors, ['Type name is required.']);
  assert.deepEqual(validateTypeName(' Tablet ', TYPES), { name: 'Tablet', errors: [] });
});

test('validation: settings', () => {
  const ok = validateSettingsInput({ company_name: 'Fernway', it_email: 'IT@Fernway.example', time_zone: 'Europe/London', warranty_notice_days: '45', tag_prefix: 'FW-' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.values.it_email, 'it@fernway.example');
  assert.equal(ok.values.warranty_notice_days, 45);
  const bad = validateSettingsInput({ company_name: '', it_email: 'nope', time_zone: 'Nowhere/City', warranty_notice_days: '0', tag_prefix: 'a b' });
  assert.equal(bad.errors.length, 5);
});

test('sign-in rule: only active people in the company domain', () => {
  const people = { 'lee@fernway.example': { id: 'p1', active: 1 }, 'gone@fernway.example': { id: 'p2', active: 0 } };
  const find = (e) => people[e];
  assert.equal(resolveSignIn(' Lee@Fernway.example ', find, 'fernway.example').person.id, 'p1');
  assert.deepEqual(resolveSignIn('gone@fernway.example', find, 'fernway.example'), { ok: false, message: ASK_IT });
  assert.deepEqual(resolveSignIn('nobody@fernway.example', find, 'fernway.example'), { ok: false, message: ASK_IT });
  assert.deepEqual(resolveSignIn('lee@gmail.com', (e) => people['lee@fernway.example'], 'fernway.example'), { ok: false, message: ASK_IT });
  assert.equal(ASK_IT, 'Ask IT to add you.');
  assert.equal(normalizeEmail('  A@B.C '), 'a@b.c');
});

test('signed cookies reject tampering', () => {
  const s = signValue('person-ben|1', 'secret');
  assert.equal(verifySigned(s, 'secret'), 'person-ben|1');
  assert.equal(verifySigned(s.replace('ben', 'dana'), 'secret'), null);
  assert.equal(verifySigned(s, 'other'), null);
  assert.equal(verifySigned('junk', 'secret'), null);
  assert.deepEqual(parseCookies('a=1; b=x%20y'), { a: '1', b: 'x y' });
});

test('html escapes interpolated text (R6)', () => {
  const name = '<script>alert(1)</script>';
  assert.equal(String(html`<td>${name}</td>`), '<td>&lt;script&gt;alert(1)&lt;/script&gt;</td>');
  assert.equal(String(html`<td>${raw('<b>ok</b>')}</td>`), '<td><b>ok</b></td>');
  assert.equal(String(html`<a title="${'"x"'}">`), '<a title="&quot;x&quot;">');
});
