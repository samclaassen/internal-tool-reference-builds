'use strict';
// Section 6 "Creating check-ins": unit tests for the pure planCheckIns()
// rule the scheduled job uses (step 2).
const test = require('node:test');
const assert = require('node:assert/strict');
const { planCheckIns } = require('../src/schedule');

const MIN = 60 * 1000;
const ms = (iso) => Date.parse(iso);
const JOINED = '2026-10-01T12:00:00Z';

const productDaily = { id: 'pd', status: 'active', timing: 'local', time_zone: 'America/New_York', days: [1, 2, 3, 4, 5], prompt_time: '09:30', due_time: '12:00' };
const leadershipWeekly = { id: 'lw', status: 'active', timing: 'fixed', time_zone: 'America/New_York', days: [1], prompt_time: '08:00', due_time: '10:00' };

// One member of one standup.
function plan(standup, zone, now, { existing = [], ooo = [], member = {}, person = {} } = {}) {
  return planCheckIns({
    standups: [standup],
    members: [{ standup_id: standup.id, person_id: 'p1', reports: true, removed_at: null, joined_at: JOINED, ...member }],
    people: { p1: { id: 'p1', active: true, time_zone: zone, ...person } },
    existing: new Set(existing),
    outOfOffice: ooo.map(([start_date, end_date]) => ({ person_id: 'p1', start_date, end_date })),
    now,
  });
}

// Section 6 worked examples: member, standup, person's zone, report date,
// expected schedule zone and instants.
const examples = [
  ['Priya Nair (Asia/Kolkata), Wed 14 Oct', productDaily, 'Asia/Kolkata', '2026-10-14', 'Asia/Kolkata', '2026-10-14T04:00:00Z', '2026-10-14T06:30:00Z', '2026-10-14T18:30:00Z'],
  ['Maya Chen (Europe/London), Wed 14 Oct', productDaily, 'Europe/London', '2026-10-14', 'Europe/London', '2026-10-14T08:30:00Z', '2026-10-14T11:00:00Z', '2026-10-14T23:00:00Z'],
  ['Sam Okafor (America/New_York), Wed 14 Oct', productDaily, 'America/New_York', '2026-10-14', 'America/New_York', '2026-10-14T13:30:00Z', '2026-10-14T16:00:00Z', '2026-10-15T04:00:00Z'],
  ['Lee Park (America/Los_Angeles), Wed 14 Oct', productDaily, 'America/Los_Angeles', '2026-10-14', 'America/Los_Angeles', '2026-10-14T16:30:00Z', '2026-10-14T19:00:00Z', '2026-10-15T07:00:00Z'],
  ['Maya Chen (Europe/London), Mon 26 Oct', productDaily, 'Europe/London', '2026-10-26', 'Europe/London', '2026-10-26T09:30:00Z', '2026-10-26T12:00:00Z', '2026-10-27T00:00:00Z'],
  ['Sam Okafor (America/New_York), Mon 26 Oct', productDaily, 'America/New_York', '2026-10-26', 'America/New_York', '2026-10-26T13:30:00Z', '2026-10-26T16:00:00Z', '2026-10-27T04:00:00Z'],
  ['Sam Okafor (America/New_York), Mon 2 Nov', productDaily, 'America/New_York', '2026-11-02', 'America/New_York', '2026-11-02T14:30:00Z', '2026-11-02T17:00:00Z', '2026-11-03T05:00:00Z'],
  ['Maya Chen in Leadership weekly, Mon 19 Oct', leadershipWeekly, 'Europe/London', '2026-10-19', 'America/New_York', '2026-10-19T12:00:00Z', '2026-10-19T14:00:00Z', '2026-10-20T04:00:00Z'],
  ['Maya Chen in Leadership weekly, Mon 26 Oct', leadershipWeekly, 'Europe/London', '2026-10-26', 'America/New_York', '2026-10-26T12:00:00Z', '2026-10-26T14:00:00Z', '2026-10-27T04:00:00Z'],
];

