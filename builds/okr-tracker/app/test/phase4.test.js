'use strict';
// Phase 4: Alignment view (screen 6), the weekly progress chart on the Key
// result page, and the CSV export (section 12).
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, client, krRow, byId, text } = require('./helpers');
const { loadSeed } = require('../src/seed');
const T = require('../src/time');
const { weeklySeries, startTargetOn, chartSvg } = require('../src/chart');
const X = require('../src/export');
const { alignmentGroups } = require('../src/alignment');

const TZ = 'America/New_York';
const at = (date, time = '10:00') => T.zonedToUtc(date, time, TZ).toISOString();

// Q4 2026 as in the spec's examples: started Oct 1, 92 days, today Oct 15 (day 15).
const Q4 = { id: 'c', name: 'Q4 2026', starts_on: '2026-10-01', ends_on: '2026-12-31', status: 'active', closed_at: null };
const MRR = { metric: 'currency', start_x100: 4000000, target_x100: 5500000, current_x100: 4050000 };
const MRR_CHECKINS = [{ at: at('2026-10-06'), value_x100: 4010000 }, { at: at('2026-10-13'), value_x100: 4050000 }];

// ---------- weekly series ----------

test('weekly series: one point per started week, latest check-in by the end of each week', () => {
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: MRR_CHECKINS, today: '2026-10-15', tz: TZ });
  assert.equal(s.total, 92);
  assert.equal(s.weeks.length, 3);
  assert.deepEqual(s.weeks.map((w) => [w.week, w.date, w.day, w.partial]), [
    [1, '2026-10-07', 7, false], [2, '2026-10-14', 14, false], [3, '2026-10-15', 15, true],
  ]);
  assert.deepEqual(s.weeks.map((w) => w.valueX100), [4010000, 4050000, 4050000]);
  assert.deepEqual(s.weeks.map((w) => w.progressPct), [1, 3, 3]);
  // Expected pace = day / 92, rounded half up: 7.6 -> 8, 15.2 -> 15, 16.3 -> 16.
  assert.deepEqual(s.weeks.map((w) => w.expectedPct), [8, 15, 16]);
  assert.deepEqual(s.weeks.map((w) => w.paceLabel), ['On pace', 'Behind', 'Behind']);
  assert.deepEqual(s.weeks.map((w) => w.checkInsThisWeek), [1, 1, 0]);
});

test('weekly series: the latest point matches the key result page (same progress and pace)', () => {
  const E = require('../src/engine');
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: MRR_CHECKINS, today: '2026-10-15', tz: TZ });
  const last = s.weeks[s.weeks.length - 1];
  assert.equal(last.progressPct, E.toPercent(E.krProgress(MRR).value));
  assert.equal(last.pace, E.krPace(MRR, E.cycleElapsed(Q4, '2026-10-15').fraction));
});

test('weekly series: before the first check-in the value is the start (0%)', () => {
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: [{ at: at('2026-10-12'), value_x100: 4300000 }], today: '2026-10-15', tz: TZ });
  assert.deepEqual(s.weeks.map((w) => w.valueX100), [4000000, 4300000, 4300000]);
  assert.deepEqual(s.weeks.map((w) => w.progressPct), [0, 20, 20]);
});

test('weekly series: a check-in late in the evening counts on its company-time date', () => {
  // 23:30 New York on Oct 7 is Oct 8 in UTC; it still belongs to week 1.
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: [{ at: at('2026-10-07', '23:30'), value_x100: 4150000 }], today: '2026-10-08', tz: TZ });
  assert.equal(s.weeks[0].valueX100, 4150000);
  assert.equal(s.weeks[0].checkInsThisWeek, 1);
});

test('weekly series: decrease key results, exceeded values and milestones', () => {
  const churn = { metric: 'percent', start_x100: 300, target_x100: 200, current_x100: 150 };
  const s = weeklySeries({ kr: churn, cycle: Q4, checkIns: [{ at: at('2026-10-03'), value_x100: 280 }, { at: at('2026-10-10'), value_x100: 150 }], today: '2026-10-14', tz: TZ });
  assert.deepEqual(s.weeks.map((w) => w.progressPct), [20, 100]);
  assert.equal(s.weeks[1].exceeded, true);
  assert.equal(s.weeks[1].paceLabel, 'Done');
  const ms = { metric: 'milestone', start_x100: 0, target_x100: 100, current_x100: 100 };
  const m = weeklySeries({ kr: ms, cycle: Q4, checkIns: [{ at: at('2026-10-09'), value_x100: 100 }], today: '2026-10-15', tz: TZ });
  assert.deepEqual(m.weeks.map((w) => [w.progressPct, w.paceLabel]), [[0, 'No pace'], [100, 'Done'], [100, 'Done']]);
});

