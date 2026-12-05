'use strict';
// Phase 3 acceptance checks (section 16) and the rules behind them, over HTTP.
// Slack posts never leave the machine: the app's fetchImpl is replaced by a
// stub that can forward to a local HTTP server or fail like a network error.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startApp, client } = require('../testlib/helpers');

const E = (n) => `${n}@tidewater.example`;
const PD = 'product-daily';
const SECRET = 'test-cron-secret';
const HOOK = 'https://hooks.slack.com/services/T0000/B0000/XXXXXXXXXXXX';

// Slack stub: by default every post fails like an unreachable host.
const slack = { mode: 'unreachable', target: null, calls: [] };
async function fakeFetch(url, opts) {
  slack.calls.push({ url, opts });
  if (slack.mode === 'local') {
    const u = new URL(url);
    return fetch(`${slack.target}${u.pathname}`, opts);
  }
  // A local port nobody listens on: a real network error, no real network.
  return fetch('http://127.0.0.1:9/', opts);
}

let srv;
test.before(async () => { srv = await startApp({ cronSecret: SECRET, fetchImpl: fakeFetch }); });
test.after(async () => { await srv.close(); });

async function reset() {
  const r = await client(srv.base).post('/dev/reset', { form: {} });
  assert.equal(r.status, 303);
  slack.mode = 'unreachable'; slack.calls = [];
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
async function anaOutbox() {
  const ana = await as('ana');
  const r = await ana.get('/api/outbox');
  assert.equal(r.status, 200);
  return r.data.notifications;
}

// ---------- the acceptance checks, in order on the same data ----------

test('check 1: /api/cron/tick without the header is 401; the job at the seed clock adds nothing', async () => {
  await reset();
  const c = client(srv.base);
  for (const method of ['get', 'post']) {
    const r = await c[method]('/api/cron/tick');
    assert.equal(r.status, 401);
    assert.equal(r.data.error, 'Unauthorized');
  }
  const wrong = await fetch(`${srv.base}/api/cron/tick`, { headers: { Authorization: 'Bearer nope' } });
  assert.equal(wrong.status, 401);
  assert.equal(outbox().length, 0);
  const sam = await as('sam');
  const page = await sam.page('/');
  assert.match(page.text, /data-testid="dev-run-job"[^>]*>Run scheduled job now</);
  const run = await sam.post('/dev/run-job', { form: { back: '/' } });
  assert.equal(run.status, 303);
  assert.equal((await anaOutbox()).length, 0);
  const outboxPage = await (await as('ana')).page('/admin/outbox');
  assert.equal(byTestId(outboxPage.text, 'outbox-empty'), 'The outbox is empty.');
});

test('check 2: at 15:05 UTC one reminder to Ben Cho, logged; a second run adds nothing', async () => {
  await setClock('2026-10-14T15:05');
  const res = await runJob();
  assert.equal(res.reminders, 1);
  const rows = await anaOutbox();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'reminder');
  assert.equal(rows[0].to, E('ben'));
  assert.equal(rows[0].subject, 'Reminder: Product daily for Wed 14 Oct is due at 12:00 (America/New_York)');
  assert.equal(rows[0].status, 'logged');
  assert.equal(rows[0].channel, 'email');
  assert.equal(checkIn('Product daily', E('ben'), '2026-10-14').reminded_at, '2026-10-14T15:05:00Z');
  await runJob();
  assert.equal((await anaOutbox()).length, 1);
  const page = await (await as('ana')).page('/admin/outbox');
  assert.equal(byTestId(page.text, 'outbox-to-1'), E('ben'));
  assert.equal(byTestId(page.text, 'outbox-status-1'), 'logged');
  assert.equal(byTestId(page.text, 'outbox-kind-1'), 'reminder');
  assert.equal(byTestId(page.text, 'outbox-channel-1'), 'Email');
  assert.equal(byTestId(page.text, 'outbox-time-1'), 'Wed 14 Oct 11:05'); // Ana's zone, New York
});

test('check 3: at 16:35 UTC Lee gets his check-in and one prompt; a second run adds no second prompt', async () => {
  await setClock('2026-10-14T16:35');
  await runJob();
  const lee = await as('lee');
  const today = await lee.page('/');
  assert.equal(byTestId(today.text, 'today-heading-Product daily'), 'Product daily · Wed 14 Oct · due 12:00 (America/Los_Angeles)');
  const prompts = (await anaOutbox()).filter((n) => n.kind === 'prompt');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].to, E('lee'));
  assert.equal(prompts[0].subject, 'Product daily for Wed 14 Oct: post your update by 12:00 (America/Los_Angeles)');
  assert.equal(prompts[0].status, 'logged');
  const c = checkIn('Product daily', E('lee'), '2026-10-14');
  assert.equal(c.status, 'open');
  assert.equal(c.prompted_at, '2026-10-14T16:35:00Z');
  assert.equal(c.prompt_at, '2026-10-14T16:30:00Z');
  assert.match(prompts[0].body, new RegExp(`/checkins/${c.id}`));
  await runJob();
  assert.equal((await anaOutbox()).filter((n) => n.kind === 'prompt').length, 1);
});

