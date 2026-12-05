'use strict';
// Phase 4: Sites (section 9, screen 5) with latest scores, 6-month trends,
// open actions and repeat failures, and the CSV exports (section 12),
// including the Phase 4 acceptance checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, tinyPng } = require('./helpers');
const { auditSections } = require('../src/seed');
const engine = require('../src/engine');
const reports = require('../src/reports');

let t;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.stop(); });

async function reset() {
  const r = await t.client().post('/dev/reset', { at: '2026-10-15T10:00' }, { accept: 'application/json' });
  assert.equal(r.status, 200);
}
async function signedIn(email) {
  const c = t.client();
  const r = await c.login(email);
  assert.equal(r.status, 303);
  return c;
}
async function setClock(value) {
  const r = await t.client().post('/dev/clock', { set: value }, { accept: 'application/json' });
  assert.equal(r.status, 200, r.text);
}

// A small RFC 4180 parser, so the tests read the CSV the way a spreadsheet would.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows;
  return { header, rows: body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))) };
}

// Someone completes a Monthly store audit at a site with some answers overridden.
async function audit(c, siteId, overrides, { photoFor = [] } = {}) {
  let r = await c.post('/inspections', { template_id: 't_audit', site_id: siteId });
  assert.equal(r.status, 303, r.text);
  const num = r.location.split('/').pop();
  for (const q of engine.questionsOf(auditSections(3))) {
    if (q.kind === 'signature') continue;
    const choice = overrides[q.id] || (q.kind === 'rating' ? '5' : 'yes');
    r = await c.postJ(`/inspections/${num}/answer`, { question_id: q.id, choice });
    assert.equal(r.status, 200, `${q.id}: ${r.text}`);
  }
  for (const qid of photoFor) {
    r = await c.upload(`/inspections/${num}/answer`, { op: 'photo', question_id: qid }, { data: tinyPng(), name: 'p.png' });
    assert.equal(r.status, 200, r.text);
  }
  r = await c.postJ(`/inspections/${num}/signature`, { name: 'Signer' });
  assert.equal(r.status, 200);
  r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 200, r.text);
  return { number: num, result: r.json };
}

const cellOf = (html, testid) => {
  const m = new RegExp(`<[^>]*data-testid="${testid}"[^>]*>([\\s\\S]*?)</t[dr]>`).exec(html);
  return m ? m[0] : null;
};

// ---------------------------------------------------------------- acceptance checks

test('acceptance 1: Sites shows October\'s audit scores (Riverside 89%, Harbor 95%, Hilltop 100%) and Riverside\'s open action count', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  const r = await dana.get('/sites');
  assert.equal(r.status, 200);
  for (const [site, score, number] of [['s_riverside', 89, 'I-0042'], ['s_harbor', 95, 'I-0040'], ['s_hilltop', 100, 'I-0041']]) {
    assert.match(r.text, new RegExp(`data-testid="site-row-${site}"`));
    const cell = cellOf(r.text, `site-latest-${site}-t_audit`);
    assert.ok(cell, `latest audit cell for ${site}`);
    assert.match(cell, new RegExp(`data-score="${score}"`));
    assert.match(cell, new RegExp(`>${score}%<`));
    assert.match(cell, new RegExp(`site-latest-link-${site}-t_audit">${number}<`));
    // The October trend cell carries the same score.
    assert.match(r.text, new RegExp(`data-testid="trend-${site}-t_audit-2026-10" data-score="${score}" data-completed="1" data-missed="0"`));
  }
  assert.match(r.text, /data-testid="site-row-s_riverside"[^>]*data-open-actions="1"[^>]*data-overdue-actions="1"/);
  assert.match(r.text, /data-testid="site-open-actions-s_riverside" data-count="1"><b>1</);
  assert.match(r.text, /data-testid="site-overdue-actions-s_riverside" data-count="1"/);
  assert.match(r.text, /data-testid="site-open-actions-s_harbor" data-count="0"/);
  assert.match(r.text, /data-testid="site-open-actions-s_hilltop" data-count="0"/);
  // Seed has no repeat failures yet (I-0042 had no earlier audit).
  for (const s of ['s_riverside', 's_harbor', 's_hilltop']) assert.match(r.text, new RegExp(`data-testid="no-repeat-failures-${s}"`));

  const j = await dana.getJ('/sites');
  assert.equal(j.status, 200);
  const riverside = j.json.sites.find((s) => s.id === 's_riverside');
  assert.equal(riverside.latest.t_audit.score, 89);
  assert.equal(riverside.open_actions, 1);
  assert.equal(riverside.overdue_actions, 1);
  assert.deepEqual(j.json.months, ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
  assert.equal(j.json.sites.find((s) => s.id === 's_harbor').latest.t_audit.score, 95);
  assert.equal(j.json.sites.find((s) => s.id === 's_hilltop').latest.t_audit.score, 100);
});

