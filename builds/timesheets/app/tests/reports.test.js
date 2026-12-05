'use strict';
// Phase 4: Reports (section 9, screen 4) and the exports (section 12).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, alertText } = require('./helpers');
const { addDays, fmtDateShort } = require('../src/time');
const R = require('../src/reports');

let t;
let monday; // current week (seed: clock is Tuesday 09:00)
let lastMonday;
let today;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.close(); });
test.beforeEach(async () => {
  const r = await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(r.status, 303);
  monday = t.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
  lastMonday = addDays(monday, -7);
  today = addDays(monday, 1);
});

const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function row(html, group) {
  const m = new RegExp(`<tr data-group="${group}">([\\s\\S]*?)</tr>`).exec(html);
  return m ? m[1] : null;
}
function cell(rowHtml, testid) {
  const m = new RegExp(`data-testid="${testid}">([\\s\\S]*?)</td>`).exec(rowHtml || '');
  return m ? unescape(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : null;
}
/** Minimal CSV parser for the tests (quoted fields, CRLF rows). */
function parseCsv(text) {
  const rows = [];
  let rowv = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rowv.push(field); field = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { rowv.push(field); rows.push(rowv); rowv = []; field = ''; }
    else field += c;
  }
  if (field || rowv.length) { rowv.push(field); rows.push(rowv); }
  return rows;
}

// ---------- Phase 4 acceptance checks ----------

test('acceptance 3: Reports by client for the last 30 days shows Acme Corp\'s value from approved and submitted hours, separately', async () => {
  const dana = await t.login('person_dana');
  const page = await t.request('GET', '/reports?group=client', { cookie: dana });
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Reports<\/h1>/);
  // Default range: the last 30 days, today included.
  assert.match(page.text, new RegExp(`name="from" value="${addDays(today, -29)}"`));
  assert.match(page.text, new RegExp(`name="to" value="${today}"`));
  const acme = row(page.text, 'client_acme');
  assert.ok(acme, 'Acme Corp row');
  assert.match(acme, /Acme Corp/);
  assert.equal(cell(acme, 'hours'), '96.00 h 96:00');
  assert.equal(cell(acme, 'billable-hours'), '96.00 h');
  assert.equal(cell(acme, 'value'), '$14,400.00');
  assert.equal(cell(acme, 'approved'), '94.00 h $14,100.00');
  assert.equal(cell(acme, 'submitted'), '2.00 h $300.00');
  const bluebird = row(page.text, 'client_bluebird');
  assert.equal(cell(bluebird, 'value'), '$3,150.00');
  assert.equal(cell(bluebird, 'approved'), '16.00 h $2,240.00');
  assert.equal(cell(bluebird, 'submitted'), '6.50 h $910.00');
  const internal = row(page.text, 'internal');
  assert.equal(cell(internal, 'hours'), '39.50 h 39:30');
  assert.equal(cell(internal, 'billable-hours'), '0.00 h');
  assert.equal(cell(internal, 'value'), '—');
  const total = row(page.text, 'total');
  assert.equal(cell(total, 'hours'), '158.00 h 158:00');
  assert.equal(cell(total, 'value'), '$17,550.00');
  assert.match(page.text, /Not counted: 9\.00 h in drafts in this range\./);
  assert.match(page.text, /href="\/reports\/export\.csv\?from=[^"]+group=client"/);

  // The same through JSON.
  const j = await t.request('GET', '/reports?group=client', { cookie: dana, headers: { accept: 'application/json' } });
  const acmeJson = j.json().rows.find((r) => r.key === 'client_acme');
  assert.deepEqual(acmeJson.approved, { minutes: 94 * 60, billable_minutes: 94 * 60, value_cents: 1410000 });
  assert.deepEqual(acmeJson.submitted, { minutes: 120, billable_minutes: 120, value_cents: 30000 });
});

