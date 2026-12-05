'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/logic');

test('categories: 9-10 promoter, 7-8 passive, 0-6 detractor', () => {
  for (const s of [9, 10]) assert.equal(L.category(s), 'promoter');
  for (const s of [7, 8]) assert.equal(L.category(s), 'passive');
  for (const s of [0, 1, 2, 3, 4, 5, 6]) assert.equal(L.category(s), 'detractor');
});
test('category rejects out-of-range scores', () => {
  assert.throws(() => L.category(11)); assert.throws(() => L.category(-1)); assert.throws(() => L.category(5.5));
});
const set = (p, pa, d) => [...Array(p).fill({ score: 10 }), ...Array(pa).fill({ score: 8 }), ...Array(d).fill({ score: 3 })];
test('worked example: September 22/10/8 = 35', () => { const r = L.nps(set(22, 10, 8)); assert.equal(r.nps, 35); assert.equal(r.count, 40); });
test('worked example: September Pro 13/4/3 = 50', () => assert.equal(L.nps(set(13, 4, 3)).nps, 50));
test('worked example: September Starter 9/6/5 = 20', () => assert.equal(L.nps(set(9, 6, 5)).nps, 20));
test('worked example: October 6/3/3 = 25', () => assert.equal(L.nps(set(6, 3, 3)).nps, 25));
test('NPS with no responses shows "No responses"', () => { const r = L.nps([]); assert.equal(r.nps, null); assert.equal(L.npsText(r), 'No responses'); });
test('NPS rounds to nearest whole number', () => { assert.equal(L.nps(set(2, 1, 0)).nps, 67); assert.equal(L.nps(set(1, 2, 0)).nps, 33); });
test('NPS can be negative and rounds half away from zero', () => { assert.equal(L.nps(set(0, 0, 3)).nps, -100); assert.equal(L.nps(set(1, 4, 3)).nps, -25); assert.equal(L.nps(set(0, 7, 1)).nps, -13); });
test('npsText shows the number of responses', () => { assert.equal(L.npsText(L.nps(set(22, 10, 8))), '35 from 40 responses'); assert.equal(L.npsText(L.nps(set(1, 0, 0))), '100 from 1 response'); });
test('rateText', () => { assert.equal(L.rateText(40, 100), '40%'); assert.equal(L.rateText(0, 0), 'no surveys sent'); });
test('business days: Thu Oct 15 + 2 = Mon Oct 19', () => assert.equal(L.addBusinessDays('2026-10-15', 2), '2026-10-19'));
test('business days: Fri + 2 = Tue', () => assert.equal(L.addBusinessDays('2026-10-16', 2), '2026-10-20'));
test('business days: Sat + 2 = Tue', () => assert.equal(L.addBusinessDays('2026-10-17', 2), '2026-10-20'));
test('shortDate formats "Mon Oct 19"', () => assert.equal(L.shortDate('2026-10-19'), 'Mon Oct 19'));
test('zonedToUtc: 10:00 New York in October is 14:00 UTC', () => assert.equal(L.zonedToUtc('2026-10-15', '10:00', 'America/New_York').toISOString(), '2026-10-15T14:00:00.000Z'));
test('zonedToUtc: 10:00 New York in December is 15:00 UTC', () => assert.equal(L.zonedToUtc('2026-12-01', '10:00', 'America/New_York').toISOString(), '2026-12-01T15:00:00.000Z'));
test('localDate uses the company time zone', () => assert.equal(L.localDate(new Date('2026-10-01T02:00:00Z'), 'America/New_York'), '2026-09-30'));
test('monthKeyOf follows the time zone', () => assert.equal(L.monthKeyOf(new Date('2026-10-01T02:00:00Z'), 'America/New_York'), '2026-09'));
test('shiftMonth across years', () => { assert.equal(L.shiftMonth('2026-01', -1), '2025-12'); assert.equal(L.shiftMonth('2026-10', -5), '2026-05'); });
test('monthLabel', () => assert.equal(L.monthLabel('2026-09'), 'September 2026'));
test('daysBetween', () => { assert.equal(L.daysBetween('2026-10-15', '2026-07-12'), -95); assert.equal(L.daysBetween('2026-10-15', '2026-10-19'), 4); });
test('parseCsv handles quotes, commas and CRLF', () => {
  assert.deepEqual(L.parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
});
test('toCsv quotes cells that need it', () => assert.equal(L.toCsv(['a', 'b'], [['x,y', 'q"']]), 'a,b\r\n"x,y","q"""\r\n'));

const SAMPLE = `email,name,company,plan,account_owner_email
ana@acmebooks.example,Ana Lopez,Acme Books,Pro,omar@tallyco.example
new.one@harbor.example,Jo Harbor,Harbor Accounting,Starter,priya@tallyco.example
ben@bluebird.example,Ben Cole,Bluebird Ltd,Pro,priya@tallyco.example
broken-email,No Name,Nowhere,Starter,omar@tallyco.example
`;
const PEOPLE = new Map([['omar@tallyco.example', { id: 'p_omar', active: 1 }], ['priya@tallyco.example', { id: 'p_priya', active: 1 }], ['old@tallyco.example', { id: 'p_old', active: 0 }]]);
const EXISTING = () => new Map([
  ['ana@acmebooks.example', { id: 'c_ana', name: 'Ana Lopez', company: 'Acme Books', plan: 'Pro', account_owner_id: 'p_omar', ownerEmail: 'omar@tallyco.example' }],
  ['ben@bluebird.example', { id: 'c_ben', name: 'Ben Cole', company: 'Bluebird Ltd', plan: 'Starter', account_owner_id: 'p_priya', ownerEmail: 'priya@tallyco.example' }],
]);
test('import preview of the section 12 sample: 1 new, 1 updated, 1 unchanged, 1 error', () => {
  const pv = L.importPreview(SAMPLE, EXISTING(), PEOPLE);
  assert.deepEqual(pv.new.map((r) => r.name), ['Jo Harbor']);
  assert.deepEqual(pv.unchanged.map((r) => r.name), ['Ana Lopez']);
  assert.deepEqual(pv.updated.map((r) => r.name), ['Ben Cole']);
  assert.deepEqual(pv.updated[0].changes, [{ field: 'plan', from: 'Starter', to: 'Pro' }]);
  assert.equal(pv.errors.length, 1); assert.equal(pv.errors[0].email, 'broken-email');
});
test('import lowercases emails and matches existing contacts', () => {
  const pv = L.importPreview('email,name,company,plan,account_owner_email\nANA@AcmeBooks.example,Ana Lopez,Acme Books,Pro,omar@tallyco.example\n', EXISTING(), PEOPLE);
  assert.equal(pv.unchanged.length, 1);
});
test('import flags duplicate emails in one file', () => {
  const pv = L.importPreview('email,name,company,plan,account_owner_email\nx@y.example,X,Co,Pro,\nx@y.example,X2,Co,Pro,\n', new Map(), PEOPLE);
  assert.equal(pv.new.length, 1); assert.equal(pv.errors.length, 1);
});
test('import rejects an inactive or unknown account owner', () => {
  const pv = L.importPreview('email,name,company,plan,account_owner_email\na@b.example,A,Co,Pro,old@tallyco.example\nc@d.example,C,Co,Pro,nobody@tallyco.example\n', new Map(), PEOPLE);
  assert.equal(pv.errors.length, 2);
});
test('import allows a blank owner', () => { const pv = L.importPreview('email,name,company,plan,account_owner_email\na@b.example,A,Co,Pro,\n', new Map(), PEOPLE); assert.equal(pv.new[0].account_owner_id, null); });
test('import reports missing columns', () => { const pv = L.importPreview('email,name\na@b.example,A\n', new Map(), PEOPLE); assert.match(pv.errors[0].reason, /Missing columns/); });
test('import requires a name', () => { const pv = L.importPreview('email,name,company,plan,account_owner_email\na@b.example,,Co,Pro,\n', new Map(), PEOPLE); assert.equal(pv.errors.length, 1); });
test('import never deletes: contacts absent from the file are not mentioned', () => {
  const pv = L.importPreview('email,name,company,plan,account_owner_email\nnew@x.example,N,Co,Pro,\n', EXISTING(), PEOPLE);
  assert.equal(pv.new.length + pv.updated.length + pv.unchanged.length + pv.errors.length, 1);
});