test('check 4: Sam nudges Jo from the feed; a second nudge is refused with the time', async () => {
  const sam = await as('sam');
  const feed = await sam.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.match(feed.text, /data-testid="feed-nudge-Jo Park"/);
  assert.match(feed.text, /data-testid="feed-nudge-Ben Cho"/);
  assert.match(feed.text, /data-testid="feed-nudge-Lee Park"/);
  const r = await sam.post(`/standups/${PD}/nudge`, { form: { person: E('jo'), date: '2026-10-14', back: `/standups/${PD}/feed?date=2026-10-14` } });
  assert.equal(r.status, 303);
  const nudges = (await anaOutbox()).filter((n) => n.kind === 'nudge');
  assert.equal(nudges.length, 1);
  assert.equal(nudges[0].to, E('jo'));
  assert.equal(nudges[0].subject, 'Sam Okafor is waiting for your Product daily update for Wed 14 Oct');
  assert.equal(nudges[0].status, 'logged');
  const c = checkIn('Product daily', E('jo'), '2026-10-14');
  assert.equal(c.nudged_at, '2026-10-14T16:35:00Z');
  assert.equal(c.nudged_by, db().prepare('SELECT id FROM person WHERE email = ?').get(E('sam')).id);
  const again = await sam.post(`/standups/${PD}/nudge`, { form: { person: E('jo'), date: '2026-10-14' } });
  assert.equal(again.status, 409);
  assert.equal(byTestId(again.text, 'error-message'), 'Jo Park was already nudged at 12:35.');
  const json = await sam.post(`/standups/${PD}/nudge`, { json: { person: E('jo') } });
  assert.equal(json.status, 409);
  assert.equal(json.data.error, 'Jo Park was already nudged at 12:35.');
  const after = await sam.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.equal(byTestId(after.text, 'feed-nudged-Jo Park'), 'Nudged 12:35 by Sam Okafor');
  assert.equal((await anaOutbox()).filter((n) => n.kind === 'nudge').length, 1);
});

test('check 5: at 17:05 UTC one summary email, to Dana only, with the day status; a second run adds none', async () => {
  await setClock('2026-10-14T17:05');
  await runJob();
  const summaries = (await anaOutbox()).filter((n) => n.kind === 'summary');
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].to, E('dana'));
  assert.equal(summaries[0].subject, 'Product daily, Wed 14 Oct: 3 of 6 reported');
  const lines = summaries[0].body.split('\n');
  assert.deepEqual(lines.slice(0, 8), [
    'Product daily, Wed 14 Oct: 3 of 6 reported',
    'Reported: Priya Nair, Maya Chen, Sam Okafor',
    'Waiting: Ben Cho, Jo Park, Lee Park',
    'Away: Tom Bennett',
    'Open blockers:',
    '- Jo Park (since Tue 13 Oct): Need staging database access from Ana',
    '- Sam Okafor (since Wed 14 Oct): Waiting on Apple review for the 4.2 build',
    '',
  ]);
  assert.ok(lines.includes('Priya Nair · 01:10'));
  assert.ok(lines.includes('  Shipped the map clustering fix'));
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM summary_run').get().n, 1);
  await runJob();
  assert.equal((await anaOutbox()).filter((n) => n.kind === 'summary').length, 1);
});

test('check 6: Lee adds out-of-office Thu 15 – Fri 16 Oct; Tom\'s overlapping period is refused', async () => {
  const lee = await as('lee');
  const r = await lee.post('/my-settings/out-of-office', { form: { start_date: '2026-10-15', end_date: '2026-10-16', note: '' } });
  assert.equal(r.status, 303);
  const page = await lee.page('/my-settings');
  assert.equal(byTestId(page.text, 'ooo-range-2026-10-15'), 'Thu 15 – Fri 16 Oct');
  const tom = await as('tom');
  const bad = await tom.post('/my-settings/out-of-office', { form: { start_date: '2026-10-16', end_date: '2026-10-19' } });
  assert.equal(bad.status, 409);
  assert.equal(byTestId(bad.text, 'error-message'), 'Overlaps your out-of-office Mon 12 – Fri 16 Oct.');
  const json = await tom.post('/my-settings/out-of-office', { json: { start_date: '2026-10-16', end_date: '2026-10-19' } });
  assert.equal(json.data.error, 'Overlaps your out-of-office Mon 12 – Fri 16 Oct.');
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM out_of_office').get().n, 2);
});

