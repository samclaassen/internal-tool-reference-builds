'use strict';
// Seed data from section 14, with dates relative to "today" (the app clock).

const { newId, transaction, wipeData } = require('./db');
const { dateInTz, addDays, zonedToUtc } = require('./time');

const TZ = 'America/New_York';

const PEOPLE = [
  { key: 'nora', name: 'Nora Quinn', role: 'admin', team: null },
  { key: 'ben', name: 'Ben Ortiz', role: 'member', team: 'sales' },
  { key: 'mia', name: 'Mia Chen', role: 'member', team: 'sales' },
  { key: 'priya', name: 'Priya Rao', role: 'member', team: 'product' },
  { key: 'leo', name: 'Leo Park', role: 'member', team: 'product' },
  { key: 'sam', name: 'Sam Lee', role: 'member', team: 'support' },
];

const TEAMS = [
  { key: 'sales', name: 'Sales', lead: 'ben' },
  { key: 'product', name: 'Product', lead: 'priya' },
  { key: 'support', name: 'Support', lead: 'sam' },
];

// check-ins: [daysAgo, value_x100, confidence, comment]; the last one is the latest.
const Q4 = [
  {
    key: 'revenue', title: 'Grow revenue from self-serve customers', level: 'company', owner: 'nora',
    krs: [
      { title: 'Increase trial-to-paid conversion from 8% to 12%', owner: 'priya', metric: 'percent', unit: '', direction: 'increase', start: 800, target: 1200,
        checkIns: [[12, 820, 'on_track', 'Baseline after the new pricing page went live.'], [6, 860, 'on_track', 'Trial reminder emails are helping.'], [1, 900, 'on_track', 'Up to 9% after the day-10 trial email.']] },
      { title: 'Grow self-serve MRR from $40,000 to $55,000', owner: 'ben', metric: 'currency', unit: '', direction: 'increase', start: 4000000, target: 5500000,
        checkIns: [[9, 4010000, 'on_track', 'Small bump from annual upgrades.'], [2, 4050000, 'at_risk', 'Upgrades are slower than planned; need the partner channel.']] },
    ],
  },
  {
    key: 'retention', title: 'Keep customers longer', level: 'company', owner: 'nora',
    krs: [
      { title: 'Reduce monthly logo churn from 3.0% to 2.0%', owner: 'sam', metric: 'percent', unit: '', direction: 'decrease', start: 300, target: 200,
        checkIns: [[11, 300, 'on_track', 'September churn came in at 3.0%.'], [4, 290, 'on_track', 'Save offers are working on monthly plans.'], [1, 280, 'on_track', 'Trending to 2.8% this month.']] },
      { title: 'Raise NPS from 32 to 40', owner: 'priya', metric: 'number', unit: '', direction: 'increase', start: 3200, target: 4000,
        checkIns: [[10, 3300, 'on_track', 'First survey wave is in.'], [2, 3600, 'on_track', 'Second wave much better after the billing fixes.']] },
    ],
  },
  {
    key: 'partners', title: 'Build a partner channel', level: 'team', team: 'sales', owner: 'ben', aligned: 'revenue',
    krs: [
      { title: 'Sign 10 new partners', owner: 'mia', metric: 'number', unit: 'partners', direction: 'increase', start: 0, target: 1000,
        checkIns: [[12, 100, 'on_track', 'First agency partner signed.'], [5, 200, 'on_track', 'Second partner signed, three in legal.'], [1, 300, 'on_track', 'Third partner signed this week.']] },
      { title: 'Launch the partner program page', owner: 'ben', metric: 'milestone', unit: '', direction: 'increase', start: 0, target: 100,
        checkIns: [[13, 0, 'on_track', 'Copy drafted, design starts next week.'], [9, 0, 'at_risk', 'Waiting on legal review of the partner terms.']] },
    ],
  },
  {
    key: 'trial', title: 'Make the trial easier to start', level: 'team', team: 'product', owner: 'priya', aligned: 'revenue',
    krs: [
      { title: 'Cut median time to first invoice from 20 to 5 minutes', owner: 'leo', metric: 'number', unit: 'minutes', direction: 'decrease', start: 2000, target: 500,
        checkIns: [[12, 1800, 'on_track', 'Removed the company-details step.'], [6, 1600, 'on_track', 'Sample invoice template is live.'], [2, 1400, 'on_track', 'Down to 14 minutes after prefilled customers.']] },
      { title: 'Ship the guided setup checklist', owner: 'leo', metric: 'milestone', unit: '', direction: 'increase', start: 0, target: 100,
        checkIns: [[11, 0, 'on_track', 'Checklist is in beta with ten accounts.'], [1, 100, 'on_track', 'Shipped to all new trials.']] },
    ],
  },
  {
    key: 'support', title: 'Answer customers faster', level: 'team', team: 'support', owner: 'sam', aligned: 'retention',
    krs: [
      { title: 'Reduce median first response time from 6 to 2 hours', owner: 'sam', metric: 'number', unit: 'hours', direction: 'decrease', start: 600, target: 200,
        checkIns: [[10, 550, 'on_track', 'New triage rota started.'], [2, 450, 'on_track', 'Saved replies cut first responses to 4.5 hours.']] },
      { title: 'Publish 20 help articles', owner: 'sam', metric: 'number', unit: 'articles', direction: 'increase', start: 0, target: 2000,
        checkIns: [[13, 800, 'on_track', 'Eight articles published from the top ticket tags.'], [8, 2000, 'on_track', 'All 20 articles are published.']] },
    ],
  },
];

