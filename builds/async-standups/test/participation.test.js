'use strict';
// Unit tests for the pure section 10 participation calculation, the range
// rules and the CSV helpers (Phase 4). No database, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  participation, ratePercent, reportedText, defaultRange, parseRange, MSG,
  csvField, toCsv, exportFileName, exportRows, CSV_COLUMNS,
} = require('../src/insights');

// Product daily seed grid (section 15). O = on time, L = late, M = missed, A = away.
const DATES = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-12', '2026-10-13'];
const GRID = {
  sam: 'OOOOOOO', ben: 'OLOOMOO', lee: 'OOOLOLO', maya: 'OOOOLOO', jo: 'OMOLMMO', priya: 'OOLOOOO', tom: 'OOMOOAA',
};
const PEOPLE = {
  sam: { name: 'Sam Okafor', email: 'sam@x' }, ben: { name: 'Ben Cho', email: 'ben@x' }, lee: { name: 'Lee Park', email: 'lee@x' },
  maya: { name: 'Maya Chen', email: 'maya@x' }, jo: { name: 'Jo Park', email: 'jo@x' }, priya: { name: 'Priya Nair', email: 'priya@x' },
  tom: { name: 'Tom Bennett', email: 'tom@x' },
};
const STATUS = { O: 'on_time', L: 'late', M: 'missed', A: 'away' };
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

const SEED_CHECKINS = [];
for (const [who, row] of Object.entries(GRID)) {
  DATES.forEach((d, i) => SEED_CHECKINS.push({ person_id: who, report_date: d, status: STATUS[row[i]], closes_at: `${nextDay(d)}T04:00:00Z` }));
}
// Wed 14 Oct at the seed clock (14:00 UTC): Priya, Maya and Sam on time; Jo
// and Ben open inside their windows; Tom away; Lee has no check-in yet.
const WED = [
  { person_id: 'priya', report_date: '2026-10-14', status: 'on_time', closes_at: '2026-10-14T18:30:00Z' },
  { person_id: 'maya', report_date: '2026-10-14', status: 'on_time', closes_at: '2026-10-14T23:00:00Z' },
  { person_id: 'sam', report_date: '2026-10-14', status: 'on_time', closes_at: '2026-10-15T04:00:00Z' },
  { person_id: 'jo', report_date: '2026-10-14', status: 'open', closes_at: '2026-10-14T23:00:00Z' },
  { person_id: 'ben', report_date: '2026-10-14', status: 'open', closes_at: '2026-10-15T04:00:00Z' },
  { person_id: 'tom', report_date: '2026-10-14', status: 'away', closes_at: '2026-10-14T23:00:00Z' },
];
const ALL = [...SEED_CHECKINS, ...WED];
const SEED_NOW = Date.parse('2026-10-14T14:00:00Z');

const defaultResult = participation({ checkIns: ALL, people: PEOPLE, from: '2026-09-30', to: '2026-10-13', now: SEED_NOW });
const row = (result, name) => result.rows.find((r) => r.name === name);
const cols = (r) => [r.on_time, r.late, r.missed, r.away, r.reported_text];

// The worked example in section 10, row by row.
const WORKED = [
  ['Sam Okafor', 7, 0, 0, 0, '7 of 7 (100%)'],
  ['Ben Cho', 5, 1, 1, 0, '6 of 7 (86%)'],
  ['Lee Park', 5, 2, 0, 0, '7 of 7 (100%)'],
  ['Maya Chen', 6, 1, 0, 0, '7 of 7 (100%)'],
  ['Jo Park', 3, 1, 3, 0, '4 of 7 (57%)'],
  ['Priya Nair', 6, 1, 0, 0, '7 of 7 (100%)'],
  ['Tom Bennett', 4, 0, 1, 2, '4 of 5 (80%)'],
];
for (const [name, onTime, late, missed, away, text] of WORKED) {
  test(`worked example (Wed 30 Sep – Tue 13 Oct): ${name} ${text}`, () => {
    const r = row(defaultResult, name);
    assert.ok(r, `${name} is listed`);
    assert.deepEqual(cols(r), [onTime, late, missed, away, text]);
    assert.equal(r.reported, onTime + late);
    assert.equal(r.counted, onTime + late + missed);
  });
}

