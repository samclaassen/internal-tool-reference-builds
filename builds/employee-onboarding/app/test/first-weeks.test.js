import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, headerText, decode } from './helpers.js';

// Phase 3: My first weeks (screen 5) and R10. The seed day is Tue Oct 13, 2026 (clock 08:00):
// Leo Grant started Mon Oct 5 (manager Maya Chen, buddy Jo Park); Priya Nair starts Mon Oct 26.

let t, dana, maya, jo, ana, ben, leo;
before(async () => {
  t = await startApp();
  const c = {};
  for (const who of ['dana', 'maya', 'jo', 'ana', 'ben', 'leo']) {
    c[who] = t.client();
    await c[who].signInAs(`per_${who}`);
  }
  ({ dana, maya, jo, ana, ben, leo } = c);
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

const task = (onb, title) => t.db.prepare('SELECT * FROM task WHERE onboarding_id = ? AND title = ?').get(onb, title);
const text = (h) => decode(h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
const mainText = (h) => text(/<main>([\s\S]*?)<\/main>/.exec(h)[1]);
const section = (h, id) => text(new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)</section>`).exec(h)?.[1] ?? '');
const othersSection = (h) => text(/<section id="others">([\s\S]*?)<\/section>/.exec(h)?.[1] ?? '');
const json = (r) => JSON.parse(r.text);

const NOTE = 'Leo is settling in well; wants more design critique time.';

// ---------------------------------------------------------------- acceptance checks

test('Check 1: Leo\'s home is My first weeks with Maya Chen, Jo Park, his tasks and what others are doing (titles, first names, done or not)', async () => {
  const r = await leo.get('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>My first weeks<\/h1>/);
  assert.match(headerText(r.text), /Leo Grant/);
  const welcome = section(r.text, 'welcome');
  assert.match(welcome, /Welcome to Fernway, Leo! Your manager is Maya Chen and your buddy is Jo Park ?\./);
  assert.match(r.text, /Your manager is <strong class="manager">Maya Chen<\/strong> and your buddy is <strong class="buddy">Jo Park<\/strong>\./);
  assert.match(welcome, /You started on Mon Oct 5 as Product Designer\./);

  // His own tasks: security training is overdue, the handbook is done.
  assert.match(section(r.text, 'group-overdue'), /Complete security training Fri Oct 9 Overdue Done/);
  assert.match(section(r.text, 'group-done'), /Sign in and read the handbook Done/);
  const ownPart = text(r.text.slice(r.text.indexOf('<section id="my-own-tasks">'), r.text.indexOf('<section id="others">')));
  assert.doesNotMatch(ownPart, /Order laptop|Set 30-60-90 day goals|30-day check-in/);

  // What others are doing for you: every task owned by someone else, with only title, first name, done or not.
  const others = othersSection(r.text);
  const othersCount = t.db.prepare("SELECT COUNT(*) AS n FROM task WHERE onboarding_id = 'onb_leo' AND owner_id <> 'per_leo'").get().n;
  assert.equal((r.text.match(/<tr class="other-task">/g) ?? []).length, othersCount);
  assert.match(others, /Order laptop Ben Done/);
  assert.match(others, /Add to payroll and benefits Dana Done/);
  assert.match(others, /Coffee with your buddy Jo Done/);
  assert.match(others, /Design system walkthrough Jo Done/);
  assert.match(others, /Set 30-60-90 day goals Maya Not yet/);
  assert.match(others, /30-day check-in Maya Not yet/);
  // No surnames, due dates, roles or statuses beyond done or not.
  assert.doesNotMatch(others, /Cho|Ruiz|Chen|Park/);
  assert.doesNotMatch(others, /(Mon|Tue|Wed|Thu|Fri) (Sep|Oct|Nov|Dec|Jan)/);
  assert.doesNotMatch(others, /Overdue|Skipped|Manager|IT|People team|Buddy/);
  // Cells carry data-label, and only his own open tasks have a Done button.
  assert.match(r.text, /<td data-label="Who">Ben<\/td>/);
  assert.equal((r.text.match(/action="\/tasks\/[^"]+\/done"/g) ?? []).length, 1);
  // A new hire's navigation is just My first weeks.
  assert.match(r.text, /<nav aria-label="Main"><a href="\/">My first weeks<\/a><\/nav>/);
});

test('Check 2: Leo completes "Complete security training" and it leaves his overdue list', async () => {
  const sec = task('onb_leo', 'Complete security training');
  const r = await leo.post(`/tasks/${sec.id}/done`, { return_to: 'first-weeks' });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/');
  assert.equal(task('onb_leo', 'Complete security training').status, 'done');
  assert.equal(task('onb_leo', 'Complete security training').done_by, 'per_leo');
  const home = await leo.get('/');
  assert.match(mainText(home.text), /Done: Complete security training\./);
  assert.doesNotMatch(section(home.text, 'group-overdue'), /Complete security training/);
  assert.match(section(home.text, 'group-overdue'), /Nothing here/);
  assert.match(section(home.text, 'group-done'), /Complete security training Done Tue Oct 13 Reopen/);
  assert.equal(json(await leo.get('/api/my-first-weeks')).my_tasks.overdue.length, 0);
});

test('Check 3: after Maya writes the 30-day check-in note, Leo cannot see it or any skip reason, and a direct request for it is refused', async () => {
  const checkIn = task('onb_leo', '30-day check-in');
  assert.equal((await maya.post(`/tasks/${checkIn.id}/done`, { note: NOTE })).status, 303);
  assert.equal(task('onb_leo', '30-day check-in').check_in_note, NOTE);
  // Skip reasons on his onboarding: one on someone else's task, one on his own task.
  assert.equal((await dana.post(`/tasks/${task('onb_leo', '60-day check-in').id}/skip`, { reason: 'Folded into team review' })).status, 303);
  const handbook = task('onb_leo', 'Sign in and read the handbook');
  await dana.post(`/tasks/${handbook.id}/reopen`, {});
  assert.equal((await dana.post(`/tasks/${handbook.id}/skip`, { reason: 'Covered in orientation week' })).status, 303);

  for (const path of ['/', '/my-first-weeks', '/my-tasks', '/onboardings', '/onboardings/onb_leo', '/api/my-first-weeks']) {
    const r = await leo.get(path);
    assert.doesNotMatch(r.text, /settling in well|design critique/, path);
    assert.doesNotMatch(r.text, /Folded into team review|Covered in orientation week/, path);
  }
  const home = await leo.get('/');
  assert.match(othersSection(home.text), /30-day check-in Maya Done/);
  assert.match(othersSection(home.text), /60-day check-in Maya Done/);
  assert.match(section(home.text, 'group-done'), /Sign in and read the handbook Skipped/);
  // He did not mark it done himself, so he cannot reopen it.
  assert.doesNotMatch(/<tr id="task-[^"]+">[\s\S]*?Sign in and read the handbook[\s\S]*?<\/tr>/.exec(home.text)[0], /reopen/);

  // Direct requests for the note are refused.
  const api = await leo.get(`/api/tasks/${checkIn.id}/check-in-note`);
  assert.equal(api.status, 403);
  assert.deepEqual(json(api), { error: 'Check-in notes are private to the manager and the people team.' });
  const page = await leo.get('/onboardings/onb_leo');
  assert.equal(page.status, 403);
  assert.equal(alertText(page.text), 'Your own checklist is on My first weeks, your home page.');

  // The people allowed by R8 can read it; the buddy and IT cannot.
  assert.equal(json(await maya.get(`/api/tasks/${checkIn.id}/check-in-note`)).check_in_note, NOTE);
  assert.equal(json(await dana.get(`/api/tasks/${checkIn.id}/check-in-note`)).check_in_note, NOTE);
  assert.equal((await jo.get(`/api/tasks/${checkIn.id}/check-in-note`)).status, 403);
  assert.equal((await ben.get(`/api/tasks/${checkIn.id}/check-in-note`)).status, 403);
  assert.equal((await ana.get(`/api/tasks/${checkIn.id}/check-in-note`)).status, 404);
});

test('Check 4: Leo opening Priya Nair\'s onboarding URL gets Not found', async () => {
  const r = await leo.get('/onboardings/onb_priya');
  assert.equal(r.status, 404);
  assert.equal(alertText(r.text), 'Not found');
  assert.doesNotMatch(mainText(r.text), /Priya/);
  // Nor any of her tasks, by page, API or action.
  const laptop = task('onb_priya', 'Order laptop');
  assert.equal((await leo.get(`/api/tasks/${laptop.id}/check-in-note`)).status, 404);
  assert.equal((await leo.get(`/api/tasks/${task('onb_priya', '30-day check-in').id}/check-in-note`)).status, 404);
  assert.equal((await leo.post(`/tasks/${laptop.id}/done`, { return_to: 'first-weeks' })).status, 404);
  assert.equal((await leo.post(`/tasks/${laptop.id}/skip`, { reason: 'Has one' })).status, 404);
  assert.equal(task('onb_priya', 'Order laptop').status, 'open');
  assert.doesNotMatch((await leo.get('/onboardings')).text, /onboarding-onb_/);
  assert.doesNotMatch(mainText((await leo.get('/')).text), /Priya|Kai|CRM training|Shadow three sales calls/);
  assert.doesNotMatch((await leo.get('/api/my-first-weeks')).text, /Priya|Kai|CRM training|Shadow three sales calls/);
});

// ---------------------------------------------------------------- the API returns only what R10 allows

test('the My first weeks API returns only the R10 fields', async () => {
  await maya.post(`/tasks/${task('onb_leo', '30-day check-in').id}/done`, { note: NOTE });
  await dana.post(`/tasks/${task('onb_leo', '60-day check-in').id}/skip`, { reason: 'Folded into team review' });
  const r = await leo.get('/api/my-first-weeks');
  assert.equal(r.status, 200);
  const v = json(r);
  assert.deepEqual(Object.keys(v).sort(), ['buddy', 'manager', 'my_tasks', 'new_hire', 'others', 'started', 'status']);
  assert.deepEqual(v.manager, { name: 'Maya Chen' });
  assert.deepEqual(v.buddy, { name: 'Jo Park' });
  assert.deepEqual(v.new_hire, { name: 'Leo Grant', first_name: 'Leo', title: 'Product Designer', start_date: '2026-10-05' });
  // Others: exactly title, owner's first name, done or not.
  for (const o of v.others) assert.deepEqual(Object.keys(o).sort(), ['done', 'owner_first_name', 'title']);
  assert.deepEqual(v.others.find((o) => o.title === '30-day check-in'), { title: '30-day check-in', owner_first_name: 'Maya', done: true });
  assert.deepEqual(v.others.find((o) => o.title === '90-day review'), { title: '90-day review', owner_first_name: 'Maya', done: false });
  // Own tasks: no notes, reasons, who did it or owner details.
  const own = [...v.my_tasks.overdue, ...v.my_tasks.upcoming, ...v.my_tasks.done];
  assert.deepEqual(own.map((x) => x.title).sort(), ['Complete security training', 'Sign in and read the handbook']);
  for (const x of own) {
    assert.deepEqual(Object.keys(x).sort(), ['can_complete', 'can_reopen', 'description', 'done_on', 'due_date', 'id', 'overdue', 'status', 'title']);
  }
  for (const word of ['check_in_note', 'skip_reason', 'done_by', 'owner_id', 'manager_id', 'onb_leo', 'per_', 'Folded', 'settling', 'event']) {
    assert.doesNotMatch(r.text, new RegExp(word), word);
  }
});

test('the API refuses people who are not signed in, cannot sign in yet, or have no onboarding of their own', async () => {
  const anon = await t.client().get('/api/my-first-weeks');
  assert.equal(anon.status, 401);
  assert.deepEqual(json(anon), { error: 'Sign in first.' });
  // Priya signs in on a day her account is open, then her start date moves later: she is refused on every request.
  t.db.prepare("UPDATE person SET start_date = '2026-10-13' WHERE id = 'per_priya'").run();
  const priya = t.client();
  await priya.signInAs('per_priya');
  t.db.prepare("UPDATE person SET start_date = '2026-10-26' WHERE id = 'per_priya'").run();
  const early = await priya.get('/api/my-first-weeks');
  assert.equal(early.status, 403);
  assert.match(json(early).error, /^Your account opens on Mon Oct 26\.$/);
  const notHire = await dana.get('/api/my-first-weeks');
  assert.equal(notHire.status, 404);
  assert.deepEqual(json(notHire), { error: 'You have no onboarding checklist of your own.' });
  const page = await dana.get('/my-first-weeks');
  assert.equal(page.status, 404);
  assert.equal(alertText(page.text), 'You have no onboarding checklist of your own.');
  assert.equal((await dana.get('/api/tasks/nope/check-in-note')).status, 404);
  assert.equal((await dana.get(`/api/tasks/${task('onb_leo', 'Order laptop').id}/check-in-note`)).status, 404);
});

// ---------------------------------------------------------------- what the new hire can do

test('a new hire completes and reopens their own tasks, but cannot skip, reassign or touch others\' tasks', async () => {
  const sec = task('onb_leo', 'Complete security training');
  let r = await leo.post(`/tasks/${sec.id}/skip`, { reason: 'Did it last job', return_to: 'first-weeks' });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Ask your manager or the people team to skip a task that does not apply to you.');
  r = await leo.post(`/tasks/${sec.id}/reassign`, { owner_id: 'per_jo' });
  assert.equal(r.status, 403);
  assert.equal(task('onb_leo', 'Complete security training').status, 'open');
  assert.equal(task('onb_leo', 'Complete security training').owner_id, 'per_leo');

  // Others' tasks on his own onboarding are Not found to him, so their details never show.
  for (const title of ['Set 30-60-90 day goals', '30-day check-in']) {
    r = await leo.post(`/tasks/${task('onb_leo', title).id}/done`, { return_to: 'first-weeks', note: 'Looks fine to me' });
    assert.equal(r.status, 404, title);
    assert.equal(task('onb_leo', title).status, 'open');
  }
  // A handbook task the seed marked done for him was done by him, so he may undo it; then complete again.
  const handbook = task('onb_leo', 'Sign in and read the handbook');
  assert.equal(handbook.done_by, 'per_leo');
  assert.equal((await leo.post(`/tasks/${handbook.id}/reopen`, { return_to: 'first-weeks' })).status, 303);
  assert.equal(task('onb_leo', 'Sign in and read the handbook').status, 'open');
  assert.equal((await leo.post(`/tasks/${handbook.id}/done`, { return_to: 'first-weeks' })).status, 303);
  // Done twice is refused on his page, with the message in .alert.
  r = await leo.post(`/tasks/${handbook.id}/done`, { return_to: 'first-weeks' });
  assert.equal(r.status, 422);
  assert.match(r.text, /<h1>My first weeks<\/h1>/);
  assert.equal(alertText(r.text), '"Sign in and read the handbook" is already done.');
  // A task the people team completed for him cannot be reopened by him.
  await dana.post(`/tasks/${sec.id}/done`, {});
  r = await leo.post(`/tasks/${sec.id}/reopen`, { return_to: 'first-weeks' });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'You can reopen only tasks you marked done yourself.');
});

test('a task reassigned to the new hire appears on My first weeks, and the email points there', async () => {
  const goals = task('onb_leo', 'Set 30-60-90 day goals');
  assert.equal((await dana.post(`/tasks/${goals.id}/reassign`, { owner_id: 'per_leo' })).status, 303);
  const home = await leo.get('/');
  assert.match(section(home.text, 'group-overdue'), /Set 30-60-90 day goals Fri Oct 9 Overdue Done/);
  assert.doesNotMatch(othersSection(home.text), /Set 30-60-90 day goals/);
  const email = t.db.prepare("SELECT * FROM notification WHERE person_id = 'per_leo' ORDER BY rowid DESC").get();
  assert.match(email.body, /Open My first weeks: \/$/);
  assert.doesNotMatch(email.body, /\/onboardings\//);
});

test('everyone else keeps My tasks as home; a completed onboarding moves the new hire to My tasks with a link back', async () => {
  for (const c of [dana, maya, jo]) {
    const r = await c.get('/');
    assert.match(r.text, /<h1>My tasks<\/h1>/);
    assert.doesNotMatch(r.text, /href="\/my-first-weeks"/);
  }
  t.db.prepare("UPDATE task SET status = 'done', done_at = '2026-10-13T12:00:00.000Z', done_by = owner_id WHERE onboarding_id = 'onb_leo' AND status = 'open' AND is_check_in = 0").run();
  t.db.prepare("UPDATE task SET status = 'done', done_at = '2026-10-13T12:00:00.000Z', done_by = owner_id, check_in_note = 'All good here, thanks.' WHERE onboarding_id = 'onb_leo' AND status = 'open'").run();
  t.db.prepare("UPDATE onboarding SET status = 'completed' WHERE id = 'onb_leo'").run();
  const home = await leo.get('/');
  assert.match(home.text, /<h1>My tasks<\/h1>/);
  assert.match(home.text, /<a href="\/my-first-weeks">My first weeks<\/a>/);
  const fw = await leo.get('/my-first-weeks');
  assert.equal(fw.status, 200);
  assert.match(section(fw.text, 'welcome'), /Your onboarding is complete\./);
  assert.doesNotMatch(fw.text, /All good here/);
});

test('a new hire who also owns tasks for someone else gets My tasks and Onboardings in the menu, not their own onboarding', async () => {
  t.db.prepare("UPDATE task SET owner_id = 'per_leo' WHERE id = ?").run(task('onb_priya', 'Coffee with your buddy').id);
  const home = await leo.get('/');
  assert.match(home.text, /<h1>My first weeks<\/h1>/);
  assert.match(home.text, /<a href="\/my-tasks">My tasks<\/a><a href="\/onboardings">Onboardings<\/a>/);
  assert.doesNotMatch(othersSection(home.text), /Coffee with your buddy Ana|Priya/);
  const list = await leo.get('/onboardings');
  assert.match(list.text, /onboarding-onb_priya/);
  assert.doesNotMatch(list.text, /onboarding-onb_leo/);
  // My tasks lists both; his own onboarding links to My first weeks, not the full screen.
  const mine = await leo.get('/my-tasks');
  assert.match(mine.text, /<a href="\/my-first-weeks">Leo Grant<\/a>/);
  assert.match(mine.text, /<a href="\/onboardings\/onb_priya">Priya Nair<\/a>/);
  // Completing from My tasks returns to My tasks.
  const r = await leo.post(`/tasks/${task('onb_leo', 'Complete security training').id}/done`, { return_to: 'home' });
  assert.equal(r.location, '/my-tasks');
});

test('a people-team member who is a new hire still gets only the R10 view of their own onboarding', async () => {
  t.db.prepare("UPDATE person SET is_people_team = 1 WHERE id = 'per_leo'").run();
  await maya.post(`/tasks/${task('onb_leo', '30-day check-in').id}/done`, { note: NOTE });
  const page = await leo.get('/onboardings/onb_leo');
  assert.equal(page.status, 403);
  assert.doesNotMatch(page.text, /settling in well/);
  assert.equal((await leo.get(`/api/tasks/${task('onb_leo', '30-day check-in').id}/check-in-note`)).status, 403);
  assert.doesNotMatch((await leo.get('/')).text, /settling in well/);
  assert.doesNotMatch((await leo.get('/onboardings')).text, /onboarding-onb_leo/);
  // He can still open other onboardings as people team.
  assert.equal((await leo.get('/onboardings/onb_priya')).status, 200);
});
