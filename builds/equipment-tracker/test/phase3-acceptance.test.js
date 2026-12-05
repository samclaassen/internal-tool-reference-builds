'use strict';
// The Phase 3 acceptance checks, in order, over HTTP against a real server, starting from a fresh reset.
// Everything is done through the same forms a person clicks: the dev bar's Run job now / Move the clock forward,
// Asset checks' Start / Close, and My equipment's answer buttons.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

let app;
let base;
let dir;
const CRON_SECRET = 'test-cron-secret';

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-p3-'));
  app = createApp({ dbPath: path.join(dir, 'app.db'), dev: true, emailLog: null, cronSecret: CRON_SECRET });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
});

test.after(() => {
  app.server.close();
  app.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (p, fields, cookie, headers = {}) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie: cookie || '', 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });
const get = (p, cookie) => fetch(base + p, { redirect: 'manual', headers: { cookie: cookie || '' } });
const page = async (p, cookie) => (await get(p, cookie)).text();
async function signInAs(personId) {
  const r = await post('/dev/sign-in-as', { person_id: personId, back: '/' });
  return r.headers.get('set-cookie').split(';')[0];
}
const testid = (htmlText, id) => {
  const m = new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(htmlText);
  return m ? m[1].trim() : null;
};
const attr = (htmlText, id, name) => {
  const m = new RegExp(`data-testid="${id}"[^>]*?\\s${name}="([^"]*)"`).exec(htmlText);
  return m ? m[1] : null;
};
const block = (htmlText, id, tagName = 'tr') => {
  const m = new RegExp(`<${tagName}[^>]*data-testid="${id}"[\\s\\S]*?</${tagName}>`).exec(htmlText);
  return m ? m[0] : null;
};
const unescape = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const flashOf = async (r, cookie) => {
  assert.equal(r.status, 303);
  const flash = (r.headers.get('set-cookie') || '').split(/,\s*(?=et_)/).find((c) => c.startsWith('et_flash='));
  const text = flash ? decodeURIComponent(flash.split(';')[0].slice('et_flash='.length)) : null;
  // Follow the redirect with the flash cookie, as a browser would, and return the text and the page.
  const html = await page(r.headers.get('location'), [cookie, flash && flash.split(';')[0]].filter(Boolean).join('; '));
  return { text, html };
};
const outboxRows = () => app.db.prepare('SELECT * FROM notification ORDER BY created_at, rowid').all().map((r) => ({ ...r }));
const runJob = (cookie) => post('/dev/run-job', { back: '/admin/outbox' }, cookie);

let ben;

test('reset to seed data', async () => {
  assert.equal((await post('/dev/reset', {})).status, 303);
  ben = await signInAs('person-ben');
  assert.equal(outboxRows().length, 0);
  const items = await page('/items', ben);
  assert.match(items, /data-testid="dev-run-job"/);
  assert.equal(attr(items, 'dev-job-result', 'data-ran'), 'false');
  // R7 on the seed day: NW-0001 Ending soon (20 days), NW-0002 Covered, NW-0005 Expired, NW-0006 Covered.
  const w = (tag) => attr(block(items, `item-row-${tag}`), 'cell-warranty', 'data-warranty-state');
  assert.equal(w('NW-0001'), 'ending_soon');
  assert.equal(testid(block(items, 'item-row-NW-0001'), 'cell-warranty'), 'Ending soon (20 days)');
  assert.equal(w('NW-0002'), 'covered');
  assert.equal(w('NW-0005'), 'expired');
  assert.equal(w('NW-0006'), 'covered');
});