test('acceptance 2: October actions export lists A-0031 and A-0032 with status and priority; inspections export shows Harbor\'s Oct 14 checklist as missed', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  let r = await dana.get('/export/actions.csv?site=&from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.equal(r.headers.get('content-disposition'), 'attachment; filename="actions_all-sites_2026-10-01_to_2026-10-31.csv"');
  let csv = parseCsv(r.text);
  assert.deepEqual(csv.header, reports.ACTION_COLUMNS);
  const a31 = csv.rows.find((x) => x.Number === 'A-0031');
  const a32 = csv.rows.find((x) => x.Number === 'A-0032');
  assert.deepEqual(
    { site: a31.Site, q: a31.Question, p: a31.Priority, who: a31.Assignee, due: a31.Due, st: a31.Status, rep: a31.Repeat },
    { site: 'Riverside', q: 'Fire exit clear', p: 'high', who: 'Luis Ortega', due: '2026-10-07', st: 'done', rep: 'no' },
  );
  assert.match(a31['Done at'], /^2026-10-07 /);
  assert.deepEqual(
    { site: a32.Site, q: a32.Question, p: a32.Priority, due: a32.Due, st: a32.Status, done: a32['Done at'], rep: a32.Repeat, od: a32.Overdue },
    { site: 'Riverside', q: 'Stockroom tidy', p: 'normal', due: '2026-10-13', st: 'open', done: '', rep: 'no', od: 'yes' },
  );

  r = await dana.get('/export/inspections.csv?from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="inspections_all-sites_2026-10-01_to_2026-10-31\.csv"$/);
  csv = parseCsv(r.text);
  assert.deepEqual(csv.header, reports.INSPECTION_COLUMNS);
  const harbor14 = csv.rows.filter((x) => x.Site === 'Harbor' && x.Template === 'Daily opening checklist' && x.Due.startsWith('2026-10-14'));
  assert.equal(harbor14.length, 1);
  assert.equal(harbor14[0].Status, 'missed');
  assert.equal(harbor14[0].Completed, '');
  assert.equal(harbor14[0]['Score %'], '');
  const i42 = csv.rows.find((x) => x.Number === 'I-0042');
  assert.deepEqual(
    [i42.Template, i42.Version, i42.Site, i42.Inspector, i42['Score %'], i42['Failed count'], i42.Status],
    ['Monthly store audit', '3', 'Riverside', 'Luis Ortega', '89', '2', 'completed'],
  );
  assert.equal(i42.Due, '2026-10-06 17:00');
  assert.match(i42.Completed, /^2026-10-06 /);
  // Every row is in October.
  for (const x of csv.rows) assert.match(x.Completed || x.Due, /^2026-10-/);
});

test('acceptance 3: signed in as Sam, the export is refused', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  for (const p of ['/export', '/export/inspections.csv', '/export/actions.csv', '/export/actions.csv?site=s_riverside&from=2026-10-01&to=2026-10-31']) {
    const r = await sam.get(p);
    assert.equal(r.status, 403, p);
    assert.doesNotMatch(r.headers.get('content-type'), /csv/);
    assert.equal(r.headers.get('content-disposition'), null);
    assert.match(r.text, /data-testid="error-message">Only admins and managers can export\.</);
  }
  const j = await sam.getJ('/export/inspections.csv');
  assert.equal(j.status, 403);
  assert.equal(j.json.ok, false);
  // No Export link in the nav for inspectors; admins and managers have one.
  assert.doesNotMatch((await sam.get('/')).text, /data-testid="nav-export"/);
  assert.match((await (await signedIn('luis@northline.example')).get('/')).text, /data-testid="nav-export"/);
  assert.match((await (await signedIn('dana@northline.example')).get('/')).text, /data-testid="nav-export"/);
  // Not signed in: 401 (no CSV either).
  assert.equal((await t.client().get('/export/actions.csv', { accept: 'application/json' })).status, 401);
});

// ---------------------------------------------------------------- Sites