test('weekly series: before the cycle starts there are no points; after it ends the last week stops at the last day', () => {
  assert.equal(weeklySeries({ kr: MRR, cycle: Q4, checkIns: [], today: '2026-09-20', tz: TZ }).notStarted, true);
  assert.equal(weeklySeries({ kr: MRR, cycle: Q4, checkIns: [], today: '2026-09-20', tz: TZ }).weeks.length, 0);
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: MRR_CHECKINS, today: '2027-02-01', tz: TZ });
  assert.equal(s.weeks.length, 14); // 92 days: 13 full weeks and day 92
  const last = s.weeks[13];
  assert.deepEqual([last.day, last.date, last.partial, last.expectedPct], [92, '2026-12-31', false, 100]);
  assert.equal(last.paceLabel, 'Behind');
});

test('weekly series: a closed cycle stops at the day it was closed', () => {
  const closed = { ...Q4, status: 'closed', closed_at: at('2026-10-20', '09:00') };
  const s = weeklySeries({ kr: MRR, cycle: closed, checkIns: MRR_CHECKINS, today: '2026-11-30', tz: TZ });
  assert.equal(s.weeks.length, 3);
  assert.deepEqual([s.weeks[2].day, s.weeks[2].partial], [20, true]);
});

test('weekly series: earlier weeks use the start and target in effect then (R5 target changes)', () => {
  // Conversion 8% -> 12%, at 9% from Oct 3; target changed to 11% on Oct 10.
  const kr = { metric: 'percent', start_x100: 800, target_x100: 1100, current_x100: 900 };
  const changes = [{ at: at('2026-10-10'), field: 'target', old_x100: 1200, new_x100: 1100 }];
  assert.deepEqual(startTargetOn(kr, changes, '2026-10-07', TZ), { start: 800, target: 1200 });
  assert.deepEqual(startTargetOn(kr, changes, '2026-10-10', TZ), { start: 800, target: 1100 });
  const s = weeklySeries({ kr, cycle: Q4, checkIns: [{ at: at('2026-10-03'), value_x100: 900 }], targetChanges: changes, today: '2026-10-15', tz: TZ });
  assert.deepEqual(s.weeks.map((w) => w.progressPct), [25, 33, 33]);
  assert.deepEqual(s.weeks.map((w) => w.target_x100), [1200, 1100, 1100]);
});

test('weekly series: several changes to the same field unwind newest first', () => {
  const kr = { metric: 'number', start_x100: 100, target_x100: 900, current_x100: 100 };
  const changes = [
    { at: at('2026-10-05'), field: 'target', old_x100: 1000, new_x100: 800 },
    { at: at('2026-10-12'), field: 'target', old_x100: 800, new_x100: 900 },
    { at: at('2026-10-12'), field: 'start', old_x100: 0, new_x100: 100 },
  ];
  assert.deepEqual(startTargetOn(kr, changes, '2026-10-01', TZ), { start: 0, target: 1000 });
  assert.deepEqual(startTargetOn(kr, changes, '2026-10-06', TZ), { start: 0, target: 800 });
  assert.deepEqual(startTargetOn(kr, changes, '2026-10-12', TZ), { start: 100, target: 900 });
});