test('worked example: team row 36 / 6 / 5 / 2, 42 of 47 (89%)', () => {
  assert.deepEqual(cols(defaultResult.team), [36, 6, 5, 2, '42 of 47 (89%)']);
  assert.equal(defaultResult.team.rate, 89);
  assert.equal(defaultResult.rows.length, 7);
  // Wed 14 Oct is outside the default range, so nothing from it is counted.
  assert.equal(defaultResult.team.open, 0);
});

test('worked example: Mon 5 – Wed 14 Oct on the seed clock reads 45 of 50 (90%)', () => {
  const r = participation({ checkIns: ALL, people: PEOPLE, from: '2026-10-05', to: '2026-10-14', now: SEED_NOW });
  assert.equal(row(r, 'Sam Okafor').reported_text, '8 of 8 (100%)');
  assert.equal(row(r, 'Maya Chen').reported_text, '8 of 8 (100%)');
  assert.equal(row(r, 'Priya Nair').reported_text, '8 of 8 (100%)');
  // Jo's and Ben's open check-ins are still inside their windows: not counted.
  assert.equal(row(r, 'Jo Park').reported_text, '4 of 7 (57%)');
  assert.equal(row(r, 'Ben Cho').reported_text, '6 of 7 (86%)');
  assert.equal(row(r, 'Jo Park').open, 1);
  assert.deepEqual(cols(row(r, 'Tom Bennett')), [4, 0, 1, 3, '4 of 5 (80%)']);
  assert.equal(r.team.reported_text, '45 of 50 (90%)');
});

test('a range with counted 0 shows "–" (only away days, only open check-ins, or nothing)', () => {
  const away = participation({ checkIns: ALL, people: PEOPLE, from: '2026-10-12', to: '2026-10-13', now: SEED_NOW });
  const tom = row(away, 'Tom Bennett');
  assert.deepEqual(cols(tom), [0, 0, 0, 2, '0 of 0 (–)']);
  assert.equal(tom.counted, 0);
  assert.equal(tom.rate, null);

  const onlyAway = participation({ checkIns: ALL.filter((c) => c.person_id === 'tom'), people: PEOPLE, from: '2026-10-12', to: '2026-10-14', now: SEED_NOW });
  assert.deepEqual(cols(onlyAway.team), [0, 0, 0, 3, '0 of 0 (–)']);
  assert.equal(onlyAway.team.rate, null);

  const openOnly = participation({ checkIns: WED.filter((c) => c.status === 'open'), people: PEOPLE, from: '2026-10-14', to: '2026-10-14', now: SEED_NOW });
  assert.deepEqual(openOnly.rows.map((r) => [r.name, r.reported_text]), [['Ben Cho', '0 of 0 (–)'], ['Jo Park', '0 of 0 (–)']]);
  assert.equal(openOnly.team.reported_text, '0 of 0 (–)');

  const none = participation({ checkIns: ALL, people: PEOPLE, from: '2026-09-01', to: '2026-09-30', now: SEED_NOW });
  assert.deepEqual(none.rows, []);
  assert.equal(none.team.reported_text, '0 of 0 (–)');
  assert.equal(none.team.counted, 0);
});

test('an open check-in whose closes_at has passed counts as missed', () => {
  const r = participation({ checkIns: WED, people: PEOPLE, from: '2026-10-14', to: '2026-10-14', now: Date.parse('2026-10-15T00:30:00Z') });
  // Jo's window closed at 23:00 UTC; Ben's closes at 04:00 UTC on Thursday.
  assert.deepEqual(cols(row(r, 'Jo Park')), [0, 0, 1, 0, '0 of 1 (0%)']);
  assert.equal(row(r, 'Ben Cho').counted, 0);
  // Exactly at closes_at it is missed (closes_at <= now).
  const atClose = participation({ checkIns: WED, people: PEOPLE, from: '2026-10-14', to: '2026-10-14', now: Date.parse('2026-10-14T23:00:00Z') });
  assert.equal(row(atClose, 'Jo Park').missed, 1);
});

