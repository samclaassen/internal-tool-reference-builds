'use strict';
// Phase 4: Search (section 9, screen 3), Reports and the CSV export (screen 6, section 12).
// The real time is pinned to Thursday Oct 15, 2026 (10:00 in New York), the spec's "today".
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, byTestId, hasTestId, tagOf, attr } = require('./helpers');
const reports = require('../src/reports');
const { plainText, search } = require('../src/search');
const { computeProgress } = require('../src/progress');
const m = require('../src/model');

const SPEC_NOW = Date.parse('2026-10-15T14:00:00Z');

function specApp(opts = {}) {
  return startApp({ baseNow: () => SPEC_NOW, ...opts });
}

function rowAttrs(html, id) {
  const tag = tagOf(html, id);
  assert.ok(tag, `missing ${id}`);
  return { completed: Number(attr(tag, 'data-completed')), total: Number(attr(tag, 'data-total')) };
}

async function csv(app, query = '') {
  const r = await app.get(`/reports/export.csv${query}`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  const rows = reports.parseCsv(r.text);
  const [header, ...data] = rows;
  return { r, header, records: data.map((row) => Object.fromEntries(header.map((k, i) => [k, row[i]]))) };
}

const find = (records, person, subject) => records.find((x) => x.Person === person && x.Subject === subject);

// ---------- acceptance checks, in order on the same data ----------

test('Phase 4 acceptance checks', async (t) => {
  const app = await specApp();
  t.after(() => app.close());

  // 1. Signed in as Eli, "grinder" finds the Espresso basics step and nothing from Roasting safety.
  await app.signInAs('p_eli');
  let r = await app.get('/search?q=grinder');
  assert.equal(r.status, 200);
  assert.ok(hasTestId(r.text, 'search-result-espresso-basics'));
  const hit = tagOf(r.text, 'search-result-espresso-basics-step-2');
  assert.ok(hit, 'step 2 of Espresso basics');
  assert.equal(attr(hit, 'data-step-title'), 'Dialling in the grinder');
  assert.equal(attr(hit, 'data-subject'), 's_espresso');
  assert.ok(r.text.includes('href="/subjects/s_espresso?step=2"'));
  assert.ok(r.text.includes('<mark>grinder</mark>'));
  assert.ok(!r.text.includes('Roasting safety'));
  assert.ok(!r.text.includes('s_roast'));
  assert.ok(!hasTestId(r.text, 'search-result-espresso-basics-step-1'));

  // 2. Completion report: Espresso basics 1 of 3 Baristas; Food safety 3 of 6 people.
  await app.signInAs('p_ana');
  r = await app.get('/reports');
  assert.equal(r.status, 200);
  assert.deepEqual(rowAttrs(r.text, 'report-row-espresso-basics-barista'), { completed: 1, total: 3 });
  assert.equal(byTestId(r.text, 'report-count-espresso-basics-barista'), '1 of 3');
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-all'), { completed: 3, total: 6 });
  assert.equal(byTestId(r.text, 'report-count-food-safety-policy-all'), '3 of 6');
  assert.ok(hasTestId(r.text, 'csv-export'));
  assert.equal(attr(tagOf(r.text, 'csv-export'), 'href'), '/reports/export.csv');

  // 3. The CSV has one row per person and assigned subject, with status, best quiz score and signed version.
  const { r: res, header, records } = await csv(app);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="training-records-2026-10-15\.csv"/);
  assert.deepEqual(header, ['Person', 'Role', 'Subject', 'Kind', 'Assigned on', 'Due on', 'Status', 'Steps read',
    'Best quiz score (%)', 'Signed version', 'Signed at (UTC)', 'Completed at (UTC)']);
  const assignments = app.ctx.db.prepare('SELECT COUNT(*) AS n FROM person_assignment').get().n;
  assert.equal(records.length, assignments);
  assert.equal(records.length, 15); // Espresso 3, Opening 4, Food safety 6, Cash handling 1, Roasting 1
  const keys = new Set(records.map((x) => `${x.Person}|${x.Subject}`));
  assert.equal(keys.size, records.length, 'no duplicates');

  const cara = find(records, 'Cara Lin', 'Espresso basics');
  assert.equal(cara.Status, 'Completed');
  assert.equal(cara['Best quiz score (%)'], '80');
  assert.equal(cara['Steps read'], '6 of 6');
  assert.equal(cara.Role, 'Barista');
  assert.equal(cara.Kind, 'process');
  assert.equal(cara['Assigned on'], '2026-10-08');
  assert.equal(cara['Due on'], '2026-10-22');
  assert.equal(cara['Completed at (UTC)'], '2026-10-09T12:30:00Z'); // the quiz pass, after the last read
  assert.equal(cara['Signed version'], '');

  const dev = find(records, 'Dev Shah', 'Espresso basics');
  assert.equal(dev.Status, 'In progress');
  assert.equal(dev['Best quiz score (%)'], '60');
  assert.equal(dev['Completed at (UTC)'], '');

  const eli = find(records, 'Eli Moss', 'Espresso basics');
  assert.equal(eli.Status, 'In progress');
  assert.equal(eli['Steps read'], '2 of 6');
  assert.equal(eli['Best quiz score (%)'], '');
  assert.equal(eli['Assigned on'], '2026-10-12');
  assert.equal(eli['Due on'], '2026-10-26');

  const benCash = find(records, 'Ben Ortiz', 'Cash handling policy');
  assert.equal(benCash.Status, 'Needs signature');
  assert.equal(benCash['Signed version'], '2');
  assert.equal(benCash['Signed at (UTC)'], '2026-04-08T12:20:00Z');
  assert.equal(benCash.Role, 'Shift lead');

  const caraFood = find(records, 'Cara Lin', 'Food safety policy');
  assert.equal(caraFood.Status, 'Completed');
  assert.equal(caraFood['Signed version'], '2');
  assert.equal(caraFood.Kind, 'policy');
  assert.equal(caraFood['Completed at (UTC)'], caraFood['Signed at (UTC)']);

  const devFood = find(records, 'Dev Shah', 'Food safety policy');
  assert.equal(devFood.Status, 'Overdue');
  assert.equal(devFood['Assigned on'], '2026-09-01');
  assert.equal(devFood['Due on'], '2026-09-15');
  assert.equal(devFood['Signed version'], '');

  const anaFood = find(records, 'Ana Ruiz', 'Food safety policy');
  assert.equal(anaFood.Role, '');
  assert.equal(anaFood.Status, 'Overdue');
  assert.equal(find(records, 'Fay Kim', 'Roasting safety').Status, 'Completed');
});

