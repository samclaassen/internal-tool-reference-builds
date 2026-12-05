'use strict';
// Phase 4 acceptance checks (section 16) and the rules behind them, over HTTP:
// Insights (section 10, screen 7), Export CSV (screen 8), Pause and Resume (R15).
// No real network: Slack is never configured here, and fetch is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client } = require('../testlib/helpers');
const { DOMAIN_TABLES } = require('../src/db');

const E = (n) => `${n}@tidewater.example`;
const PD = 'product-daily';
const LW = 'leadership-weekly';
const SECRET = 'test-cron-secret';

let srv;
test.before(async () => { srv = await startApp({ cronSecret: SECRET }); });
test.after(async () => { await srv.close(); });

async function reset() {
  const r = await client(srv.base).post('/dev/reset', { form: {} });
  assert.equal(r.status, 303);
}
async function as(name) {
  const c = client(srv.base);
  const r = await c.signInAs(E(name));
  assert.equal(r.status, 303, `sign in as ${name}`);
  return c;
}
async function setClock(value) {
  const r = await client(srv.base).post('/dev/clock', { form: { value } });
  assert.equal(r.status, 303);
}
async function runJob() {
  const r = await client(srv.base).post('/dev/run-job', { json: {} });
  assert.equal(r.status, 200);
  return r.data;
}
function byTestId(htmlText, id) {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`<(\\w+)[^>]*data-testid="${esc}"[^>]*>([\\s\\S]*?)</\\1>`).exec(htmlText);
  if (!m) return null;
  return m[2].replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
const db = () => srv.app.db;
const outbox = () => db().prepare('SELECT * FROM notification ORDER BY created_at, rowid').all();
const checkIn = (standupName, email, date) => db().prepare(`SELECT c.* FROM check_in c JOIN person p ON p.id = c.person_id
  JOIN standup s ON s.id = c.standup_id WHERE s.name = ? AND p.email = ? AND c.report_date = ?`).get(standupName, email, date);
const standupRow = (name) => db().prepare('SELECT * FROM standup WHERE name = ?').get(name);

// Minimal RFC 4180 parser (quoted fields may hold commas, quotes, line breaks).
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let i = 0;
  let quoted = false;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 2; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function csvObjects(text) {
  const [header, ...rest] = parseCsv(text);
  return { header, rows: rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))) };
}

function snapshot() {
  const out = {};
  for (const t of DOMAIN_TABLES) out[t] = db().prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
  return JSON.stringify(out);
}

