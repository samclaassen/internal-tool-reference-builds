'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, byTestId, hasTestId, tagOf, attr } = require('./helpers');
const clock = require('../src/clock');
const { addDays } = require('../src/dates');
const m = require('../src/model');

const DENIED = 'Ask an admin to add you.';

test('seed data matches section 14', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const db = app.ctx.db;
  const today = clock.today(app.ctx);
  assert.equal(m.getSettings(app.ctx).company_name, 'Harbor Coffee Roasters');
  assert.equal(m.getSettings(app.ctx).time_zone, 'America/New_York');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM person').get().n, 6);
  assert.equal(db.prepare("SELECT email FROM person WHERE id = 'p_eli'").get().email, 'eli@harborcoffee.example');
  assert.equal(db.prepare("SELECT start_date FROM person WHERE id = 'p_eli'").get().start_date, addDays(today, -3));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM step WHERE subject_id = 's_espresso'").get().n, 6);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM question WHERE subject_id = 's_espresso'").get().n, 5);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM person_assignment WHERE subject_id = 's_food'").get().n, 6);
  assert.equal(db.prepare("SELECT due_on FROM person_assignment WHERE subject_id = 's_food' AND person_id = 'p_dev'").get().due_on, addDays(today, -30));

  const status = (pid, sid) => {
    const s = m.getSubject(app.ctx, sid);
    const pa = m.personAssignment(app.ctx, sid, pid);
    return m.progressFor(app.ctx, pid, s, pa.due_on);
  };
  // The worked examples of section 6.
  assert.equal(status('p_cara', 's_espresso').status, 'Completed');
  assert.equal(status('p_dev', 's_espresso').status, 'In progress');
  assert.equal(status('p_dev', 's_espresso').percent, 100);
  assert.equal(status('p_eli', 's_espresso').status, 'In progress');
  assert.equal(status('p_eli', 's_espresso').percent, 33);
  assert.equal(status('p_ben', 's_cash').status, 'Needs signature');
  assert.equal(status('p_dev', 's_food').status, 'Overdue');
  assert.equal(status('p_fay', 's_roast').status, 'Completed');
  // The rest of the progress paragraph.
  for (const [p, s] of [['p_cara', 's_opening'], ['p_cara', 's_food'], ['p_dev', 's_opening'], ['p_ben', 's_opening'], ['p_ben', 's_food'], ['p_fay', 's_food']]) {
    assert.equal(status(p, s).status, 'Completed', `${p} ${s}`);
  }
  assert.equal(status('p_ana', 's_food').status, 'Overdue');
  assert.equal(status('p_eli', 's_food').status, 'Not started');
});

test('training records and events are append-only in the database', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const db = app.ctx.db;
  assert.throws(() => db.prepare('DELETE FROM step_read').run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE signature SET typed_name = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM quiz_attempt').run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM event').run(), /append-only/);
});

test('sign-in: unknown, out-of-domain and inactive emails see "Ask an admin to add you."', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  let r = await app.get('/');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/signin');

  r = await app.post('/dev/sign-in-as', { email: 'stranger@harborcoffee.example' });
  assert.equal(r.status, 403);
  assert.ok(r.text.includes(DENIED));

  r = await app.post('/dev/sign-in-as', { email: 'eli@gmail.com' });
  assert.equal(r.status, 403);
  assert.ok(r.text.includes(DENIED));

  r = await app.post('/dev/sign-in-as', { email: '  ELI@harborcoffee.example ' });
  assert.equal(r.status, 303);
  r = await app.get('/');
  assert.equal(r.status, 200);
  assert.equal(byTestId(r.text, 'signed-in-as'), 'Eli Moss');

  // Deactivate Eli: his existing session is refused too.
  app.ctx.db.prepare("UPDATE person SET active = 0 WHERE id = 'p_eli'").run();
  r = await app.get('/');
  assert.equal(r.status, 403);
  assert.ok(r.text.includes(DENIED));
  r = await app.post('/dev/sign-in-as', { person_id: 'p_eli' });
  assert.equal(r.status, 403);
});

