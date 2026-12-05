'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/engine');
const { auditSections, DAILY_SECTIONS } = require('../src/seed');

const yn = (id, extra = {}) => ({ id, text: id, kind: 'yes_no', weight: 1, ...extra });
const ans = (value, extra = {}) => ({ value, not_applicable: false, photos: [], ...extra });
const NA = { value: null, not_applicable: true, photos: [] };

function allYes(sections, overrides = {}) {
  const a = {};
  for (const q of engine.questionsOf(sections)) {
    if (q.kind === 'yes_no') a[q.id] = ans('yes');
    if (q.kind === 'rating') a[q.id] = ans('5');
    if (q.kind === 'number') a[q.id] = ans('3');
  }
  return { ...a, ...overrides };
}

test('failure rules: yes/no fails on No, rating at 2 or below, number outside range', () => {
  assert.equal(engine.isFailedValue({ kind: 'yes_no' }, 'no'), true);
  assert.equal(engine.isFailedValue({ kind: 'yes_no' }, 'yes'), false);
  assert.equal(engine.isFailedValue({ kind: 'rating' }, '2'), true);
  assert.equal(engine.isFailedValue({ kind: 'rating' }, '1'), true);
  assert.equal(engine.isFailedValue({ kind: 'rating' }, '3'), false);
  const fridge = { kind: 'number', min: 0, max: 5 };
  assert.equal(engine.isFailedValue(fridge, '9'), true);
  assert.equal(engine.isFailedValue(fridge, '-1'), true);
  assert.equal(engine.isFailedValue(fridge, '5'), false);
  assert.equal(engine.isFailedValue(fridge, '0'), false);
  assert.equal(engine.isFailedValue({ kind: 'number', min: null, max: 5 }, '-40'), false);
  for (const kind of ['text', 'photo', 'signature']) assert.equal(engine.isFailedValue({ kind }, 'no'), false);
});

test('worked example: I-0042 scores 16 / 18 = 89% with two failures', () => {
  const sections = auditSections(3);
  const answers = allYes(sections, {
    'fs-windows': NA,
    'sr-pallet': NA,
    'sr-tidy': ans('2'),
    'sf-fire-exit': ans('no', { photos: [{ id: 'p1' }] }),
  });
  const s = engine.scoreInspection(sections, answers, { signature: { name: 'Luis' } });
  assert.equal(s.possible, 18);
  assert.equal(s.earned, 16);
  assert.equal(s.percent, 89);
  assert.deepEqual(s.failed.sort(), ['sf-fire-exit', 'sr-tidy']);
});

test('Harbor 95% and Hilltop 100% October audits', () => {
  const sections = auditSections(3);
  assert.equal(engine.scoreInspection(sections, allYes(sections, { 'fs-shelves': ans('no') })).percent, 95);
  assert.equal(engine.scoreInspection(sections, allYes(sections)).percent, 100);
});

test('a passing rating earns weight × (rating − 1) ÷ 4; failed answers earn nothing', () => {
  const sections = [{ title: 'S', questions: [{ id: 'r', text: 'r', kind: 'rating', weight: 4 }, yn('a')] }];
  assert.equal(engine.scoreInspection(sections, { r: ans('3'), a: ans('yes') }).earned, 3); // 4*2/4 + 1
  assert.equal(engine.scoreInspection(sections, { r: ans('3'), a: ans('yes') }).percent, 60); // 3/5
  assert.equal(engine.scoreInspection(sections, { r: ans('2'), a: ans('yes') }).earned, 1);
  assert.equal(engine.scoreInspection(sections, { r: ans('5'), a: ans('no') }).percent, 80);
});

test('not applicable questions are excluded from points possible', () => {
  const sections = [{ title: 'S', questions: [yn('a'), yn('b'), yn('c')] }];
  assert.equal(engine.scoreInspection(sections, { a: ans('yes'), b: ans('no'), c: NA }).percent, 50);
  assert.equal(engine.scoreInspection(sections, { a: ans('yes'), b: ans('no'), c: ans('yes') }).percent, 67);
});

test('weights count; text, photo and signature carry no points', () => {
  const sections = [{
    title: 'S',
    questions: [yn('a', { weight: 3 }), yn('b', { weight: 1 }), { id: 't', text: 't', kind: 'text', weight: 5 }, { id: 'p', text: 'p', kind: 'photo', weight: 5 }],
  }];
  const s = engine.scoreInspection(sections, { a: ans('yes'), b: ans('no'), t: ans('hello'), p: { value: null, not_applicable: false, photos: [{ id: 'x' }] } });
  assert.equal(s.possible, 4);
  assert.equal(s.percent, 75);
});