test('check 7: Thu 15 Oct 16:35 UTC: prompts to five people, Lee and Tom away, Wednesday closed as missed', async () => {
  await setClock('2026-10-15T16:35');
  const before = outbox().length;
  await runJob();
  const fresh = outbox().slice(before);
  const prompts = fresh.filter((n) => n.kind === 'prompt');
  assert.deepEqual(prompts.map((n) => n.to).sort(), ['ben', 'jo', 'maya', 'priya', 'sam'].map(E).sort());
  for (const p of prompts) assert.match(p.subject, /^Product daily for Thu 15 Oct: post your update by 12:00 \(/);
  assert.equal(prompts.find((n) => n.to === E('maya')).subject, 'Product daily for Thu 15 Oct: post your update by 12:00 (Europe/London)');
  // Jo still has an open blocker: her prompt says so.
  assert.match(prompts.find((n) => n.to === E('jo')).body, /Still blocked\? Need staging database access from Ana/);
  assert.ok(!fresh.some((n) => n.to === E('lee') || n.to === E('tom')));
  const ana = await as('ana');
  const thu = await ana.get(`/api/standups/${PD}/feed?date=2026-10-15`);
  assert.deepEqual(thu.data.away.map((e) => e.name), ['Lee Park', 'Tom Bennett']);
  const wed = await ana.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.deepEqual(wed.data.missed.map((e) => e.name), ['Ben Cho', 'Jo Park', 'Lee Park']);
  for (const who of ['ben', 'jo', 'lee']) assert.equal(checkIn('Product daily', E(who), '2026-10-14').status, 'missed');
  assert.equal(checkIn('Product daily', E('lee'), '2026-10-15').status, 'away');
  assert.equal(checkIn('Product daily', E('lee'), '2026-10-15').prompted_at, null);
  const page = await ana.page(`/standups/${PD}/feed?date=2026-10-15`);
  assert.equal(byTestId(page.text, 'feed-away-Lee Park'), 'Lee Park');
});

test('check 8: Ben\'s out-of-office for Thu 15 turns his open Thursday check-in into away', async () => {
  const ben = await as('ben');
  assert.equal(checkIn('Product daily', E('ben'), '2026-10-15').status, 'open');
  const r = await ben.post('/my-settings/out-of-office', { form: { start_date: '2026-10-15', end_date: '2026-10-15' } });
  assert.equal(r.status, 303);
  assert.equal(checkIn('Product daily', E('ben'), '2026-10-15').status, 'away');
  const today = await ben.page('/');
  assert.equal(byTestId(today.text, 'today-heading-Product daily'), null);
  assert.doesNotMatch(today.text, /today-post-Product daily/);
  assert.equal(byTestId(today.text, 'today-ooo'), "You're out of office until Thu 15 Oct.");
  const form = await ben.page(`/checkins/${checkIn('Product daily', E('ben'), '2026-10-15').id}`);
  assert.equal(byTestId(form.text, 'checkin-message'), "You're out of office on Thu 15 Oct, so there's nothing to answer.");
  const thu = await ben.get(`/api/standups/${PD}/feed?date=2026-10-15`);
  assert.ok(thu.data.away.some((e) => e.name === 'Ben Cho'));
  const myPage = await ben.page('/my-settings');
  assert.equal(byTestId(myPage.text, 'ooo-range-2026-10-15'), 'Thu 15 Oct');
});

test('check 9: the Slack webhook; Maya\'s late report posts (and fails) and managers get "New blocker"; the job retries', async () => {
  const sam = await as('sam');
  const bad = await sam.post(`/standups/${PD}/slack`, { form: { slack_webhook_url: 'http://example.com/hook' } });
  assert.equal(bad.status, 400);
  assert.equal(byTestId(bad.text, 'error-message'), 'Use a Slack incoming webhook URL that starts with https://hooks.slack.com/services/.');
  const ok = await sam.post(`/standups/${PD}/slack`, { form: { slack_webhook_url: HOOK } });
  assert.equal(ok.status, 303);
  const settings = await sam.page(`/standups/${PD}/settings`);
  assert.equal(byTestId(settings.text, 'slack-webhook-saved'), 'Saved, ending in XXXX');
  assert.ok(!settings.text.includes(HOOK), 'the URL is never shown in full');
  assert.ok(!settings.text.includes('T0000/B0000'), 'the URL is never shown in full');

  const maya = await as('maya');
  const c = checkIn('Product daily', E('maya'), '2026-10-15');
  const before = outbox().length;
  const r = await maya.post(`/checkins/${c.id}/submit`, {
    form: { q1: 'Settings redesign review', q2: 'Polish onboarding copy', blocker_action: 'blocked', blocker_text: 'Waiting for copy from marketing', q4: '' },
  });
  assert.equal(r.status, 303);
  assert.equal(checkIn('Product daily', E('maya'), '2026-10-15').status, 'late');
  const fresh = outbox().slice(before);
  const post = fresh.find((n) => n.channel === 'slack');
  assert.equal(post.kind, 'report_post');
  assert.equal(post.to, 'Slack: Product daily');
  assert.equal(post.subject, 'Maya Chen posted Product daily for Thu 15 Oct (late)');
  assert.equal(post.status, 'failed');
  assert.equal(post.attempts, 1);
  assert.ok(post.last_error && post.last_error.length > 0);
  assert.ok(!post.last_error.includes('XXXXXXXXXXXX'));
  assert.equal(post.body, [
    'Maya Chen posted Product daily for Thu 15 Oct (late)',
    'What did you get done since your last update?', '  Settings redesign review',
    'What will you do today?', '  Polish onboarding copy',
    'Anything blocking you?', '  Blocked: Waiting for copy from marketing',
  ].join('\n'));
  const blockerMails = fresh.filter((n) => n.kind === 'blocker_opened');
  assert.deepEqual(blockerMails.map((n) => n.to).sort(), [E('dana'), E('sam')]);
  for (const m of blockerMails) {
    assert.equal(m.subject, 'New blocker in Product daily: Maya Chen');
    assert.match(m.body, /Waiting for copy from marketing/);
    assert.equal(m.status, 'logged');
  }
  // The Slack request itself: JSON {"text": ...} to the saved URL.
  const call = slack.calls[slack.calls.length - 1];
  assert.equal(call.url, HOOK);
  assert.equal(call.opts.method, 'POST');
  assert.equal(call.opts.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(call.opts.body), { text: post.body });

  await runJob();
  const row = db().prepare('SELECT * FROM notification WHERE id = ?').get(post.id);
  assert.equal(row.attempts, 2);
  assert.equal(row.status, 'failed');
  const page = await (await as('ana')).page('/admin/outbox');
  assert.match(page.text, new RegExp(`data-testid="outbox-row-\\d+" data-id="${post.id}"`));
  const k = /data-testid="outbox-row-(\d+)" data-id="([^"]+)"/g;
  let n; let idx = null;
  while ((n = k.exec(page.text))) if (n[2] === post.id) idx = n[1];
  assert.equal(byTestId(page.text, `outbox-attempts-${idx}`), '2');
  assert.equal(byTestId(page.text, `outbox-status-${idx}`), 'failed');
  assert.equal(byTestId(page.text, `outbox-subject-${idx}`), 'Maya Chen posted Product daily for Thu 15 Oct (late)');
  assert.ok(byTestId(page.text, `outbox-error-${idx}`).length > 0);
});