test('acceptance 1: Eli sees his three subjects with status, progress and due dates, and nothing else', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_eli');
  const r = await app.get('/');
  const html = r.text;
  assert.ok(hasTestId(html, 'training-row-espresso-basics'));
  assert.ok(hasTestId(html, 'training-row-opening-checklist'));
  assert.ok(hasTestId(html, 'training-row-food-safety-policy'));
  assert.ok(!html.includes('Cash handling'));
  assert.ok(!html.includes('Roasting safety'));
  assert.equal(byTestId(html, 'status-espresso-basics'), 'In progress');
  assert.equal(byTestId(html, 'progress-espresso-basics'), '33%');
  assert.equal(attr(tagOf(html, 'training-row-espresso-basics'), 'data-due'), addDays(today, 11)); // Oct 26
  assert.equal(attr(tagOf(html, 'training-row-opening-checklist'), 'data-due'), addDays(today, 4)); // Oct 19
  assert.equal(attr(tagOf(html, 'training-row-food-safety-policy'), 'data-due'), addDays(today, 11)); // Oct 26
  // Order: by due date (nothing overdue), so the Opening checklist comes first.
  assert.ok(html.indexOf('training-row-opening-checklist') < html.indexOf('training-row-espresso-basics'));

  // Direct requests for subjects Eli can't see are refused like missing pages.
  for (const id of ['s_cash', 's_roast']) {
    const d = await app.get(`/subjects/${id}`);
    assert.equal(d.status, 404, id);
    assert.ok(!d.text.includes('Refunds'));
    const step = await app.post(`/subjects/${id}/steps/${id}_step1/read`, {});
    assert.equal(step.status, 404);
  }
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM step_read WHERE person_id = 'p_eli' AND step_id LIKE 's_cash%'").get().n, 0);
  // Learners can't open the editor or admin screens either.
  assert.equal((await app.get('/editor/s_espresso')).status, 403);
  assert.equal((await app.get('/admin/people')).status, 403);
});

test('acceptance 2: Eli reads steps 3 to 6 of Espresso basics and it shows 100% read', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_eli');
  let r = await app.get('/subjects/s_espresso');
  assert.equal(attr(tagOf(r.text, 'reader-step'), 'data-step'), '3'); // opens at the first unread step
  assert.equal(byTestId(r.text, 'step-title'), 'Dosing and tamping');
  for (let n = 3; n <= 6; n++) {
    r = await app.post(`/subjects/s_espresso/steps/s_espresso_step${n}/read`, {});
    assert.equal(r.status, 303);
    assert.equal(r.location, n < 6 ? `/subjects/s_espresso?step=${n + 1}` : '/subjects/s_espresso?done=1');
  }
  r = await app.follow(r);
  assert.ok(hasTestId(r.text, 'reader-done'));
  assert.equal(byTestId(r.text, 'reader-percent'), '100%');
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'progress-espresso-basics'), '100%');
  // The quiz is not passed yet, so it stays In progress (section 6).
  assert.equal(byTestId(r.text, 'status-espresso-basics'), 'In progress');
  // Reading a step twice records one read.
  await app.post('/subjects/s_espresso/steps/s_espresso_step3/read', {});
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM step_read WHERE person_id = 'p_eli' AND step_id = 's_espresso_step3'").get().n, 1);
});

test('acceptance 3: Ana gives Dev the Roaster role and Roasting safety is due 14 days from today', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  const dev = m.getPerson(app.ctx, 'p_dev');
  const res = await app.post('/admin/people/p_dev', [
    ['name', dev.name], ['email', dev.email], ['manager_id', dev.manager_id], ['start_date', dev.start_date],
    ['active', '1'], ['role_id', 'r_barista'], ['role_id', 'r_roaster'],
  ]);
  assert.equal(res.status, 303);
  assert.ok(decodeURIComponent(res.location).includes('1 subject newly assigned'));
  await app.signInAs('p_dev');
  const page = await app.get('/');
  assert.ok(hasTestId(page.text, 'training-row-roasting-safety'));
  assert.equal(attr(tagOf(page.text, 'training-row-roasting-safety'), 'data-due'), addDays(today, 14));
  assert.equal(byTestId(page.text, 'status-roasting-safety'), 'Not started');
  const ev = app.ctx.db.prepare("SELECT COUNT(*) n FROM event WHERE type = 'person_role.added'").get().n;
  assert.equal(ev, 1);
  assert.equal((await app.get('/subjects/s_roast')).status, 200);
});