test('Sites: a repeat failure at Riverside shows in the repeat-failure list, the latest score and the trend', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  const { number, result } = await audit(luis, 's_riverside', { 'sf-fire-exit': 'no' }, { photoFor: ['sf-fire-exit'] });
  assert.deepEqual(result.repeat_failure_question_ids, ['sf-fire-exit']);
  const score = t.app.db.get('SELECT score_percent FROM inspection WHERE number = ?', number).score_percent;
  assert.equal(score, 95); // 19 of 20 (rating 5 earns full weight)

  const dana = await signedIn('dana@northline.example');
  let r = await dana.get('/sites');
  assert.match(r.text, /data-testid="site-row-s_riverside"[^>]*data-open-actions="2"[^>]*data-overdue-actions="1"[^>]*data-repeat-failures="1"/);
  assert.match(cellOf(r.text, 'site-latest-s_riverside-t_audit'), new RegExp(`data-score="95" data-inspection="${number}"`));
  // Two audits in October now: the trend cell is their average, (89 + 95) / 2 = 92.
  assert.match(r.text, /data-testid="trend-s_riverside-t_audit-2026-10" data-score="92" data-completed="2" data-missed="0"/);
  assert.match(r.text, /data-testid="site-repeat-count-s_riverside" data-count="1"/);
  assert.match(r.text, /data-testid="repeat-failures-s_riverside"/);
  assert.match(r.text, /data-testid="repeat-failure-s_riverside-t_audit-sf-fire-exit" data-count="1" data-still-failing="1"/);
  assert.match(r.text, new RegExp(`data-testid="repeat-failure-last-s_riverside-t_audit-sf-fire-exit">${number}<`));
  assert.match(r.text, /after failing in I-0042/);
  assert.match(r.text, /data-testid="repeat-failure-status-s_riverside-t_audit-sf-fire-exit">Still failing</);
  const newAction = result.actions.find((a) => a.title === 'Fire exit clear').number;
  assert.match(r.text, new RegExp(`data-testid="repeat-failure-action-${newAction}"`));
  assert.match(r.text, /data-testid="no-repeat-failures-s_harbor"/);

  // The actions export flags the same action as a repeat (R3/R7: same rule everywhere).
  r = await dana.get('/export/actions.csv?site=s_riverside&from=2026-10-01&to=2026-10-31');
  const rows = parseCsv(r.text).rows;
  assert.equal(rows.find((x) => x.Number === newAction).Repeat, 'yes');
  assert.equal(rows.find((x) => x.Number === 'A-0031').Repeat, 'no');
  const actionsJson = await dana.getJ('/actions');
  assert.equal(actionsJson.json.actions.find((a) => a.number === newAction).repeat_failure, true);

  // A third audit that passes: the repeat stays in the 6-month history but is no longer failing.
  const third = await audit(luis, 's_riverside', {}, {});
  r = await dana.get('/sites');
  assert.match(r.text, /data-testid="repeat-failure-s_riverside-t_audit-sf-fire-exit" data-count="1" data-still-failing="0"/);
  assert.match(r.text, new RegExp(`data-testid="repeat-failure-status-s_riverside-t_audit-sf-fire-exit">Passed in ${third.number}<`));
});

test('Sites: the trend covers 6 months; months without inspections are empty, and missed ones are counted', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  let r = await dana.get('/sites');
  // Daily history starts Sep 23, so May to Aug are empty.
  for (const m of ['2026-05', '2026-06', '2026-07', '2026-08']) {
    assert.match(r.text, new RegExp(`data-testid="trend-s_harbor-t_daily-${m}" data-score="" data-completed="0" data-missed="0"`));
  }
  assert.match(r.text, /data-testid="trend-s_harbor-t_daily-2026-09" data-score="100" data-completed="8" data-missed="0"/);
  // Harbor's Oct 14 checklist was missed.
  assert.match(r.text, /data-testid="trend-s_harbor-t_daily-2026-10" data-score="100" data-completed="13" data-missed="1"/);
  assert.match(r.text, /data-testid="trend-change-s_harbor-t_daily" data-change="0"/);
  assert.match(r.text, /data-testid="trend-change-s_harbor-t_audit" data-change=""/);

  // Moving the clock to next April: October is still in the window, September is not.
  await setClock('2027-03-20T10:00');
  r = await dana.getJ('/sites');
  assert.deepEqual(r.json.months, ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
  const riverside = r.json.sites.find((s) => s.id === 's_riverside');
  assert.equal(riverside.trend.t_audit['2026-10'].score, 89);
  assert.equal(riverside.latest.t_audit.score, 89);
  r = await dana.get('/sites');
  assert.match(r.text, /<th>Oct 2026<\/th>/);
  assert.match(r.text, /<th>Jan 2027<\/th>/);
});