test('the team row adds up counts first and never averages personal percentages', () => {
  const r = participation({
    checkIns: [
      { person_id: 'a', report_date: '2026-10-05', status: 'on_time', closes_at: '2026-10-06T04:00:00Z' },
      { person_id: 'b', report_date: '2026-10-05', status: 'late', closes_at: '2026-10-06T04:00:00Z' },
      { person_id: 'b', report_date: '2026-10-06', status: 'missed', closes_at: '2026-10-07T04:00:00Z' },
      { person_id: 'b', report_date: '2026-10-07', status: 'missed', closes_at: '2026-10-08T04:00:00Z' },
    ],
    people: { a: { name: 'A' }, b: { name: 'B' } }, from: '2026-10-05', to: '2026-10-07', now: SEED_NOW,
  });
  assert.equal(row(r, 'A').reported_text, '1 of 1 (100%)');
  assert.equal(row(r, 'B').reported_text, '1 of 3 (33%)');
  assert.equal(r.team.reported_text, '2 of 4 (50%)'); // the average of 100% and 33% would be 67%
});

test('rate: whole percentage rounded half up with integer arithmetic', () => {
  assert.equal(ratePercent(1, 8), 13); // 12.5
  assert.equal(ratePercent(5, 8), 63); // 62.5
  assert.equal(ratePercent(1, 3), 33);
  assert.equal(ratePercent(2, 3), 67);
  assert.equal(ratePercent(6, 7), 86);
  assert.equal(ratePercent(4, 7), 57);
  assert.equal(ratePercent(0, 4), 0);
  assert.equal(ratePercent(5, 5), 100);
  assert.equal(ratePercent(0, 0), null);
  assert.equal(reportedText(0, 0), '0 of 0 (–)');
  assert.equal(reportedText(42, 47), '42 of 47 (89%)');
  // Formula from section 10 for every pair up to 200.
  for (let c = 1; c <= 200; c++) {
    for (let r = 0; r <= c; r++) assert.equal(ratePercent(r, c), Math.floor((200 * r + c) / (2 * c)));
  }
});

test('rows: one per person with a check-in in the range, by name, with the Removed flag; dates outside the range are ignored', () => {
  const people = { ...PEOPLE, tom: { ...PEOPLE.tom, removed: true } };
  const r = participation({ checkIns: ALL, people, from: '2026-09-30', to: '2026-10-13', now: SEED_NOW });
  assert.deepEqual(r.rows.map((x) => x.name), ['Ben Cho', 'Jo Park', 'Lee Park', 'Maya Chen', 'Priya Nair', 'Sam Okafor', 'Tom Bennett']);
  assert.equal(row(r, 'Tom Bennett').removed, true);
  assert.equal(row(r, 'Sam Okafor').removed, false);
  const one = participation({ checkIns: ALL, people, from: '2026-10-13', to: '2026-10-13', now: SEED_NOW });
  assert.equal(one.team.reported_text, '6 of 6 (100%)');
  assert.equal(one.team.away, 1);
});

test('participation is pure: same input, same output, input untouched', () => {
  const input = JSON.parse(JSON.stringify(ALL));
  const a = participation({ checkIns: input, people: PEOPLE, from: '2026-10-05', to: '2026-10-14', now: SEED_NOW });
  const b = participation({ checkIns: input, people: PEOPLE, from: '2026-10-05', to: '2026-10-14', now: SEED_NOW });
  assert.deepEqual(a, b);
  assert.deepEqual(input, ALL);
});

test('default range: the 14 calendar days that end yesterday in the standup\'s time zone', () => {
  const ny = { time_zone: 'America/New_York' };
  assert.deepEqual(defaultRange(ny, SEED_NOW), { from: '2026-09-30', to: '2026-10-13' });
  // 02:00 UTC on Thu 15 Oct is still Wed 14 Oct in New York.
  assert.deepEqual(defaultRange(ny, Date.parse('2026-10-15T02:00:00Z')), { from: '2026-09-30', to: '2026-10-13' });
  assert.deepEqual(defaultRange({ time_zone: 'Asia/Kolkata' }, Date.parse('2026-10-14T20:00:00Z')), { from: '2026-10-01', to: '2026-10-14' });
});