test('acceptance 4: Ben can edit the Opening checklist but not Food safety; direct edits are refused', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  let r = await app.get('/editor');
  assert.equal(r.status, 200);
  assert.ok(hasTestId(r.text, 'subject-row-opening-checklist'));
  assert.ok(!hasTestId(r.text, 'subject-row-food-safety-policy'));

  r = await app.get('/editor/s_opening');
  assert.equal(r.status, 200);
  r = await app.post('/editor/s_opening/steps/s_opening_step1', { title: 'Unlock and disarm the alarm', body: 'Updated body' });
  assert.equal(r.status, 303);
  assert.equal(app.ctx.db.prepare("SELECT title FROM step WHERE id = 's_opening_step1'").get().title, 'Unlock and disarm the alarm');

  r = await app.get('/editor/s_food');
  assert.equal(r.status, 403);
  for (const [url, form] of [
    ['/editor/s_food/details', { title: 'Hacked', due_days: '1', verify_every_days: '1' }],
    ['/editor/s_food/roles', { role_id: 'r_shift_lead' }],
    ['/editor/s_food/steps', { title: 'Hacked', body: 'x' }],
    ['/editor/s_food/steps/s_food_step1', { title: 'Hacked', body: 'x' }],
    ['/editor/s_food/steps/s_food_step1/delete', {}],
  ]) {
    r = await app.post(url, form);
    assert.equal(r.status, 403, url);
  }
  assert.equal(m.getSubject(app.ctx, 's_food').title, 'Food safety policy');
  assert.equal(app.ctx.db.prepare("SELECT title FROM step WHERE id = 's_food_step1'").get().title, 'Handwashing');
});

test('R1: new role assignment assigns current holders; removing it keeps assignments and progress', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  // Assign Espresso basics to Shift lead too: Ben gets it now.
  let r = await app.post('/editor/s_espresso/roles', [['role_id', 'r_barista'], ['role_id', 'r_shift_lead']]);
  assert.equal(r.status, 303);
  assert.equal(m.personAssignment(app.ctx, 's_espresso', 'p_ben').due_on, addDays(today, 14));
  // Removing Barista keeps Eli's assignment and his reads.
  r = await app.post('/editor/s_espresso/roles', { role_id: 'r_shift_lead' });
  assert.equal(r.status, 303);
  assert.ok(m.personAssignment(app.ctx, 's_espresso', 'p_eli'));
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM step_read WHERE person_id = 'p_eli'").get().n, 2);
  // A new person with a role is assigned that role's subjects (from their start date).
  r = await app.post('/admin/people', { name: 'Gus  Park', email: 'Gus@harborcoffee.example', start_date: addDays(today, 5), active: '1', role_id: 'r_roaster' });
  assert.equal(r.status, 303);
  const gus = m.getPersonByEmail(app.ctx, 'gus@harborcoffee.example');
  assert.equal(gus.name, 'Gus Park');
  assert.equal(m.personAssignment(app.ctx, 's_roast', gus.id).due_on, addDays(today, 19));
  assert.equal(m.personAssignment(app.ctx, 's_food', gus.id).due_on, addDays(today, 19)); // assign_to_all
});

test('subject editor: create, add steps, publish, assign a person, archive', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_ana');
  let r = await app.post('/editor', { title: 'Closing checklist', owner_id: 'p_ben', due_days: '10' });
  assert.equal(r.status, 303);
  const id = r.location.split('/')[2].split('?')[0];
  r = await app.post(`/editor/${id}/steps`, { title: 'Lock up', body: 'Lock the **back door**.' });
  assert.equal(r.status, 303);
  r = await app.post(`/editor/${id}/people/add`, { person_id: 'p_cara' });
  assert.equal(r.status, 303);
  // Drafts are invisible to learners.
  await app.signInAs('p_cara');
  assert.equal((await app.get(`/subjects/${id}`)).status, 404);
  assert.ok(!(await app.get('/')).text.includes('Closing checklist'));
  // Ben owns it and publishes it.
  await app.signInAs('p_ben');
  r = await app.post(`/editor/${id}/status`, { action: 'publish', change_note: 'First version' });
  assert.equal(r.status, 303);
  await app.signInAs('p_cara');
  let home = await app.get('/');
  assert.ok(hasTestId(home.text, 'training-row-closing-checklist'));
  assert.equal(attr(tagOf(home.text, 'training-row-closing-checklist'), 'data-due'), addDays(today, 10));
  const reader = await app.get(`/subjects/${id}`);
  assert.ok(reader.text.includes('<strong>back door</strong>'));
  // Archive: it leaves My training; the record stays.
  await app.signInAs('p_ben');
  await app.post(`/editor/${id}/status`, { action: 'archive' });
  await app.signInAs('p_cara');
  home = await app.get('/');
  assert.ok(!home.text.includes('Closing checklist'));
  assert.ok(m.personAssignment(app.ctx, id, 'p_cara'));
});

test('open to everyone: unassigned learners can read it, listed after assigned subjects', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_fay');
  const s = m.getSubject(app.ctx, 's_roast');
  let r = await app.post('/editor/s_roast/details', { title: s.title, due_days: '14', verify_every_days: '180', open_to_everyone: '1' });
  assert.equal(r.status, 303);
  await app.signInAs('p_eli');
  r = await app.get('/');
  assert.ok(hasTestId(r.text, 'open-row-roasting-safety'));
  assert.equal((await app.get('/subjects/s_roast')).status, 200);
});

