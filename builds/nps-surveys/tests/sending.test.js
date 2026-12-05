'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/sending');

const settings = { company_domain: 'tallyco.example', throttle_days: 90, daily_send_limit: 100, question: 'How likely?', from_name: 'Grace', from_email: 'grace@tallyco.example', product_name: 'Tally', company_name: 'Tally & Co' };
const now = new Date('2026-10-15T14:00:00Z');
const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();

test('never surveyed contacts are due', () => assert.ok(S.isDue({ email: 'a@x.example' }, settings, now)));
test('a contact surveyed 95 days ago is due', () => assert.ok(S.isDue({ email: 'a@x.example', last_surveyed_at: daysAgo(95) }, settings, now)));
test('a contact surveyed 60 days ago is not due', () => assert.ok(!S.isDue({ email: 'a@x.example', last_surveyed_at: daysAgo(60) }, settings, now)));
test('exactly throttle_days ago is not due (more than 90 days)', () => assert.ok(!S.isDue({ email: 'a@x.example', last_surveyed_at: daysAgo(90) }, settings, now)));
test('unsubscribed contacts are never due', () => assert.ok(!S.isDue({ email: 'a@x.example', unsubscribed_at: daysAgo(400) }, settings, now)));
test('internal addresses are never due', () => assert.ok(!S.isDue({ email: 'dev@tallyco.example' }, settings, now)));
test('internal check is case-insensitive', () => assert.ok(S.isInternal('Dev@TallyCo.example', 'tallyco.example')));
test('a subdomain lookalike is not internal', () => assert.ok(!S.isInternal('x@nottallyco.example', 'tallyco.example')));
test('order: never surveyed first, then longest ago', () => {
  const cs = [{ email: 'b', last_surveyed_at: daysAgo(100) }, { email: 'c' }, { email: 'a', last_surveyed_at: daysAgo(200) }];
  assert.deepEqual(S.selectDue(cs, settings, now).due.map((c) => c.email), ['c', 'a', 'b']);
});
test('batch is capped at daily_send_limit', () => {
  const cs = [...Array(250)].map((_, i) => ({ email: `c${i}@x.example` }));
  const r = S.selectDue(cs, settings, now); assert.equal(r.due.length, 250); assert.equal(r.batch.length, 100);
});
test('send time: weekday after 10:00 yes, before no, weekend no', () => {
  assert.ok(S.sendTimeReached({ weekday: 'Thu', hh: 10, mm: 0 }, '10:00'));
  assert.ok(!S.sendTimeReached({ weekday: 'Thu', hh: 9, mm: 59 }, '10:00'));
  assert.ok(!S.sendTimeReached({ weekday: 'Sat', hh: 12, mm: 0 }, '10:00'));
});
test('24-hour change window', () => {
  const r = { first_clicked_at: '2026-10-15T14:00:00Z' };
  assert.ok(S.canChange(r, new Date('2026-10-15T15:00:00Z')));
  assert.ok(S.canChange(r, new Date('2026-10-16T14:00:00Z')));
  assert.ok(!S.canChange(r, new Date('2026-10-16T15:00:00Z')));
});
test('survey email has eleven score links, unsubscribe link and List-Unsubscribe header', () => {
  const e = S.surveyEmail({ settings, contact: { name: 'Ana Lopez' }, token: 'TOK', baseUrl: 'http://x' });
  assert.equal(e.links.length, 11); assert.equal(e.links[0].url, 'http://x/s/TOK/0'); assert.equal(e.links[10].url, 'http://x/s/TOK/10');
  assert.match(e.body, /Unsubscribe: http:\/\/x\/u\/TOK/);
  assert.equal(e.headers['List-Unsubscribe'], '<http://x/u/TOK>');
  assert.equal(e.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(e.subject, 'Quick question from Tally');
});
test('survey email asks the configured question', () => {
  const e = S.surveyEmail({ settings: { ...settings, question: 'Would you recommend us?' }, contact: { name: 'Ana' }, token: 'T', baseUrl: 'http://x' });
  assert.match(e.body, /Would you recommend us\?/);
});