test('check 1: the job emails the IT admins one reminder for NW-0001 and none for NW-0005; a second run sends nothing new', async () => {
  const r = await runJob(ben);
  const { text, html } = await flashOf(r, ben);
  assert.match(text, /warranty reminders for NW-0001 \(2 emails to IT\)/);
  const mails = outboxRows().filter((n) => n.kind === 'warranty_reminder');
  assert.equal(mails.length, 2);
  assert.deepEqual(mails.map((m) => m.to_email).sort(), ['ben@fernway.example', 'dana@fernway.example']);
  const nw1 = app.db.prepare("SELECT warranty_end FROM item WHERE tag = 'NW-0001'").get().warranty_end;
  const [, m, d] = nw1.split('-').map(Number);
  const md = `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}`;
  assert.ok(mails.every((x) => x.subject === `Warranty ending ${md}: NW-0001 MacBook Pro 14 (Lee Park)` && x.status === 'logged'));
  assert.ok(!outboxRows().some((n) => /NW-0005/.test(n.subject)));
  // The result summary in the dev bar and the outbox page.
  assert.equal(attr(html, 'dev-job-result', 'data-warranty-reminders'), '1');
  assert.equal(attr(html, 'dev-job-result-warranty', 'data-tags'), 'NW-0001');
  assert.match(html, /data-testid="outbox-subject">Warranty ending [A-Z][a-z]{2} \d+: NW-0001 MacBook Pro 14 \(Lee Park\)</);
  // The event is on the item's log.
  assert.match(await page('/items/NW-0001', ben), /data-event-type="warranty_reminded"/);

  const again = await flashOf(await runJob(ben), ben);
  assert.match(again.text, /no warranty reminders; no asset check reminders; no failed emails to retry/);
  assert.equal(attr(again.html, 'dev-job-result', 'data-warranty-reminders'), '0');
  assert.equal(outboxRows().length, 2);
});

test('check 2: at T+123 days the job sends reminders for NW-0002, NW-0003 and NW-0008', async () => {
  const r = await post('/dev/clock', { days: '123', back: '/items' }, ben);
  assert.equal(r.status, 303);
  assert.equal(app.clock.offsetDays(), 123);
  const items = await page('/items', ben);
  // 30 days before Mar 15, 2027 (on the example dates): NW-0002, NW-0003, NW-0008 are Ending soon (30 days).
  for (const tag of ['NW-0002', 'NW-0003', 'NW-0008']) {
    assert.equal(testid(block(items, `item-row-${tag}`), 'cell-warranty'), 'Ending soon (30 days)', tag);
  }
  assert.equal(testid(items, 'total-ending-soon'), '3');
  const before = outboxRows().length;
  const { text, html } = await flashOf(await runJob(ben), ben);
  assert.match(text, /warranty reminders for NW-0002, NW-0003, NW-0008 \(6 emails to IT\)/);
  const fresh = outboxRows().slice(before);
  assert.equal(fresh.length, 6);
  const subjects = [...new Set(fresh.map((n) => n.subject))].sort();
  assert.equal(subjects.length, 3);
  assert.match(subjects[0], /^Warranty ending [A-Z][a-z]{2} \d+: NW-0002 MacBook Air 13 \(Jo Park\)$/);
  assert.match(subjects[1], /^Warranty ending [A-Z][a-z]{2} \d+: NW-0003 Dell 27 monitor \(Jo Park\)$/);
  assert.match(subjects[2], /^Warranty ending [A-Z][a-z]{2} \d+: NW-0008 Dell 27 monitor \(in stock\)$/);
  assert.equal(attr(html, 'dev-job-result-warranty', 'data-tags'), 'NW-0002,NW-0003,NW-0008');
  // NW-0006 (in repair) expired before anyone ran the job on its reminder day: nothing. NW-0001 is not reminded twice.
  assert.ok(!fresh.some((n) => /NW-0006|NW-0001|NW-0005|NW-0007/.test(n.subject)));
});

let checkId;