test('acceptance 4: the approved-hours export for Acme Corp has only approved entries, with rate and value, and none of Jo\'s submitted week', async () => {
  const dana = await t.login('person_dana');
  const page = await t.request('GET', '/reports', { cookie: dana });
  assert.match(page.text, /Exports for invoicing/);
  assert.match(page.text, /formaction="\/exports\/approved\.csv"/);
  assert.match(page.text, /formaction="\/exports\/submitted\.csv"/);

  const from = addDays(today, -29);
  const r = await t.request('GET', `/exports/approved.csv?from=${from}&to=${today}&client_id=client_acme`, { cookie: dana });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.match(r.headers.get('content-disposition'), new RegExp(`attachment; filename="approved-hours_acme-corp_${from}_to_${today}\\.csv"`));
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], ['Date', 'Client', 'Project', 'Person', 'Hours', 'Note', 'Rate', 'Value']);
  const data = rows.slice(1);
  assert.equal(data.length, 13, "Lee 5 + Jo 3 (Sep 28 week) + Lee 5 (Oct 5 week) Website redesign entries");
  assert.ok(data.every((d) => d[1] === 'Acme Corp' && d[2] === 'Website redesign' && d[6] === '150.00'));
  const hours = data.reduce((a, d) => a + Number(d[4]), 0);
  assert.equal(hours, 94);
  const value = data.reduce((a, d) => a + Number(d[7]), 0);
  assert.equal(value, 14100);
  assert.ok(data.some((d) => d[3] === 'Lee Park' && d[5] === 'Homepage wireframes' && d[4] === '7.50' && d[7] === '1125.00'));
  // Jo's submitted week of Oct 5 (2 h "Stakeholder call" on Thursday) is not in it.
  assert.ok(!data.some((d) => d[5] === 'Stakeholder call'));
  assert.ok(!data.some((d) => d[3] === 'Jo Park' && d[0] >= lastMonday));
  // Drafts are not in it either.
  assert.ok(!data.some((d) => d[0] >= monday));
});

// ---------- exports ----------

test('submitted-but-unapproved export lists Jo\'s week of Oct 5 so finance can chase it', async () => {
  const dana = await t.login('person_dana');
  const from = addDays(today, -29);
  const all = await t.request('GET', `/exports/submitted.csv?from=${from}&to=${today}&client_id=all`, { cookie: dana });
  assert.equal(all.status, 200);
  const rows = parseCsv(all.text);
  assert.deepEqual(rows[0], ['Week start', 'Week end', 'Person', 'Email', 'Submitted', 'Approver', 'Approver email', 'Hours', 'Billable hours', 'Billable value', 'Note']);
  assert.equal(rows.length, 2);
  const jo = rows[1];
  assert.equal(jo[0], lastMonday);
  assert.equal(jo[1], addDays(lastMonday, 6));
  assert.equal(jo[2], 'Jo Park');
  assert.equal(jo[3], 'jo@fernway.example');
  assert.equal(jo[5], 'Maya Chen');
  assert.equal(jo[7], '38.00');
  assert.equal(jo[8], '8.50');
  assert.equal(jo[9], '1210.00'); // 2 h × $150 + 6.5 h × $140
  // For one client the hours are that client's.
  const acme = parseCsv((await t.request('GET', `/exports/submitted.csv?from=${from}&to=${today}&client_id=client_acme`, { cookie: dana })).text);
  assert.equal(acme.length, 2);
  assert.equal(acme[1][7], '2.00');
  // Not in the approved export; once approved, it moves to the approved export.
  const maya = await t.login('person_maya');
  const version = t.db.prepare("SELECT version FROM week WHERE id = 'week_jo_p'").get().version;
  assert.equal((await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version } })).status, 303);
  const after = parseCsv((await t.request('GET', `/exports/submitted.csv?from=${from}&to=${today}&client_id=all`, { cookie: dana })).text);
  assert.equal(after.length, 1, 'only the header');
  const approved = parseCsv((await t.request('GET', `/exports/approved.csv?from=${from}&to=${today}&client_id=client_acme`, { cookie: dana })).text);
  assert.ok(approved.some((d) => d[5] === 'Stakeholder call' && d[7] === '300.00'));
  // Empty submitted weeks (with a note) appear when exporting all clients.
  const ben = await t.login('person_ben');
  assert.equal((await t.request('POST', `/week/${lastMonday}/submit`, { cookie: ben, form: { empty_note: 'On leave' } })).status, 303);
  const withBen = parseCsv((await t.request('GET', `/exports/submitted.csv?from=${from}&to=${today}&client_id=all`, { cookie: dana })).text);
  assert.equal(withBen.length, 2);
  assert.equal(withBen[1][2], 'Ben Cho');
  assert.equal(withBen[1][5], 'Sam Okafor');
  assert.equal(withBen[1][10], 'On leave');
  const acmeOnly = parseCsv((await t.request('GET', `/exports/submitted.csv?from=${from}&to=${today}&client_id=client_acme`, { cookie: dana })).text);
  assert.equal(acmeOnly.length, 1);
});