test('check 1: Sam\'s Insights for Product daily opens on Wed 30 Sep – Tue 13 Oct with the worked example', async () => {
  await reset();
  const sam = await as('sam');
  const page = await sam.page(`/standups/${PD}/insights`);
  assert.equal(page.status, 200);
  assert.equal(byTestId(page.text, 'insights-range'), 'Wed 30 Sep – Tue 13 Oct');
  assert.match(page.text, /<input type="date" id="in-from" name="from" value="2026-09-30" data-testid="insights-from">/);
  assert.match(page.text, /<input type="date" id="in-to" name="to" value="2026-10-13" data-testid="insights-to">/);
  const expected = [
    ['Sam Okafor', '7', '0', '0', '0', '7 of 7 (100%)'],
    ['Ben Cho', '5', '1', '1', '0', '6 of 7 (86%)'],
    ['Lee Park', '5', '2', '0', '0', '7 of 7 (100%)'],
    ['Maya Chen', '6', '1', '0', '0', '7 of 7 (100%)'],
    ['Jo Park', '3', '1', '3', '0', '4 of 7 (57%)'],
    ['Priya Nair', '6', '1', '0', '0', '7 of 7 (100%)'],
    ['Tom Bennett', '4', '0', '1', '2', '4 of 5 (80%)'],
  ];
  for (const [name, ...vals] of expected) {
    assert.deepEqual(['on-time', 'late', 'missed', 'away', 'reported'].map((c) => byTestId(page.text, `insights-${c}-${name}`)), vals, name);
    assert.equal(byTestId(page.text, `insights-removed-${name}`), null);
  }
  assert.deepEqual(['on-time', 'late', 'missed', 'away', 'reported'].map((c) => byTestId(page.text, `insights-team-${c}`)), ['36', '6', '5', '2', '42 of 47 (89%)']);
  assert.equal(byTestId(page.text, 'insights-team-name'), 'Team');
  // Seven people, no Dana (she doesn't report) and no Leadership weekly data.
  assert.equal((page.text.match(/data-testid="insights-row-(?!team)/g) || []).length, 7);
  // Export link for the same range.
  assert.match(page.text, /href="\/standups\/[^"]+\/export\?from=2026-09-30&amp;to=2026-10-13"[^>]*data-testid="insights-export"/);
  assert.equal(byTestId(page.text, 'insights-export'), 'Export CSV');

  const api = await sam.get(`/api/standups/${PD}/insights`);
  assert.equal(api.status, 200);
  assert.equal(api.data.from, '2026-09-30');
  assert.equal(api.data.to, '2026-10-13');
  assert.equal(api.data.team.reported_text, '42 of 47 (89%)');
  assert.equal(api.data.rows.length, 7);
  assert.equal(api.data.range_label, 'Wed 30 Sep – Tue 13 Oct');
  assert.equal(api.data.filename, 'product-daily-2026-09-30-to-2026-10-13.csv');
});

test('check 2: range Mon 5 – Wed 14 Oct reads Sam 8 of 8, Jo 4 of 7, Ben 6 of 7 and team 45 of 50 (90%)', async () => {
  await reset();
  const sam = await as('sam');
  const page = await sam.page(`/standups/${PD}/insights?from=2026-10-05&to=2026-10-14`);
  assert.equal(page.status, 200);
  assert.equal(byTestId(page.text, 'insights-range'), 'Mon 5 – Wed 14 Oct');
  assert.equal(byTestId(page.text, 'insights-reported-Sam Okafor'), '8 of 8 (100%)');
  assert.equal(byTestId(page.text, 'insights-reported-Jo Park'), '4 of 7 (57%)');
  assert.equal(byTestId(page.text, 'insights-reported-Ben Cho'), '6 of 7 (86%)');
  assert.equal(byTestId(page.text, 'insights-away-Tom Bennett'), '3');
  assert.equal(byTestId(page.text, 'insights-team-reported'), '45 of 50 (90%)');
  assert.match(page.text, /export\?from=2026-10-05&amp;to=2026-10-14/);
});

test('check 3: only managers of the standup and admins can open Insights or export (R1, R2)', async () => {
  await reset();
  const ben = await as('ben');
  const page = await ben.page(`/standups/${PD}/insights`);
  assert.equal(page.status, 403);
  assert.equal(byTestId(page.text, 'error-message'), 'Only managers of Product daily and admins can see insights.');
  assert.doesNotMatch(page.text, /insights-table/);
  const api = await ben.get(`/api/standups/${PD}/insights`);
  assert.equal(api.status, 403);
  assert.deepEqual(api.data, { error: 'Only managers of Product daily and admins can see insights.' });

  const exp = await ben.get(`/standups/${PD}/export?from=2026-10-13&to=2026-10-14`);
  assert.equal(exp.status, 403);
  assert.equal(byTestId(exp.text, 'error-message'), 'Only managers of Product daily and admins can export reports.');
  assert.doesNotMatch(exp.text, /standup,report_date/);
  const expJson = await ben.get(`/api/standups/${PD}/export`);
  assert.equal(expJson.status, 403);
  assert.deepEqual(expJson.data, { error: 'Only managers of Product daily and admins can export reports.' });
  const expAccept = await ben.get(`/standups/${PD}/export.csv`, { accept: 'application/json' });
  assert.equal(expAccept.status, 403);
  assert.equal(expAccept.data.error, 'Only managers of Product daily and admins can export reports.');
  // Ben's Product daily feed and the Standups list have no Insights link.
  assert.doesNotMatch((await ben.page(`/standups/${PD}/feed`)).text, /feed-insights-link/);
  assert.doesNotMatch((await ben.page('/standups')).text, /standup-insights-/);

  // Sam is a member of Leadership weekly but not a manager.
  const sam = await as('sam');
  const lw = await sam.page(`/standups/${LW}/insights`);
  assert.equal(lw.status, 403);
  assert.equal(byTestId(lw.text, 'error-message'), 'Only managers of Leadership weekly and admins can see insights.');
  const lwExp = await sam.get(`/standups/${LW}/export`);
  assert.equal(lwExp.status, 403);
  assert.equal(byTestId(lwExp.text, 'error-message'), 'Only managers of Leadership weekly and admins can export reports.');
  // Sam manages Product daily: links are shown.
  assert.match((await sam.page(`/standups/${PD}/feed`)).text, /data-testid="feed-insights-link"/);
  assert.match((await sam.page(`/standups/${PD}/settings`)).text, /data-testid="settings-insights-link"/);
  assert.match((await sam.page('/standups')).text, /data-testid="standup-insights-Product daily"/);
  assert.doesNotMatch((await sam.page('/standups')).text, /data-testid="standup-insights-Leadership weekly"/);

  // Members-only standups don't exist for outsiders (R2 before R1): 404.
  const benLw = await ben.get(`/standups/${LW}/insights`);
  assert.equal(benLw.status, 404);
  assert.equal((await ben.get(`/standups/${LW}/export`)).status, 404);
  assert.deepEqual((await ben.get(`/api/standups/${LW}/export`)).data, { error: 'Not found' });

  // Admins (Ana is not a member of Leadership weekly) and managers (Dana) can.
  const ana = await as('ana');
  const anaLw = await ana.page(`/standups/${LW}/insights?from=2026-10-05&to=2026-10-12`);
  assert.equal(anaLw.status, 200);
  assert.equal(byTestId(anaLw.text, 'insights-reported-Maya Chen'), '1 of 2 (50%)');
  assert.equal(byTestId(anaLw.text, 'insights-team-reported'), '5 of 6 (83%)');
  assert.equal((await ana.get(`/standups/${PD}/export`)).status, 200);
  const dana = await as('dana');
  assert.equal((await dana.page(`/standups/${LW}/insights`)).status, 200);
  assert.equal((await dana.get(`/standups/${LW}/export`)).status, 200);

  // Not signed in.
  assert.equal((await client(srv.base).get(`/api/standups/${PD}/export`)).status, 401);
});

test('check 4: Export CSV for Tue 13 – Wed 14 Oct has a header and 40 rows', async () => {
  await reset();
  const sam = await as('sam');
  const res = await fetch(`${srv.base}/standups/${PD}/export?from=2026-10-13&to=2026-10-14`, { headers: { cookie: Object.entries(sam.jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="product-daily-2026-10-13-to-2026-10-14.csv"');
  const text = await res.text();
  const { header, rows } = csvObjects(text);
  assert.deepEqual(header, ['standup', 'report_date', 'person', 'email', 'schedule_zone', 'status', 'prompt_at', 'due_at', 'submitted_at', 'edited_at', 'question', 'answer']);
  assert.equal(rows.length, 40);

  const samBlocker = rows.find((r) => r.person === 'Sam Okafor' && r.report_date === '2026-10-14' && r.question === 'Anything blocking you?');
  assert.ok(samBlocker);
  assert.equal(samBlocker.status, 'on_time');
  assert.equal(samBlocker.submitted_at, '2026-10-14T13:50:00Z');
  assert.equal(samBlocker.answer, 'Blocked: Waiting on Apple review for the 4.2 build');
  assert.equal(samBlocker.standup, 'Product daily');
  assert.equal(samBlocker.email, 'sam@tidewater.example');
  assert.equal(samBlocker.schedule_zone, 'America/New_York');
  assert.equal(samBlocker.prompt_at, '2026-10-14T13:30:00Z');
  assert.equal(samBlocker.due_at, '2026-10-14T16:00:00Z');
  assert.equal(samBlocker.edited_at, '');

  const tom = rows.filter((r) => r.person === 'Tom Bennett');
  assert.equal(tom.length, 2);
  for (const r of tom) {
    assert.equal(r.status, 'away');
    assert.equal(r.question, '');
    assert.equal(r.answer, '');
    assert.equal(r.submitted_at, '');
  }
  // Jo's and Ben's open Wednesday check-ins: one empty row each, status open.
  for (const who of ['Jo Park', 'Ben Cho']) {
    const r = rows.filter((x) => x.person === who && x.report_date === '2026-10-14');
    assert.equal(r.length, 1);
    assert.equal(r[0].status, 'open');
    assert.equal(r[0].question, '');
  }
  // Order: report date, person name, question position.
  const order = rows.map((r) => `${r.report_date}|${r.person}`);
  const sorted = [...order].sort((a, b) => a.split('|')[0].localeCompare(b.split('|')[0]) || a.split('|')[1].localeCompare(b.split('|')[1]));
  assert.deepEqual(order, sorted);
  const jo13 = rows.filter((r) => r.person === 'Jo Park' && r.report_date === '2026-10-13');
  assert.deepEqual(jo13.map((r) => r.question), ['What did you get done since your last update?', 'What will you do today?', 'Anything blocking you?', "How's your workload?"]);
  assert.deepEqual(jo13.map((r) => r.answer), ['Fixed the login crash on Android 15', 'Start the offline sync spike', 'Blocked: Need staging database access from Ana', 'Heavy']);
  assert.equal(rows.find((r) => r.person === 'Priya Nair' && r.report_date === '2026-10-13' && r.question === 'Anything blocking you?').answer, 'Still blocked: API rate limit on the maps provider');
  // Lee has no Wednesday check-in yet, so no row; the webhook never appears.
  assert.equal(rows.filter((r) => r.person === 'Lee Park').length, 4);
  assert.doesNotMatch(text, /hooks\.slack\.com/);

  // The same CSV through the API path and the .csv alias.
  const api = await sam.get(`/api/standups/${PD}/export?from=2026-10-13&to=2026-10-14`);
  assert.equal(api.status, 200);
  assert.equal(api.text, text);
  assert.equal((await sam.get(`/standups/${PD}/export.csv?from=2026-10-13&to=2026-10-14`)).text, text);
});

test('export: commas, quotes and line breaks are quoted; edited_at and the Slack webhook', async () => {
  await reset();
  const sam = await as('sam');
  await sam.post(`/standups/${PD}/slack`, { form: { slack_webhook_url: 'https://hooks.slack.com/services/T0000/B0000/SECRETSECRET' } });
  const ben = await as('ben');
  const cid = checkIn('Product daily', E('ben'), '2026-10-14').id;
  const sub = await ben.post(`/checkins/${cid}/submit`, {
    json: { q1: 'Fixed "cart", checkout\nand totals', q2: 'Ship it', blocker_action: 'blocked', blocker_text: 'Need the empty cart design, from "Maya"', q4: '' },
  });
  assert.equal(sub.status, 200, sub.text);
  await setClock('2026-10-14T15:00');
  assert.equal((await ben.post(`/checkins/${cid}/edit`, { json: { q2: 'Ship it, then rest' } })).status, 200);
  const text = (await sam.get(`/standups/${PD}/export?from=2026-10-14&to=2026-10-14`)).text;
  assert.match(text, /,What did you get done since your last update\?,"Fixed ""cart"", checkout\nand totals"\r\n/);
  assert.match(text, /,"Blocked: Need the empty cart design, from ""Maya"""\r\n/);
  const { rows } = csvObjects(text);
  const benRows = rows.filter((r) => r.person === 'Ben Cho');
  assert.equal(benRows.length, 4);
  assert.equal(benRows[0].answer, 'Fixed "cart", checkout\nand totals');
  assert.equal(benRows[1].answer, 'Ship it, then rest');
  assert.equal(benRows[3].question, "How's your workload?");
  assert.equal(benRows[3].answer, '');
  assert.equal(benRows[0].edited_at, '2026-10-14T15:00:00Z');
  assert.equal(benRows[0].status, 'on_time');
  assert.doesNotMatch(text, /SECRETSECRET|hooks\.slack\.com/);
});

test('insights and export: range refusals use 400 with the exact message', async () => {
  await reset();
  const sam = await as('sam');
  const cases = [
    ['from=2026-10-14&to=2026-10-13', 'The end date is before the start date.'],
    ['from=2026-06-30&to=2026-09-30', 'A range can be at most 92 days.'],
    ['from=yesterday&to=2026-10-13', 'Pick the start and end dates as YYYY-MM-DD.'],
  ];
  for (const [q, msg] of cases) {
    const page = await sam.page(`/standups/${PD}/insights?${q}`);
    assert.equal(page.status, 400, q);
    assert.equal(byTestId(page.text, 'error-message'), msg);
    assert.match(page.text, /data-testid="insights-form"/);
    assert.doesNotMatch(page.text, /data-testid="insights-table"/);
    assert.deepEqual((await sam.get(`/api/standups/${PD}/insights?${q}`)).data, { error: msg });
    const exp = await sam.get(`/standups/${PD}/export?${q}`);
    assert.equal(exp.status, 400);
    assert.equal(byTestId(exp.text, 'error-message'), msg);
    assert.deepEqual((await sam.get(`/api/standups/${PD}/export?${q}`)).data, { error: msg });
  }
  // 92 days is fine; the default export uses the default range.
  assert.equal((await sam.page(`/standups/${PD}/insights?from=2026-07-01&to=2026-09-30`)).status, 200);
  const def = await fetch(`${srv.base}/standups/${PD}/export`, { headers: { cookie: Object.entries(sam.jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(def.headers.get('content-disposition'), 'attachment; filename="product-daily-2026-09-30-to-2026-10-13.csv"');
  // 49 check-ins: 42 submitted (4 answers each), 5 missed and 2 away (one empty row each).
  const { rows } = csvObjects(await def.text());
  assert.equal(rows.length, 42 * 4 + 5 + 2);
});

test('insights: removed members are listed and marked "Removed"; open check-ins past closes_at count as missed', async () => {
  await reset();
  const ana = await as('ana');
  assert.equal((await ana.post(`/standups/${PD}/members/${E('tom')}/remove`, { form: {} })).status, 303);
  const page = await ana.page(`/standups/${PD}/insights`);
  assert.equal(byTestId(page.text, 'insights-removed-Tom Bennett'), 'Removed');
  assert.equal(byTestId(page.text, 'insights-reported-Tom Bennett'), '4 of 5 (80%)');
  assert.equal(byTestId(page.text, 'insights-removed-Sam Okafor'), null);
  // Thu 15 Oct 04:30 UTC: Jo's and Ben's Wednesday check-ins have closed
  // but the job hasn't run, so they are still stored as open.
  await setClock('2026-10-15T04:30');
  const wed = await ana.get(`/api/standups/${PD}/insights?from=2026-10-14&to=2026-10-14`);
  const r = (n) => wed.data.rows.find((x) => x.name === n);
  assert.equal(r('Jo Park').reported_text, '0 of 1 (0%)');
  assert.equal(r('Ben Cho').missed, 1);
  assert.equal(wed.data.team.reported_text, '3 of 5 (60%)');
  assert.equal(checkIn('Product daily', E('jo'), '2026-10-14').status, 'open');
  // A range with counted 0 shows "–".
  const tomOnly = await ana.page(`/standups/${PD}/insights?from=2026-10-12&to=2026-10-12`);
  assert.equal(byTestId(tomOnly.text, 'insights-reported-Tom Bennett'), '0 of 0 (–)');
  const empty = await ana.page(`/standups/${PD}/insights?from=2026-09-01&to=2026-09-30`);
  assert.equal(byTestId(empty.text, 'insights-empty'), 'No check-ins in this range.');
  assert.equal(byTestId(empty.text, 'insights-team-reported'), '0 of 0 (–)');
});

test('R18: Insights and export only read', async () => {
  await reset();
  await setClock('2026-10-15T06:00'); // past Jo's and Ben's closes_at
  const before = snapshot();
  for (const who of ['sam', 'ana', 'ben']) {
    const c = await as(who);
    await c.page(`/standups/${PD}/insights`);
    await c.get(`/api/standups/${PD}/insights?from=2026-10-05&to=2026-10-14`);
    await c.get(`/standups/${PD}/export?from=2026-10-05&to=2026-10-14`);
    await c.get(`/api/standups/${PD}/export`);
    await c.page(`/standups/${PD}/settings`);
    await c.page(`/standups/${LW}/insights`);
  }
  assert.equal(snapshot(), before);
});

test('check 5: pause stops new check-ins; Today shows "Product daily is paused."; open check-ins still work; resume', async () => {
  await reset();
  const sam = await as('sam');
  const settings = await sam.page(`/standups/${PD}/settings`);
  assert.match(settings.text, /data-testid="settings-pause"/);
  assert.doesNotMatch(settings.text, /data-testid="settings-resume"/);
  const p = await sam.post(`/standups/${PD}/pause`, { form: {} });
  assert.equal(p.status, 303);
  const s = standupRow('Product daily');
  assert.equal(s.status, 'paused');
  assert.equal(s.paused_at, '2026-10-14T14:00:00Z');
  const paused = await sam.page(`/standups/${PD}/settings`);
  assert.equal(byTestId(paused.text, 'settings-status'), 'Paused');
  assert.match(paused.text, /data-testid="settings-resume"/);
  assert.doesNotMatch(paused.text, /data-testid="settings-pause"/);
  assert.match(byTestId(paused.text, 'settings-paused-note'), /^Paused since Wed 14 Oct 10:00\./);
  // Schedule preview: "Paused" for every member who reports.
  for (const n of ['Lee Park', 'Priya Nair', 'Maya Chen', 'Jo Park', 'Sam Okafor', 'Ben Cho', 'Tom Bennett']) {
    assert.equal(byTestId(paused.text, `preview-date-${n}`), 'Paused', n);
  }
  assert.equal(byTestId((await sam.page('/standups')).text, 'standup-status-Product daily'), 'Paused');

  await setClock('2026-10-14T16:35');
  const before = outbox().length;
  await runJob();
  assert.equal(outbox().filter((n) => n.kind === 'prompt' && n.to === E('lee')).length, 0);
  assert.equal(outbox().length, before);
  assert.equal(checkIn('Product daily', E('lee'), '2026-10-14'), undefined);

  const lee = await as('lee');
  const today = await lee.page('/');
  assert.equal(byTestId(today.text, 'today-paused-Product daily'), 'Product daily is paused.');
  assert.equal((await lee.get('/api/today')).data.cards[0].kind, 'paused');

  // Jo can still submit her open Wednesday check-in (R15).
  const jo = await as('jo');
  const joToday = await jo.page('/');
  assert.match(joToday.text, /data-testid="today-post-Product daily"/);
  const cid = checkIn('Product daily', E('jo'), '2026-10-14').id;
  const sub = await jo.post(`/checkins/${cid}/submit`, { json: { q1: 'Finished the offline sync spike', q2: 'Start the sync conflict UI', blocker_action: 'still_blocked', q4: 'Heavy' } });
  assert.equal(sub.status, 200, sub.text);
  assert.equal(checkIn('Product daily', E('jo'), '2026-10-14').status, 'late');

  // Sam resumes; the next run prompts Lee for Wed 14 Oct.
  const r = await sam.post(`/standups/${PD}/resume`, { form: {} });
  assert.equal(r.status, 303);
  assert.equal(standupRow('Product daily').status, 'active');
  assert.equal(standupRow('Product daily').paused_at, null);
  await runJob();
  const leePrompts = outbox().filter((n) => n.kind === 'prompt' && n.to === E('lee'));
  assert.equal(leePrompts.length, 1);
  assert.equal(leePrompts[0].subject, 'Product daily for Wed 14 Oct: post your update by 12:00 (America/Los_Angeles)');
  assert.equal(checkIn('Product daily', E('lee'), '2026-10-14').status, 'open');
  assert.match((await lee.page('/')).text, /data-testid="today-post-Product daily"/);
});

test('check 6: Mon 26 Oct 09:00 UTC prompts only Priya; 09:35 adds Maya, Jo and Tom', async () => {
  await reset();
  await setClock('2026-10-26T09:00');
  const before = outbox().length;
  await runJob();
  const added = outbox().slice(before).filter((n) => n.kind === 'prompt');
  assert.deepEqual(added.map((n) => [n.to, n.subject]), [[E('priya'), 'Product daily for Mon 26 Oct: post your update by 12:00 (Asia/Kolkata)']]);
  await setClock('2026-10-26T09:35');
  const mid = outbox().length;
  await runJob();
  const more = outbox().slice(mid).filter((n) => n.kind === 'prompt').map((n) => n.to).sort();
  assert.deepEqual(more, [E('jo'), E('maya'), E('tom')]);
});

test('R15: a paused standup gets no reminders or summaries; open check-ins can still be nudged and close as usual', async () => {
  await reset();
  const sam = await as('sam');
  assert.equal((await sam.post(`/standups/${PD}/pause`, { form: {} })).status, 303);
  // 15:05: Ben's reminder would be due (see Phase 3 check 2).
  await setClock('2026-10-14T15:05');
  await runJob();
  assert.equal(outbox().filter((n) => n.kind === 'reminder').length, 0);
  // Nudge still works on an open check-in.
  const nudge = await sam.post(`/standups/${PD}/nudge`, { json: { person: E('jo') } });
  assert.equal(nudge.status, 200, nudge.text);
  assert.equal(outbox().filter((n) => n.kind === 'nudge').length, 1);
  // 17:05: no summary, no SummaryRun.
  await setClock('2026-10-14T17:05');
  await runJob();
  assert.equal(outbox().filter((n) => n.kind === 'summary').length, 0);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM summary_run').get().n, 0);
  // The feed for a paused standup doesn't list Lee (no check-in) as waiting.
  const feed = await sam.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.deepEqual(feed.data.waiting.map((w) => w.name).sort(), ['Ben Cho', 'Jo Park']);
  // Thu 15 Oct 05:00: open Wednesday check-ins close as usual; nothing new for Thursday.
  await setClock('2026-10-15T05:00');
  await runJob();
  assert.equal(checkIn('Product daily', E('ben'), '2026-10-14').status, 'missed');
  assert.equal(checkIn('Product daily', E('jo'), '2026-10-14').status, 'missed');
  assert.equal(checkIn('Product daily', E('priya'), '2026-10-15'), undefined);
  // Leadership weekly is unaffected by Product daily's pause.
  assert.equal(standupRow('Leadership weekly').status, 'active');
  // After resuming, the next run creates check-ins again (section 6).
  assert.equal((await sam.post(`/standups/${PD}/resume`, { form: {} })).status, 303);
  await setClock('2026-10-15T05:05');
  await runJob();
  assert.equal(checkIn('Product daily', E('priya'), '2026-10-15').status, 'open');
});

test('R15 / R1: pause and resume refusals', async () => {
  await reset();
  const ben = await as('ben');
  const r = await ben.post(`/standups/${PD}/pause`, { form: {} });
  assert.equal(r.status, 403);
  assert.equal(byTestId(r.text, 'error-message'), 'Only managers of Product daily and admins can change this standup.');
  assert.deepEqual((await ben.post(`/standups/${PD}/pause`, { json: {} })).data, { error: 'Only managers of Product daily and admins can change this standup.' });
  assert.equal(standupRow('Product daily').status, 'active');
  assert.doesNotMatch((await ben.page(`/standups/${PD}/settings`)).text, /data-testid="settings-pause"/);
  // Outsiders of a members-only standup get "Not found".
  assert.equal((await ben.post(`/standups/${LW}/pause`, { json: {} })).status, 404);
  // Sam is a member of Leadership weekly but not a manager.
  const sam = await as('sam');
  assert.deepEqual((await sam.post(`/standups/${LW}/pause`, { json: {} })).data, { error: 'Only managers of Leadership weekly and admins can change this standup.' });
  // Resume when active, pause twice.
  const notPaused = await sam.post(`/standups/${PD}/resume`, { json: {} });
  assert.equal(notPaused.status, 409);
  assert.equal(notPaused.data.error, "Product daily isn't paused.");
  assert.equal((await sam.post(`/standups/${PD}/pause`, { json: {} })).status, 200);
  const twice = await sam.post(`/standups/${PD}/pause`, { json: {} });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.error, 'Product daily is already paused.');
  // Ben can't resume either.
  assert.equal((await ben.post(`/standups/${PD}/resume`, { json: {} })).status, 403);
  // Admins (Ana, not a member) can pause and resume Leadership weekly.
  const ana = await as('ana');
  assert.equal((await ana.post(`/standups/${LW}/pause`, { json: {} })).status, 200);
  const preview = await ana.get(`/api/standups/${LW}`);
  assert.ok(preview.data.preview.every((row) => row.kind === 'paused'));
  assert.equal((await ana.post(`/standups/${LW}/resume`, { json: {} })).status, 200);
  assert.equal(standupRow('Leadership weekly').paused_at, null);
});

test('pause: Today keeps a submitted, still editable check-in and shows "paused" otherwise', async () => {
  await reset();
  const sam = await as('sam');
  await sam.post(`/standups/${PD}/pause`, { form: {} });
  // Maya submitted today and can still edit until 23:00 UTC.
  const maya = await as('maya');
  const today = await maya.page('/');
  assert.match(byTestId(today.text, 'today-posted-Product daily'), /^Posted 10:05 · On time/);
  // Tom is away today: his card reads "paused".
  const tom = await as('tom');
  assert.equal(byTestId((await tom.page('/')).text, 'today-paused-Product daily'), 'Product daily is paused.');
  // Leadership weekly paused: Dana's Today shows the paused line for it.
  const dana = await as('dana');
  assert.equal((await dana.post(`/standups/${LW}/pause`, { form: {} })).status, 303);
  assert.equal(byTestId((await dana.page('/')).text, 'today-paused-Leadership weekly'), 'Leadership weekly is paused.');
});

test('production: Insights, export and pause work without the development toolbar', async () => {
  const prod = await startApp({ production: true });
  try {
    const { loadSeed } = require('../src/seed-data');
    loadSeed(prod.app.db);
    const c = client(prod.base);
    assert.equal((await c.post('/signin', { form: { email: E('sam') } })).status, 303);
    const page = await c.page(`/standups/${PD}/insights?from=2026-10-05&to=2026-10-13`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /dev-toolbar/);
    assert.equal(byTestId(page.text, 'insights-team-reported'), '42 of 47 (89%)');
    assert.equal((await c.get(`/standups/${PD}/export?from=2026-10-13&to=2026-10-14`)).status, 200);
    assert.equal((await c.post(`/standups/${PD}/pause`, { json: {} })).status, 200);
  } finally {
    await prod.close();
  }
});