test('chart SVG: accessible title and description, expected line from 0% at the start to 100% at the end', () => {
  const s = weeklySeries({ kr: MRR, cycle: Q4, checkIns: MRR_CHECKINS, today: '2026-10-15', tz: TZ });
  const svg = String(chartSvg(s, { id: 'c1', title: 'Weekly progress of MRR', todayDay: 15 }));
  assert.match(svg, /role="img" aria-labelledby="c1-title c1-desc"/);
  assert.match(svg, /<title id="c1-title">Weekly progress of MRR<\/title>/);
  assert.match(svg, /<desc id="c1-desc">Expected pace is a straight line from 0% on day 0 to 100% on day 92\. Week 1 \(Oct 7\): 1% against 8% expected; Week 2 \(Oct 14\): 3% against 15% expected; Week 3 so far \(Oct 15\): 3% against 16% expected\. Latest: 3%, Behind\.<\/desc>/);
  // Plot area: x 48..620, y 18 (100%) .. 236 (0%).
  assert.match(svg, /class="expected-line" x1="48" y1="236" x2="620" y2="18"/);
  assert.equal((svg.match(/class="week-point"/g) || []).length, 3);
  assert.match(svg, /<title>Week 2, Oct 14: 3% \(expected 15%, Behind\)<\/title>/);
  assert.match(svg, /Today, day 15/);
  const empty = String(chartSvg({ total: 92, weeks: [], notStarted: true }, { id: 'c2', title: 'x' }));
  assert.match(empty, /The cycle has not started/);
});

// ---------- CSV ----------

test('CSV fields are quoted when needed and formula-like text is neutralised', () => {
  assert.equal(X.csvField('plain'), 'plain');
  assert.equal(X.csvField('Grow MRR from $40,000'), '"Grow MRR from $40,000"');
  assert.equal(X.csvField('say "hi"'), '"say ""hi"""');
  assert.equal(X.csvField('two\nlines'), '"two\nlines"');
  assert.equal(X.csvField('=HYPERLINK("x")', { text: true }), '"\'=HYPERLINK(""x"")"');
  assert.equal(X.csvField('-3', { text: false }), '-3');
  assert.equal(X.csvField(null), '');
  assert.equal(X.csvField(0), '0');
});

test('CSV values are plain numbers; milestones are Done or Not done', () => {
  assert.equal(X.csvValue(4000000, 'currency'), '40000');
  assert.equal(X.csvValue(4050050, 'currency'), '40500.5');
  assert.equal(X.csvValue(850, 'percent'), '8.5');
  assert.equal(X.csvValue(450, 'number'), '4.5');
  assert.equal(X.csvValue(-250, 'number'), '-2.5');
  assert.equal(X.csvValue(100, 'milestone'), 'Done');
  assert.equal(X.csvValue(0, 'milestone'), 'Not done');
});

test('CSV round trip and file name', () => {
  const rows = [{ cycle: 'Q4 2026', level: 'team', team: 'Sales', objective: 'A, "b"', keyResult: 'line\nbreak', owner: 'Ben', metric: 'number', unit: 'partners', direction: 'increase', start: '0', target: '10', current: '3', progressPct: 30, pace: 'Ahead', confidence: 'On track', lastCheckIn: '2026-10-14', finalProgressPct: '' }];
  const csv = X.toCsv(rows);
  assert.ok(csv.endsWith('\r\n'));
  const parsed = X.parseCsv('﻿' + csv);
  assert.deepEqual(parsed[0], X.HEADERS);
  assert.deepEqual(parsed[1], ['Q4 2026', 'team', 'Sales', 'A, "b"', 'line\nbreak', 'Ben', 'number', 'partners', 'increase', '0', '10', '3', '30', 'Ahead', 'On track', '2026-10-14', '']);
  assert.equal(X.exportFilename({ name: 'Q4 2026' }), 'okrs-q4-2026.csv');
  assert.equal(X.exportFilename({ name: '***' }), 'okrs-cycle.csv');
});

test('section 12 columns, in order', () => {
  assert.deepEqual(X.HEADERS, ['cycle', 'level', 'team', 'objective', 'key result', 'owner', 'metric', 'unit', 'direction', 'start', 'target', 'current', 'progress %', 'pace', 'confidence', 'last check-in date', 'final progress %']);
});

// ---------- alignment grouping ----------

test('alignment groups team objectives under the company objective they support', () => {
  const view = {
    company: [{ id: 'c1', title: 'Grow' }, { id: 'c2', title: 'Keep' }, { id: 'c3', title: 'Lonely' }],
    teams: [
      { id: 't1', name: 'Sales', objectives: [{ id: 'a', alignedToId: 'c1' }, { id: 'b', alignedToId: null }] },
      { id: 't2', name: 'Product', objectives: [{ id: 'c', alignedToId: 'c1' }, { id: 'd', alignedToId: 'gone' }] },
      { id: 't3', name: 'Support', objectives: [{ id: 'e', alignedToId: 'c2' }] },
    ],
  };
  const g = alignmentGroups(view);
  assert.deepEqual(g.groups.map((x) => [x.objective.id, x.supporters.map((s) => `${s.team.name}:${s.objective.id}`)]), [
    ['c1', ['Sales:a', 'Product:c']], ['c2', ['Support:e']], ['c3', []],
  ]);
  assert.deepEqual(g.unaligned.map((s) => `${s.team.name}:${s.objective.id}`), ['Sales:b', 'Product:d']);
});