test('rates: after the Website redesign rate changes to $160, approved hours stay at $150 in exports and reports; submitted show $160', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/projects/project_website', { cookie: dana, json: { rate: '160.00' } });
  assert.equal(r.status, 200, r.text);
  const from = addDays(today, -29);
  const rows = parseCsv((await t.request('GET', `/exports/approved.csv?from=${from}&to=${today}&client_id=client_acme`, { cookie: dana })).text).slice(1);
  assert.ok(rows.every((d) => d[6] === '150.00'));
  const page = await t.request('GET', '/reports?group=client', { cookie: dana });
  const acme = row(page.text, 'client_acme');
  assert.equal(cell(acme, 'approved'), '94.00 h $14,100.00');
  assert.equal(cell(acme, 'submitted'), '2.00 h $320.00');
  assert.equal(cell(acme, 'value'), '$14,420.00');
});

test('exports: admins only; a client and valid dates are required; errors are shown on the page and in JSON', async () => {
  const maya = await t.login('person_maya');
  const forbidden = await t.request('GET', `/exports/approved.csv?client_id=all`, { cookie: maya });
  assert.equal(forbidden.status, 403);
  assert.equal(alertText(forbidden.text), 'Only admins can download the invoicing exports.');
  const forbiddenJson = await t.request('GET', `/exports/submitted.csv?client_id=all`, { cookie: maya, headers: { accept: 'application/json' } });
  assert.equal(forbiddenJson.status, 403);
  assert.equal(forbiddenJson.json().error, 'Only admins can download the invoicing exports.');
  const page = await t.request('GET', '/reports', { cookie: maya });
  assert.doesNotMatch(page.text, /Exports for invoicing/);

  const dana = await t.login('person_dana');
  const noClient = await t.request('GET', `/exports/approved.csv?from=${today}&to=${today}`, { cookie: dana });
  assert.equal(noClient.status, 400);
  assert.equal(alertText(noClient.text), 'Choose a client for the export (or All clients).');
  assert.match(noClient.text, /<h1>Reports<\/h1>/);
  const badClient = await t.request('GET', `/exports/approved.csv?client_id=client_nope`, { cookie: dana });
  assert.equal(badClient.status, 400);
  assert.equal(alertText(badClient.text), 'Choose a client from the list.');
  const backwards = await t.request('GET', `/exports/approved.csv?from=${today}&to=${addDays(today, -1)}&client_id=all`, { cookie: dana, headers: { accept: 'application/json' } });
  assert.equal(backwards.status, 400);
  assert.equal(backwards.json().error, 'The start date must be on or before the end date.');
  const signedOut = await t.request('GET', '/exports/approved.csv?client_id=all');
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.location, '/signin');

  // JSON export.
  const j = await t.request('GET', `/exports/approved.csv?client_id=client_bluebird&from=${addDays(today, -29)}&to=${today}`, { cookie: dana, headers: { accept: 'application/json' } });
  assert.equal(j.status, 200);
  assert.equal(j.json().entries.length, 3);
  assert.ok(j.json().entries.every((e) => e.rate_cents === 14000));
});

test('exports: the date range filters by entry date; Internal and All clients work', async () => {
  const dana = await t.login('person_dana');
  // Only the week of Sep 28 (two weeks ago).
  const from = addDays(monday, -14), to = addDays(monday, -8);
  const all = parseCsv((await t.request('GET', `/exports/approved.csv?from=${from}&to=${to}&client_id=all`, { cookie: dana })).text).slice(1);
  assert.equal(all.reduce((a, d) => a + Number(d[4]), 0), 80);
  const internal = parseCsv((await t.request('GET', `/exports/approved.csv?from=${from}&to=${to}&client_id=internal`, { cookie: dana })).text).slice(1);
  assert.equal(internal.reduce((a, d) => a + Number(d[4]), 0), 6);
  assert.ok(internal.every((d) => d[1] === 'Internal' && d[6] === '' && d[7] === ''), 'non-billable: no rate or value');
  const oneDay = parseCsv((await t.request('GET', `/exports/approved.csv?from=${from}&to=${from}&client_id=client_acme`, { cookie: dana })).text).slice(1);
  assert.deepEqual(oneDay.map((d) => [d[3], d[4]]).sort(), [['Jo Park', '8.00'], ['Lee Park', '7.50']]);
});