// ---------- search ----------

test('search: admins search every published subject; drafts and archived subjects never appear', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.get('/search?q=grinder');
  assert.ok(hasTestId(r.text, 'search-result-espresso-basics-step-2'));
  assert.ok(hasTestId(r.text, 'search-result-roasting-safety-step-3'));
  assert.equal(attr(tagOf(r.text, 'search-result-roasting-safety-step-3'), 'data-step-title'), 'Cleaning the grinder and roaster');

  app.ctx.db.prepare("UPDATE subject SET status = 'draft' WHERE id = 's_roast'").run();
  app.ctx.db.prepare("UPDATE subject SET status = 'archived' WHERE id = 's_espresso'").run();
  r = await app.get('/search?q=grinder');
  assert.ok(!hasTestId(r.text, 'search-result-roasting-safety'));
  assert.ok(!hasTestId(r.text, 'search-result-espresso-basics'));
  // Opening checklist step 2 mentions "grinders".
  assert.ok(hasTestId(r.text, 'search-result-opening-checklist-step-2'));
});

test('search: learners see subjects assigned to them or open to everyone (R7)', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_eli');
  let r = await app.get('/search?q=roaster');
  assert.ok(hasTestId(r.text, 'search-empty'));
  assert.ok(!r.text.includes('Roasting safety'));
  r = await app.get('/search?q=refunds');
  assert.ok(hasTestId(r.text, 'search-empty'), 'Cash handling is not assigned to Eli');

  app.ctx.db.prepare("UPDATE subject SET open_to_everyone = 1 WHERE id = 's_roast'").run();
  r = await app.get('/search?q=roaster');
  assert.ok(hasTestId(r.text, 'search-result-roasting-safety'));
  assert.ok(hasTestId(r.text, 'search-result-roasting-safety-step-3'));

  // Ben (Shift lead) finds the Cash handling policy.
  await app.signInAs('p_ben');
  r = await app.get('/search?q=refunds');
  assert.ok(hasTestId(r.text, 'search-result-cash-handling-policy-step-2'));
});