// ---------- the rules behind them ----------

test('cron: the right Bearer header runs the job (GET and POST); without CRON_SECRET nothing runs', async () => {
  await reset();
  await setClock('2026-10-14T15:05');
  const get = await fetch(`${srv.base}/api/cron/tick`, { headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal(get.status, 200);
  const data = await get.json();
  assert.equal(data.ok, true);
  assert.equal(data.reminders, 1);
  const post = await fetch(`${srv.base}/api/cron/tick`, { method: 'POST', headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal(post.status, 200);
  assert.equal((await post.json()).reminders, 0);
  assert.equal((await fetch(`${srv.base}/api/cron/tick`, { headers: { Authorization: SECRET } })).status, 401);

  const noSecret = await startApp({ cronSecret: '' });
  try {
    const r = await fetch(`${noSecret.base}/api/cron/tick`, { headers: { Authorization: 'Bearer ' } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'Unauthorized');
  } finally { await noSecret.close(); }
});

test('production: /api/cron/tick works and uses the real clock; /dev/run-job does not exist', async () => {
  const prod = await startApp({ production: true, cronSecret: SECRET });
  try {
    assert.equal((await client(prod.base).post('/dev/run-job', { form: {} })).status, 404);
    assert.equal((await fetch(`${prod.base}/api/cron/tick`)).status, 401);
    const r = await fetch(`${prod.base}/api/cron/tick`, { headers: { Authorization: `Bearer ${SECRET}` } });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Math.abs(Date.parse(data.ran_at) - Date.now()) < 60000);
  } finally { await prod.close(); }
});

test('job: two runs at once create nothing twice', async () => {
  await reset();
  await setClock('2026-10-14T16:35');
  await Promise.all([runJob(), runJob(), fetch(`${srv.base}/api/cron/tick`, { headers: { Authorization: `Bearer ${SECRET}` } })]);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM check_in WHERE report_date = '2026-10-14'").get().n, 7);
  assert.equal(outbox().filter((n) => n.kind === 'prompt').length, 1);
  // Ben's reminder would have been due at 15:00, but now is past his due_at.
  assert.equal(outbox().filter((n) => n.kind === 'reminder').length, 0);
});

test('job: no reminder at or after due_at, none for a standup without reminder_minutes', async () => {
  await reset();
  await setClock('2026-10-14T16:00'); // Ben's due_at
  await runJob();
  assert.equal(outbox().filter((n) => n.kind === 'reminder').length, 0);
  assert.equal(checkIn('Product daily', E('ben'), '2026-10-14').reminded_at, null);
  // Leadership weekly (no reminder) on Mon 19 Oct, after its prompts.
  await reset();
  await setClock('2026-10-19T13:30');
  await runJob();
  const lw = outbox().filter((n) => n.standup_id === db().prepare("SELECT id FROM standup WHERE name = 'Leadership weekly'").get().id);
  assert.deepEqual(lw.map((n) => n.kind).sort(), ['prompt', 'prompt', 'prompt']);
  assert.ok(lw.every((n) => n.subject.startsWith('Leadership weekly for Mon 19 Oct: post your update by 10:00 (America/New_York)')));
});

test('job: the Leadership weekly summary at 10:30 New York on Mondays; "0 of 0 reported" still goes out', async () => {
  await reset();
  await setClock('2026-10-19T14:29');
  await runJob();
  assert.equal(outbox().filter((n) => n.kind === 'summary').length, 0);
  await setClock('2026-10-19T14:30');
  await runJob();
  const s = outbox().filter((n) => n.kind === 'summary');
  assert.deepEqual(s.map((n) => n.to), [E('dana')]);
  assert.equal(s[0].subject, 'Leadership weekly, Mon 19 Oct: 0 of 3 reported');
  assert.match(s[0].body, /^Waiting: Dana Ruiz, Maya Chen, Sam Okafor$/m);
  assert.match(s[0].body, /^- Dana Ruiz \(since Mon 12 Oct\): Waiting on the board to approve the 2027 hiring plan$/m);

  // Everyone who reports is away: the summary still says 0 of 0.
  await reset();
  const ana = await as('ana');
  await ana.post(`/standups/${PD}/members/${E('dana')}`, { json: { email_summary: true } });
  for (const who of ['sam', 'ben', 'lee', 'maya', 'jo', 'priya']) {
    const c = await as(who);
    await setClock('2026-10-15T00:00');
    const r = await c.post('/my-settings/out-of-office', { json: { start_date: '2026-10-16', end_date: '2026-10-16' } });
    assert.equal(r.status, 200, who);
  }
  await setClock('2026-10-16T21:00'); // Fri 17:00 New York
  await runJob();
  const fri = outbox().filter((n) => n.kind === 'summary');
  assert.deepEqual(fri.map((n) => n.to), [E('dana')]);
  assert.equal(fri[0].subject, 'Product daily, Fri 16 Oct: 0 of 0 reported');
  // Priya's Friday closed at 18:30 UTC with no check-in (the job never ran in
  // her window), so section 7 leaves her out.
  assert.match(fri[0].body, /^Away: Ben Cho, Jo Park, Lee Park, Maya Chen, Sam Okafor, Tom Bennett$/m);
  assert.doesNotMatch(fri[0].body, /Reported:|Waiting:|Missed:/);
});

test('Slack: HTTP 200 is sent; other statuses fail with the status and the response; retries stop at 5', async () => {
  await reset();
  let status = 200;
  const seen = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ method: req.method, path: req.url, type: req.headers['content-type'], body: b });
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(status === 200 ? 'ok' : `no_service${'x'.repeat(300)}`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  slack.mode = 'local'; slack.target = `http://127.0.0.1:${server.address().port}`;
  try {
    const sam = await as('sam');
    assert.equal((await sam.post(`/standups/${PD}/slack`, { json: { slack_webhook_url: HOOK } })).status, 200);
    const ben = await as('ben');
    const c = checkIn('Product daily', E('ben'), '2026-10-14');
    const r = await ben.post(`/checkins/${c.id}/submit`, { json: { q1: 'A & B <!channel>', q2: 'c', blocker_action: 'none' } });
    assert.equal(r.status, 200);
    const post = outbox().find((n) => n.kind === 'report_post');
    assert.equal(post.status, 'sent');
    assert.equal(post.attempts, 1);
    assert.ok(post.sent_at);
    assert.equal(post.subject, 'Ben Cho posted Product daily for Wed 14 Oct');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].path, '/services/T0000/B0000/XXXXXXXXXXXX');
    assert.equal(seen[0].type, 'application/json');
    // Slack control characters in typed text are escaped.
    assert.match(JSON.parse(seen[0].body).text, /A &amp; B &lt;!channel&gt;/);

    // A revoked webhook: failed with the status and 200 characters of the response.
    status = 404;
    await setClock('2026-10-14T17:05');
    await runJob(); // the summary posts to Slack too
    const sum = outbox().find((n) => n.kind === 'summary' && n.channel === 'slack');
    assert.equal(sum.to, 'Slack: Product daily');
    assert.equal(sum.status, 'failed');
    assert.equal(sum.attempts, 1);
    assert.equal(sum.last_error, `HTTP 404: no_service${'x'.repeat(190)}`);
    assert.equal(sum.body.split('\n')[0], sum.subject);
    for (let i = 0; i < 6; i++) await runJob();
    const after = db().prepare('SELECT * FROM notification WHERE id = ?').get(sum.id);
    assert.equal(after.attempts, 5);
    assert.equal(after.status, 'failed');
    // The report itself is not affected.
    assert.equal(checkIn('Product daily', E('ben'), '2026-10-14').status, 'on_time');
  } finally {
    slack.mode = 'unreachable';
    await new Promise((r) => server.close(r));
  }
});

test('Slack webhook: managers and admins only; never returned by APIs; Remove clears it; edits are not posted', async () => {
  await reset();
  const ben = await as('ben');
  const refused = await ben.post(`/standups/${PD}/slack`, { json: { slack_webhook_url: HOOK } });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error, 'Only managers of Product daily and admins can change this standup.');
  const ana = await as('ana');
  assert.equal((await ana.post(`/standups/${PD}/slack`, { json: { slack_webhook_url: HOOK } })).status, 200);
  for (const url of [`/api/standups/${PD}`, '/api/standups']) {
    const r = await ana.get(url);
    assert.ok(!r.text.includes('XXXXXXXXXXXX'), url);
  }
  assert.equal((await ana.get(`/api/standups/${PD}`)).data.standup.slack_webhook_ending, 'XXXX');
  const benSettings = await ben.page(`/standups/${PD}/settings`);
  assert.equal(byTestId(benSettings.text, 'slack-webhook-saved'), 'Saved, ending in XXXX');
  assert.doesNotMatch(benSettings.text, /slack-webhook-remove|slack-webhook-form/);

  // Edits are not posted again.
  const maya = await as('maya');
  const c = checkIn('Product daily', E('maya'), '2026-10-14');
  const before = outbox().length;
  assert.equal((await maya.post(`/checkins/${c.id}/edit`, { json: { q2: 'Changed' } })).status, 200);
  assert.equal(outbox().length, before);

  assert.equal((await ana.post(`/standups/${PD}/slack/remove`, { form: {} })).status, 303);
  const page = await ana.page(`/standups/${PD}/settings`);
  assert.equal(byTestId(page.text, 'slack-webhook-none'), 'No Slack webhook saved.');
  assert.equal(db().prepare("SELECT slack_webhook_url FROM standup WHERE name = 'Product daily'").get().slack_webhook_url, null);
});