for (const [name, standup, personZone, date, zone, prompt, due, closes] of examples) {
  test(`creation, worked example: ${name}`, () => {
    // At prompt_at exactly (prompt_at <= now) and later inside the window.
    for (const now of [ms(prompt), ms(prompt) + 5 * MIN, ms(closes) - MIN]) {
      const out = plan(standup, personZone, now);
      assert.deepEqual(out, [{
        standup_id: standup.id, person_id: 'p1', report_date: date, schedule_zone: zone,
        prompt_at: prompt, due_at: due, closes_at: closes, status: 'open',
      }], new Date(now).toISOString());
    }
  });

  test(`creation, worked example: ${name}: a run before prompt_at creates nothing`, () => {
    assert.deepEqual(plan(standup, personZone, ms(prompt) - MIN), []);
    assert.deepEqual(plan(standup, personZone, ms(prompt) - 60 * MIN), []);
  });

  test(`creation, worked example: ${name}: a run at or after closes_at creates nothing`, () => {
    assert.deepEqual(plan(standup, personZone, ms(closes)), []);
    assert.deepEqual(plan(standup, personZone, ms(closes) + 3 * 60 * MIN), []);
  });

  test(`creation, worked example: ${name}: a second run creates nothing`, () => {
    const now = ms(prompt) + 5 * MIN;
    const first = plan(standup, personZone, now);
    assert.equal(first.length, 1);
    const existing = first.map((c) => `${c.standup_id}|${c.person_id}|${c.report_date}`);
    assert.deepEqual(plan(standup, personZone, now, { existing }), []);
    assert.deepEqual(plan(standup, personZone, now + 60 * MIN, { existing }), []);
  });
}

test('creation: the UK/US clock-change week (Mon 26 Oct 09:00 UTC) prompts Kolkata only; 09:35 adds London', () => {
  const people = {
    priya: { id: 'priya', active: true, time_zone: 'Asia/Kolkata' },
    maya: { id: 'maya', active: true, time_zone: 'Europe/London' },
    sam: { id: 'sam', active: true, time_zone: 'America/New_York' },
  };
  const members = Object.keys(people).map((id) => ({ standup_id: 'pd', person_id: id, reports: true, removed_at: null, joined_at: JOINED }));
  const run = (now) => planCheckIns({ standups: [productDaily], members, people, existing: new Set(), outOfOffice: [], now }).map((c) => c.person_id);
  assert.deepEqual(run(ms('2026-10-26T09:00:00Z')), ['priya']);
  assert.deepEqual(run(ms('2026-10-26T09:35:00Z')), ['priya', 'maya']);
  assert.deepEqual(run(ms('2026-10-26T13:35:00Z')), ['priya', 'maya', 'sam']);
});

test('creation: only today in the schedule zone is considered (a missed day is not caught up)', () => {
  // Thu 15 Oct 06:00 UTC: Wednesday has closed in New York (04:00 UTC) and
  // Thursday's prompt (13:30 UTC) is still ahead, so nothing is created.
  assert.deepEqual(plan(productDaily, 'America/New_York', ms('2026-10-15T06:00:00Z')), []);
});

test('creation: an out-of-office period covering D creates the check-in as away', () => {
  const out = plan(productDaily, 'Europe/London', ms('2026-10-14T09:00:00Z'), { ooo: [['2026-10-12', '2026-10-16']] });
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'away');
  assert.equal(plan(productDaily, 'Europe/London', ms('2026-10-14T09:00:00Z'), { ooo: [['2026-10-15', '2026-10-16']] })[0].status, 'open');
});

test('creation: prompt_at must be later than joined_at (added after today\'s prompt starts tomorrow)', () => {
  const now = ms('2026-10-14T17:00:00Z');
  assert.deepEqual(plan(productDaily, 'America/Los_Angeles', now, { member: { joined_at: '2026-10-14T16:30:00Z' } }), []);
  assert.deepEqual(plan(productDaily, 'America/Los_Angeles', now, { member: { joined_at: '2026-10-14T16:45:00Z' } }), []);
  assert.equal(plan(productDaily, 'America/Los_Angeles', now, { member: { joined_at: '2026-10-14T16:29:59Z' } }).length, 1);
});

test('creation: condition 1 (active standup, reports, not removed, person active) and condition 2 (one of the days)', () => {
  const now = ms('2026-10-14T14:00:00Z'); // Sam's window is open
  assert.equal(plan(productDaily, 'America/New_York', now).length, 1);
  assert.deepEqual(plan({ ...productDaily, status: 'paused' }, 'America/New_York', now), []);
  assert.deepEqual(plan(productDaily, 'America/New_York', now, { member: { reports: false } }), []);
  assert.deepEqual(plan(productDaily, 'America/New_York', now, { member: { removed_at: '2026-10-13T00:00:00Z' } }), []);
  assert.deepEqual(plan(productDaily, 'America/New_York', now, { person: { active: false } }), []);
  assert.deepEqual(plan({ ...productDaily, days: [1, 2, 4, 5] }, 'America/New_York', now), []); // no Wednesdays
  // Saturday 17 Oct, 14:00 UTC: not one of Mon–Fri.
  assert.deepEqual(plan(productDaily, 'America/New_York', ms('2026-10-17T14:00:00Z')), []);
});
