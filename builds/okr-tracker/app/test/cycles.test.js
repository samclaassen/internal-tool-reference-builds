'use strict';
// Phase 3 unit tests: cycle rules (section 7, R7) and the hourly job's
// schedule, reminders (R8) and summary (R9). Pure functions, no database.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/cycles');
const E = require('../src/engine');
const N = require('../src/notify');
const T = require('../src/time');

const TZ = 'America/New_York';
const q3 = { id: 'q3', name: 'Q3 2026', starts_on: '2026-07-01', ends_on: '2026-09-30', status: 'closed', closed_at: '2026-10-01T13:00:00.000Z' };
const q4 = { id: 'q4', name: 'Q4 2026', starts_on: '2026-10-01', ends_on: '2026-12-31', status: 'active', closed_at: null };

test('creating a cycle: name, valid dates and no overlap', () => {
  const ok = C.validateCycle({ name: ' Q1  2027 ', starts_on: '2027-01-01', ends_on: '2027-03-31' }, [q3, q4]);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.values.name, 'Q1 2027');
  const overlap = C.validateCycle({ name: 'Winter', starts_on: '2026-12-15', ends_on: '2027-03-15' }, [q3, q4]);
  assert.match(overlap.errors[0], /overlap Q4 2026 \(Oct 1, 2026 to Dec 31, 2026\)/);
  assert.match(C.validateCycle({ name: 'q4 2026', starts_on: '2027-01-01', ends_on: '2027-03-31' }, [q4]).errors[0], /already a cycle called/);
  assert.match(C.validateCycle({ name: 'X', starts_on: '2027-02-30', ends_on: '2027-03-31' }, []).errors[0], /valid start date/);
  assert.match(C.validateCycle({ name: 'X', starts_on: '2027-03-01', ends_on: '2027-02-01' }, []).errors[0], /end date must be after/);
  assert.match(C.validateCycle({ name: '', starts_on: '2027-01-01', ends_on: '2027-03-31' }, []).errors[0], /name is required/);
  // Touching but not overlapping is fine.
  assert.deepEqual(C.validateCycle({ name: 'Next', starts_on: '2027-01-01', ends_on: '2027-01-31' }, [q4]).errors, []);
});