test('email provider: an injected provider sends; a failing one marks failed and the job retries', async () => {
  const sent = [];
  let fail = true;
  const other = await startApp({ cronSecret: SECRET, emailSender: async (m) => { if (fail) throw new Error('SMTP down'); sent.push(m); } });
  try {
    await client(other.base).post('/dev/clock', { form: { value: '2026-10-14T15:05' } });
    await client(other.base).post('/dev/run-job', { json: {} });
    let row = other.app.db.prepare('SELECT * FROM notification').get();
    assert.equal(row.status, 'failed');
    assert.equal(row.last_error, 'SMTP down');
    assert.equal(row.attempts, 1);
    fail = false;
    await client(other.base).post('/dev/run-job', { json: {} });
    row = other.app.db.prepare('SELECT * FROM notification').get();
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 2);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, E('ben'));
  } finally { await other.close(); }
});

test('blocker resolved by someone else emails the blocked person with the note; resolving your own does not', async () => {
  await reset();
  const sam = await as('sam');
  const jo = db().prepare("SELECT b.id FROM blocker b JOIN person p ON p.id = b.person_id WHERE p.email = ? AND b.status = 'open'").get(E('jo')).id;
  assert.equal((await sam.post(`/blockers/${jo}/resolve`, { form: { note: 'Ana granted access' } })).status, 303);
  const mails = outbox().filter((n) => n.kind === 'blocker_resolved');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, E('jo'));
  assert.equal(mails[0].subject, 'Sam Okafor resolved your blocker in Product daily');
  assert.match(mails[0].body, /Need staging database access from Ana/);
  assert.match(mails[0].body, /Note: Ana granted access/);
  assert.equal(mails[0].status, 'logged');
  const own = db().prepare("SELECT b.id FROM blocker b JOIN person p ON p.id = b.person_id WHERE p.email = ? AND b.status = 'open'").get(E('sam')).id;
  assert.equal((await sam.post(`/blockers/${own}/resolve`, { form: {} })).status, 303);
  assert.equal(outbox().filter((n) => n.kind === 'blocker_resolved').length, 1);
});