test('search: titles, several words, case, policy text is the current version, escaping', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_cara');

  // Subject title match.
  let r = await app.get('/search?q=Opening');
  assert.equal(attr(tagOf(r.text, 'search-result-opening-checklist'), 'data-title-match'), '1');

  // Every word must match; words can be split between the subject title and the step.
  r = await app.get('/search?q=ESPRESSO%20Tamp');
  assert.ok(hasTestId(r.text, 'search-result-espresso-basics-step-3'));
  assert.ok(!hasTestId(r.text, 'search-result-espresso-basics-step-1'));
  r = await app.get('/search?q=tamp%20allergen');
  assert.ok(hasTestId(r.text, 'search-empty'));

  // Markdown is stripped: "**18 g**" is found as "18 g".
  r = await app.get('/search?q=18%20g');
  assert.ok(hasTestId(r.text, 'search-result-espresso-basics-step-3'));

  // Food safety policy: the current version (v2) says 5 °C; version 1 said 8 °C.
  r = await app.get(`/search?q=${encodeURIComponent('5 °C')}`);
  assert.ok(hasTestId(r.text, 'search-result-food-safety-policy-step-3'));
  r = await app.get(`/search?q=${encodeURIComponent('8 °C')}`);
  assert.ok(!hasTestId(r.text, 'search-result-food-safety-policy'));
  // An unpublished working-copy edit isn't searchable until it's published.
  app.ctx.db.prepare("UPDATE step SET body = body || ' Zebra crossing.' WHERE id = 's_food_step1'").run();
  r = await app.get('/search?q=zebra');
  assert.ok(hasTestId(r.text, 'search-empty'));

  // Escaping and the empty query.
  r = await app.get(`/search?q=${encodeURIComponent('<script>alert(1)</script>')}`);
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes('<script>alert(1)'));
  assert.ok(r.text.includes('&lt;script&gt;'));
  r = await app.get('/search');
  assert.ok(hasTestId(r.text, 'search-hint'));
  assert.ok(hasTestId(r.text, 'search-form'));

  // Nav and the home page search box.
  r = await app.get('/');
  assert.ok(hasTestId(r.text, 'nav-search'));
  assert.ok(hasTestId(r.text, 'home-search'));
  assert.ok(!hasTestId(r.text, 'nav-reports'));
});

test('search: unit helpers', async (t) => {
  assert.equal(plainText('## Title\n\n- **bold** and *it* [link](https://x.y) ![alt](/a.png)\n1. `code`'), 'Title bold and it link alt code');
  const app = await specApp();
  t.after(() => app.close());
  const eli = m.getPerson(app.ctx, 'p_eli');
  const res = search(app.ctx, eli, 'grinder');
  assert.deepEqual(res.map((x) => x.subject.id).sort(), ['s_espresso', 's_opening']);
  assert.deepEqual(search(app.ctx, eli, '   '), []);
});

// ---------- reports ----------

test('reports: admins only, on the server', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  for (const who of ['p_ben', 'p_eli', 'p_fay']) {
    await app.signInAs(who);
    let r = await app.get('/reports');
    assert.equal(r.status, 403, who);
    assert.ok(!r.text.includes('report-completion'));
    r = await app.get('/reports/export.csv');
    assert.equal(r.status, 403, who);
    assert.ok(!r.text.includes('Cara Lin,'));
    r = await app.get('/');
    assert.ok(!hasTestId(r.text, 'nav-reports'));
  }
  app.clearCookie();
  const r = await app.get('/reports/export.csv');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/signin');
  await app.signInAs('p_ana');
  assert.ok(hasTestId((await app.get('/')).text, 'nav-reports'));
});