test('blank weight defaults to 1; rounding is to the nearest whole percent', () => {
  assert.equal(engine.weightOf({}), 1);
  assert.equal(engine.weightOf({ weight: '' }), 1);
  assert.equal(engine.weightOf({ weight: 0 }), 0);
  assert.equal(engine.roundPercent(1, 8), 13); // 12.5 -> 13
  assert.equal(engine.roundPercent(2, 3), 67);
  assert.equal(engine.roundPercent(0, 0), null);
});

test('daily checklist: fridge 9 °C fails the 0–5 range', () => {
  const answers = { 'dl-lights': ans('yes'), 'dl-fridge': ans('9'), 'dl-floor': ans('yes'), 'dl-cash': ans('yes') };
  const s = engine.scoreInspection(DAILY_SECTIONS, answers);
  assert.deepEqual(s.failed, ['dl-fridge']);
  assert.equal(s.percent, 75);
});

test('R2: completion needs every question answered or N/A', () => {
  const sections = auditSections(3);
  const answers = allYes(sections);
  delete answers['fs-prices'];
  const errs = engine.completionErrors(sections, answers, { signature: { name: 'x' } });
  assert.equal(errs.length, 1);
  assert.equal(errs[0].question_id, 'fs-prices');
  assert.match(errs[0].message, /Not answered/);
});

test('R2: a failed question that requires a photo needs one', () => {
  const sections = auditSections(3);
  const noPhoto = allYes(sections, { 'sf-fire-exit': ans('no') });
  const errs = engine.completionErrors(sections, noPhoto, { signature: { name: 'x' } });
  assert.deepEqual(errs.map((e) => e.question_id), ['sf-fire-exit']);
  assert.match(errs[0].message, /Photo required/);
  const withPhoto = allYes(sections, { 'sf-fire-exit': ans('no', { photos: [{ id: 'p' }] }) });
  assert.deepEqual(engine.completionErrors(sections, withPhoto, { signature: { name: 'x' } }), []);
  // Passing or N/A answers don't need the photo.
  assert.deepEqual(engine.completionErrors(sections, allYes(sections, { 'sf-fire-exit': NA }), { signature: { name: 'x' } }), []);
});

test('R2: signature is required when the template asks for it', () => {
  const sections = auditSections(3);
  const errs = engine.completionErrors(sections, allYes(sections), { signature: null });
  assert.deepEqual(errs.map((e) => e.question_id), ['so-signature']);
  // Version 1 had no signature question.
  assert.deepEqual(engine.completionErrors(auditSections(1), allYes(auditSections(1)), { signature: null }), []);
  assert.equal(engine.naAllowed({ kind: 'signature' }), false);
});

test('answer parsing validates per kind', () => {
  assert.equal(engine.parseValue({ kind: 'yes_no' }, 'maybe').ok, false);
  assert.equal(engine.parseValue({ kind: 'rating' }, '6').ok, false);
  assert.equal(engine.parseValue({ kind: 'rating' }, '4').value, '4');
  assert.equal(engine.parseValue({ kind: 'number' }, 'abc').ok, false);
  assert.equal(engine.parseValue({ kind: 'number' }, '9').value, '9');
  assert.equal(engine.parseValue({ kind: 'number' }, '4,5').value, '4.5');
  assert.equal(engine.parseValue({ kind: 'text' }, '  ').ok, false);
});

test('failed answers are ordered high priority first, then template order', () => {
  const sections = auditSections(3);
  assert.deepEqual(engine.orderFailed(sections, ['sr-tidy', 'sf-fire-exit']).map((q) => q.id), ['sf-fire-exit', 'sr-tidy']);
});

test('R1: template validation before publishing', () => {
  assert.deepEqual(engine.templateErrors('Audit', auditSections(3)), []);
  const bad = [{ title: '', questions: [{ id: 'a', text: '', kind: 'number', weight: 'x', min: 5, max: 1 }] }];
  const errs = engine.templateErrors('', bad);
  assert.ok(errs.some((e) => /name/.test(e)));
  assert.ok(errs.some((e) => /title/.test(e)));
  assert.ok(errs.some((e) => /needs text/.test(e)));
  assert.ok(errs.some((e) => /weight/.test(e)));
  assert.ok(errs.some((e) => /minimum is above maximum/.test(e)));
  const twoSigs = [{ title: 'S', questions: [{ id: 'a', text: 'a', kind: 'signature', weight: 0 }, { id: 'b', text: 'b', kind: 'signature', weight: 0 }] }];
  assert.ok(engine.templateErrors('T', twoSigs).some((e) => /one signature/.test(e)));
  assert.equal(engine.normalizeQuestion({ id: 'x', text: 't', kind: 'yes_no', weight: 'abc' }).weight, 'abc');
});

// ---- Phase 2: actions (section 6, R4, R7) ----------------------------------