test('CSV: notes with commas, quotes, new lines and formula characters are escaped', async () => {
  t.db.prepare("UPDATE entry SET note = ? WHERE id = 'week_lee_p_e1'").run('=HYPERLINK("http://x"), "quoted"\nline two');
  const dana = await t.login('person_dana');
  const text = (await t.request('GET', `/exports/approved.csv?from=${addDays(today, -29)}&to=${today}&client_id=client_acme`, { cookie: dana })).text;
  assert.match(text, /"'=HYPERLINK\(""http:\/\/x""\), ""quoted""\nline two"/);
  const rows = parseCsv(text);
  assert.ok(rows.some((d) => d[5] === `'=HYPERLINK("http://x"), "quoted"\nline two`));
  assert.equal(R.csvField('+1'), "'+1");
  assert.equal(R.csvField('-2'), "'-2");
  assert.equal(R.csvField('@x'), "'@x");
  assert.equal(R.csvField('a,b'), '"a,b"');
  assert.equal(R.csvField(null), '');
  assert.equal(R.csvField('7.50'), '7.50');
});

// ---------- reports ----------

test('reports: group by project and by person, with h:mm', async () => {
  const dana = await t.login('person_dana');
  const byProject = await t.request('GET', `/reports?group=project&from=${addDays(today, -29)}&to=${today}`, { cookie: dana });
  const web = row(byProject.text, 'project_website');
  assert.match(web, /Acme Corp · Website redesign/);
  assert.equal(cell(web, 'value'), '$14,400.00');
  assert.equal(cell(row(byProject.text, 'project_admin'), 'hours'), '39.50 h 39:30');
  const byPerson = await t.request('GET', `/reports?group=person&from=${addDays(today, -29)}&to=${today}`, { cookie: dana });
  assert.equal(cell(row(byPerson.text, 'person_lee'), 'hours'), '80.00 h 80:00');
  assert.equal(cell(row(byPerson.text, 'person_lee'), 'approved'), '80.00 h $11,100.00');
  assert.equal(cell(row(byPerson.text, 'person_jo'), 'hours'), '78.00 h 78:00');
  assert.equal(cell(row(byPerson.text, 'person_jo'), 'submitted'), '38.00 h $1,210.00');
  assert.equal(row(byPerson.text, 'person_ben'), null, 'no submitted or approved hours');
  // Quick ranges.
  assert.match(byPerson.text, /Last 30 days<\/a>/);
  assert.match(byPerson.text, new RegExp(`href="/reports\\?from=${lastMonday}&amp;to=${addDays(lastMonday, 6)}&amp;group=person">Last week`));
  const lastWeek = await t.request('GET', `/reports?from=${lastMonday}&to=${addDays(lastMonday, 6)}&group=client`, { cookie: dana });
  assert.equal(cell(row(lastWeek.text, 'client_acme'), 'hours'), '38.00 h 38:00');
  assert.match(lastWeek.text, new RegExp(`By client, ${fmtDateShort(lastMonday)} to ${fmtDateShort(addDays(lastMonday, 6))}`));
});

test('reports: R7 visibility for members, managers and project owners', async () => {
  const q = `/reports?group=person&from=${addDays(today, -29)}&to=${today}`;
  const lee = await t.login('person_lee');
  const leePage = await t.request('GET', q, { cookie: lee });
  assert.ok(row(leePage.text, 'person_lee'));
  assert.equal(row(leePage.text, 'person_jo'), null);
  // Maya manages Jo and Lee and owns Website redesign.
  const maya = await t.login('person_maya');
  const mayaPage = await t.request('GET', q, { cookie: maya });
  assert.equal(cell(row(mayaPage.text, 'person_jo'), 'hours'), '78.00 h 78:00');
  assert.ok(row(mayaPage.text, 'person_lee'));
  // Sam owns Brand refresh: he sees Jo's Brand refresh hours only (Jo is not his report).
  const sam = await t.login('person_sam');
  const samPage = await t.request('GET', q, { cookie: sam });
  assert.equal(cell(row(samPage.text, 'person_jo'), 'hours'), '22.50 h 22:30');
  assert.equal(row(samPage.text, 'person_lee'), null);
  // Ben has nothing submitted or approved.
  const ben = await t.login('person_ben');
  const benPage = await t.request('GET', q, { cookie: ben });
  assert.match(benPage.text, /No submitted or approved hours in this range\./);
  assert.match(benPage.text, /Your own hours, your direct reports/);
});