test('reports: completion rows by role, overdue list, verification due list', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  let r = await app.get('/reports');
  assert.deepEqual(rowAttrs(r.text, 'report-row-espresso-basics-all'), { completed: 1, total: 3 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-opening-checklist-barista'), { completed: 2, total: 3 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-opening-checklist-shift-lead'), { completed: 1, total: 1 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-opening-checklist-all'), { completed: 3, total: 4 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-barista'), { completed: 1, total: 3 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-shift-lead'), { completed: 1, total: 1 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-roaster'), { completed: 1, total: 1 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-no-role'), { completed: 0, total: 1 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-cash-handling-policy-shift-lead'), { completed: 0, total: 1 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-roasting-safety-roaster'), { completed: 1, total: 1 });
  assert.equal(byTestId(r.text, 'report-overdue-food-safety-policy-all'), '2');

  // Overdue: Ana and Dev on the Food safety policy.
  assert.ok(hasTestId(r.text, 'overdue-row-ana-ruiz-food-safety-policy'));
  assert.ok(hasTestId(r.text, 'overdue-row-dev-shah-food-safety-policy'));
  assert.equal((r.text.match(/data-testid="overdue-row-/g) || []).length, 2);
  // Verification due: only the Opening checklist (verified 188 days ago, every 180 days).
  assert.ok(hasTestId(r.text, 'verification-row-opening-checklist'));
  assert.equal(attr(tagOf(r.text, 'verification-row-opening-checklist'), 'data-due'), '2026-10-07');
  assert.equal((r.text.match(/data-testid="verification-row-/g) || []).length, 1);

  // Progress is the same everywhere (R2): Dev passes the quiz and Espresso basics goes to 2 of 3.
  await app.signInAs('p_dev');
  const answers = { q_q_espresso_1: '1', q_q_espresso_2: '1', q_q_espresso_3: '0', q_q_espresso_4: '1', q_q_espresso_5: '0' };
  const sub = await app.post('/subjects/s_espresso/quiz', answers);
  assert.equal(sub.status, 303);
  await app.signInAs('p_ana');
  r = await app.get('/reports');
  assert.deepEqual(rowAttrs(r.text, 'report-row-espresso-basics-barista'), { completed: 2, total: 3 });

  // Moving the clock: on Oct 27 Eli's Espresso basics and Food safety are overdue too.
  await app.post('/dev/clock', { action: 'jump', date: '2026-10-27' });
  r = await app.get('/reports');
  assert.ok(hasTestId(r.text, 'overdue-row-eli-moss-espresso-basics'));
  assert.ok(hasTestId(r.text, 'overdue-row-eli-moss-food-safety-policy'));
});

test('reports: deactivated people and archived subjects drop out of current reports; records stay', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  app.ctx.db.prepare("UPDATE person SET active = 0 WHERE id = 'p_dev'").run();
  let r = await app.post('/editor/s_cash/status', { action: 'archive' });
  assert.equal(r.status, 303);

  r = await app.get('/reports');
  assert.deepEqual(rowAttrs(r.text, 'report-row-espresso-basics-barista'), { completed: 1, total: 2 });
  assert.deepEqual(rowAttrs(r.text, 'report-row-food-safety-policy-all'), { completed: 3, total: 5 });
  assert.ok(!hasTestId(r.text, 'report-row-cash-handling-policy-all'));
  assert.ok(!hasTestId(r.text, 'overdue-row-dev-shah-food-safety-policy'));

  let { records } = await csv(app);
  assert.equal(records.length, 11);
  assert.ok(!records.some((x) => x.Person.startsWith('Dev Shah')));
  assert.ok(!records.some((x) => x.Subject === 'Cash handling policy'));

  ({ records } = await csv(app, '?include_inactive=1'));
  assert.equal(records.length, 15);
  assert.equal(find(records, 'Dev Shah (inactive)', 'Food safety policy').Status, 'Overdue');
  const cash = find(records, 'Ben Ortiz', 'Cash handling policy');
  assert.equal(cash.Status, 'Needs signature (archived)');
  assert.equal(cash['Signed version'], '2');
});

// ---------- export filters ----------

test('export: filters for subject, role and date range', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');

  let { records } = await csv(app, '?subject=s_espresso');
  assert.deepEqual(records.map((x) => x.Person), ['Cara Lin', 'Dev Shah', 'Eli Moss']);

  ({ records } = await csv(app, '?role=r_barista'));
  assert.equal(records.length, 9); // Cara, Dev, Eli × Espresso basics, Opening checklist, Food safety
  assert.ok(records.every((x) => x.Role === 'Barista'));

  ({ records } = await csv(app, '?role=r_barista&subject=s_food'));
  assert.deepEqual(records.map((x) => x.Person), ['Cara Lin', 'Dev Shah', 'Eli Moss']);

  // Assigned between Mon Oct 12 and today: Eli's three subjects.
  ({ records } = await csv(app, '?from=2026-10-12&to=2026-10-15'));
  assert.deepEqual(records.map((x) => `${x.Person}|${x.Subject}`), [
    'Eli Moss|Espresso basics', 'Eli Moss|Food safety policy', 'Eli Moss|Opening checklist']);

  // Due on or before Sep 30: the Food safety assignments of Sep 1, the old Opening checklist ones and Roasting safety.
  ({ records } = await csv(app, '?date_field=due&to=2026-09-30'));
  assert.equal(records.length, 9);

  // Completed in October: only Cara's Espresso basics.
  ({ records } = await csv(app, '?date_field=completed&from=2026-10-01&to=2026-10-31'));
  assert.deepEqual(records.map((x) => `${x.Person}|${x.Subject}`), ['Cara Lin|Espresso basics']);

  // The export form posts these field names.
  const page = (await app.get('/reports')).text;
  for (const id of ['csv-export-form', 'export-subject', 'export-role', 'export-from', 'export-to', 'export-date-field', 'export-include-inactive', 'csv-export-submit']) {
    assert.ok(hasTestId(page, id), id);
  }

  // Bad filters are refused.
  for (const q of ['?from=2026-13-01', '?from=2026-10-15&to=2026-10-01', '?subject=nope', '?role=nope', '?date_field=signed']) {
    const r = await app.get(`/reports/export.csv${q}`);
    assert.equal(r.status, 400, q);
  }

  // Every export is recorded in the event log.
  const n = app.ctx.db.prepare("SELECT COUNT(*) AS n FROM event WHERE type = 'report.exported'").get().n;
  assert.equal(n, 6);
});

test('export: CSV quoting and spreadsheet formula injection', async (t) => {
  const app = await specApp();
  t.after(() => app.close());
  app.ctx.db.prepare(`UPDATE person SET name = '=HYPERLINK("http://x")' WHERE id = 'p_eli'`).run();
  app.ctx.db.prepare("UPDATE subject SET title = 'Espresso, \"basics\"' WHERE id = 's_espresso'").run();
  await app.signInAs('p_ana');
  const { r, records } = await csv(app, '?subject=s_espresso');
  assert.ok(r.text.startsWith('Person,Role,')); // fetch's text() drops the byte-order mark
  // The raw bytes start with the UTF-8 byte-order mark.
  const signin = await fetch(`${app.base}/dev/sign-in-as`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'person_id=p_ana',
  });
  const cookie = /tm_pid=[^;]*/.exec(signin.headers.get('set-cookie'))[0];
  const raw = Buffer.from(await (await fetch(`${app.base}/reports/export.csv`, { headers: { cookie } })).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(r.text.includes('\r\n'));
  assert.equal(records.length, 3);
  assert.ok(records.every((x) => x.Subject === 'Espresso, "basics"'));
  assert.ok(records.some((x) => x.Person === `'=HYPERLINK("http://x")`));

  assert.equal(reports.csvCell('+1'), "'+1");
  assert.equal(reports.csvCell('a,b'), '"a,b"');
  assert.equal(reports.csvCell(null), '');
  assert.deepEqual(reports.parseCsv('a,"b,""c"""\r\n1,2\r\n'), [['a', 'b,"c"'], ['1', '2']]);
});

// ---------- completed at (section 6 engine) ----------

test('progress: completedAt is when the last requirement was met', () => {
  const base = { kind: 'process', steps: [{ id: 'a' }, { id: 'b' }], today: '2026-10-15', dueOn: '2026-10-20' };
  let p = computeProgress({ ...base, reads: [{ step_id: 'a', read_at: '2026-10-01T10:00:00Z' }, { step_id: 'b', read_at: '2026-10-02T10:00:00Z' }] });
  assert.equal(p.completedAt, '2026-10-02T10:00:00Z');
  p = computeProgress({
    ...base, hasQuiz: true,
    reads: [{ step_id: 'a', read_at: '2026-10-01T10:00:00Z' }, { step_id: 'b', read_at: '2026-10-02T10:00:00Z' }],
    attempts: [{ at: '2026-10-03T10:00:00Z', score_percent: 60, passed: 0 }, { at: '2026-10-04T10:00:00Z', score_percent: 80, passed: 1 }],
  });
  assert.equal(p.completedAt, '2026-10-04T10:00:00Z');
  p = computeProgress({ ...base, reads: [{ step_id: 'a', read_at: '2026-10-01T10:00:00Z' }] });
  assert.equal(p.completedAt, null);
  // Policy re-signed after a version that requires it: completed when the new signature was made.
  p = computeProgress({
    kind: 'policy', version: 3, steps: [{ id: 'a' }], reads: [{ step_id: 'a', read_at: '2026-01-01T10:00:00Z' }],
    signatures: [{ version: 2, signed_at: '2026-01-02T10:00:00Z' }, { version: 3, signed_at: '2026-10-10T10:00:00Z' }],
    policyVersions: [{ version: 1, requires_resign: 1 }, { version: 3, requires_resign: 1 }], today: '2026-10-15',
  });
  assert.equal(p.status, 'Completed');
  assert.equal(p.completedAt, '2026-10-10T10:00:00Z');
  assert.equal(p.signedVersion, 3);
});
