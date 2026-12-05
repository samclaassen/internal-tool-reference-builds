'use strict';
// Optional browser click-through of the Phase 4 acceptance checks (not part of npm test).
// Needs /usr/bin/chromium and a running dev server:  node scripts/ui-smoke-phase4.js http://localhost:3000
// It presses "Reset to seed data" first. Drives headless Chromium over CDP (Node 22 built-in WebSocket).
// DEVTOOLS_PORT (default 3297) is the Chromium remote-debugging port.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BASE = process.argv[2] || 'http://localhost:3210';
const DEVTOOLS_PORT = Number(process.env.DEVTOOLS_PORT || 3297);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

let chrome = null;
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-ui4-profile-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-ui4-downloads-'));
  chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${DEVTOOLS_PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json`)).json(); if (targets.find((t) => t.type === 'page')) break; } catch {}
    await sleep(200);
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(expr + ' -> ' + JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  const go = async (url) => { await send('Page.navigate', { url }); await sleep(800); };
  const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
  const text = (tid) => evaluate(`((${q(tid)}||{}).textContent||'').trim()`);
  const exists = (tid) => evaluate(`!!${q(tid)}`);
  const click = async (tid, wait = 800) => { await evaluate(`${q(tid)}.click()`); await sleep(wait); };
  const setVal = async (tid, v) => {
    await evaluate(`(() => { const el = ${q(tid)}; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  };
  const selectByText = async (tid, startsWith) => {
    await evaluate(`(() => { const s = ${q(tid)}; s.value = [...s.options].find(o => o.text.startsWith(${JSON.stringify(startsWith)})).value; s.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  };
  const check = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ' expected ' + JSON.stringify(expected)}`);
  };
  const signInAs = async (name) => {
    await selectByText('dev-sign-in-as', name);
    await click('dev-sign-in-button', 1000);
  };
  await send('Page.enable');
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

  /** Outbox rows as [recipient, kind, subject, status, attempts] in page order (newest first). */
  const outboxRows = () =>
    evaluate(`[...document.querySelectorAll('[data-testid="outbox-row"]')].map(r => ['recipient','kind','subject','status','attempts'].map(c => r.querySelector('[data-testid="outbox-' + c + '"]').textContent.trim()))`);
  let seen = 0;
  const newRows = async () => {
    await go(BASE + '/admin/outbox');
    const rows = await outboxRows();
    const fresh = rows.slice(0, rows.length - seen);
    seen = rows.length;
    return fresh.map((r) => r.slice(0, 4)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  };
  const sorted = (rows) => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const openBody = async (subjectStart, recipient) => {
    await evaluate(`[...document.querySelectorAll('[data-testid="outbox-row"]')].find(r => r.querySelector('[data-testid="outbox-subject"]').textContent.startsWith(${JSON.stringify(subjectStart)}) && r.querySelector('[data-testid="outbox-recipient"]').textContent === ${JSON.stringify(recipient)}).click()`);
    await sleep(200);
    return text('outbox-body');
  };
  const dana = async () => { await signInAs('Dana Ruiz'); };

  await go(BASE + '/sign-in');
  await click('dev-reset', 1000);
  await dana();
  await go(BASE + '/admin/outbox');
  check('outbox empty', await exists('outbox-empty'), true);

  // 1. Ana books Sam on Orchard Design, 20 h a week, week of 7 Dec.
  await signInAs('Ana Lima');
  await go(BASE + '/bookings/new');
  await selectByText('booking-person', 'Sam Okafor');
  await selectByText('booking-project', 'Orchard app redesign');
  await selectByText('booking-phase', 'Design');
  await setVal('booking-first-week', '2026-12-07');
  await setVal('booking-last-week', '2026-12-07');
  await setVal('booking-hours', '20');
  await evaluate(`(() => { const s = ${q('booking-unit')}; s.value = 'per_week'; s.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  await sleep(500);
  await click('booking-save', 1200);
  await dana();
  check('1. three notifications', await newRows(), sorted([
    ['Dana Ruiz', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)', 'logged'],
    ['Sam Okafor', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)', 'logged'],
    ['Sam Okafor', 'booking_added', 'New booking: Orchard app redesign (Design)', 'logged'],
  ]));
  check('1. body', await openBody('New booking', 'Sam Okafor'), 'Ana Lima booked you on Orchard app redesign (Design): 20 h a week, week of 7 Dec.');
  check('1. nothing to Ana', (await outboxRows()).some((r) => r[0] === 'Ana Lima'), false);
  check('1. time cell', await text('outbox-time'), 'Wed 18 Nov 09:00');

  // 2. Ben Cho Build 24 -> 16.
  await signInAs('Ana Lima');
  await go(BASE + '/projects');
  await click('project-link-brightline-website', 1000);
  await click('project-booking-edit-ben-cho-build', 1200);
  await setVal('booking-hours', '16');
  await sleep(400);
  await click('booking-save', 1200);
  await dana();
  check('2. one booking changed', await newRows(), [['Ben Cho', 'booking_changed', 'Booking changed: Brightline website (Build)', 'logged']]);
  check('2. body', (await openBody('Booking changed', 'Ben Cho')).includes('Before: 24 h a week, weeks of 16 Nov to 14 Dec. Now: 16 h a week, weeks of 16 Nov to 14 Dec.'), true);

  // 3. Priya Lumen 10 -> 12.
  await signInAs('Ana Lima');
  await go(BASE + '/projects');
  await click('project-link-lumen-rebrand', 1000);
  await click('project-booking-edit-priya-nair-identity', 1200);
  await setVal('booking-hours', '12');
  await sleep(400);
  await click('booking-save', 1200);
  await dana();
  check('3. nothing new', await newRows(), []);

  // 4. Confirm Lumen rebrand.
  await signInAs('Ana Lima');
  await go(BASE + '/projects');
  await click('project-link-lumen-rebrand', 1000);
  await click('project-confirm', 300);
  await click('project-action-confirm', 1200);
  await dana();
  check('4. four notifications', await newRows(), sorted([
    ['Maya Chen', 'project_confirmed', 'Confirmed: Lumen rebrand', 'logged'],
    ['Priya Nair', 'project_confirmed', 'Confirmed: Lumen rebrand', 'logged'],
    ['Dana Ruiz', 'over_capacity', 'Over capacity: Maya Chen, 3 weeks from 30 Nov', 'logged'],
    ['Maya Chen', 'over_capacity', 'Over capacity: Maya Chen, 3 weeks from 30 Nov', 'logged'],
  ]));
  check('4. Priya body', (await openBody('Confirmed', 'Priya Nair')).includes('Identity, 12 h a week, weeks of 30 Nov to 14 Dec'), true);
  check('4. Maya over body', (await openBody('Over capacity: Maya', 'Maya Chen')).split('\n'), [
    'Week of 30 Nov: 44 h booked, 40 h capacity, 4 h over.',
    'Week of 7 Dec: 44 h booked, 40 h capacity, 4 h over.',
    'Week of 14 Dec: 44 h booked, 40 h capacity, 4 h over.',
  ]);

  // 5. Ana adds time off for Ben, Mon 30 Nov - Tue 1 Dec.
  await signInAs('Ana Lima');
  await go(BASE + '/time-off');
  await selectByText('time-off-person', 'Ben Cho');
  await setVal('time-off-start', '2026-11-30');
  await setVal('time-off-end', '2026-12-01');
  await click('time-off-kind-full', 100);
  await click('time-off-save', 1200);
  await dana();
  check('5. time off notifications', await newRows(), sorted([
    ['Ben Cho', 'time_off_added', 'Time off added: Mon 30 Nov – Tue 1 Dec', 'logged'],
    ['Dana Ruiz', 'over_capacity', 'Over capacity: Ben Cho, week of 30 Nov (24 h of 16 h)', 'logged'],
    ['Ben Cho', 'over_capacity', 'Over capacity: Ben Cho, week of 30 Nov (24 h of 16 h)', 'logged'],
  ]));

  // 6. Maya adds time off for Fri 4 Dec.
  await signInAs('Maya Chen');
  await go(BASE + '/time-off');
  await setVal('time-off-start', '2026-12-04');
  await setVal('time-off-end', '2026-12-04');
  await click('time-off-kind-full', 100);
  await click('time-off-save', 1200);
  await go(BASE + '/');
  check('6. Maya 30 Nov', [await text('cell-hours-maya-chen-2026-11-30'), await text('cell-status-maya-chen-2026-11-30')], ['44/32', 'Over']);
  await dana();
  check('6. nothing new', await newRows(), []);

  // 7. Export, Weekly load CSV, weeks of 16 Nov to 23 Nov.
  await signInAs('Ana Lima');
  check('nav Export for Ana', await exists('nav-export'), true);
  await click('nav-export', 1000);
  await setVal('export-first-week', '2026-11-16');
  await setVal('export-last-week', '2026-11-23');
  await sleep(500);
  check('7. weekly file name', await text('export-weekly-load-filename'), 'weekly-load-2026-11-16-to-2026-11-23.csv');
  check('7. weekly rows', await text('export-weekly-load-rows'), '16 rows');
  await click('export-weekly-load', 1500);
  const weeklyPath = path.join(downloads, 'weekly-load-2026-11-16-to-2026-11-23.csv');
  check('7. downloaded', fs.existsSync(weeklyPath), true);
  if (fs.existsSync(weeklyPath)) {
    const lines = fs.readFileSync(weeklyPath, 'utf8').split('\n');
    check('7. 16 rows + header', lines.length, 17);
    check('7. Lee 16 Nov', lines.find((l) => l.startsWith('Lee Park,lee@larkspur.example,2026-11-16')), 'Lee Park,lee@larkspur.example,2026-11-16,36,40,0,40,-4,111,over');
    check('7. Maya 23 Nov', lines.find((l) => l.startsWith('Maya Chen,maya@larkspur.example,2026-11-23')), 'Maya Chen,maya@larkspur.example,2026-11-23,0,0,0,0,0,,off');
  }

  // 8. Bookings CSV, week of 23 Nov.
  await setVal('export-first-week', '2026-11-23');
  await setVal('export-last-week', '2026-11-23');
  await sleep(500);
  await click('export-bookings', 1500);
  const bookingsPath = path.join(downloads, 'bookings-2026-11-23-to-2026-11-23.csv');
  check('8. downloaded', fs.existsSync(bookingsPath), true);
  if (fs.existsSync(bookingsPath)) {
    const rows = fs.readFileSync(bookingsPath, 'utf8').split('\n').slice(1).map((l) => l.split(','));
    check('8. six rows in order', rows.map((r) => [r[1], r[3], r[5], r[6]]), [
      ['Ben Cho', 'Brightline website', 'Build', '16'],
      ['Ben Cho', 'Studio website', 'Refresh', '8'],
      ['Jo Park', 'Brightline website', 'Design', '16'],
      ['Lee Park', 'Brightline website', 'Build', '24'],
      ['Priya Nair', 'Studio website', 'Refresh', '4'],
      ['Sam Okafor', 'Brightline website', 'Build', '16'],
    ]);
  }
  // Inline error.
  await setVal('export-first-week', '2026-11-18');
  await sleep(500);
  check('export error', await text('export-error'), 'Weeks start on a Monday.');
  await setVal('export-first-week', '2026-11-16');
  await setVal('export-last-week', '2027-11-15');
  await sleep(500);
  check('export 52 weeks', await text('export-error'), 'Pick up to 52 weeks.');

  // 9. Maya: no Export or Outbox; refused by URL and API.
  await signInAs('Maya Chen');
  check('9. no nav-export', await exists('nav-export'), false);
  check('9. no nav-admin', await exists('nav-admin'), false);
  await go(BASE + '/export');
  check('9. Export page', await text('page-error'), 'Planners only.');
  await go(BASE + '/admin/outbox');
  check('9. Outbox page', await text('page-error'), 'Admins only.');
  check('9. weekly CSV refused', await evaluate(`fetch('/api/export/weekly-load.csv?first_week=2026-11-16&last_week=2026-11-23').then(r => r.status + ' ' + r.headers.get('content-type').split(';')[0])`), '403 application/json');
  check('9. bookings CSV refused', await evaluate(`api('GET', '/api/export/bookings.csv?first_week=2026-11-16&last_week=2026-11-23').then(() => 'ok', e => e.message)`), 'Planners only.');

  // Retry failed: switch the sender to "every send fails", make a change, then back to logged and retry.
  await dana();
  await selectByText('dev-email-mode', 'every send fails');
  await sleep(300);
  await signInAs('Ana Lima');
  await go(BASE + '/projects');
  await click('project-link-studio-website', 1000);
  await click('project-booking-edit-ben-cho-refresh', 1200);
  await setVal('booking-hours', '6');
  await sleep(400);
  await click('booking-save', 1200);
  await dana();
  await go(BASE + '/admin/outbox');
  const failedRow = (await outboxRows())[0];
  check('failed row', failedRow, ['Ben Cho', 'booking_changed', 'Booking changed: Studio website (Refresh)', 'failed', '1']);
  check('failed error cell', await text('outbox-error'), 'Simulated send failure.');
  await selectByText('dev-email-mode', 'none configured');
  await sleep(300);
  await click('outbox-retry-failed', 1200);
  check('retry result', await text('outbox-retry-result'), 'Retried 1 notification.');
  check('retried row', (await outboxRows())[0], ['Ben Cho', 'booking_changed', 'Booking changed: Studio website (Refresh)', 'logged', '2']);
  check('error cleared', await text('outbox-error'), '');

  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  ws.close();
  chrome.kill();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); if (chrome) chrome.kill(); process.exit(1); });