/** Load the seed. `now` is the app clock's current Date. Replaces all data. */
function loadSeed(db, now) {
  transaction(db, () => {
    wipeData(db);
    const today = dateInTz(now, TZ);
    const at = (daysAgo, time = '10:00') => zonedToUtc(addDays(today, -daysAgo), time, TZ).toISOString();

    db.prepare(`INSERT INTO settings (id, company_name, time_zone, reminder_day, reminder_time, summary_day, summary_time)
      VALUES ('settings', 'Fernway', ?, 'Monday', '09:00', 'Friday', '16:00')`).run(TZ);

    // Seed IDs are stable so sessions and bookmarks survive a reset.
    const teamIds = {};
    for (const t of TEAMS) teamIds[t.key] = `team_${t.key}`;
    const personIds = {};
    for (const p of PEOPLE) personIds[p.key] = `person_${p.key}`;

    const insTeam = db.prepare('INSERT INTO team (id, name, lead_id) VALUES (?, ?, ?)');
    for (const t of TEAMS) insTeam.run(teamIds[t.key], t.name, personIds[t.lead]);
    const insPerson = db.prepare('INSERT INTO person (id, name, email, role, team_id, active) VALUES (?, ?, ?, ?, ?, 1)');
    for (const p of PEOPLE) insPerson.run(personIds[p.key], p.name, `${p.key}@fernway.example`, p.role, p.team ? teamIds[p.team] : null);

    // Q4 2026 started 14 days ago and has 92 days, so today is day 15.
    const q4Start = addDays(today, -14);
    const q4End = addDays(q4Start, 91);
    const q3End = addDays(q4Start, -1);
    const q3Start = addDays(q4Start, -92);
    const q3Id = 'cycle_q3_2026';
    const q4Id = 'cycle_q4_2026';
    const insCycle = db.prepare('INSERT INTO cycle (id, name, starts_on, ends_on, status, closed_at, closed_by) VALUES (?, ?, ?, ?, ?, ?, ?)');
    insCycle.run(q3Id, 'Q3 2026', q3Start, q3End, 'closed', zonedToUtc(q4Start, '09:00', TZ).toISOString(), personIds.nora);
    insCycle.run(q4Id, 'Q4 2026', q4Start, q4End, 'active', null, null);

    const insObj = db.prepare(`INSERT INTO objective (id, cycle_id, level, team_id, title, description, owner_id, aligned_to_id, final_score, carried_from_id)
      VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, NULL)`);
    const insKr = db.prepare(`INSERT INTO key_result (id, objective_id, title, owner_id, metric, unit, direction, start_x100, target_x100, current_x100,
      confidence, last_check_in_at, final_progress_bp, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insCheckIn = db.prepare('INSERT INTO check_in (id, key_result_id, at, by_id, value_x100, confidence, comment) VALUES (?, ?, ?, ?, ?, ?, ?)');

    // Q3 2026 (closed): final score 0.8.
    const q3Obj = 'obj_checkout';
    insObj.run(q3Obj, q3Id, 'company', null, 'Launch self-serve checkout', personIds.nora, null, 8000);
    const q3Krs = [
      { title: 'Ship checkout to all plans', owner: 'priya', metric: 'milestone', unit: '', start: 0, target: 100, current: 100, final: 10000,
        checkIns: [[60, 0, 'on_track', 'Checkout is live on the Starter plan.'], [20, 100, 'on_track', 'Checkout is live on all plans.']] },
      { title: 'Reach 200 self-serve signups a month', owner: 'ben', metric: 'number', unit: 'signups', start: 0, target: 20000, current: 12000, final: 6000,
        checkIns: [[50, 7000, 'at_risk', 'August signups at 70.'], [16, 12000, 'off_track', 'September closed at 120 signups.']] },
    ];
    q3Krs.forEach((k, i) => {
      const id = `kr_checkout_${i + 1}`;
      const last = k.checkIns[k.checkIns.length - 1];
      insKr.run(id, q3Obj, k.title, personIds[k.owner], k.metric, k.unit, 'increase', k.start, k.target, k.current, last[2], at(last[0]), k.final, i + 1);
      for (const c of k.checkIns) insCheckIn.run(newId('ci'), id, at(c[0]), personIds[k.owner], c[1], c[2], c[3]);
    });

    // Q4 2026 (active).
    const objIds = {};
    for (const o of Q4) {
      objIds[o.key] = `obj_${o.key}`;
      insObj.run(objIds[o.key], q4Id, o.level, o.team ? teamIds[o.team] : null, o.title, personIds[o.owner], o.aligned ? objIds[o.aligned] : null, null);
      o.krs.forEach((k, i) => {
        const id = `kr_${o.key}_${i + 1}`;
        const last = k.checkIns[k.checkIns.length - 1];
        insKr.run(id, objIds[o.key], k.title, personIds[k.owner], k.metric, k.unit, k.direction, k.start, k.target, last[1], last[2], at(last[0]), null, i + 1);
        for (const c of k.checkIns) insCheckIn.run(newId('ci'), id, at(c[0]), personIds[k.owner], c[1], c[2], c[3]);
      });
    }

    db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, NULL, ?, ?)')
      .run(newId('evt'), now.toISOString(), 'seed.loaded', JSON.stringify({ today }));
  });
}

module.exports = { loadSeed };