test('R5: adding a step keeps completed people completed; others must read it', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  await app.post('/editor/s_opening/steps', { title: 'Check the fridges', body: 'Record temperatures.' });
  await app.signInAs('p_cara');
  let r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-opening-checklist'), 'Completed');
  await app.signInAs('p_eli');
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'progress-opening-checklist'), '0%');
  assert.ok(r.text.includes('0 of 5 steps read'));
});

test('dev controls: clock moves forward, reset restores the seed, and both are hidden in production', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const today = clock.today(app.ctx);
  await app.signInAs('p_eli');
  let r = await app.post('/dev/clock', { action: 'forward', days: '12' });
  assert.equal(r.status, 303);
  assert.equal(clock.today(app.ctx), addDays(today, 12));
  r = await app.get('/');
  assert.equal(byTestId(r.text, 'status-espresso-basics'), 'Overdue');
  r = await app.post('/dev/clock', { action: 'jump', date: addDays(today, 9) });
  assert.equal(clock.today(app.ctx), addDays(today, 9));
  await app.post('/subjects/s_espresso/steps/s_espresso_step3/read', {});
  r = await app.post('/dev/reset', {});
  assert.equal(r.status, 303);
  assert.equal(clock.today(app.ctx), today);
  assert.equal(app.ctx.db.prepare("SELECT COUNT(*) n FROM step_read WHERE person_id = 'p_eli'").get().n, 2);
  r = await app.get('/');
  assert.ok(hasTestId(r.text, 'dev-bar'));

  const prod = await startApp({ dev: false });
  t.after(() => prod.close());
  assert.equal((await prod.post('/dev/sign-in-as', { person_id: 'p_ana' })).status, 404);
  assert.equal((await prod.post('/dev/reset', {})).status, 404);
  assert.equal((await prod.post('/dev/clock', { days: '3' })).status, 404);
  const signin = await prod.get('/signin');
  assert.ok(!hasTestId(signin.text, 'dev-bar'));
});

test('people & roles: only admins; roles can be added and renamed', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  assert.equal((await app.get('/admin/people')).status, 403);
  assert.equal((await app.post('/admin/roles', { name: 'Baker' })).status, 403);
  await app.signInAs('p_ana');
  let r = await app.get('/admin/people');
  assert.ok(hasTestId(r.text, 'person-row-dev-shah'));
  assert.equal(byTestId(r.text, 'person-roles-dev-shah'), 'Barista');
  r = await app.post('/admin/roles', { name: 'Baker' });
  assert.equal(r.status, 303);
  r = await app.get('/admin/people');
  assert.ok(hasTestId(r.text, 'role-row-baker'));
  // Duplicate email is refused.
  r = await app.post('/admin/people', { name: 'Other Eli', email: 'eli@harborcoffee.example', start_date: clock.today(app.ctx), active: '1' });
  assert.equal(r.status, 400);
  // The last active admin cannot remove their own admin flag.
  const ana = m.getPerson(app.ctx, 'p_ana');
  r = await app.post('/admin/people/p_ana', { name: ana.name, email: ana.email, start_date: ana.start_date, active: '1' });
  assert.equal(r.status, 400);
});

test('editor: image upload is stored and embedded in the step; non-images are refused', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ben');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  let fd = new FormData();
  fd.append('image', new Blob([png], { type: 'image/png' }), 'machine.png');
  let r = await app.post('/editor/s_opening/steps/s_opening_step2/image', fd);
  assert.equal(r.status, 303);
  const body = app.ctx.db.prepare("SELECT body FROM step WHERE id = 's_opening_step2'").get().body;
  const m2 = /!\[machine\]\((\/uploads\/[a-f0-9]+\.png)\)/.exec(body);
  assert.ok(m2, body);
  const img = await fetch(app.base + m2[1], { headers: { cookie: 'tm_pid=p_ben' } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  fd = new FormData();
  fd.append('image', new Blob(['<html>'], { type: 'image/png' }), 'evil.png');
  r = await app.post('/editor/s_opening/steps/s_opening_step2/image', fd);
  assert.equal(r.status, 400);
});

test('validation errors on a form redirect back to it with the message', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await app.signInAs('p_ana');
  const r = await app.post('/admin/roles', { name: 'barista' }, { referer: `${app.base}/admin/people`, host: new URL(app.base).host });
  assert.equal(r.status, 303);
  assert.ok(r.location.startsWith('/admin/people?err='));
  const page = await app.follow(r);
  assert.equal(byTestId(page.text, 'flash-error'), 'A role called barista already exists.');
});
