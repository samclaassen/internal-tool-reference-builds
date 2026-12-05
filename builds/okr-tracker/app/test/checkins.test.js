'use strict';
// Phase 2 rules: check-ins (R4), moving targets (R5) and the target-changed email.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules');
const N = require('../src/notify');

const people = [
  { id: 'nora', name: 'Nora Quinn', email: 'nora@fernway.example', role: 'admin', active: 1 },
  { id: 'ben', name: 'Ben Ortiz', email: 'ben@fernway.example', role: 'member', active: 1 },
  { id: 'mia', name: 'Mia Chen', email: 'mia@fernway.example', role: 'member', active: 1 },
  { id: 'priya', name: 'Priya Rao', email: 'priya@fernway.example', role: 'member', active: 1 },
  { id: 'gone', name: 'Gone Away', email: 'gone@fernway.example', role: 'member', active: 0 },
];
const P = Object.fromEntries(people.map((p) => [p.id, p]));
const teams = [{ id: 'sales', name: 'Sales', lead_id: 'ben' }, { id: 'product', name: 'Product', lead_id: 'priya' }];
const company = { id: 'grow', level: 'company', team_id: null, owner_id: 'nora', title: 'Grow revenue' };
const salesObj = { id: 'partners', level: 'team', team_id: 'sales', owner_id: 'mia', title: 'Partners' };
const q4 = { name: 'Q4 2026', status: 'active' };
const conversion = { id: 'kr1', title: 'Trial-to-paid conversion', owner_id: 'priya', metric: 'percent', unit: '', direction: 'increase', start_x100: 800, target_x100: 1200, current_x100: 900 };
const mrr = { id: 'kr2', title: 'Self-serve MRR', owner_id: 'ben', metric: 'currency', unit: '', direction: 'increase', start_x100: 4000000, target_x100: 5500000, current_x100: 4050000 };
const page = { id: 'kr3', title: 'Partner program page', owner_id: 'ben', metric: 'milestone', unit: '', direction: 'increase', start_x100: 0, target_x100: 100, current_x100: 0 };

test('R4: who may check in, and only in an active cycle', () => {
  assert.equal(R.checkInRefusal(P.ben, mrr, company, q4, teams), null, 'key result owner');
  assert.equal(R.checkInRefusal(P.nora, mrr, company, q4, teams), null, 'admin and objective owner');
  const mia = R.checkInRefusal(P.mia, mrr, company, q4, teams);
  assert.equal(mia.status, 403);
  assert.match(mia.message, /You can't check in "Self-serve MRR"/);
  assert.equal(R.checkInRefusal(P.ben, { ...page, owner_id: 'mia' }, salesObj, q4, teams), null, 'team lead');
  assert.equal(R.checkInRefusal(P.gone, { ...mrr, owner_id: 'gone' }, company, q4, teams).status, 403, 'inactive people cannot');
  const closed = R.checkInRefusal(P.ben, mrr, company, { name: 'Q3 2026', status: 'closed' }, teams);
  assert.deepEqual(closed, { status: 409, message: 'Q3 2026 is closed.' });
  const planning = R.checkInRefusal(P.ben, mrr, company, { name: 'Q1 2027', status: 'planning' }, teams);
  assert.equal(planning.status, 409);
  assert.match(planning.message, /Q1 2027 is not active yet/);
});

test('R4: a check-in needs a value, a confidence and a 3 to 1,000 character comment', () => {
  const ok = R.validateCheckIn({ value: '$47,000', confidence: 'at_risk', comment: '  Two annual upgrades.  ' }, mrr);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.values, { value_x100: 4700000, confidence: 'at_risk', comment: 'Two annual upgrades.' });
  const bad = R.validateCheckIn({ value: 'lots', confidence: 'great', comment: 'ok' }, mrr);
  assert.equal(bad.errors.length, 3);
  assert.ok(bad.errors.includes('New value must be a number.'));
  assert.ok(bad.errors.some((e) => /Choose a confidence/.test(e)));
  assert.ok(bad.errors.some((e) => /at least 3 characters/.test(e)));
  assert.ok(R.validateCheckIn({ value: '1', confidence: 'on_track', comment: 'x'.repeat(1001) }, mrr).errors.some((e) => /at most 1,000/.test(e)));
  assert.deepEqual(R.validateCheckIn({ value: '1', confidence: 'on_track', comment: 'x'.repeat(1000) }, mrr).errors, []);
  assert.ok(R.validateCheckIn({ value: '', confidence: 'on_track', comment: 'abc' }, mrr).errors.includes('New value is required.'));
});

test('R4: percent check-ins stay between 0 and 100; values beyond the target are allowed', () => {
  assert.ok(R.validateCheckIn({ value: '101', confidence: 'on_track', comment: 'abc' }, conversion).errors.some((e) => /between 0 and 100/.test(e)));
  assert.equal(R.validateCheckIn({ value: '15%', confidence: 'on_track', comment: 'abc' }, conversion).values.value_x100, 1500);
  assert.equal(R.validateCheckIn({ value: '-500', confidence: 'off_track', comment: 'abc' }, mrr).values.value_x100, -50000);
});

test('R4: milestones are checked in as Done or Not done', () => {
  assert.equal(R.validateCheckIn({ done: 'done', value: '55', confidence: 'on_track', comment: 'Live.' }, page).values.value_x100, 100);
  assert.equal(R.validateCheckIn({ done: 'not_done', confidence: 'at_risk', comment: 'Legal.' }, page).values.value_x100, 0);
  assert.ok(R.validateCheckIn({ confidence: 'at_risk', comment: 'Legal.' }, page).errors.includes('Choose Done or Not done.'));
});

