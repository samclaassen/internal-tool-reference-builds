'use strict';
// Optional browser click-through of the Phase 3 acceptance checks (not part of npm test).
// Needs /usr/bin/chromium and a running dev server:  node scripts/ui-smoke-phase3.js http://localhost:3000
// It presses "Reset to seed data" first. Drives headless Chromium over CDP (Node 22 built-in WebSocket).
const { spawn } = require('node:child_process');
const BASE = process.argv[2] || 'http://localhost:3123';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

let chrome = null;
(async () => {
  chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9335', '--user-data-dir=' + require('node:path').join(require('node:os').tmpdir(), 'cp-ui3-profile-' + process.pid), 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9335/json')).json(); if (targets.find((t) => t.type === 'page')) break; } catch {}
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

  const texts = (prefix) => evaluate(`[...document.querySelectorAll('[data-testid^="${prefix}"]')].map(e => e.textContent.trim())`);
  const rowCells = async (prefix, k, fields) => { const out = []; for (const f of fields) out.push((await text(`${prefix}-${f}-${k}`)).trim()); return out; };
  const projectRow = (k) => rowCells('project', k, ['name', 'client', 'status', 'budget', 'booked', 'flag']);
  const phaseRow = (k) => rowCells('phase', k, ['budget', 'confirmed', 'tentative', 'left', 'used', 'flag']);
  const setChecked = async (tid, v) => evaluate(`(() => { const el = ${q(tid)}; el.checked = ${v}; el.dispatchEvent(new Event('change', {bubbles:true})); })()`);
  const selectSkill = (name) => selectByText('wht-skill', name);
  const search = async (skill, first, last, ticked) => {
    await go(BASE + '/who-has-time');
    await selectSkill(skill);
    await setVal('wht-first-week', first);
    await setVal('wht-last-week', last);
    await setChecked('wht-count-tentative', ticked);
    await click('wht-search', 1000);
  };
  const whtRow = (k, weeks) => rowCells('wht', k, ['name', 'capacity', 'confirmed', 'tentative', 'free']).then(async (r) => {
    for (const w of weeks) r.push((await text(`wht-week-${k}-${w}`)).trim());
    return r;
  });

  await go(BASE + '/sign-in');
  await click('dev-reset', 1000);
  await signInAs('Maya Chen');

  // 1. Projects as Maya.
  await click('nav-projects', 1000);
  check('Brightline row', await projectRow('brightline-website'), ['Brightline website', 'Brightline Bikes', 'Confirmed', '530 h', '564 h', 'Over budget']);
  check('Lumen row', await projectRow('lumen-rebrand'), ['Lumen rebrand', 'Lumen Coffee', 'Tentative', '90 h', '90 h', '']);
  check('Orchard row', await projectRow('orchard-app-redesign'), ['Orchard app redesign', 'Orchard Health', 'Confirmed', '200 h', '184 h', '']);
  check('Studio row', await projectRow('studio-website'), ['Studio website', '', 'Confirmed', 'No budget', '46 h', '']);
  check('active order', await evaluate(`[...${q('projects-table')}.querySelectorAll('[data-testid^="project-row-"]')].map(e => e.getAttribute('data-testid'))`), ['project-row-brightline-website', 'project-row-lumen-rebrand', 'project-row-orchard-app-redesign', 'project-row-studio-website']);
  check('Pinecrest under Closed and lost', await evaluate(`!!${q('projects-closed-lost')}.querySelector('[data-testid="project-row-pinecrest-campaign"]')`), true);
  check('Pinecrest row', await projectRow('pinecrest-campaign'), ['Pinecrest campaign', 'Pinecrest Bank', 'Lost', '40 h', '20 h', '']);
  check('no New project for Maya', await exists('project-new'), false);
  check('create refused', await evaluate(`api('POST', '/api/projects', {name: 'X', status: 'tentative', phase_name: 'A'}).then(() => 'ok', e => e.message)`), 'Planners only.');

  // 2. Project pages.
  await click('project-link-brightline-website', 1000);
  check('Design phase', await phaseRow('design'), ['100 h', '124 h', '0 h', 'Over by 24 h', '124%', 'Over budget']);
  check('Build phase', await phaseRow('build'), ['430 h', '428 h', '12 h', 'Over by 10 h', '102%', 'Tentative over budget']);
  check('7 bookings', (await texts('project-booking-row-')).length, 7);
  check('Tom booking', await rowCells('project-booking', 'tom-bennett-build', ['person', 'weeks', 'total']), ['Tom Bennett', 'weeks of 26 Oct to 9 Nov', '60 h']);
  await go(BASE + '/projects');
  await click('project-link-orchard-app-redesign', 1000);
  check('Discovery phase', await phaseRow('discovery'), ['40 h', '40 h', '0 h', '0 h left', '100%', '']);
  check('Orchard Design', (await phaseRow('design')).filter((_, i) => [1, 3, 4].includes(i)), ['144 h', '16 h left', '90%']);

  // 3. Who has time, UI design.
  await search('UI design', '2026-11-30', '2026-12-14', true);
  const W3 = ['2026-11-30', '2026-12-07', '2026-12-14'];
  check('rows ticked', await texts('wht-name-'), ['Jo Park', 'Maya Chen']);
  check('Jo row', await whtRow('jo-park', W3), ['Jo Park', '72 h', '48 h', '0 h', '24 h free', '0', '0', '24']);
  check('Maya row', await whtRow('maya-chen', W3), ['Maya Chen', '120 h', '72 h', '60 h', 'Over by 12 h', '-4', '-4', '-4']);
  check('negative cell red', await evaluate(`getComputedStyle(${q('wht-week-maya-chen-2026-11-30')}).color`), 'rgb(198, 40, 40)');
  await setChecked('wht-count-tentative', false);
  await click('wht-search', 1000);
  check('rows unticked', await texts('wht-name-'), ['Maya Chen', 'Jo Park']);
  check('free unticked', [await text('wht-free-maya-chen'), await text('wht-free-jo-park')], ['48 h free', '24 h free']);
  check('box stays unticked', await evaluate(`${q('wht-count-tentative')}.checked`), false);

  // 4. Frontend, week of 23 Nov; Book as Ana.
  await search('Frontend', '2026-11-23', '2026-11-23', true);
  check('Frontend rows', await texts('wht-name-'), ['Tom Bennett', 'Sam Okafor', 'Lee Park']);
  check('Frontend free', await texts('wht-free-'), ['24 h free', '8 h free', '0 h free']);
  check('no Book for Maya', await exists('wht-book-tom-bennett'), false);
  await signInAs('Ana Lima');
  await search('Frontend', '2026-11-23', '2026-11-23', true);
  await click('wht-book-tom-bennett', 1200);
  check('form person', await evaluate(`${q('booking-person')}.selectedOptions[0].text`), 'Tom Bennett');
  check('form weeks', [await evaluate(`${q('booking-first-week')}.value`), await evaluate(`${q('booking-last-week')}.value`)], ['2026-11-23', '2026-11-23']);

  // 5. Pinecrest as Ana.
  await go(BASE + '/projects');
  await click('project-link-pinecrest-campaign', 1000);
  check('Pinecrest status', await text('project-status'), 'Lost');
  check('lost note', await text('project-lost-notice'), "Lost: these hours don't count on the schedule.");
  check('Concepts tentative', await text('phase-tentative-concepts'), '20 h');
  check('no edit controls', await evaluate(`['project-confirm','project-mark-lost','project-close','project-edit','phase-add','project-add-booking'].some(t => document.querySelector('[data-testid="' + t + '"]')) || !!document.querySelector('[data-testid^="phase-edit-"],[data-testid^="phase-delete-"],[data-testid^="project-booking-edit-"]')`), false);
  const priyaId = await evaluate(`api('GET', '/api/schedule').then(d => d.rows.find(r => r.person.name === 'Priya Nair').person.id)`);
  const conceptsId = await evaluate(`${q('phase-row-concepts')}.getAttribute('data-phase-id')`);
  check('booking on Concepts refused', await evaluate(`api('POST', '/api/bookings', {person_id: '${priyaId}', phase_id: '${conceptsId}', first_week: '2026-11-30', last_week: '2026-11-30', unit: 'per_week', hours: 4, tentative: true}).then(() => 'ok', e => e.message)`), "Pinecrest campaign is lost, so it can't change.");
  await go(BASE + '/');
  check('Priya 30 Nov', await cellText('priya-nair', '2026-11-30'), ['10/30', '']);

  // 6. Confirm Lumen rebrand.
  await go(BASE + '/projects');
  await click('project-link-lumen-rebrand', 1000);
  await click('project-confirm', 300);
  check('confirm panel', await evaluate(`!${q('project-action-panel')}.hidden`), true);
  await click('project-action-confirm', 1200);
  check('Lumen status', await text('project-status'), 'Confirmed');
  check('Identity', [await text('phase-confirmed-identity'), await text('phase-tentative-identity')], ['90 h', '0 h']);
  const lumenId = await evaluate(`JSON.parse(document.getElementById('project-data').textContent).id`);
  await go(BASE + '/');
  for (const w of W3) check(`Maya ${w}`, await cellText('maya-chen', w), ['44/40', 'Over']);
  check('confirm again refused', await evaluate(`api('POST', '/api/projects/${lumenId}/confirm', {}).then(() => 'ok', e => e.message)`), 'Only tentative projects can be confirmed.');

  // 7. Close Brightline refused; create Harbor app; duplicate refused.
  await go(BASE + '/projects');
  await click('project-link-brightline-website', 1000);
  await click('project-close', 300);
  await click('project-action-confirm', 1000);
  check('close refused', await text('project-action-error'), 'Brightline website has 6 bookings that run after this week. End or delete them first.');
  await go(BASE + '/projects');
  await click('project-new', 300);
  await setVal('project-form-name', 'Harbor app');
  await setVal('project-form-client', 'Harbor Ferries');
  await selectByText('project-form-status', 'Tentative');
  await setVal('project-form-phase-name', 'Discovery');
  await setVal('project-form-phase-budget', '60');
  await click('project-form-save', 1200);
  check('Harbor row', await projectRow('harbor-app'), ['Harbor app', 'Harbor Ferries', 'Tentative', '60 h', '0 h', '']);
  await click('project-new', 300);
  await setVal('project-form-name', 'brightline website');
  await setVal('project-form-phase-name', 'X');
  await click('project-form-save', 800);
  check('duplicate refused', await text('project-form-error'), "There's already a project called Brightline website.");
  check('form keeps typed name', await evaluate(`${q('project-form-name')}.value`), 'brightline website');

  // 8. Phase deletes; Harbor app lost.
  await go(BASE + '/projects');
  await click('project-link-harbor-app', 1000);
  await click('phase-delete-discovery', 300);
  await click('phase-delete-confirm', 800);
  check('only phase', await text('phase-error'), 'A project needs at least one phase.');
  await go(BASE + '/projects');
  await click('project-link-orchard-app-redesign', 1000);
  await click('phase-delete-discovery', 300);
  await click('phase-delete-confirm', 800);
  check('phase with booking', await text('phase-error'), 'Discovery has 1 booking. Move or delete it first.');
  await go(BASE + '/projects');
  await click('project-link-harbor-app', 1000);
  await click('project-mark-lost', 300);
  await click('project-action-confirm', 1200);
  check('Harbor lost', await text('project-status'), 'Lost');
  await go(BASE + '/projects');
  check('Harbor under Closed and lost', await evaluate(`!!${q('projects-closed-lost')}.querySelector('[data-testid="project-row-harbor-app"]')`), true);

  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  ws.close();
  chrome.kill();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); if (chrome) chrome.kill(); process.exit(1); });