// ---------- end to end ----------

function seedOnThursday(app) {
  app.clock.setOffset(T.zonedToUtc('2026-10-15', '12:00', TZ).getTime() - Date.now());
  loadSeed(app.db, app.clock.now());
}

/** The text of one alignment card. */
function alignmentCard(html, companyId) {
  const m = new RegExp(`<article class="card alignment" data-company="${companyId}"[^>]*>([\\s\\S]*?)</article>`).exec(html);
  return m ? text(m[1]) : '';
}

test('Phase 4 acceptance checks', async (t) => {
  const { base, stop, app } = await start();
  t.after(stop);
  seedOnThursday(app);
  const nora = client(base), mia = client(base), ben = client(base), priya = client(base);
  await nora.signInAs('person_nora');
  await mia.signInAs('person_mia');
  await ben.signInAs('person_ben');
  await priya.signInAs('person_priya');

  await t.test('the alignment view groups team objectives under the company objective they support', async () => {
    const r = await mia.get('/alignment');
    assert.equal(r.status, 200);
    assert.match(r.html, /<a href="\/alignment"[^>]*>Alignment<\/a>/);
    const grow = alignmentCard(r.html, 'obj_revenue');
    assert.match(grow, /^ Grow revenue from self-serve customers /);
    assert.match(grow, /14%/);
    assert.match(grow, /Supported by 2 team objectives/);
    assert.match(grow, /Sales Build a partner channel Ben Ortiz 15%/);
    assert.match(grow, /Product Make the trial easier to start Priya Rao 70%/);
    assert.doesNotMatch(grow, /Answer customers faster/);
    const keep = alignmentCard(r.html, 'obj_retention');
    assert.match(keep, /Keep customers longer/);
    assert.match(keep, /35%/);
    assert.match(keep, /Supported by 1 team objective /);
    assert.match(keep, /Support Answer customers faster Sam Lee 69%/);
    assert.match(byId(r.html, 'unaligned'), /None: every team objective in Q4 2026 supports a company objective\./);
  });

  await t.test('the chart on Self-serve MRR shows weekly points and a straight expected-pace line', async () => {
    const r = await mia.get('/key-results/kr_revenue_2');
    assert.equal(r.status, 200);
    assert.match(r.text, /Weekly progress/);
    assert.match(r.html, /<svg id="weekly-chart" class="chart" role="img" aria-labelledby="weekly-chart-title weekly-chart-desc"/);
    assert.match(byId(r.html, 'weekly-chart-title'), /Weekly progress of Grow self-serve MRR from \$40,000 to \$55,000 against the expected pace, Q4 2026/);
    assert.match(byId(r.html, 'weekly-chart-desc'), /straight line from 0% on day 0 to 100% on day 92/);
    assert.match(r.html, /class="expected-line" x1="48" y1="236" x2="620" y2="18"/);
    assert.equal((r.html.match(/class="week-point"/g) || []).length, 3);
    const table = byId(r.html, 'weekly-progress');
    assert.match(table, /Week 1 Oct 7 \(day 7\) \$40,100 1% 8% On pace 1/);
    assert.match(table, /Week 2 Oct 14 \(day 14\) \$40,500 3% 15% Behind 1/);
    assert.match(table, /Week 3 Oct 15 \(day 15\) so far \$40,500 3% 16% Behind 0/);
    // The latest point agrees with the page header.
    assert.match(byId(r.html, 'kr-progress'), /3%/);
  });

  await t.test('the Q4 2026 export has 10 rows with the same numbers as the OKRs page', async () => {
    const r = await mia.get('/cycles/cycle_q4_2026/export.csv');
    assert.equal(r.status, 200);
    assert.equal(r.type, 'text/csv; charset=utf-8');
    const rows = X.parseCsv(r.html);
    assert.deepEqual(rows[0], X.HEADERS);
    const data = rows.slice(1);
    assert.equal(data.length, 10);
    const home = await mia.get('/');
    const krIds = app.db.prepare("SELECT k.id, k.title FROM key_result k JOIN objective o ON o.id = k.objective_id WHERE o.cycle_id = 'cycle_q4_2026'").all();
    for (const row of data) {
      const rec = Object.fromEntries(X.HEADERS.map((h, i) => [h, row[i]]));
      const kr = krIds.find((k) => k.title === rec['key result']);
      assert.ok(kr, rec['key result']);
      const homeRow = krRow(home.html, kr.id);
      assert.ok(homeRow.includes(` ${rec['progress %']}% `), `${kr.title}: ${rec['progress %']}% vs ${homeRow}`);
      assert.ok(homeRow.includes(rec.pace), `${kr.title}: ${rec.pace}`);
      assert.ok(homeRow.includes(rec.confidence), `${kr.title}: ${rec.confidence}`);
      assert.equal(rec['final progress %'], '');
      assert.equal(rec.cycle, 'Q4 2026');
    }
    const byTitle = Object.fromEntries(data.map((row) => [row[4], Object.fromEntries(X.HEADERS.map((h, i) => [h, row[i]]))]));
    const mrr = byTitle['Grow self-serve MRR from $40,000 to $55,000'];
    assert.deepEqual([mrr.level, mrr.team, mrr.owner, mrr.metric, mrr.start, mrr.target, mrr.current, mrr['progress %'], mrr.pace, mrr.confidence, mrr['last check-in date']],
      ['company', '', 'Ben Ortiz', 'currency', '40000', '55000', '40500', '3', 'Behind', 'At risk', '2026-10-13']);
    const resp = byTitle['Reduce median first response time from 6 to 2 hours'];
    assert.deepEqual([resp.level, resp.team, resp.unit, resp.direction, resp.start, resp.target, resp.current, resp['progress %'], resp.pace],
      ['team', 'Support', 'hours', 'decrease', '6', '2', '4.5', '38', 'Ahead']);
    const page = byTitle['Launch the partner program page'];
    assert.deepEqual([page.metric, page.current, page['progress %'], page.pace, page['last check-in date']], ['milestone', 'Not done', '0', 'No pace', '2026-10-06']);
    assert.equal(byTitle['Publish 20 help articles'].pace, 'Done');
    assert.equal(byTitle['Increase trial-to-paid conversion from 8% to 12%']['progress %'], '25');
  });

  await t.test('the home page links to the export and the alignment view', async () => {
    const home = await mia.get('/');
    assert.match(home.html, /href="\/cycles\/cycle_q4_2026\/export\.csv"[^>]*>Download Q4 2026 as CSV</);
    assert.match(home.html, /href="\/alignment\?cycle=cycle_q4_2026">See the alignment view for Q4 2026</);
  });

  await t.test('deleting "Keep customers longer" is refused because Answer customers faster is aligned to it', async () => {
    const r = await nora.post('/objectives/obj_retention/delete');
    assert.equal(r.status, 409);
    assert.match(r.text, /"Keep customers longer" can't be deleted because Answer customers faster is aligned to it\./);
    assert.ok(app.db.prepare("SELECT id FROM objective WHERE id = 'obj_retention'").get());
    const denied = await mia.post('/objectives/obj_retention/delete');
    assert.equal(denied.status, 403);
  });

  await t.test('after a check-in the chart and the export move with the OKRs page', async () => {
    const r = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', confidence: 'at_risk', comment: 'Two annual deals closed.' });
    assert.equal(r.status, 303);
    const page = await ben.get('/key-results/kr_revenue_2');
    assert.match(byId(page.html, 'weekly-progress'), /Week 3 Oct 15 \(day 15\) so far \$47,000 47% 16% Ahead 1/);
    const csv = X.parseCsv((await ben.get('/cycles/cycle_q4_2026/export.csv')).html);
    const row = csv.find((x) => x[4] === 'Grow self-serve MRR from $40,000 to $55,000');
    assert.deepEqual([row[11], row[12], row[13], row[14], row[15]], ['47000', '47', 'Ahead', 'At risk', '2026-10-15']);
  });

  await t.test('a team objective that supports nothing is listed separately', async () => {
    const r = await priya.post('/objectives/obj_trial', { title: 'Make the trial easier to start', description: '', owner_id: 'person_priya', aligned_to_id: '' });
    assert.equal(r.status, 303);
    const a = await mia.get('/alignment');
    assert.match(alignmentCard(a.html, 'obj_revenue'), /Supported by 1 team objective /);
    assert.doesNotMatch(alignmentCard(a.html, 'obj_revenue'), /Make the trial easier to start/);
    assert.match(byId(a.html, 'unaligned'), /Product Make the trial easier to start Priya Rao 70%/);
  });

  await t.test('closed Q3 2026: alignment shows the final score, export has final progress', async () => {
    const a = await mia.get('/alignment?cycle=cycle_q3_2026');
    assert.match(alignmentCard(a.html, 'obj_checkout'), /Launch self-serve checkout Company objective · Owner: Nora Quinn · Final score: 0\.8/);
    assert.match(alignmentCard(a.html, 'obj_checkout'), /No team objectives support this yet/);
    const csv = X.parseCsv((await mia.get('/cycles/cycle_q3_2026/export.csv')).html);
    assert.equal(csv.length, 3);
    assert.deepEqual(csv.slice(1).map((x) => [x[4], x[12], x[16]]), [
      ['Ship checkout to all plans', '100', '100'], ['Reach 200 self-serve signups a month', '60', '60'],
    ]);
    const k = await mia.get('/key-results/kr_checkout_2');
    assert.match(k.text, /Weekly progress/);
    assert.ok((k.html.match(/class="week-point"/g) || []).length >= 13);
  });

  await t.test('export: unknown cycle 404, signed-out request goes to sign in, file name set', async () => {
    assert.equal((await mia.get('/cycles/nope/export.csv')).status, 404);
    const anon = client(base);
    const r = await anon.get('/cycles/cycle_q4_2026/export.csv');
    assert.equal(r.status, 303);
    assert.equal(r.location, '/signin');
    const res = await fetch(`${base}/alignment`, { redirect: 'manual' });
    assert.equal(res.status, 303);
    const head = await fetch(`${base}/cycles/cycle_q4_2026/export.csv`, { headers: { Cookie: (await signInCookie(base)) } });
    assert.equal(head.headers.get('content-disposition'), 'attachment; filename="okrs-q4-2026.csv"');
    const bytes = new Uint8Array(await head.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]); // UTF-8 byte order mark, so spreadsheets read UTF-8
  });

  await t.test('a planning cycle has an empty chart and an export of its key results', async () => {
    const created = await nora.post('/cycles', { name: 'Q1 2027', starts_on: '2027-01-01', ends_on: '2027-03-31' });
    assert.equal(created.status, 303);
    const cyc = app.db.prepare("SELECT id FROM cycle WHERE name = 'Q1 2027'").get();
    const obj = await nora.post('/objectives', {
      cycle_id: cyc.id, level: 'company', title: 'Plan next year', description: '', owner_id: 'person_nora', aligned_to_id: '',
      kr_title: 'Hire 3 engineers', kr_owner_id: 'person_nora', kr_metric: 'number', kr_unit: 'engineers', kr_direction: 'increase', kr_start: '0', kr_target: '3',
    });
    assert.equal(obj.status, 303);
    const krId = app.db.prepare("SELECT k.id FROM key_result k JOIN objective o ON o.id = k.objective_id WHERE o.cycle_id = ?").get(cyc.id).id;
    const page = await nora.get(`/key-results/${krId}`);
    assert.match(byId(page.html, 'chart-empty'), /Q1 2027 has not started yet, so there are no weekly points\./);
    const csv = X.parseCsv((await nora.get(`/cycles/${cyc.id}/export.csv`)).html);
    assert.equal(csv.length, 2);
    assert.deepEqual([csv[1][4], csv[1][12], csv[1][13], csv[1][14], csv[1][15]], ['Hire 3 engineers', '0', 'On pace', '', '']);
    const cycles = await nora.get('/cycles');
    assert.match(cycles.html, new RegExp(`href="/cycles/${cyc.id}/export\\.csv"[^>]*>Download Q1 2027 as CSV<`));
  });
});

async function signInCookie(base) {
  const res = await fetch(`${base}/dev/sign-in-as`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'person_id=person_leo', redirect: 'manual' });
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