test('section 6: one action per failed answer, titled with the question, due by priority', () => {
  const sections = [
    { title: 'A', questions: [
      { id: 'q1', text: 'Fire exit clear', kind: 'yes_no', high_priority: true },
      { id: 'q2', text: 'Stockroom tidy', kind: 'rating' },
      { id: 'q3', text: 'Fridge temperature', kind: 'number', min: 0, max: 5, high_priority: true },
    ] },
  ];
  const planned = engine.actionsForFailures(sections, ['q2', 'q1'], { completedOn: '2026-10-06', dueDaysHigh: 1, dueDaysNormal: 7 });
  assert.deepEqual(planned, [
    { question_id: 'q1', title: 'Fire exit clear', priority: 'high', due_on: '2026-10-07' },
    { question_id: 'q2', title: 'Stockroom tidy', priority: 'normal', due_on: '2026-10-13' },
  ]);
  assert.deepEqual(engine.actionsForFailures(sections, ['q3'], { completedOn: '2026-10-31', dueDaysHigh: 1, dueDaysNormal: 7 })[0].due_on, '2026-11-01');
  assert.deepEqual(engine.actionsForFailures(sections, [], { completedOn: '2026-10-06', dueDaysHigh: 1, dueDaysNormal: 7 }), []);
});

test('edge case: the same question text failing in two sections gives two actions', () => {
  const sections = [
    { title: 'Front', questions: [{ id: 'a', text: 'Floor clean', kind: 'yes_no' }] },
    { title: 'Back', questions: [{ id: 'b', text: 'Floor clean', kind: 'yes_no' }] },
  ];
  const answers = { a: { value: 'no' }, b: { value: 'no' } };
  const stats = engine.scoreInspection(sections, answers);
  const planned = engine.actionsForFailures(sections, stats.failed, { completedOn: '2026-10-15', dueDaysHigh: 1, dueDaysNormal: 7 });
  assert.equal(planned.length, 2);
  assert.deepEqual(planned.map((p) => p.question_id), ['a', 'b']);
  assert.ok(planned.every((p) => p.title === 'Floor clean'));
});

test('R7: repeat failures are questions that also failed in the previous inspection', () => {
  assert.deepEqual(engine.repeatFailureIds(['sf-fire-exit', 'sr-tidy'], ['sf-fire-exit']), ['sf-fire-exit']);
  assert.deepEqual(engine.repeatFailureIds(['sf-fire-exit'], []), []);
  assert.deepEqual(engine.repeatFailureIds([], ['sf-fire-exit']), []);
  assert.deepEqual(engine.repeatFailureIds(['x'], null), []);
});

test('R4: overdue means open and past due_on; due today is not overdue', () => {
  const a = { status: 'open', due_on: '2026-10-13' };
  assert.equal(engine.isOverdue(a, '2026-10-15'), true);
  assert.equal(engine.isOverdue(a, '2026-10-13'), false);
  assert.equal(engine.isDueToday(a, '2026-10-13'), true);
  assert.equal(engine.isOverdue({ ...a, status: 'done' }, '2026-10-15'), false);
});

test('R4: closing needs a note, and a photo for high-priority actions', () => {
  assert.equal(engine.closeErrors({ priority: 'normal' }, { note: '', photoCount: 0 }).length, 1);
  assert.deepEqual(engine.closeErrors({ priority: 'normal' }, { note: 'Tidied', photoCount: 0 }), []);
  assert.equal(engine.closeErrors({ priority: 'high' }, { note: 'Cleared', photoCount: 0 }).length, 1);
  assert.equal(engine.closeErrors({ priority: 'high' }, { note: '  ', photoCount: 0 }).length, 2);
  assert.deepEqual(engine.closeErrors({ priority: 'high' }, { note: 'Cleared', photoCount: 1 }), []);
});

test('Actions screen order: overdue, then open, then done; by site, then due date', () => {
  const names = { r: 'Riverside', h: 'Harbor' };
  const list = [
    { number: 'A-0001', site_id: 'r', status: 'done', due_on: '2026-10-01', done_at: '2026-10-02T00:00:00Z' },
    { number: 'A-0002', site_id: 'r', status: 'open', due_on: '2026-10-20' },
    { number: 'A-0003', site_id: 'h', status: 'open', due_on: '2026-10-16' },
    { number: 'A-0004', site_id: 'r', status: 'open', due_on: '2026-10-13' },
    { number: 'A-0005', site_id: 'h', status: 'open', due_on: '2026-10-10' },
  ];
  const sorted = engine.sortActions(list, '2026-10-15', (id) => names[id]);
  assert.deepEqual(sorted.map((a) => a.number), ['A-0005', 'A-0004', 'A-0003', 'A-0002', 'A-0001']);
});