test('"Blocked by something else" notifies managers; the reporter (a manager) is not emailed', async () => {
  await reset();
  await setClock('2026-10-15T14:00');
  await runJob();
  const sam = await as('sam');
  const c = checkIn('Product daily', E('sam'), '2026-10-15');
  const r = await sam.post(`/checkins/${c.id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked_other', blocker_text: 'Need a design review' } });
  assert.equal(r.status, 200);
  const mails = outbox().filter((n) => n.kind === 'blocker_opened');
  assert.deepEqual(mails.map((n) => n.to), [E('dana')]);
  assert.match(mails[0].body, /Need a design review/);
});

test('R14: refusals for nudges', async () => {
  await reset();
  const ben = await as('ben');
  const r = await ben.post(`/standups/${PD}/nudge`, { json: { person: E('jo') } });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'Only managers of Product daily and admins can nudge.');
  const benFeed = await ben.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.doesNotMatch(benFeed.text, /feed-nudge-/);
  const sam = await as('sam');
  const lee = await sam.post(`/standups/${PD}/nudge`, { json: { person: E('lee') } });
  assert.equal(lee.status, 409);
  assert.equal(lee.data.error, 'Lee Park has no open check-in to nudge.');
  const maya = await sam.post(`/standups/${PD}/nudge`, { json: { person: E('maya') } });
  assert.equal(maya.data.error, 'Maya Chen has no open check-in to nudge.');
  // Admins can nudge; by check-in id too; the time is in the viewer's zone.
  const ana = await as('ana');
  const ben14 = checkIn('Product daily', E('ben'), '2026-10-14');
  assert.equal((await ana.post(`/checkins/${ben14.id}/nudge`, { json: {} })).status, 200);
  const again = await (await as('maya')).get('/api/me');
  assert.equal(again.status, 200);
  await (await as('sam')).post(`/standups/${PD}/nudge`, { json: { person: E('ben') } }).then((x) => {
    assert.equal(x.data.error, 'Ben Cho was already nudged at 10:00.');
  });
  // Members-only standups don't exist for outsiders.
  const lw = await ben.post('/standups/leadership-weekly/nudge', { json: { person: E('dana') } });
  assert.equal(lw.status, 404);
  // After closes_at it is missed: nothing to nudge.
  await setClock('2026-10-15T05:00');
  const late = await ana.post(`/standups/${PD}/nudge`, { json: { person: E('jo') } });
  assert.equal(late.data.error, 'Jo Park has no open check-in to nudge.');
});

test('R12: out-of-office validation, deleting never changes check-ins, submitted check-ins stay reported', async () => {
  await reset();
  const maya = await as('maya');
  const post = (body) => maya.post('/my-settings/out-of-office', { json: body });
  assert.equal((await post({ start_date: '2026-10-13', end_date: '2026-10-16' })).data.error, "Out-of-office can't start before today.");
  assert.equal((await post({ start_date: '2026-10-16', end_date: '2026-10-15' })).data.error, 'The end date is before the start date.');
  assert.equal((await post({ start_date: '2026-10-15', end_date: '2027-01-13' })).data.error, 'Out-of-office can be at most 90 days.');
  assert.equal((await post({ start_date: '2026-10-15', end_date: '2027-01-12' })).status, 200); // 90 days
  const list = (await maya.get('/api/my-settings')).data.out_of_office;
  assert.equal(list[0].range, 'Thu 15 Oct – Tue 12 Jan 2027');
  assert.equal((await post({ start_date: '2026-10-20', end_date: '2026-10-21' })).data.error, 'Overlaps your out-of-office Thu 15 Oct – Tue 12 Jan 2027.');
  assert.equal((await post({ start_date: '2026-10-14', end_date: '2026-10-14', note: 'x'.repeat(101) })).data.error, 'Keep the note to 100 characters or fewer.');
  // Maya already reported today: her check-in stays reported.
  assert.equal((await post({ start_date: '2026-10-14', end_date: '2026-10-14', note: 'Dentist' })).status, 200);
  assert.equal(checkIn('Product daily', E('maya'), '2026-10-14').status, 'on_time');
  // Deleting a period never changes existing check-ins.
  const jo = await as('jo');
  assert.equal((await jo.post('/my-settings/out-of-office', { form: { start_date: '2026-10-14', end_date: '2026-10-14' } })).status, 303);
  assert.equal(checkIn('Product daily', E('jo'), '2026-10-14').status, 'away');
  const del = await jo.post('/my-settings/out-of-office/2026-10-14/delete', { form: {} });
  assert.equal(del.status, 303);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM out_of_office WHERE person_id = (SELECT id FROM person WHERE email = ?)").get(E('jo')).n, 0);
  assert.equal(checkIn('Product daily', E('jo'), '2026-10-14').status, 'away');
  // Someone else's period is Not found.
  const tomPeriod = db().prepare("SELECT o.id FROM out_of_office o JOIN person p ON p.id = o.person_id WHERE p.email = ?").get(E('tom')).id;
  const other = await jo.post(`/my-settings/out-of-office/${tomPeriod}/delete`, { json: {} });
  assert.equal(other.status, 404);
  // "Today" is in the person's own zone: at 00:30 UTC on Thu 15 it is still Wed 14 in Los Angeles.
  await setClock('2026-10-15T00:30');
  const lee = await as('lee');
  assert.equal((await lee.post('/my-settings/out-of-office', { json: { start_date: '2026-10-14', end_date: '2026-10-14' } })).status, 200);
});

test('My settings: own time zone and email summary toggles', async () => {
  await reset();
  const tom = await as('tom');
  const page = await tom.page('/my-settings');
  assert.match(page.text, /data-testid="my-time-zone"[^>]*>/);
  assert.match(page.text, /value="Europe\/London"[^>]*data-testid="my-time-zone"/);
  assert.match(page.text, /checked data-testid="my-summary-Product daily"/);
  assert.equal(byTestId(page.text, 'ooo-range-2026-10-12'), 'Mon 12 – Fri 16 Oct');
  assert.equal(byTestId(page.text, 'ooo-note-2026-10-12'), 'Family visit');
  const bad = await tom.post('/my-settings/time-zone', { json: { time_zone: 'Mars/Base' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Pick a time zone from the list.');
  assert.equal((await tom.post('/my-settings/time-zone', { form: { time_zone: 'America/New_York' } })).status, 303);
  assert.equal((await tom.get('/api/me')).data.time_zone, 'America/New_York');
  const pdId = db().prepare("SELECT id FROM standup WHERE name = 'Product daily'").get().id;
  assert.equal((await tom.post('/my-settings/summaries', { form: { [`summary_${pdId}`]: '0' } })).status, 303);
  assert.equal((await tom.get('/api/my-settings')).data.standups[0].email_summary, false);
  assert.equal((await tom.post('/my-settings/summaries', { json: { standup: PD, email_summary: true } })).status, 200);
  assert.equal((await tom.get('/api/my-settings')).data.standups[0].email_summary, true);
  // A standup you don't belong to is Not found.
  assert.equal((await tom.post('/my-settings/summaries', { json: { standup: 'leadership-weekly', email_summary: true } })).status, 404);
  const ana = await as('ana');
  const anaPage = await ana.page('/my-settings');
  assert.equal(byTestId(anaPage.text, 'my-summaries-empty'), "You're not in any standup yet.");
});

test('Admin → Outbox: admins only, newest first, the body is readable', async () => {
  await reset();
  await setClock('2026-10-14T15:05');
  await runJob();
  await setClock('2026-10-14T16:35');
  await runJob();
  const jo = await as('jo');
  const refused = await jo.page('/admin/outbox');
  assert.equal(refused.status, 403);
  assert.equal(byTestId(refused.text, 'admins-only'), 'Admins only');
  assert.equal((await jo.get('/api/outbox')).status, 403);
  const ana = await as('ana');
  const page = await ana.page('/admin/outbox');
  assert.equal(byTestId(page.text, 'outbox-count'), '2 notifications');
  assert.equal(byTestId(page.text, 'outbox-kind-1'), 'prompt'); // newest first
  assert.equal(byTestId(page.text, 'outbox-kind-2'), 'reminder');
  assert.equal(byTestId(page.text, 'outbox-subject-1'), 'Product daily for Wed 14 Oct: post your update by 12:00 (America/Los_Angeles)');
  assert.match(byTestId(page.text, 'outbox-body-1'), /Your Product daily check-in for Wed 14 Oct is open/);
  assert.equal(byTestId(page.text, 'outbox-attempts-1'), '0');
  assert.equal(byTestId(page.text, 'outbox-error-1'), '');
  const id = /data-testid="outbox-row-1" data-id="([^"]+)"/.exec(page.text)[1];
  const one = await ana.page(`/admin/outbox/${id}`);
  assert.equal(byTestId(one.text, 'outbox-detail-to'), E('lee'));
  assert.match(byTestId(one.text, 'outbox-detail-body'), /Post your update: http/);
  assert.equal(byTestId(page.text, 'admin-nav-outbox'), 'Outbox');
});

test('R4 with the outbox: removing a member whose open check-in was prompted keeps the outbox row', async () => {
  await reset();
  await setClock('2026-10-14T16:35');
  await runJob();
  const sam = await as('sam');
  const r = await sam.post(`/standups/${PD}/members/${E('lee')}/remove`, { form: {} });
  assert.equal(r.status, 303);
  assert.equal(checkIn('Product daily', E('lee'), '2026-10-14'), undefined);
  const prompt = outbox().find((n) => n.kind === 'prompt');
  assert.equal(prompt.to, E('lee'));
  assert.equal(prompt.check_in_id, null);
});

test('R18: opening Phase 3 pages and read APIs writes nothing', async () => {
  await reset();
  await setClock('2026-10-15T16:35'); // Wednesday's open check-ins have closed, Thursday's prompts are due
  const d = db();
  const tables = ['person', 'standup', 'question', 'member', 'check_in', 'answer', 'blocker', 'out_of_office', 'notification', 'summary_run'];
  const snapshot = () => JSON.stringify(tables.map((t) => d.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  const before = snapshot();
  for (const who of ['ana', 'sam', 'tom']) {
    const c = await as(who);
    for (const url of ['/', '/my-settings', '/api/my-settings', '/admin/outbox', '/api/outbox', `/standups/${PD}/feed`,
      `/api/standups/${PD}/feed?date=2026-10-14`, `/standups/${PD}/settings`]) {
      await c.page(url);
    }
  }
  assert.equal((await client(srv.base).get('/api/cron/tick')).status, 401);
  assert.equal(snapshot(), before);
});

test('typed text stays text on My settings and in the outbox', async () => {
  await reset();
  const tom = await as('tom');
  await setClock('2026-10-14T14:00');
  assert.equal((await tom.post('/my-settings/out-of-office', { json: { start_date: '2026-10-20', end_date: '2026-10-21', note: '<b>x</b>' } })).status, 200);
  const page = await tom.page('/my-settings');
  assert.doesNotMatch(page.text, /<b>x<\/b>/);
  assert.match(page.text, /&lt;b&gt;x&lt;\/b&gt;/);
  const ben = await as('ben');
  const c = checkIn('Product daily', E('ben'), '2026-10-14');
  await ben.post(`/checkins/${c.id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked', blocker_text: '<script>y()</script>' } });
  const ob = await (await as('ana')).page('/admin/outbox');
  assert.doesNotMatch(ob.text, /<script>y\(\)/);
});
