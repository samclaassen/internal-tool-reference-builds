'use strict';
// Optional browser click-through of the Phase 2 acceptance checks (not part of npm test).
// Needs /usr/bin/chromium and a running dev server:  node scripts/ui-smoke-phase2.js http://localhost:3000
// It presses "Reset to seed data" first. Drives headless Chromium over CDP (Node 22 built-in WebSocket).
const { spawn } = require('node:child_process');
const BASE = process.argv[2] || 'http://localhost:3123';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

(async () => {
  const chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9334', '--user-data-dir=' + require('node:path').join(require('node:os').tmpdir(), 'cp-ui2-profile-' + process.pid), 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9334/json')).json(); if (targets.find((t) => t.type === 'page')) break; } catch {}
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
  const text = (tid) => evaluate(`(${q(tid)}||{}).textContent`);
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
  const cellText = async (slug, week) => [await text(`cell-hours-${slug}-${week}`), await text(`cell-status-${slug}-${week}`)];
  await send('Page.enable');

  await go(BASE + '/sign-in');
  await click('dev-reset', 1000);
  await signInAs('Maya Chen');

  // 1. Schedule as Maya.
  await go(BASE + '/');
  check('week headers', await evaluate(`[...document.querySelectorAll('[data-testid^="schedule-week-"]')].map(e => e.textContent)`), ['16 Nov', '23 Nov', '30 Nov', '7 Dec', '14 Dec', '21 Dec', '28 Dec', '4 Jan 2027']);
  check('rows', await evaluate(`[...document.querySelectorAll('[data-testid^="schedule-person-name-"]')].map(e => e.textContent)`), ['Ana Lima', 'Ben Cho', 'Jo Park', 'Lee Park', 'Maya Chen', 'Priya Nair', 'Sam Okafor', 'Tom Bennett']);
  check('Lee 16 Nov', await cellText('lee-park', '2026-11-16'), ['40/36', 'Over']);
  check('Ben 23 Nov', await cellText('ben-cho', '2026-11-23'), ['32/24', 'Over']);
  check('Maya 23 Nov', await cellText('maya-chen', '2026-11-23'), ['0/0', 'Off']);
  check('Maya 30 Nov', await cellText('maya-chen', '2026-11-30'), ['44/40', 'Tentative over']);
  check('Jo 21 Dec', await cellText('jo-park', '2026-12-21'), ['0/0', 'Off']);
  // 2. Team row and 8 weeks.
  check('Team 16 Nov', [await text('team-hours-2026-11-16'), await text('team-util-2026-11-16')], ['138/282', '49%']);
  check('Team 23 Nov', [await text('team-hours-2026-11-23'), await text('team-util-2026-11-23')], ['92/156', '59%']);
  check('Maya 8 weeks', [await text('cell-8w-util-maya-chen'), await text('cell-8w-tentative-maya-chen')], ['52%', '74% with tentative']);
  check('Tom 8 weeks', await text('cell-8w-util-tom-bennett'), '0%');
  check('Maya row highlighted', await evaluate(`${q('schedule-row-maya-chen')}.classList.contains('me')`), true);
  await selectByText('schedule-skill-filter', 'Frontend');
  await sleep(800);
  check('Frontend rows', await evaluate(`[...document.querySelectorAll('[data-testid^="schedule-person-name-"]')].map(e => e.textContent)`), ['Lee Park', 'Sam Okafor', 'Tom Bennett']);
  check('Frontend Team 23 Nov', [await text('team-hours-2026-11-23'), await text('team-util-2026-11-23')], ['40/72', '56%']);
  await selectByText('schedule-skill-filter', 'Any skill');
  await sleep(800);
  // 3. Week detail.
  await click('cell-link-priya-nair-2026-11-23', 1000);
  check('detail heading', await text('week-detail-heading'), 'Priya Nair, week of 23 Nov');
  check('detail days', await evaluate(`[...document.querySelectorAll('[data-testid^="week-detail-day-"]')].map(e => e.textContent)`), ['Mon 23 Nov: 6 h', 'Tue 24 Nov: 6 h', 'Wed 25 Nov: Time off', 'Thu 26 Nov: Thanksgiving', 'Fri 27 Nov: Day after Thanksgiving', 'Sat 28 Nov: Not a working day', 'Sun 29 Nov: Not a working day']);
  check('detail capacity', await text('week-detail-capacity'), 'Capacity: 12 h');
  check('detail booking', await text('week-detail-booking-studio-website-refresh'), 'Studio website (Refresh): 4 h · 2 h a day · Confirmed');
  check('detail booked', await text('week-detail-booked'), 'Booked: 4 h of 12 h');
  await click('cell-link-lee-park-2026-11-16', 1000);
  check('Lee Fri 20 Nov', await text('week-detail-day-2026-11-20'), 'Fri 20 Nov: 4 h (time off 4 h)');
  // 4. Members: no Add booking; form says Planners only.
  check('no Add booking for Maya', await exists('schedule-add-booking'), false);
  await go(BASE + '/bookings/new');
  check('form by URL', await text('page-error'), 'Planners only.');

  // 5. Ana books Sam.
  await signInAs('Ana Lima');
  await go(BASE + '/');
  await click('schedule-add-booking', 1000);
  await selectByText('booking-person', 'Sam Okafor');
  await selectByText('booking-project', 'Orchard app redesign');
  await selectByText('booking-phase', 'Design');
  await setVal('booking-first-week', '2026-12-07');
  await setVal('booking-last-week', '2026-12-07');
  await setVal('booking-unit', 'per_week');
  await setVal('booking-hours', '20');
  await sleep(1000);
  check('preview week', await text('booking-preview-week-2026-12-07'), 'Week of 7 Dec: 36 h of 16 h · Over by 20 h');
  check('preview phase', await text('booking-preview-phase'), 'Orchard app redesign (Design): 164 h of 160 h · Over by 4 h');
  await click('booking-save', 1200);
  check('Sam 7 Dec', await cellText('sam-okafor', '2026-12-07'), ['36/16', 'Over']);

  // 6. Priya on Lumen: tentative ticked and locked.
  await go(BASE + '/bookings/new');
  await selectByText('booking-person', 'Priya Nair');
  await selectByText('booking-project', 'Lumen rebrand');
  check('tentative ticked+locked', await evaluate(`[${q('booking-tentative')}.checked, ${q('booking-tentative')}.disabled]`), [true, true]);
  await setVal('booking-first-week', '2026-11-30');
  await setVal('booking-last-week', '2026-11-30');
  await setVal('booking-unit', 'per_day');
  await setVal('booking-hours', '2');
  await click('booking-save', 1200);
  check('Priya 30 Nov', await cellText('priya-nair', '2026-11-30'), ['20/30', '']);

  // 7. Validation messages, inline, keeping what was typed.
  await go(BASE + '/bookings/new');
  await selectByText('booking-person', 'Sam Okafor');
  await selectByText('booking-project', 'Orchard app redesign');
  await setVal('booking-first-week', '2026-12-07');
  await setVal('booking-last-week', '2026-12-07');
  await setVal('booking-unit', 'per_day');
  await setVal('booking-hours', '25');
  await click('booking-save');
  check('25 h a day', await text('booking-form-error'), 'Enter 0.25 to 24 hours a day, in steps of 0.25.');
  check('keeps typed', await evaluate(`${q('booking-hours')}.value`), '25');
  await setVal('booking-unit', 'per_week');
  await setVal('booking-hours', '10.1');
  await click('booking-save');
  check('10.1 h a week', await text('booking-form-error'), 'Enter 0.25 to 168 hours a week, in steps of 0.25.');
  await setVal('booking-hours', '10');
  await setVal('booking-last-week', '2026-11-30');
  await click('booking-save');
  check('last before first', await text('booking-form-error'), "The last week can't be before the first week.");

  // 8. Change Ben 24 -> 16; delete Jo's Brightline Design.
  await go(BASE + '/');
  await click('cell-link-ben-cho-2026-11-16', 1000);
  await click('week-detail-edit-brightline-website-build', 1000);
  check('edit heading', await text('booking-form-heading'), 'Edit booking');
  check('edit hours loaded', await evaluate(`${q('booking-hours')}.value`), '24');
  await setVal('booking-hours', '16');
  await click('booking-save', 1200);
  check('Ben 16 Nov', await cellText('ben-cho', '2026-11-16'), ['24/32', '']);
  check('Ben 23 Nov', await cellText('ben-cho', '2026-11-23'), ['24/24', '']);
  await go(BASE + '/');
  await click('cell-link-jo-park-2026-11-16', 1000);
  await click('week-detail-edit-brightline-website-design', 1000);
  await click('booking-delete', 300);
  check('delete panel', await evaluate(`!${q('booking-delete-panel')}.hidden`), true);
  await click('booking-delete-confirm', 1200);
  check('Jo 16 Nov', await text('cell-hours-jo-park-2026-11-16'), '0/24');
  check('Jo 23 Nov', await text('cell-hours-jo-park-2026-11-23'), '0/24');

  // 9. Time off.
  await signInAs('Maya Chen');
  await go(BASE + '/time-off');
  await setVal('time-off-start', '2026-12-04');
  await setVal('time-off-end', '2026-12-04');
  await click('time-off-save', 1200);
  await go(BASE + '/');
  check('Maya 30 Nov after time off', await cellText('maya-chen', '2026-11-30'), ['44/32', 'Tentative over']);
  await go(BASE + '/time-off');
  await setVal('time-off-start', '2026-11-16');
  await setVal('time-off-end', '2026-11-16');
  await click('time-off-save');
  check('past refused', await text('time-off-form-error'), "Time off can't start in the past. Ask a planner to record it.");
  await setVal('time-off-start', '2026-11-24');
  await setVal('time-off-end', '2026-11-24');
  await click('time-off-save');
  check('overlap refused', await text('time-off-form-error'), 'Overlaps your time off, Mon 23 – Wed 25 Nov.');
  const leeId = await evaluate(`${q('time-off-row-lee-park-2026-11-20')}.getAttribute('data-time-off-id')`);
  check('remove Lee by API', await evaluate(`api('DELETE', '/api/time-off/${leeId}').then(() => 'ok', e => e.message)`), 'You can only remove your own time off.');
  await signInAs('Ana Lima');
  await go(BASE + '/time-off');
  await click('time-off-delete-lee-park-2026-11-20', 300);
  check('delete question', await text('time-off-delete-question'), "Remove Lee Park's time off, Fri 20 Nov?");
  await click('time-off-delete-confirm', 1200);
  await go(BASE + '/');
  check('Lee 16 Nov after removal', await cellText('lee-park', '2026-11-16'), ['40/40', '']);

  // Phone width: the name column stays fixed.
  check('sticky name column', await evaluate(`getComputedStyle(document.querySelector('table.grid td.person')).position`), 'sticky');

  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  ws.close();
  chrome.kill();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