test('reports: invalid input is refused with a clear message on the page and in JSON', async () => {
  const lee = await t.login('person_lee');
  const bad = await t.request('GET', '/reports?from=2026-13-01', { cookie: lee });
  assert.equal(bad.status, 400);
  assert.equal(alertText(bad.text), 'Enter the start date as YYYY-MM-DD.');
  assert.match(bad.text, /name="from" value="2026-13-01"/, 'keeps what was typed');
  const backwards = await t.request('GET', `/reports?from=${today}&to=${addDays(today, -1)}`, { cookie: lee });
  assert.equal(backwards.status, 400);
  assert.equal(alertText(backwards.text), 'The start date must be on or before the end date.');
  const group = await t.request('GET', '/reports?group=team', { cookie: lee, headers: { accept: 'application/json' } });
  assert.equal(group.status, 400);
  assert.equal(group.json().error, 'Group by client, project or person.');
  const csv = await t.request('GET', '/reports/export.csv?group=team', { cookie: lee });
  assert.equal(csv.status, 400);
});

test('reports: Export CSV of the report, with a total row', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('GET', `/reports/export.csv?from=${addDays(today, -29)}&to=${today}&group=client`, { cookie: dana });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/csv/);
  assert.match(r.headers.get('content-disposition'), /report_by_client_/);
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], ['Client', 'Hours', 'Hours (h:mm)', 'Billable hours', 'Billable value', 'Approved hours', 'Approved value', 'Submitted hours', 'Submitted value']);
  assert.deepEqual(rows[1], ['Acme Corp', '96.00', '96:00', '96.00', '14400.00', '94.00', '14100.00', '2.00', '300.00']);
  assert.deepEqual(rows[2], ['Bluebird', '22.50', '22:30', '22.50', '3150.00', '16.00', '2240.00', '6.50', '910.00']);
  assert.deepEqual(rows[3], ['Internal (no client)', '39.50', '39:30', '0.00', '', '10.00', '', '29.50', '']);
  assert.equal(rows[4][0], 'Total');
  assert.equal(rows[4][4], '17550.00');
  // A member's CSV contains only what they can see.
  const lee = await t.login('person_lee');
  const leeRows = parseCsv((await t.request('GET', `/reports/export.csv?from=${addDays(today, -29)}&to=${today}&group=person`, { cookie: lee })).text);
  assert.deepEqual(leeRows.map((x) => x[0]), ['Person', 'Lee Park', 'Total']);
});

test('reports: admin preview lists submitted, not yet approved weeks; the nav has Reports for everyone', async () => {
  const dana = await t.login('person_dana');
  const page = await t.request('GET', '/reports?client_id=client_acme', { cookie: dana });
  assert.match(page.text, /data-testid="approved-count">13 approved entries</);
  assert.match(page.text, /Submitted, not yet approved \(1\)/);
  assert.match(page.text, /<tr data-week="week_jo_p">/);
  const jo = await t.login('person_jo');
  const home = await t.request('GET', '/', { cookie: jo });
  assert.match(home.text, /<a href="\/reports">Reports<\/a>/);
});

test('reports: presets helper covers month and year ends', () => {
  const p = Object.fromEntries(R.presets('2026-12-15').map((x) => [x.key, x]));
  assert.deepEqual([p.this_month.from, p.this_month.to], ['2026-12-01', '2026-12-31']);
  assert.deepEqual([p.last_month.from, p.last_month.to], ['2026-11-01', '2026-11-30']);
  assert.deepEqual([p.last30.from, p.last30.to], ['2026-11-16', '2026-12-15']);
  assert.deepEqual([p.this_week.from, p.this_week.to], ['2026-12-14', '2026-12-20']);
  const jan = Object.fromEntries(R.presets('2026-01-05').map((x) => [x.key, x]));
  assert.deepEqual([jan.last_month.from, jan.last_month.to], ['2025-12-01', '2025-12-31']);
});