test('check 3: starting an asset check emails Lee, Jo and Sam once each; a second start is refused', async () => {
  const before = await page('/checks', ben);
  assert.equal(attr(before, 'start-check-preview', 'data-items'), '4');
  assert.equal(attr(before, 'start-check-preview', 'data-people'), '3');
  assert.match(before, /data-testid="no-open-check"/);
  const n0 = outboxRows().length;
  const { text, html } = await flashOf(await post('/checks', {}, ben), ben);
  assert.equal(text, 'Started an asset check: 4 items with 3 people. Each of them has been emailed.');
  checkId = attr(html, 'open-check', 'data-check-id');
  assert.ok(checkId);
  const mails = outboxRows().slice(n0);
  assert.deepEqual(mails.map((m) => m.to_email).sort(), ['jo@fernway.example', 'lee@fernway.example', 'sam@fernway.example']);
  assert.ok(mails.every((m) => m.subject === 'Please confirm the equipment you have' && m.kind === 'check_started'));
  const joMail = mails.find((m) => m.to_email === 'jo@fernway.example');
  assert.match(joMail.body, /NW-0002/);
  assert.match(joMail.body, /NW-0003/);
  assert.match(joMail.body, /\/my/);
  // Progress by person.
  for (const id of ['person-lee', 'person-jo', 'person-sam']) assert.ok(block(html, `check-progress-row-${id}`), id);
  assert.equal(attr(block(html, 'check-progress-row-person-jo'), 'check-progress-pending', 'data-value'), '2');
  assert.equal(attr(html, 'open-check-counts-pending', 'data-value'), '4');

  const second = await post('/checks', {}, ben);
  assert.equal(second.status, 409);
  assert.match(unescape(testid(await second.text(), 'form-error')), /^An asset check is already open \(started [A-Z][a-z]{2} \d+, \d{4}\)\. Close it before starting another one\.$/);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM asset_check').get().n, 1);
  assert.equal(outboxRows().length, n0 + 3);
  // Employees cannot open or start checks.
  const lee = await signInAs('person-lee');
  assert.equal((await get('/checks', lee)).status, 403);
  assert.equal((await post('/checks', {}, lee)).status, 403);
});

test('check 4: Jo has NW-0002 and not NW-0003 ("Left at the old office"); IT is emailed "Disputed: NW-0003 Dell 27 monitor (Jo Park)"', async () => {
  const jo = await signInAs('person-jo');
  const home = await page('/', jo);
  assert.match(home, /data-testid="my-check"/);
  assert.equal(attr(home, 'my-check', 'data-pending'), '2');
  const formAction = (tag) => /action="([^"]+)"/.exec(block(home, `my-check-answer-form-${tag}`, 'form'))[1];
  assert.match(home, /data-testid="check-have-it-NW-0002"/);
  assert.match(home, /data-testid="check-dont-have-it-NW-0003"/);
  assert.match(home, /data-testid="check-note-NW-0003"/);

  const n0 = outboxRows().length;
  const have = await flashOf(await post(formAction('NW-0002'), { note: '', answer: 'have_it' }, jo), jo);
  assert.equal(have.text, 'Thanks. You confirmed you have NW-0002.');
  assert.equal(attr(have.html, 'my-check-answer-NW-0002', 'data-answer'), 'have_it');
  assert.equal(outboxRows().length, n0);

  // "I don't have it" without a note is refused.
  const blank = await post(formAction('NW-0003'), { note: '', answer: 'dont_have_it' }, jo);
  assert.equal(blank.status, 400);
  assert.equal(unescape(testid(await blank.text(), 'form-error')), 'Add a note (5 to 300 characters) saying what happened to NW-0003.');

  const dont = await flashOf(await post(formAction('NW-0003'), { note: 'Left at the old office', answer: 'dont_have_it' }, jo), jo);
  assert.equal(dont.text, "Thanks. IT has been told you don't have NW-0003.");
  assert.equal(attr(dont.html, 'my-check-answer-NW-0003', 'data-answer'), 'dont_have_it');
  assert.match(dont.html, /data-testid="my-check-done"/);
  const disputed = outboxRows().slice(n0);
  assert.deepEqual(disputed.map((m) => m.to_email).sort(), ['ben@fernway.example', 'dana@fernway.example']);
  assert.ok(disputed.every((m) => m.subject === 'Disputed: NW-0003 Dell 27 monitor (Jo Park)' && m.body.includes('Left at the old office')));

  // Answers are final; and nobody else can answer Jo's questions.
  const twice = await post(formAction('NW-0002'), { answer: 'dont_have_it', note: 'Changed my mind' }, jo);
  assert.equal(twice.status, 409);
  const sam = await signInAs('person-sam');
  const forged = await post(formAction('NW-0002'), { answer: 'have_it' }, sam);
  assert.equal(forged.status, 403);

  const checksPage = await page('/checks', ben);
  const joRow = block(checksPage, 'check-progress-row-person-jo');
  assert.equal(attr(joRow, 'check-progress-confirmed', 'data-value'), '1');
  assert.equal(attr(joRow, 'check-progress-disputed', 'data-value'), '1');
  assert.equal(testid(joRow, 'check-progress-status'), 'Done');
  assert.equal(testid(block(checksPage, 'check-response-row-NW-0003'), 'check-response-note'), 'Left at the old office');
});