test('R5: a start or target change in an active cycle needs a 5 to 300 character reason', () => {
  const form = { title: conversion.title, owner_id: 'priya', metric: 'percent', direction: 'increase', start: '8', target: '11' };
  const ctx = { people, existing: conversion, hasCheckIns: true, cycleStatus: 'active' };
  const none = R.validateKeyResult(form, ctx);
  assert.ok(none.errors.some((e) => /needs a reason/.test(e)));
  assert.deepEqual(none.changes, [{ field: 'target', old_x100: 1200, new_x100: 1100 }]);
  assert.ok(R.validateKeyResult(form, { ...ctx, reason: ' abc ' }).errors.some((e) => /5 to 300 characters/.test(e)));
  assert.ok(R.validateKeyResult(form, { ...ctx, reason: 'x'.repeat(301) }).errors.some((e) => /5 to 300 characters/.test(e)));
  const ok = R.validateKeyResult(form, { ...ctx, reason: '  price change made 12% unrealistic ' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.reason, 'price change made 12% unrealistic');
  const both = R.validateKeyResult({ ...form, start: '7' }, { ...ctx, reason: 'new baseline data' });
  assert.deepEqual(both.changes.map((c) => c.field), ['start', 'target']);
  // No change, or a planning cycle: no reason needed.
  assert.deepEqual(R.validateKeyResult({ ...form, target: '12' }, ctx).errors, []);
  assert.deepEqual(R.validateKeyResult(form, { ...ctx, cycleStatus: 'planning' }).errors, []);
  // R2 still applies to the new target.
  assert.ok(R.validateKeyResult({ ...form, target: '6' }, { ...ctx, reason: 'a valid reason' }).errors.includes('For higher is better, the target must be above the start.'));
});

test('R5: the key result owner, objective editors and admins may change a target', () => {
  assert.equal(R.canChangeTarget(P.priya, conversion, company, teams), true, 'key result owner');
  assert.equal(R.canChangeTarget(P.nora, conversion, company, teams), true, 'admin');
  assert.equal(R.canChangeTarget(P.ben, conversion, company, teams), false);
  assert.equal(R.canChangeTarget(P.mia, conversion, company, teams), false);
  assert.equal(R.canChangeTarget(P.ben, { ...mrr, owner_id: 'mia' }, salesObj, teams), true, 'team lead');
  assert.equal(R.canChangeTarget(P.mia, { ...mrr, owner_id: 'ben' }, salesObj, teams), true, 'objective owner');
  assert.equal(R.canChangeTarget(P.gone, { ...mrr, owner_id: 'gone' }, company, teams), false);
});

test('target-changed email goes to the objective owner and team lead, never the actor', () => {
  assert.deepEqual(R.targetChangeRecipients(company, teams, people, 'priya').map((p) => p.id), ['nora']);
  assert.deepEqual(R.targetChangeRecipients(company, teams, people, 'nora').map((p) => p.id), []);
  assert.deepEqual(R.targetChangeRecipients(salesObj, teams, people, 'nora').map((p) => p.id), ['mia', 'ben']);
  assert.deepEqual(R.targetChangeRecipients({ ...salesObj, owner_id: 'ben' }, teams, people, 'nora').map((p) => p.id), ['ben'], 'no duplicates');
  assert.deepEqual(R.targetChangeRecipients({ ...salesObj, owner_id: 'gone' }, teams, people, 'nora').map((p) => p.id), ['ben'], 'inactive people are skipped');
});

test('R5 sentence and target-changed email text', () => {
  const tc = { field: 'target', old_x100: 1200, new_x100: 1100, at: '2026-10-20T14:00:00.000Z', reason: 'price change made 12% unrealistic' };
  assert.equal(N.changeSentence(tc, conversion, 'Priya Rao', 'America/New_York'),
    'Target changed from 12% to 11% on Oct 20 by Priya Rao: price change made 12% unrealistic.');
  assert.equal(N.changeSentence({ ...tc, reason: 'Done!' }, conversion, 'Priya Rao', 'America/New_York'), 'Target changed from 12% to 11% on Oct 20 by Priya Rao: Done!');
  const start = { ...tc, field: 'start', old_x100: 4000000, new_x100: 4200000 };
  assert.match(N.changeSentence(start, mrr, 'Ben Ortiz', 'America/New_York'), /^Start changed from \$40,000 to \$42,000 on Oct 20/);
  const mail = N.targetChangedEmail({
    recipient: P.nora, actorName: 'Priya Rao', kr: { ...conversion, target_x100: 1100 }, objective: company, cycle: q4,
    changes: [tc], progress: { pct: 33, paceLabel: 'Ahead' }, tz: 'America/New_York', appUrl: 'https://okr.example',
  });
  assert.equal(mail.subject, 'Target changed: Trial-to-paid conversion (12% to 11%)');
  assert.match(mail.body, /^Hi Nora,/);
  assert.match(mail.body, /Target changed from 12% to 11% on Oct 20 by Priya Rao: price change made 12% unrealistic\./);
  assert.match(mail.body, /Progress is now 33% \(Ahead\)/);
  assert.match(mail.body, /https:\/\/okr\.example\/key-results\/kr1/);
  const startOnly = N.targetChangedEmail({
    recipient: P.nora, actorName: 'Ben Ortiz', kr: mrr, objective: company, cycle: q4,
    changes: [start], progress: { pct: 0, paceLabel: 'Behind' }, tz: 'America/New_York',
  });
  assert.equal(startOnly.subject, 'Start changed: Self-serve MRR ($40,000 to $42,000)');
});

test('mailer: no provider means not configured', () => {
  assert.equal(N.createMailer({}).configured, false);
  assert.equal(N.createMailer({ sendEmail: async () => {} }).configured, true);
  assert.equal(N.createMailer({ webhookUrl: 'http://127.0.0.1:9/mail' }).configured, true);
});