test('Sites: managers see only their sites; inspectors see their sites with their own inspections and actions', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  let r = await luis.get('/sites');
  assert.match(r.text, /data-testid="site-row-s_riverside"/);
  assert.doesNotMatch(r.text, /data-testid="site-row-s_harbor"/);
  assert.doesNotMatch(r.text, /data-testid="site-card-s_hilltop"/);
  assert.match(r.text, /data-testid="site-open-actions-s_riverside" data-count="1"/);
  assert.match(r.text, /data-testid="site-export-link-s_riverside"/);

  const sam = await signedIn('sam@northline.example');
  r = await sam.get('/sites');
  assert.match(r.text, /data-testid="site-row-s_riverside"/);
  assert.match(r.text, /data-testid="site-row-s_harbor"/);
  assert.doesNotMatch(r.text, /site-row-s_hilltop|site-card-s_hilltop/);
  // A-0032 is assigned to Luis, so it is not in Sam's count; I-0042 is Luis's, so Sam has no audit score.
  assert.match(r.text, /data-testid="site-open-actions-s_riverside" data-count="0"/);
  assert.doesNotMatch(r.text, /site-latest-s_riverside-t_audit" data-score="89"/);
  assert.match(r.text, /data-testid="site-latest-s_riverside-t_daily" data-score="100"/);
  assert.doesNotMatch(r.text, /site-export-link-/);
  assert.match(r.text, /Scores come from your own inspections/);
});

// ---------------------------------------------------------------- export

test('export: managers export only their sites; another site is refused by a direct request', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  let r = await luis.get('/export/actions.csv?site=s_harbor&from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 403);
  assert.match(r.text, /data-testid="error-message">You can&#39;t export data for Harbor\.</);
  r = await luis.get('/export/inspections.csv?site=s_hilltop');
  assert.equal(r.status, 403);
  r = await luis.get('/export?site=s_harbor');
  assert.equal(r.status, 403);

  r = await luis.get('/export/inspections.csv?from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 200);
  const rows = parseCsv(r.text).rows;
  assert.ok(rows.length > 0);
  assert.ok(rows.every((x) => x.Site === 'Riverside'));
  r = await luis.get('/export/actions.csv');
  assert.deepEqual(parseCsv(r.text).rows.map((x) => x.Number), ['A-0031', 'A-0032']);

  // Amy can export Harbor and Hilltop.
  const amy = await signedIn('amy@northline.example');
  r = await amy.get('/export/actions.csv?site=s_harbor&from=2026-10-01&to=2026-10-31');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-disposition'), 'attachment; filename="actions_harbor_2026-10-01_to_2026-10-31.csv"');
  assert.deepEqual(parseCsv(r.text).rows.map((x) => x.Number), ['A-0030']);
});

test('export: the site and date filters, inclusive bounds and validation', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  // One day: the Oct 6 audits and checklists.
  let r = await dana.get('/export/inspections.csv?from=2026-10-06&to=2026-10-06');
  let rows = parseCsv(r.text).rows;
  assert.deepEqual(rows.filter((x) => x.Template === 'Monthly store audit').map((x) => x.Number), ['I-0040', 'I-0041', 'I-0042']);
  assert.equal(rows.length, 6);
  r = await dana.get('/export/inspections.csv?site=s_harbor&from=2026-10-14&to=2026-10-15');
  rows = parseCsv(r.text).rows;
  assert.deepEqual(rows.map((x) => [x.Due.slice(0, 10), x.Status]), [['2026-10-14', 'missed'], ['2026-10-15', 'due']]);
  // Actions are dated by the day they were raised (their inspection's completion).
  r = await dana.get('/export/actions.csv?from=2026-10-07&to=2026-10-31');
  assert.deepEqual(parseCsv(r.text).rows, []);
  r = await dana.get('/export/actions.csv?from=2026-09-01&to=2026-09-30');
  assert.equal(r.text, `${reports.ACTION_COLUMNS.join(',')}\r\n`, 'an empty export still has the header row');

  for (const q of ['from=2026-13-01', 'to=yesterday', 'from=2026-10-31&to=2026-10-01', 'from=2026-02-30']) {
    r = await dana.get(`/export/inspections.csv?${q}`);
    assert.equal(r.status, 400, q);
    assert.match(r.text, /data-testid="error-message"/);
    assert.match(r.text, /data-testid="export-form"/);
  }
  r = await dana.get('/export/inspections.csv?site=nope');
  assert.equal(r.status, 404);
});

test('export page: form fields, defaults to this month, counts, and the download buttons', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  let r = await dana.get('/export');
  assert.equal(r.status, 200);
  for (const id of ['export-form', 'export-site', 'export-inspections-button', 'export-actions-button', 'export-preview-button', 'export-counts']) {
    assert.match(r.text, new RegExp(`data-testid="${id}"`), id);
  }
  assert.match(r.text, /name="from" value="2026-10-01" data-testid="export-from"/);
  assert.match(r.text, /name="to" value="2026-10-31" data-testid="export-to"/);
  assert.match(r.text, /formaction="\/export\/inspections\.csv"/);
  assert.match(r.text, /formaction="\/export\/actions\.csv"/);
  assert.match(r.text, /data-testid="export-count-actions">3</);
  r = await dana.get('/export?site=s_riverside&from=2026-10-01&to=2026-10-31');
  assert.match(r.text, /data-testid="export-count-actions">2</);
  assert.match(r.text, /<option value="s_riverside" selected>/);
  r = await dana.get('/export?from=bad');
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Enter the start date as YYYY-MM-DD\.</);
  // Sites links to a prefilled export.
  r = await dana.get('/sites');
  assert.match(r.text, /data-testid="site-export-link-s_riverside"/);
});