test('check 5: seven days later the job reminds Lee and Sam only; closing shows 1 confirmed, 1 disputed, 2 unanswered', async () => {
  // Six days later: not yet.
  await post('/dev/clock', { days: '6', back: '/checks' }, ben);
  let n0 = outboxRows().length;
  const early = await flashOf(await runJob(ben), ben);
  assert.match(early.text, /no asset check reminders/);
  assert.equal(outboxRows().length, n0);

  await post('/dev/clock', { days: '1', back: '/checks' }, ben);
  assert.equal(app.clock.offsetDays(), 130);
  n0 = outboxRows().length;
  const { text, html } = await flashOf(await runJob(ben), ben);
  assert.match(text, /asset check reminders to Lee Park, Sam Okafor/);
  assert.equal(attr(html, 'dev-job-result-check-reminders', 'data-people'), 'person-lee,person-sam');
  const reminders = outboxRows().slice(n0);
  assert.deepEqual(reminders.map((m) => m.to_email).sort(), ['lee@fernway.example', 'sam@fernway.example']);
  assert.ok(reminders.every((m) => m.subject === 'Reminder: please confirm your equipment'));
  // Not twice.
  n0 = outboxRows().length;
  await runJob(ben);
  assert.equal(outboxRows().length, n0);

  const open = await page('/checks', ben);
  assert.notEqual(testid(block(open, 'check-progress-row-person-lee'), 'check-progress-reminded'), null);
  const closed = await flashOf(await post(`/checks/${checkId}/close`, {}, ben), ben);
  assert.equal(closed.text, 'Closed the asset check: 1 confirmed, 1 disputed, 2 unanswered.');
  assert.equal(attr(closed.html, 'check-detail', 'data-closed'), 'true');
  assert.equal(attr(closed.html, 'check-summary-confirmed', 'data-value'), '1');
  assert.equal(attr(closed.html, 'check-summary-disputed', 'data-value'), '1');
  assert.equal(attr(closed.html, 'check-summary-unanswered', 'data-value'), '2');
  // Past checks on the Asset checks page.
  const after = await page('/checks', ben);
  const row = block(after, `past-check-row-${checkId}`);
  assert.equal(attr(row, 'past-check-confirmed', 'data-value'), '1');
  assert.equal(attr(row, 'past-check-disputed', 'data-value'), '1');
  assert.equal(attr(row, 'past-check-unanswered', 'data-value'), '2');
  assert.match(after, /data-testid="no-open-check"/);
  // Closed: answering is refused, and a new check can start.
  const lee = await signInAs('person-lee');
  const leeHome = await page('/my', lee);
  assert.match(leeHome, /data-testid="my-check-none"/);
  const resp = app.db.prepare("SELECT r.id FROM check_response r JOIN item i ON i.id = r.item_id WHERE i.tag = 'NW-0001'").get().id;
  const late = await post(`/my/check/${resp}`, { answer: 'have_it' }, lee);
  assert.equal(late.status, 409);
  assert.match(unescape(testid(await late.text(), 'form-error')), /^This asset check is closed\./);
  const types = app.db.prepare("SELECT type FROM event WHERE type IN ('check_started', 'check_answered', 'check_closed') ORDER BY rowid").all().map((e) => e.type);
  assert.deepEqual(types, ['check_started', 'check_answered', 'check_answered', 'check_closed']);
});

test('section 11: the cron endpoint needs the CRON_SECRET header', async () => {
  assert.equal((await fetch(`${base}/cron/hourly`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base}/cron/hourly`, { method: 'POST', headers: { 'x-cron-secret': 'wrong' } })).status, 401);
  const ok = await fetch(`${base}/cron/hourly`, { method: 'POST', headers: { 'x-cron-secret': CRON_SECRET } });
  assert.equal(ok.status, 200);
  const summary = await ok.json();
  assert.equal(summary.trigger, 'cron');
  assert.ok(Array.isArray(summary.warranty));
  const bearer = await fetch(`${base}/cron/hourly`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  assert.equal(bearer.status, 200);
});
