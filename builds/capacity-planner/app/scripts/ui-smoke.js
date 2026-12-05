'use strict';
// Optional browser smoke test for Phase 1 (not part of npm test). Needs /usr/bin/chromium and a running dev server:
//   node scripts/ui-smoke.js http://localhost:3000   (start from fresh seed data: Reset to seed data first)
// Drive the running app in headless Chromium over CDP (Node 22 built-in WebSocket).
const { spawn } = require('node:child_process');
const BASE = process.argv[2] || 'http://localhost:3123';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9333', '--user-data-dir=' + require('node:path').join(require('node:os').tmpdir(), 'cp-ui-profile-' + process.pid), 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); if (targets.find((t) => t.type === 'page')) break; } catch {}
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
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  const go = async (url) => { await send('Page.navigate', { url }); await sleep(700); };
  const text = (tid) => evaluate(`(document.querySelector('[data-testid="${tid}"]')||{}).textContent`);
  const click = async (tid, wait = 700) => { await evaluate(`document.querySelector('[data-testid="${tid}"]').click()`); await sleep(wait); };
  const setVal = (tid, v) => evaluate(`document.querySelector('[data-testid="${tid}"]').value = ${JSON.stringify(v)}`);
  const check = (label, actual, expected) => console.log(`${actual === expected ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${actual === expected ? '' : ' expected ' + JSON.stringify(expected)}`);
  await send('Page.enable');

  await go(BASE + '/sign-in');
  check('clock', await text('dev-clock'), 'Today: Wed 18 Nov 2026');
  // Sign in as Maya via the toolbar; admin pages say Admins only.
  await evaluate(`(() => { const s = document.querySelector('[data-testid="dev-sign-in-as"]'); s.value = [...s.options].find(o => o.text.startsWith('Maya Chen')).value; })()`);
  await click('dev-sign-in-button', 1000);
  check('signed in as Maya', (await text('signed-in-as')).trim().startsWith('Maya Chen'), true);
  await go(BASE + '/admin/people');
  check('Maya admin page', await text('page-error'), 'Admins only.');
  // Sign in as Dana.
  await evaluate(`(() => { const s = document.querySelector('[data-testid="dev-sign-in-as"]'); s.value = [...s.options].find(o => o.text.startsWith('Dana Ruiz')).value; })()`);
  await click('dev-sign-in-button', 1000);
  await go(BASE + '/admin/people');
  check('people rows', await evaluate(`document.querySelectorAll('[data-testid^="person-row-"]').length`), 9);
  // Edit Priya: Friday 25 -> error inline; form keeps what was typed.
  await click('person-edit-priya-nair', 300);
  await setVal('person-form-fri', '25');
  await click('person-form-save');
  check('Fri 25 error', await text('person-form-error'), 'Enter 0 to 24 hours a day, in steps of 0.25.');
  check('form keeps typed value', await evaluate(`document.querySelector('[data-testid="person-form-fri"]').value`), '25');
  await setVal('person-form-fri', '6.1');
  await click('person-form-save');
  check('Fri 6.1 error', await text('person-form-error'), 'Enter 0 to 24 hours a day, in steps of 0.25.');
  for (const d of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) await setVal(`person-form-${d}`, '0');
  await click('person-form-save');
  check('all zero error', await text('person-form-error'), 'Someone on the schedule needs at least one working day.');
  for (const d of ['mon', 'tue', 'wed', 'thu']) await setVal(`person-form-${d}`, '6');
  await setVal('person-form-fri', '4');
  await click('person-form-save', 1000);
  check('Priya 28 h', await evaluate(`document.querySelector('[data-testid="person-row-priya-nair"] [data-testid="person-weekly-hours"]').textContent`), '28 h a week');
  // Deactivate Lee -> error; Tom -> inactive.
  await click('person-deactivate-lee-park');
  check('Lee refused', await text('people-error'), 'Lee Park has 1 booking that runs this week or later. End or delete it first.');
  await click('person-deactivate-tom-bennett', 1000);
  check('Tom inactive', await evaluate(`document.querySelector('[data-testid="person-row-tom-bennett"] [data-testid="person-active"]').textContent`), 'Inactive');
  // Ben off schedule via form.
  await click('person-edit-ben-cho', 300);
  await evaluate(`document.querySelector('[data-testid="person-form-on-schedule"]').checked = false`);
  await click('person-form-save');
  check('Ben refused', await text('person-form-error'), 'Ben Cho has 2 bookings that run this week or later. End or delete them first.');
  // Dana to planner.
  await click('person-edit-dana-ruiz', 300);
  await setVal('person-form-role', 'planner');
  await click('person-form-save');
  check('Dana refused', await text('person-form-error'), 'There must be at least one active admin.');

  // Skills.
  await go(BASE + '/admin/skills');
  check('UI design count', await evaluate(`document.querySelector('[data-testid="skill-row-ui-design"] [data-testid="skill-count"]').textContent`), '2');
  await setVal('skill-name-input', 'ui design');
  await click('skill-add');
  check('dup skill', await text('skills-error'), "There's already a skill called UI design.");
  await click('skill-delete-illustration', 500);
  check('delete question', await text('skill-delete-question'), 'Remove Illustration from 1 person?');
  await click('skill-delete-confirm', 1000);
  check('illustration gone', await evaluate(`!!document.querySelector('[data-testid="skill-row-illustration"]')`), false);

  // Holidays.
  await go(BASE + '/admin/holidays?year=2026');
  check('holiday rows 2026', await evaluate(`[...document.querySelectorAll('[data-testid^="holiday-row-"]')].map(r => r.querySelector('[data-testid="holiday-date"]').textContent + ' ' + r.querySelector('[data-testid="holiday-name"]').textContent).join(' | ')`), 'Thu 26 Nov Thanksgiving | Fri 27 Nov Day after Thanksgiving | Fri 25 Dec Christmas Day');
  await setVal('holiday-date-input', '2026-12-25');
  await setVal('holiday-name-input', 'Again');
  await click('holiday-add');
  check('dup holiday', await text('holidays-error'), "There's already a holiday on Fri 25 Dec.");
  await go(BASE + '/admin/holidays?year=2027');
  check('2027', await evaluate(`document.querySelector('[data-testid="holiday-row-2027-01-01"] [data-testid="holiday-date"]').textContent`), 'Fri 1 Jan 2027');

  // Toolbar: +1 day, sign in as Tom, reset.
  await click('dev-clock-plus-day', 1000);
  check('+1 day', await text('dev-clock'), 'Today: Thu 19 Nov 2026');
  await evaluate(`(() => { const s = document.querySelector('[data-testid="dev-sign-in-as"]'); s.value = [...s.options].find(o => o.text.startsWith('Tom Bennett')).value; })()`);
  await click('dev-sign-in-button', 1000);
  check('Tom denied', await text('signin-error'), 'Ask an admin to add you.');
  await click('dev-reset', 1000);
  check('reset clock', await text('dev-clock'), 'Today: Wed 18 Nov 2026');
  await evaluate(`(() => { const s = document.querySelector('[data-testid="dev-sign-in-as"]'); s.value = [...s.options].find(o => o.text.startsWith('Dana Ruiz')).value; })()`);
  await click('dev-sign-in-button', 1000);
  await go(BASE + '/admin/people');
  check('Tom active after reset', await evaluate(`document.querySelector('[data-testid="person-row-tom-bennett"] [data-testid="person-active"]').textContent`), 'Active');
  check('Priya 30 h after reset', await evaluate(`document.querySelector('[data-testid="person-row-priya-nair"] [data-testid="person-weekly-hours"]').textContent`), '30 h a week');
  check('Jo skills after reset', await evaluate(`document.querySelector('[data-testid="person-row-jo-park"] [data-testid="person-skills"]').textContent`), 'Illustration, UI design');

  ws.close();
  chrome.kill();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