test('the next cycle starts the day after and is named after the previous quarter', () => {
  assert.equal(C.nextCycleName('Q4 2026', '2027-01-01'), 'Q1 2027');
  assert.equal(C.nextCycleName('Q2 2027', '2027-07-01'), 'Q3 2027');
  assert.equal(C.nextCycleName('Spring push', '2027-05-10'), 'Q2 2027');
  assert.equal(C.addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(C.addMonths('2027-01-25', 3), '2027-04-25');
  assert.deepEqual(C.suggestNextCycle(q4, [q3, q4], '2026-10-15'), { name: 'Q1 2027', starts_on: '2027-01-01', ends_on: '2027-03-31' });
  // Seed-style cycle that does not sit on calendar quarters: three months from the day after.
  const shifted = { ...q4, starts_on: '2026-10-25', ends_on: '2027-01-24' };
  assert.deepEqual(C.suggestNextCycle(shifted, [shifted], '2026-11-08'), { name: 'Q1 2027', starts_on: '2027-01-25', ends_on: '2027-04-24' });
  assert.deepEqual(C.suggestNextCycle(null, [], '2026-11-08'), { name: 'Q4 2026', starts_on: '2026-10-01', ends_on: '2026-12-31' });
  assert.equal(C.suggestNextCycle(q4, [q4, { name: 'Q1 2027' }], '2026-10-15').name, 'Q1 2027 (2)');
  const q1 = { id: 'q1', name: 'Q1 2027', starts_on: '2027-01-01', ends_on: '2027-03-31', status: 'planning' };
  const q2 = { id: 'q2', name: 'Q2 2027', starts_on: '2027-04-01', ends_on: '2027-06-30', status: 'planning' };
  assert.equal(C.nextCycleAfter(q4, [q2, q3, q4, q1]).id, 'q1');
  assert.equal(C.nextCycleAfter(q2, [q2, q3, q4, q1]), null);
});

test('activate, close and reopen rules', () => {
  const q1 = { id: 'q1', name: 'Q1 2027', starts_on: '2027-01-01', ends_on: '2027-03-31', status: 'planning' };
  assert.match(C.activateRefusal(q1, [q3, q4, q1]), /Only one cycle can be active at a time\. Close Q4 2026 before activating Q1 2027\./);
  assert.equal(C.activateRefusal(q1, [q3, { ...q4, status: 'closed' }, q1]), null);
  assert.match(C.activateRefusal(q4, [q4]), /Only a cycle in planning can be activated/);
  assert.equal(C.closeRefusal(q4), null);
  assert.equal(C.closeRefusal(q3), 'Q3 2026 is closed.');
  assert.match(C.closeRefusal(q1), /not active/);
  // Reopen: only the most recently closed, and only when no other cycle is active.
  assert.match(C.reopenRefusal(q3, [q3, q4]), /Only one cycle can be active at a time/);
  const q4closed = { ...q4, status: 'closed', closed_at: '2027-01-01T14:00:00.000Z' };
  assert.equal(C.mostRecentlyClosed([q3, q4closed]).id, 'q4');
  assert.match(C.reopenRefusal(q3, [q3, q4closed]), /Only the most recently closed cycle \(Q4 2026\) can be reopened/);
  assert.equal(C.reopenRefusal(q4closed, [q3, q4closed]), null);
  assert.match(C.reopenRefusal(q4, [q4]), /not closed/);
  assert.match(C.validateReopenReason('oops').error, /5 to 300 characters \(it is 4\)/);
  assert.match(C.validateReopenReason('').error, /needs a reason/);
  assert.equal(C.validateReopenReason('  Late numbers came in  ').reason, 'Late numbers came in');
});

test('R7 closing scores: Answer customers faster scores 0.7; carry-forward starts at the final value', () => {
  const firstResponse = { metric: 'number', start_x100: 600, target_x100: 200, current_x100: 450 };
  const articles = { metric: 'number', start_x100: 0, target_x100: 2000, current_x100: 2000 };
  const [s] = C.closingScores([{ objective: { id: 'o' }, krs: [firstResponse, articles] }]);
  assert.deepEqual(s.krs.map((k) => k.finalBp), [3750, 10000]);
  assert.equal(s.finalScoreBp, 6875);
  assert.equal(E.formatScore(s.finalScoreBp), '0.7');
  // Revenue objective: 25% and 3.33...% -> 14.17% -> 0.1
  const rev = C.closingScores([{ objective: { id: 'r' }, krs: [
    { metric: 'percent', start_x100: 800, target_x100: 1200, current_x100: 900 },
    { metric: 'currency', start_x100: 4000000, target_x100: 5500000, current_x100: 4050000 },
  ] }])[0];
  assert.deepEqual(rev.krs.map((k) => k.finalBp), [2500, 333]);
  assert.equal(rev.finalScoreBp, 1417);
  assert.equal(E.formatScore(rev.finalScoreBp), '0.1');
  assert.equal(C.closingScores([{ objective: { id: 'x' }, krs: [] }])[0].finalScoreBp, null);
  assert.deepEqual(C.carriedKeyResult({ metric: 'number', start_x100: 0, target_x100: 1000, current_x100: 300 }), { start_x100: 300, target_x100: 1000, current_x100: 300 });
  assert.deepEqual(C.carriedKeyResult({ metric: 'milestone', start_x100: 0, target_x100: 100, current_x100: 0 }), { start_x100: 0, target_x100: 100, current_x100: 0 });
  // Decrease key results keep their direction: 20 -> 5 minutes at 14 becomes 14 -> 5.
  assert.deepEqual(C.carriedKeyResult({ metric: 'number', start_x100: 2000, target_x100: 500, current_x100: 1400 }), { start_x100: 1400, target_x100: 500, current_x100: 1400 });
});

test('job schedule: a slot is due from its time until the end of that day, company time', () => {
  const at = (d, t) => T.zonedToUtc(d, t, TZ);
  assert.equal(C.slotDue(at('2026-10-19', '08:59'), TZ, 'Monday', '09:00').due, false);
  assert.equal(C.slotDue(at('2026-10-19', '09:00'), TZ, 'Monday', '09:00').due, true);
  assert.equal(C.slotDue(at('2026-10-19', '23:30'), TZ, 'Monday', '09:00').due, true);
  assert.equal(C.slotDue(at('2026-10-20', '09:00'), TZ, 'Monday', '09:00').due, false);
  assert.equal(C.slotDue(at('2026-10-19', '09:00'), TZ, 'Monday', '09:00').date, '2026-10-19');
  // The company time zone decides: 2026-10-19 00:30 UTC is Monday 09:30 in Tokyo but Sunday evening in New York.
  assert.equal(C.slotDue(new Date('2026-10-19T00:30:00Z'), 'Asia/Tokyo', 'Monday', '09:00').due, true);
  assert.equal(C.slotDue(new Date('2026-10-19T00:30:00Z'), TZ, 'Monday', '09:00').due, false);
  assert.equal(C.nextSlot(at('2026-10-15', '12:00'), TZ, 'Monday', '09:00').toISOString(), at('2026-10-19', '09:00').toISOString());
  assert.equal(C.nextSlot(at('2026-10-15', '12:00'), TZ, 'Friday', '16:00').toISOString(), at('2026-10-16', '16:00').toISOString());
  assert.equal(C.nextSlot(at('2026-10-16', '16:00'), TZ, 'Friday', '16:00').toISOString(), at('2026-10-23', '16:00').toISOString());
});

const people = [
  { id: 'nora', name: 'Nora Quinn', email: 'nora@x', role: 'admin', active: 1 },
  { id: 'ben', name: 'Ben Ortiz', email: 'ben@x', role: 'member', active: 1 },
  { id: 'mia', name: 'Mia Chen', email: 'mia@x', role: 'member', active: 1 },
  { id: 'leo', name: 'Leo Park', email: 'leo@x', role: 'member', active: 0 },
  { id: 'sam', name: 'Sam Lee', email: 'sam@x', role: 'member', active: 1 },
];
const peopleById = new Map(people.map((p) => [p.id, p]));
const teams = [{ id: 'sales', lead_id: 'ben' }, { id: 'product', lead_id: 'leo' }, { id: 'support', lead_id: 'sam' }];
const teamsById = new Map(teams.map((t) => [t.id, t]));
const cycle = { id: 'q4', name: 'Q4 2026', starts_on: '2026-10-01', ends_on: '2026-12-31' };
const at = (d) => T.zonedToUtc(d, '10:00', TZ).toISOString();

test('R8 reminders: owners of key results with no check-in for 7 days or more, one email each', () => {
  const sales = { id: 'o1', title: 'Build a partner channel', owner_id: 'ben', level: 'team', team_id: 'sales' };
  const product = { id: 'o2', title: 'Trial', owner_id: 'leo', level: 'team', team_id: 'product' };
  const items = [
    { kr: { id: 'k1', title: 'Launch the partner program page', owner_id: 'ben', last_check_in_at: at('2026-10-06') }, objective: sales },
    { kr: { id: 'k2', title: 'Sign 10 new partners', owner_id: 'mia', last_check_in_at: at('2026-10-14') }, objective: sales },
    { kr: { id: 'k3', title: 'Exactly seven days', owner_id: 'mia', last_check_in_at: at('2026-10-12') }, objective: sales },
    { kr: { id: 'k4', title: 'Owner inactive', owner_id: 'leo', last_check_in_at: at('2026-10-01') }, objective: sales },
    { kr: { id: 'k5', title: 'Owner and objective owner inactive', owner_id: 'leo', last_check_in_at: null }, objective: product },
  ];
  const plan = C.reminderPlan(items, { cycle, tz: TZ, today: '2026-10-19', peopleById, teamsById });
  assert.deepEqual(plan.map((e) => [e.person.id, e.items.map((i) => i.kr.id)]), [['ben', ['k1', 'k4']], ['mia', ['k3']]]);
  assert.equal(plan[0].items[0].days, 13);
  assert.equal(plan[0].items[1].standIn, 'objective owner');
  // Product's lead is inactive too, so nobody can be reminded about k5.
  const mail = N.reminderEmail({ recipient: plan[0].person, cycle, items: plan[0].items, appUrl: 'http://x' });
  assert.equal(mail.subject, '2 key results need a check-in');
  assert.match(mail.body, /Launch the partner program page \(Build a partner channel\): last check-in 13 days ago\./);
  assert.match(mail.body, /Leo Park owns it but is inactive, so you get this reminder as the objective owner/);
  assert.match(mail.body, /http:\/\/x\/key-results\/k1\/check-in/);
  assert.equal(N.reminderEmail({ recipient: plan[1].person, cycle, items: plan[1].items }).subject, '1 key result needs a check-in');
  // A key result never checked in counts from the cycle start.
  assert.equal(C.daysWithoutCheckIn({ last_check_in_at: null }, cycle, TZ, '2026-10-05'), 4);
  assert.equal(C.isStale({ last_check_in_at: null }, cycle, TZ, '2026-10-08'), true);
});

test('R9 summary: admins and team leads; behind pace, at risk or off track, and stale key results', () => {
  assert.deepEqual(C.summaryRecipients(people, teams).map((p) => p.id), ['nora', 'ben', 'sam']);
  const rev = { id: 'o1', title: 'Grow revenue' };
  const krs = [
    { id: 'a', title: 'Conversion', owner_id: 'nora', metric: 'percent', start_x100: 800, target_x100: 1200, current_x100: 900, confidence: 'on_track', last_check_in_at: at('2026-10-15') },
    { id: 'b', title: 'Self-serve MRR', owner_id: 'ben', metric: 'currency', start_x100: 4000000, target_x100: 5500000, current_x100: 4050000, confidence: 'at_risk', last_check_in_at: at('2026-10-14') },
    { id: 'c', title: 'Partner page', owner_id: 'ben', metric: 'milestone', start_x100: 0, target_x100: 100, current_x100: 0, confidence: 'off_track', last_check_in_at: at('2026-10-06') },
  ];
  const c92 = { ...cycle, starts_on: '2026-10-01', ends_on: '2026-12-31' };
  const facts = C.summaryFacts(c92, [{ objective: rev, krs }], { tz: TZ, today: '2026-10-16', peopleById });
  assert.equal(facts.elapsed.day, 16);
  assert.equal(facts.elapsed.total, 92);
  assert.deepEqual(facts.behind.map((x) => x.kr.id), ['b']);
  assert.deepEqual(facts.atRisk.map((x) => x.kr.id), ['b']);
  assert.deepEqual(facts.offTrack.map((x) => x.kr.id), ['c']);
  assert.deepEqual(facts.stale.map((x) => x.kr.id), ['c']);
  assert.equal(facts.overallPct, 9); // (25 + 3.33 + 0) / 3 = 9.44
  assert.equal(N.summarySubject(c92, facts), 'Q4 2026, day 16 of 92: 1 key result behind pace, 1 at risk, 1 off track');
  const mail = N.summaryEmail({ recipient: people[0], cycle: c92, facts, appUrl: '' });
  assert.match(mail.body, /Overall progress: 9% \(the average of 1 objective\)\./);
  assert.match(mail.body, /Behind pace \(1\):\n- Self-serve MRR \(Grow revenue, owner Ben Ortiz\): 3%, now \$40,500/);
  assert.match(mail.body, /At risk or off track \(2\):\n- Self-serve MRR .*At risk\n- Partner page .*Off track/);
  assert.match(mail.body, /Not checked in for 7 days \(1\):\n- Partner page .*last check-in 10 days ago/);
});