test('range validation: format, order and at most 92 days', () => {
  const d = { from: '2026-09-30', to: '2026-10-13' };
  assert.deepEqual(parseRange({}, d), d);
  assert.deepEqual(parseRange({ from: '2026-10-05', to: '2026-10-14' }, d), { from: '2026-10-05', to: '2026-10-14' });
  assert.deepEqual(parseRange({ from: '2026-10-01' }, d), { from: '2026-10-01', to: '2026-10-13' });
  assert.deepEqual(parseRange({ from: '2026-10-14', to: '2026-10-14' }, d), { from: '2026-10-14', to: '2026-10-14' });
  assert.deepEqual(parseRange({ from: '2026-07-01', to: '2026-09-30' }, d), { from: '2026-07-01', to: '2026-09-30' }); // 92 days
  assert.throws(() => parseRange({ from: '2026-06-30', to: '2026-09-30' }, d), { message: MSG.rangeLength, status: 400 }); // 93
  assert.throws(() => parseRange({ from: '2026-10-14', to: '2026-10-13' }, d), { message: MSG.rangeOrder, status: 400 });
  assert.throws(() => parseRange({ from: '14/10/2026' }, d), { message: MSG.rangeFormat });
  assert.throws(() => parseRange({ from: '2026-02-30', to: '2026-03-01' }, d), { message: MSG.rangeFormat });
  assert.equal(MSG.insightsRefusal('Product daily'), 'Only managers of Product daily and admins can see insights.');
  assert.equal(MSG.exportRefusal('Product daily'), 'Only managers of Product daily and admins can export reports.');
});

test('CSV: quoting, header, file name', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField(''), '');
  assert.equal(csvField(null), '');
  assert.equal(csvField('a, b'), '"a, b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line 1\nline 2'), '"line 1\nline 2"');
  assert.equal(csvField('cr\r'), '"cr\r"');
  assert.equal(toCsv([]), 'standup,report_date,person,email,schedule_zone,status,prompt_at,due_at,submitted_at,edited_at,question,answer\r\n');
  assert.deepEqual(CSV_COLUMNS.length, 12);
  assert.equal(exportFileName('Product daily', '2026-10-13', '2026-10-14'), 'product-daily-2026-10-13-to-2026-10-14.csv');
  assert.equal(exportFileName('Leadership  Weekly', '2026-10-05', '2026-10-12'), 'leadership-weekly-2026-10-05-to-2026-10-12.csv');
});

test('CSV rows: ordered by report date, person name and question position; no answers gives one empty row', () => {
  const ci = (id, date, name, status, extra = {}) => ({
    id, report_date: date, name, email: `${name[0].toLowerCase()}@x`, schedule_zone: 'Europe/London', status,
    prompt_at: `${date}T08:30:00Z`, due_at: `${date}T11:00:00Z`, submitted_at: null, edited_at: null, ...extra,
  });
  const rows = exportRows({
    standupName: 'Product daily',
    checkIns: [
      ci('3', '2026-10-14', 'Zed', 'on_time', { submitted_at: '2026-10-14T09:05:00Z' }),
      ci('2', '2026-10-14', 'Amy', 'away'),
      ci('1', '2026-10-13', 'Zed', 'missed'),
    ],
    answersByCheckIn: {
      3: [
        { position: 3, question_text: 'Anything blocking you?', kind: 'blocker', text: 'Blocked: Waiting, "really"', choice: null },
        { position: 1, question_text: 'Done?', kind: 'text', text: 'Line one\nLine two', choice: null },
        { position: 4, question_text: 'Workload?', kind: 'choice', text: null, choice: null },
      ],
    },
  });
  assert.deepEqual(rows.map((r) => [r.report_date, r.person, r.status, r.question, r.answer]), [
    ['2026-10-13', 'Zed', 'missed', '', ''],
    ['2026-10-14', 'Amy', 'away', '', ''],
    ['2026-10-14', 'Zed', 'on_time', 'Done?', 'Line one\nLine two'],
    ['2026-10-14', 'Zed', 'on_time', 'Anything blocking you?', 'Blocked: Waiting, "really"'],
    ['2026-10-14', 'Zed', 'on_time', 'Workload?', ''],
  ]);
  assert.equal(rows[0].submitted_at, '');
  assert.equal(rows[2].submitted_at, '2026-10-14T09:05:00Z');
  const csv = toCsv(rows);
  assert.match(csv, /,Done\?,"Line one\nLine two"\r\n/);
  assert.match(csv, /,Anything blocking you\?,"Blocked: Waiting, ""really"""\r\n/);
});