test('export: downloading writes an event and changes no data; scores match the report (R3)', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  const { number } = await audit(luis, 's_riverside', { 'sr-tidy': '3', 'fs-prices': 'na' });
  const before = t.app.db.get('SELECT COUNT(*) AS n FROM event WHERE type = ?', 'export.downloaded').n;
  const r = await luis.get('/export/inspections.csv?site=s_riverside');
  const row = parseCsv(r.text).rows.find((x) => x.Number === number);
  const report = await luis.getJ(`/inspections/${number}/report`);
  assert.equal(Number(row['Score %']), report.json.inspection.score_percent);
  assert.equal(Number(row['Score %']), 97); // 18.5 of 19 (rating 3 earns 0.5)
  assert.equal(row['Failed count'], '0');
  const ev = t.app.db.all("SELECT * FROM event WHERE type = 'export.downloaded'");
  assert.equal(ev.length, before + 1);
  assert.deepEqual(JSON.parse(ev[ev.length - 1].data).kind, 'inspections');
});

// ---------------------------------------------------------------- pure helpers

test('CSV cells are quoted and formula-like text is neutralised', () => {
  assert.equal(reports.csvCell('plain'), 'plain');
  assert.equal(reports.csvCell('a, b'), '"a, b"');
  assert.equal(reports.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(reports.csvCell('two\nlines'), '"two\nlines"');
  assert.equal(reports.csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(reports.csvCell('+1'), "'+1");
  assert.equal(reports.csvCell('@x'), "'@x");
  assert.equal(reports.csvCell(-5), '-5');
  assert.equal(reports.csvCell(null), '');
  assert.equal(reports.toCsv(['A', 'B'], [[1, 'x,y']]), 'A,B\r\n1,"x,y"\r\n');
});

test('month helpers: six months ending this month, across a year boundary', () => {
  assert.deepEqual(reports.monthsEnding('2026-10-15'), ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
  assert.deepEqual(reports.monthsEnding('2027-02-01'), ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
  assert.deepEqual(reports.monthRange('2026-10-15'), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(reports.monthRange('2028-02-10'), { from: '2028-02-01', to: '2028-02-29' });
});

test('repeat index follows R7: only the previous completed inspection from the same template at the same site counts', () => {
  const mk = (id, site, tpl, completed, status = 'completed') => ({ id, number: `I-${id}`, site_id: site, template_id: tpl, completed_at: completed, status });
  const insps = [
    mk('1', 'a', 't', '2026-08-01T10:00:00Z'),
    mk('2', 'a', 't', '2026-09-01T10:00:00Z'),
    mk('3', 'a', 't', '2026-10-01T10:00:00Z'),
    mk('4', 'b', 't', '2026-09-15T10:00:00Z'),
    mk('5', 'a', 'u', '2026-09-20T10:00:00Z'),
    mk('6', 'a', 't', null, 'missed'),
  ];
  const failed = new Map([['1', ['q1', 'q2']], ['2', ['q1']], ['3', ['q2']], ['4', ['q1']], ['5', ['q1']]]);
  const idx = reports.repeatIndex(insps, failed);
  assert.deepEqual(idx.get('1').ids, []);
  assert.deepEqual(idx.get('2').ids, ['q1']);
  assert.equal(idx.get('2').previous.id, '1');
  assert.deepEqual(idx.get('3').ids, [], 'q2 failed two audits ago, not in the previous one');
  assert.deepEqual(idx.get('4').ids, [], 'other site');
  assert.deepEqual(idx.get('5').ids, [], 'other template');
  assert.equal(idx.has('6'), false);
  assert.equal(idx.get('3').latest, true);
});
