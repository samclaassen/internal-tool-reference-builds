import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, decode } from './helpers.js';

// Phase 2: section 7, R1, R2, R4 to R9, R11, screens 1 to 4. The seed day is Tue Oct 13, 2026
// (clock 08:00): Priya starts Mon Oct 26, Leo started Mon Oct 5, Kai starts Mon Nov 2.

let t, dana, ben, sam, maya, ana, jo, leo;
before(async () => {
  t = await startApp();
  const c = {};
  for (const who of ['dana', 'ben', 'sam', 'maya', 'ana', 'jo', 'leo']) {
    c[who] = t.client();
    await c[who].signInAs(`per_${who}`);
  }
  ({ dana, ben, sam, maya, ana, jo, leo } = c);
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

const task = (onb, title) => t.db.prepare('SELECT * FROM task WHERE onboarding_id = ? AND title = ?').get(onb, title);
const onboarding = (id) => t.db.prepare('SELECT * FROM onboarding WHERE id = ?').get(id);
const outbox = () => t.db.prepare('SELECT * FROM notification ORDER BY rowid').all();
const text = (h) => decode(h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
const mainText = (h) => text(/<main>([\s\S]*?)<\/main>/.exec(h)[1]);
const rowText = (h, id) => text(new RegExp(`<tr id="${id}">([\\s\\S]*?)</tr>`).exec(h)?.[1] ?? '');

const newPerson = (o = {}) => ({
  new_hire_mode: 'new', name: 'Rui Costa', email: 'rui.costa@fernway.com', title: 'Account Executive',
  manager_id: 'per_sam', start_date: '2026-10-26', base_template_id: 'tpl_standard', buddy_id: 'per_ana', ...o,
});

// ---------------------------------------------------------------- acceptance checks

test('Check 1: a new person starting Mon Oct 26, 2026 on Standard gets the section 6 due dates (preview and saved)', async () => {
  const preview = await dana.post('/onboardings', { ...newPerson(), action: 'preview' });
  assert.equal(preview.status, 200);
  assert.equal(alertText(preview.text), null);
  const p = mainText(preview.text);
  assert.match(p, /Preview: Rui Costa, starting Mon Oct 26/);
  assert.match(p, /Prepare desk or ship equipment Standard Ben Cho IT -1 day Fri Oct 23/);
  assert.match(p, /90-day review Check-in Standard Sam Okafor Manager \+90 days Fri Jan 22, 2027/);
  assert.match(p, /Coffee with your buddy Standard Ana Lima Buddy/);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM person WHERE email = 'rui.costa@fernway.com'").get().n, 0, 'preview saves nothing');

  const r = await dana.post('/onboardings', { ...newPerson(), action: 'create' });
  assert.equal(r.status, 303);
  const id = r.location.split('/').pop();
  const o = onboarding(id);
  assert.equal(o.status, 'upcoming');
  assert.equal(o.title, 'Account Executive');
  assert.equal(o.manager_id, 'per_sam');
  assert.equal(o.created_by, 'per_dana');
  assert.deepEqual(JSON.parse(o.template_names), ['Standard']);
  const due = Object.fromEntries(t.db.prepare('SELECT title, due_date FROM task WHERE onboarding_id = ?').all(id).map((x) => [x.title, x.due_date]));
  assert.deepEqual(due, {
    'Send welcome email and first-week schedule': '2026-10-16',
    'Order laptop': '2026-10-19',
    'Create Google Workspace and Slack accounts': '2026-10-21',
    'Add to payroll and benefits': '2026-10-21',
    'Pick a buddy and introduce them': '2026-10-23',
    'Prepare desk or ship equipment': '2026-10-23',
    'Welcome meeting and tour': '2026-10-26',
    'Sign in and read the handbook': '2026-10-26',
    'Coffee with your buddy': '2026-10-26',
    'Set 30-60-90 day goals': '2026-10-30',
    'Complete security training': '2026-10-30',
    '30-day check-in': '2026-11-25',
    '60-day check-in': '2026-12-25',
    '90-day review': '2027-01-22',
  });
  const page = await dana.get(r.location);
  assert.equal(page.status, 200);
  const m = mainText(page.text);
  assert.match(m, /Onboarding created\./);
  assert.match(m, /Prepare desk or ship equipment Ben Cho IT Fri Oct 23/);
  assert.match(m, /90-day review Check-in Sam Okafor Manager Fri Jan 22, 2027/);
  assert.match(m, /Progress 0 of 14 done or skipped/);
  // R3: owners resolved at creation.
  const rui = t.db.prepare("SELECT * FROM person WHERE email = 'rui.costa@fernway.com'").get();
  assert.equal(rui.start_date, '2026-10-26');
  assert.equal(rui.manager_id, 'per_sam');
  assert.equal(task(id, 'Sign in and read the handbook').owner_id, rui.id);
  assert.equal(task(id, 'Add to payroll and benefits').owner_id, 'per_dana');
  assert.equal(task(id, 'Coffee with your buddy').owner_id, 'per_ana');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE onboarding_id = ? AND type = 'created'").get(id).n, 1);
});

test('Check 2: the Sales add-on without a buddy is refused, saying how many tasks are for the buddy', async () => {
  for (const action of ['preview', 'create']) {
    const r = await dana.post('/onboardings', { ...newPerson({ buddy_id: '' }), add_on_tpl_sales: '1', action });
    assert.equal(r.status, 422);
    assert.equal(alertText(r.text), 'Choose a buddy: 2 tasks are for the buddy.');
    assert.match(r.text, /name="add_on_tpl_sales" value="1" checked/, 'form keeps what was typed');
  }
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM onboarding').get().n, 3);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM person WHERE email = 'rui.costa@fernway.com'").get().n, 0);
});

test('Check 3: moving Priya one week later moves every open task by 7 days, keeps the done one, and logs both dates', async () => {
  const before = t.db.prepare("SELECT id, title, status, due_date FROM task WHERE onboarding_id = 'onb_priya'").all();
  const r = await dana.post('/onboardings/onb_priya/start-date', { start_date: '2026-11-02' });
  assert.equal(r.status, 303);
  for (const b of before) {
    const a = t.db.prepare('SELECT due_date FROM task WHERE id = ?').get(b.id).due_date;
    if (b.status === 'done') assert.equal(a, b.due_date, b.title);
    else assert.equal(Date.parse(a) - Date.parse(b.due_date), 7 * 86400000, b.title);
  }
  assert.equal(task('onb_priya', 'Send welcome email and first-week schedule').due_date, '2026-10-16');
  assert.equal(task('onb_priya', 'Order laptop').due_date, '2026-10-26');
  assert.equal(task('onb_priya', 'Prepare desk or ship equipment').due_date, '2026-10-30');
  assert.equal(onboarding('onb_priya').start_date, '2026-11-02');
  assert.equal(t.db.prepare("SELECT start_date FROM person WHERE id = 'per_priya'").get().start_date, '2026-11-02');
  const ev = t.db.prepare("SELECT * FROM event WHERE onboarding_id = 'onb_priya' AND type = 'start_date_moved'").all();
  assert.equal(ev.length, 1);
  assert.deepEqual(JSON.parse(ev[0].data), { from: '2026-10-26', to: '2026-11-02', open_tasks_moved: 15 });
  assert.equal(ev[0].actor_id, 'per_dana');
  const page = mainText((await dana.get('/onboardings/onb_priya')).text);
  assert.match(page, /Dana Ruiz moved the start date from Mon Oct 26 to Mon Nov 2 \(15 open tasks moved\)/);
  assert.match(page, /Start date Mon Nov 2/);
});

test('Check 4: Ben sees "Order laptop" for Priya Nair on My tasks; completing it records his name and the time', async () => {
  const home = await ben.get('/');
  assert.equal(home.status, 200);
  const laptop = task('onb_priya', 'Order laptop');
  assert.match(rowText(home.text, `task-${laptop.id}`), /Order laptop Priya Nair Starts Mon Oct 26 Mon Oct 19/);
  const r = await ben.post(`/tasks/${laptop.id}/done`, { return_to: 'home' });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/');
  const after = task('onb_priya', 'Order laptop');
  assert.equal(after.status, 'done');
  assert.equal(after.done_by, 'per_ben');
  assert.equal(after.done_at, '2026-10-13T12:00:00.000Z'); // 08:00 New York
  assert.doesNotMatch((await ben.get('/')).text, new RegExp(`task-${laptop.id}`));
  const page = await ben.get('/onboardings/onb_priya');
  assert.match(rowText(page.text, `task-${laptop.id}`), /Done by Ben Cho, Tue Oct 13, 08:00/);
  assert.match(mainText(page.text), /Ben Cho completed "Order laptop"/);
});

test('Check 5: Ana gets Not found for Leo Grant\'s onboarding, but opens Priya Nair\'s (she is the buddy)', async () => {
  const leoPage = await ana.get('/onboardings/onb_leo');
  assert.equal(leoPage.status, 404);
  assert.match(leoPage.text, /Not found/);
  assert.doesNotMatch(mainText(leoPage.text), /Leo Grant/);
  const priya = await ana.get('/onboardings/onb_priya');
  assert.equal(priya.status, 200);
  assert.match(mainText(priya.text), /Priya Nair/);
  // Actions on tasks of an onboarding she cannot see are Not found too.
  const r = await ana.post(`/tasks/${task('onb_leo', 'Complete security training').id}/done`, {});
  assert.equal(r.status, 404);
  assert.equal(r.status, (await ana.get('/onboardings/does-not-exist')).status);
});

test('Check 6: skipping needs a reason; skipping "Prepare desk" with "Fully remote" counts in progress', async () => {
  const desk = task('onb_priya', 'Prepare desk or ship equipment');
  let r = await dana.post(`/tasks/${desk.id}/skip`, { reason: '', return_to: 'onboarding' });
  assert.equal(r.status, 422);
  assert.equal(alertText(r.text), 'Give a reason for skipping (3 to 200 characters).');
  assert.equal(task('onb_priya', 'Prepare desk or ship equipment').status, 'open');
  r = await dana.post(`/tasks/${desk.id}/skip`, { reason: 'Fully remote', return_to: 'onboarding' });
  assert.equal(r.status, 303);
  const after = task('onb_priya', 'Prepare desk or ship equipment');
  assert.equal(after.status, 'skipped');
  assert.equal(after.skip_reason, 'Fully remote');
  const page = mainText((await dana.get('/onboardings/onb_priya')).text);
  assert.match(page, /Progress 2 of 16 done or skipped/);
  assert.match(page, /Reason: Fully remote/);
  assert.match(rowText((await dana.get('/onboardings')).text, 'onboarding-onb_priya'), /2 of 16/);
});

test('Check 7: the 30-day check-in needs a note; the note is visible to Maya and Dana but not to Jo Park', async () => {
  const checkIn = task('onb_leo', '30-day check-in');
  let r = await maya.post(`/tasks/${checkIn.id}/done`, { note: '', return_to: 'onboarding' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /A check-in needs a note of 5 to 2,000 characters/);
  r = await maya.post(`/tasks/${checkIn.id}/done`, { note: 'ok', return_to: 'onboarding' });
  assert.equal(r.status, 422);
  assert.equal(task('onb_leo', '30-day check-in').status, 'open');
  const note = 'Settling in well; wants more design critique time.';
  r = await maya.post(`/tasks/${checkIn.id}/done`, { note, return_to: 'onboarding' });
  assert.equal(r.status, 303);
  assert.equal(task('onb_leo', '30-day check-in').check_in_note, note);
  assert.match((await maya.get('/onboardings/onb_leo')).text, /wants more design critique time/);
  assert.match((await dana.get('/onboardings/onb_leo')).text, /wants more design critique time/);
  const joPage = await jo.get('/onboardings/onb_leo');
  assert.equal(joPage.status, 200);
  assert.doesNotMatch(joPage.text, /design critique/);
  assert.match(rowText(joPage.text, `task-${checkIn.id}`), /Done by Maya Chen/);
  // Never in events or emails.
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE data LIKE '%critique%'").get().n, 0);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM notification WHERE body LIKE '%critique%' OR subject LIKE '%critique%'").get().n, 0);
});

test('Check 8: cancelling Kai Brooks needs a reason, makes it read-only, and emails everyone with open tasks without the reason', async () => {
  let r = await dana.post('/onboardings/onb_kai/cancel', { reason: '' });
  assert.equal(r.status, 422);
  assert.equal(alertText(r.text), 'Give a reason for cancelling (3 to 200 characters).');
  assert.equal(onboarding('onb_kai').status, 'upcoming');
  r = await dana.post('/onboardings/onb_kai/cancel', { reason: 'Offer declined for a counter-offer' });
  assert.equal(r.status, 303);
  const o = onboarding('onb_kai');
  assert.equal(o.status, 'cancelled');
  assert.equal(o.cancel_reason, 'Offer declined for a counter-offer');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE onboarding_id = 'onb_kai' AND type = 'cancelled'").get().n, 1);

  const mails = outbox().filter((n) => n.kind === 'cancelled');
  assert.deepEqual(mails.map((n) => n.to_email).sort(), ['ben.cho@fernway.com', 'dana.ruiz@fernway.com', 'jo.park@fernway.com']);
  for (const n of mails) {
    assert.equal(n.subject, 'Onboarding cancelled: Kai Brooks');
    assert.equal(n.onboarding_id, 'onb_kai');
    assert.equal(n.status, 'logged');
    assert.doesNotMatch(n.subject + n.body, /counter-offer/);
  }

  // Read-only: no actions shown, and the server refuses every change.
  const page = await dana.get('/onboardings/onb_kai');
  assert.match(mainText(page.text), /Cancelled\. This onboarding is read-only\./);
  assert.doesNotMatch(page.text, /action="\/tasks\//);
  assert.doesNotMatch(page.text, /Move start date/);
  const laptop = task('onb_kai', 'Order laptop');
  for (const [path, form] of [[`/tasks/${laptop.id}/done`, {}], [`/tasks/${laptop.id}/skip`, { reason: 'Not needed' }],
    [`/tasks/${laptop.id}/reassign`, { owner_id: 'per_sam' }], ['/onboardings/onb_kai/start-date', { start_date: '2026-11-09' }],
    ['/onboardings/onb_kai/cancel', { reason: 'again' }]]) {
    const res = await dana.post(path, form);
    assert.equal(res.status, 422, path);
  }
  assert.equal(task('onb_kai', 'Order laptop').status, 'open');
  // The reason shows to the people team (and the manager), not to other task owners.
  assert.match(page.text, /counter-offer/);
  const benPage = await ben.get('/onboardings/onb_kai');
  assert.equal(benPage.status, 200);
  assert.doesNotMatch(benPage.text, /counter-offer/);
  // Cancelled onboardings leave My tasks.
  assert.doesNotMatch(mainText((await jo.get('/')).text), /Kai Brooks/);
});

// ---------------------------------------------------------------- section 7 details

test('creation emails the manager, IT owner, people owner and buddy a summary of their tasks', async () => {
  const r = await dana.post('/onboardings', { ...newPerson(), add_on_tpl_sales: '1', action: 'create' });
  assert.equal(r.status, 303);
  const id = r.location.split('/').pop();
  const mails = outbox().filter((n) => n.onboarding_id === id);
  const by = Object.fromEntries(mails.map((n) => [n.to_email, n]));
  assert.deepEqual(Object.keys(by).sort(), ['ana.lima@fernway.com', 'ben.cho@fernway.com', 'dana.ruiz@fernway.com', 'sam.okafor@fernway.com']);
  assert.equal(by['sam.okafor@fernway.com'].subject, 'Rui Costa starts Mon Oct 26: you have 7 tasks');
  assert.equal(by['ben.cho@fernway.com'].subject, 'Rui Costa starts Mon Oct 26: you have 3 tasks');
  assert.equal(by['dana.ruiz@fernway.com'].subject, 'Rui Costa starts Mon Oct 26: you have 1 task');
  assert.equal(by['ana.lima@fernway.com'].subject, 'Rui Costa starts Mon Oct 26: you have 2 tasks');
  assert.match(by['ben.cho@fernway.com'].body, /- Order laptop \(due Mon Oct 19\)/);
  assert.match(by['ana.lima@fernway.com'].body, /You are their buddy/);
  for (const n of mails) {
    assert.equal(n.kind, 'assigned');
    assert.equal(n.status, 'logged');
  }
});

test('the form warns when tasks are already overdue because the start date is close', async () => {
  const preview = await dana.post('/onboardings', { ...newPerson({ start_date: '2026-10-16' }), action: 'preview' });
  assert.equal(preview.status, 200);
  assert.match(mainText(preview.text), /4 tasks are already overdue because the start date is close\./);
  const r = await dana.post('/onboardings', { ...newPerson({ start_date: '2026-10-16' }), action: 'create' });
  const page = await dana.get(r.location);
  assert.match(mainText(page.text), /Onboarding created\. 4 tasks are already overdue because the start date is close\./);
  const id = r.location.split('/').pop();
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM task WHERE onboarding_id = ? AND status = 'open'").get(id).n, 14);
  assert.match(mainText(page.text), /Overdue 4/);
  // A start date of today makes the onboarding in progress.
  const r2 = await dana.post('/onboardings', { ...newPerson({ email: 'x@fernway.com', start_date: '2026-10-13' }), action: 'create' });
  assert.equal(onboarding(r2.location.split('/').pop()).status, 'in_progress');
});

test('R3: a new hire without a manager is refused, as are missing and invalid choices', async () => {
  let r = await dana.post('/onboardings', { ...newPerson({ manager_id: '' }), action: 'create' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Rui Costa has no manager\. Choose their manager first: 7 tasks are for the manager\./);
  r = await dana.post('/onboardings', { new_hire_mode: 'new', action: 'preview' });
  assert.equal(r.status, 422);
  const msg = alertText(r.text);
  assert.match(msg, /Enter the person's name/);
  assert.match(msg, /Choose a base template/);
  r = await dana.post('/onboardings', { ...newPerson({ base_template_id: 'tpl_sales' }), action: 'create' });
  assert.match(alertText(r.text), /Sales is an add-on, not a base template/);
  r = await dana.post('/onboardings', { ...newPerson({ email: 'ana.lima@fernway.com' }), action: 'create' });
  assert.match(alertText(r.text), /Ana Lima already uses ana\.lima@fernway\.com/);
  // An existing person who already has an onboarding cannot get a second one.
  r = await dana.post('/onboardings', { new_hire_mode: 'existing', new_hire_id: 'per_priya', base_template_id: 'tpl_standard', buddy_id: 'per_ana', action: 'create' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Priya Nair already has an onboarding/);
  // Inactive templates cannot be used.
  await dana.post('/templates/tpl_design/deactivate');
  r = await dana.post('/onboardings', { ...newPerson(), add_on_tpl_design: '1', action: 'create' });
  assert.match(alertText(r.text), /Design is inactive/);
});

test('an existing person with a start date can be picked (Kai after his onboarding is cancelled), with add-ons in template order', async () => {
  let form = await dana.get('/onboardings/new');
  assert.equal(form.status, 200);
  assert.doesNotMatch(form.text, /<option value="per_kai"[^>]*>Kai Brooks \(starts/);
  await dana.post('/onboardings/onb_kai/cancel', { reason: 'Start date unclear' });
  form = await dana.get('/onboardings/new');
  assert.match(form.text, /<option value="per_kai"[^>]*>Kai Brooks \(starts Mon Nov 2, manager Dana Ruiz\)/);
  const r = await dana.post('/onboardings', {
    new_hire_mode: 'existing', new_hire_id: 'per_kai', base_template_id: 'tpl_standard',
    add_on_tpl_sales: '1', add_on_tpl_design: '1', buddy_id: 'per_jo', action: 'create',
  });
  assert.equal(r.status, 303);
  const id = r.location.split('/').pop();
  const titles = t.db.prepare('SELECT title FROM task WHERE onboarding_id = ? ORDER BY rowid').all(id).map((x) => x.title);
  assert.equal(titles.length, 17);
  assert.deepEqual(titles.slice(14), ['Design system walkthrough', 'Shadow three sales calls', 'CRM training']);
  assert.deepEqual(JSON.parse(onboarding(id).template_names), ['Standard', 'Design', 'Sales']);
  assert.equal(onboarding(id).start_date, '2026-11-02');
});

test('R6: editing a template after creation never changes existing onboardings', async () => {
  await dana.post('/templates/tpl_standard/tasks/tt_standard_02', { title: 'Order a laptop (new)', owner_role: 'people', offset_days: '-20' });
  assert.equal(task('onb_priya', 'Order laptop').due_date, '2026-10-19');
  assert.equal(task('onb_priya', 'Order a laptop (new)'), undefined);
});

test('New onboarding and creating are for the people team only', async () => {
  const page = await sam.get('/onboardings/new');
  assert.equal(page.status, 403);
  assert.equal(alertText(page.text), 'Only the people team can open this page.');
  const r = await sam.post('/onboardings', { ...newPerson(), action: 'create' });
  assert.equal(r.status, 403);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM onboarding').get().n, 3);
});

// ---------------------------------------------------------------- R1 and screens 1 and 2

test('R1 and My tasks: groups Overdue, Today, This week, Later; due today is not overdue', async () => {
  const home = await maya.get('/');
  const section = (key) => text(new RegExp(`<section id="group-${key}"[\\s\\S]*?</section>`).exec(home.text)[0]);
  assert.match(section('overdue'), /Set 30-60-90 day goals Leo Grant Starts Mon Oct 5 Fri Oct 9 Overdue/);
  assert.doesNotMatch(section('overdue'), /Complete security training/, 'only her own tasks');
  assert.match(section('later'), /30-day check-in/);
  // Move the clock to Fri Oct 9 equivalent: make a task due today.
  t.db.prepare("UPDATE task SET due_date = '2026-10-13' WHERE id = ?").run(task('onb_leo', '30-day check-in').id);
  t.db.prepare("UPDATE task SET due_date = '2026-10-16' WHERE id = ?").run(task('onb_leo', '60-day check-in').id);
  const again = await maya.get('/');
  const sec = (key) => text(new RegExp(`<section id="group-${key}"[\\s\\S]*?</section>`).exec(again.text)[0]);
  assert.match(sec('today'), /30-day check-in/);
  assert.doesNotMatch(sec('today'), /Overdue/);
  assert.match(sec('this_week'), /60-day check-in/);
  // Onboardings list: progress and overdue count.
  const list = await dana.get('/onboardings');
  assert.match(rowText(list.text, 'onboarding-onb_leo'), /Leo Grant Product Designer Maya Chen Mon Oct 5 In progress \d+ of 15 2/);
  assert.match(rowText(list.text, 'onboarding-onb_priya'), /Priya Nair Account Executive Sam Okafor Mon Oct 26 Upcoming 1 of 16 0/);
});

test('R11 on Onboardings: the people team sees all; managers and task owners see only theirs; filter by status', async () => {
  const ids = (h) => [...h.matchAll(/<tr id="onboarding-([^"]+)">/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids((await dana.get('/onboardings')).text), ['onb_kai', 'onb_leo', 'onb_priya']);
  assert.deepEqual(ids((await sam.get('/onboardings')).text), ['onb_priya']);
  assert.deepEqual(ids((await maya.get('/onboardings')).text), ['onb_leo']);
  assert.deepEqual(ids((await ana.get('/onboardings')).text), ['onb_priya']);
  assert.deepEqual(ids((await ben.get('/onboardings')).text), ['onb_kai', 'onb_leo', 'onb_priya']);
  assert.deepEqual(ids((await dana.get('/onboardings?status=upcoming')).text), ['onb_kai', 'onb_priya']);
  assert.deepEqual(ids((await dana.get('/onboardings?status=in_progress')).text), ['onb_leo']);
  assert.deepEqual(ids((await dana.get('/onboardings?status=cancelled')).text), []);
  assert.equal((await sam.get('/onboardings/onb_leo')).status, 404);
  assert.equal((await maya.get('/onboardings/onb_priya')).status, 404);
});

test('a new hire (Leo) sees only his own tasks on My tasks and cannot open onboarding screens', async () => {
  // Phase 3 made My first weeks his home (test/first-weeks.test.js); My tasks is still at /my-tasks.
  const home = await leo.get('/my-tasks');
  assert.equal(home.status, 200);
  const m = mainText(home.text);
  assert.match(m, /Complete security training/);
  assert.doesNotMatch(m, /Set 30-60-90 day goals/);
  assert.doesNotMatch(m, /check-in/i);
  const own = await leo.get('/onboardings/onb_leo');
  assert.equal(own.status, 403);
  assert.doesNotMatch(own.text, /30-day check-in/);
  assert.equal((await leo.get('/onboardings/onb_priya')).status, 404);
  assert.doesNotMatch((await leo.get('/onboardings')).text, /onboarding-onb_leo/);
  // He can complete his own task, not anyone else's.
  const sec = task('onb_leo', 'Complete security training');
  assert.equal((await leo.post(`/tasks/${sec.id}/done`, { return_to: 'home' })).status, 303);
  assert.equal(task('onb_leo', 'Complete security training').done_by, 'per_leo');
  assert.equal((await leo.post(`/tasks/${task('onb_leo', 'Set 30-60-90 day goals').id}/done`, { return_to: 'home' })).status, 404);
});

// ---------------------------------------------------------------- R4 and R7

test('R4: only the owner or the people team can complete, reopen or skip; a manager can resolve manager-role tasks of their hires', async () => {
  const laptop = task('onb_priya', 'Order laptop');
  let r = await ana.post(`/tasks/${laptop.id}/done`, {});
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Only the task owner or the people team can complete this task.');
  r = await sam.post(`/tasks/${laptop.id}/skip`, { reason: 'Has one' });
  assert.equal(r.status, 403);
  assert.equal(task('onb_priya', 'Order laptop').status, 'open');
  // People team can do it for anyone.
  assert.equal((await dana.post(`/tasks/${laptop.id}/done`, {})).status, 303);
  // Ben (owner) can reopen; Ana cannot.
  assert.equal((await ana.post(`/tasks/${laptop.id}/reopen`, {})).status, 403);
  assert.equal((await ben.post(`/tasks/${laptop.id}/reopen`, {})).status, 303);
  const reopened = task('onb_priya', 'Order laptop');
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.done_by, null);
  // Completing twice is refused.
  await ben.post(`/tasks/${laptop.id}/done`, {});
  r = await ben.post(`/tasks/${laptop.id}/done`, {});
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /already done/);

  // A manager-role task now owned by Dana: Sam (Priya's manager) can still complete or skip it, not reopen it.
  const meeting = task('onb_priya', 'Welcome meeting and tour');
  t.db.prepare("UPDATE task SET owner_id = 'per_dana' WHERE id = ?").run(meeting.id);
  assert.equal((await sam.post(`/tasks/${meeting.id}/skip`, { reason: 'Covered at the offsite' })).status, 303);
  assert.equal(task('onb_priya', 'Welcome meeting and tour').done_by, 'per_sam');
  assert.equal((await sam.post(`/tasks/${meeting.id}/reopen`, {})).status, 403);
  // Actions shown match the rules.
  const anaPage = await ana.get('/onboardings/onb_priya');
  assert.doesNotMatch(rowText(anaPage.text, `task-${laptop.id}`), /action=/);
  assert.match(rowText(anaPage.text, `task-${task('onb_priya', 'Coffee with your buddy').id}`), /Done/);
});

test('R7: the people team reassigns any open task, managers their own; the new owner is emailed', async () => {
  const laptop = task('onb_priya', 'Order laptop');
  let r = await ben.post(`/tasks/${laptop.id}/reassign`, { owner_id: 'per_sam' });
  assert.equal(r.status, 403, 'Ben is not a manager of this onboarding');
  r = await dana.post(`/tasks/${laptop.id}/reassign`, { owner_id: 'per_sam', return_to: 'onboarding' });
  assert.equal(r.status, 303);
  assert.equal(task('onb_priya', 'Order laptop').owner_id, 'per_sam');
  const mail = outbox().at(-1);
  assert.equal(mail.to_email, 'sam.okafor@fernway.com');
  assert.equal(mail.kind, 'assigned');
  assert.equal(mail.subject, 'New onboarding task: Order laptop for Priya Nair (due Mon Oct 19)');
  assert.equal(mail.status, 'logged');
  const ev = t.db.prepare("SELECT * FROM event WHERE type = 'task_reassigned'").get();
  assert.equal(JSON.parse(ev.data).from, 'per_ben');
  assert.match(mainText((await dana.get('/onboardings/onb_priya')).text), /Dana Ruiz reassigned "Order laptop" from Ben Cho to Sam Okafor/);

  // Sam can reassign his own open task; not someone else's.
  const meeting = task('onb_priya', 'Welcome meeting and tour');
  assert.equal((await sam.post(`/tasks/${meeting.id}/reassign`, { owner_id: 'per_maya' })).status, 303);
  assert.equal(task('onb_priya', 'Welcome meeting and tour').owner_id, 'per_maya');
  assert.equal(outbox().at(-1).subject, 'New onboarding task: Welcome meeting and tour for Priya Nair (due Mon Oct 26)');
  assert.equal((await sam.post(`/tasks/${task('onb_priya', 'Coffee with your buddy').id}/reassign`, { owner_id: 'per_maya' })).status, 403);

  // Refusals: inactive person, same owner, done task, check-in to the buddy.
  await dana.post('/admin/people', { name: 'Ola Berg', email: 'ola.berg@fernway.com' });
  const ola = t.db.prepare("SELECT id FROM person WHERE email = 'ola.berg@fernway.com'").get().id;
  await dana.post(`/admin/people/${ola}/deactivate`, {});
  r = await dana.post(`/tasks/${laptop.id}/reassign`, { owner_id: ola });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Ola Berg is inactive/);
  r = await dana.post(`/tasks/${laptop.id}/reassign`, { owner_id: 'per_sam' });
  assert.match(alertText(r.text), /Sam Okafor already owns "Order laptop"/);
  r = await dana.post(`/tasks/${task('onb_priya', 'Send welcome email and first-week schedule').id}/reassign`, { owner_id: 'per_maya' });
  assert.equal(r.status, 422);
  r = await dana.post(`/tasks/${task('onb_priya', '30-day check-in').id}/reassign`, { owner_id: 'per_ana' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /a check-in cannot go to the new hire, the buddy or IT/);
  // R12 now works through reassignment: once Ana's open tasks are reassigned she can be deactivated.
  for (const title of ['Coffee with your buddy', 'Shadow three sales calls']) {
    await dana.post(`/tasks/${task('onb_priya', title).id}/reassign`, { owner_id: 'per_jo' });
  }
  assert.equal((await dana.post('/admin/people/per_ana/deactivate', {})).status, 303);
  // And Ana, owning no task on Priya's onboarding any more, no longer sees it.
  await dana.post('/admin/people/per_ana/activate', {});
  assert.equal((await ana.get('/onboardings/onb_priya')).status, 404);
});

// ---------------------------------------------------------------- R5 and R9

test('R5: only the people team moves a start date, never to the past; status follows the new date', async () => {
  let r = await sam.post('/onboardings/onb_priya/start-date', { start_date: '2026-11-02' });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Only the people team can move a start date.');
  r = await dana.post('/onboardings/onb_priya/start-date', { start_date: '2026-10-12' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /The start date cannot move to a past date/);
  r = await dana.post('/onboardings/onb_priya/start-date', { start_date: 'soon' });
  assert.equal(r.status, 422);
  assert.equal(onboarding('onb_priya').start_date, '2026-10-26');
  // Moving to today makes it in progress.
  r = await dana.post('/onboardings/onb_priya/start-date', { start_date: '2026-10-13' });
  assert.equal(r.status, 303);
  assert.equal(onboarding('onb_priya').status, 'in_progress');
  // Leo's start moves forward: done tasks keep their dates, open ones move.
  const doneBefore = task('onb_leo', 'Order laptop').due_date;
  await dana.post('/onboardings/onb_leo/start-date', { start_date: '2026-10-19' });
  assert.equal(task('onb_leo', 'Order laptop').due_date, doneBefore);
  assert.equal(task('onb_leo', 'Complete security training').due_date, '2026-10-23');
  assert.equal(onboarding('onb_leo').status, 'upcoming');
});

test('R9: completing the last task completes the onboarding; reopening one brings it back', async () => {
  const open = t.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_leo' AND status = 'open'").all();
  for (const x of open.slice(0, -1)) {
    const tk = t.db.prepare('SELECT * FROM task WHERE id = ?').get(x.id);
    const res = await dana.post(`/tasks/${x.id}/done`, tk.is_check_in ? { note: 'All good so far.' } : {});
    assert.equal(res.status, 303);
  }
  assert.equal(onboarding('onb_leo').status, 'in_progress');
  const last = open.at(-1).id;
  const r = await dana.post(`/tasks/${last}/skip`, { reason: 'Not needed for this role' });
  assert.equal(r.status, 303);
  assert.equal(onboarding('onb_leo').status, 'completed');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM event WHERE onboarding_id = 'onb_leo' AND type = 'completed'").get().n, 1);
  assert.match(mainText((await dana.get('/onboardings/onb_leo')).text), /Completed/);
  assert.equal((await dana.post(`/tasks/${last}/reopen`, {})).status, 303);
  assert.equal(onboarding('onb_leo').status, 'in_progress');
  // Only the people team can cancel.
  const c = await maya.post('/onboardings/onb_leo/cancel', { reason: 'Changed mind' });
  assert.equal(c.status, 403);
});

test('a notification failure never blocks the action; it is marked failed in the outbox', async () => {
  const failing = await startApp();
  try {
    failing.app.mailer = async () => { throw new Error('SMTP unavailable'); };
    const d = failing.client();
    await d.signInAs('per_dana');
    const laptop = failing.db.prepare("SELECT id FROM task WHERE onboarding_id = 'onb_priya' AND title = 'Order laptop'").get().id;
    const r = await d.post(`/tasks/${laptop}/reassign`, { owner_id: 'per_sam' });
    assert.equal(r.status, 303);
    await new Promise((res) => setTimeout(res, 20));
    const n = failing.db.prepare('SELECT * FROM notification').get();
    assert.equal(n.status, 'failed');
    assert.equal(n.error, 'SMTP unavailable');
    assert.equal(failing.db.prepare('SELECT owner_id FROM task WHERE id = ?').get(laptop).owner_id, 'per_sam');
    // A working provider marks it sent.
    failing.app.mailer = async () => {};
    await d.post(`/tasks/${laptop}/reassign`, { owner_id: 'per_maya' });
    await new Promise((res) => setTimeout(res, 20));
    const sent = failing.db.prepare('SELECT * FROM notification ORDER BY rowid DESC').get();
    assert.equal(sent.status, 'sent');
    assert.ok(sent.sent_at);
  } finally {
    await failing.close();
  }
});
