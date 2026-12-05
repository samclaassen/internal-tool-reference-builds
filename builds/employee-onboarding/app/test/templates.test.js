import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText } from './helpers.js';

let t, dana, ben;
before(async () => {
  t = await startApp();
  dana = t.client();
  await dana.signInAs('per_dana');
  ben = t.client();
  await ben.signInAs('per_ben');
});
after(async () => { await t.close(); });
beforeEach(() => { t.app.resetToSeed(); });

const task = (o) => ({ title: 'A task', owner_role: 'it', offset_days: '1', ...o });

test('Dana sees Standard with 14 tasks and the Sales and Design add-ons with roles and offsets', async () => {
  const r = await dana.get('/templates');
  assert.equal(r.status, 200);
  const standard = /<section class="card" id="template-tpl_standard">([\s\S]*?)<\/section>/.exec(r.text)[1];
  assert.match(standard, /14 tasks/);
  assert.equal((standard.match(/data-label="Task"/g) || []).length, 14);
  assert.match(standard, /Order laptop<\/td>\s*<td data-label="Role">IT<\/td>\s*<td data-label="Offset">-7 days<\/td>/);
  assert.match(standard, /90-day review<\/td>\s*<td data-label="Role">Manager<\/td>\s*<td data-label="Offset">\+90 days<\/td>\s*<td data-label="Check-in">Check-in/);
  assert.match(r.text, /<h2>Add-ons<\/h2>[\s\S]*Design[\s\S]*Sales/);
  assert.match(r.text, /Shadow three sales calls<\/td>\s*<td data-label="Role">Buddy<\/td>\s*<td data-label="Offset">\+2 days/);
  assert.match(r.text, /CRM training<\/td>\s*<td data-label="Role">New hire<\/td>\s*<td data-label="Offset">\+10 days/);
});

test('Ben is refused the Templates page and every template change', async () => {
  const r = await ben.get('/templates');
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Only the people team can open this page.');
  assert.equal((await ben.get('/templates/tpl_standard')).status, 403);
  const edits = [
    ['/templates/tpl_standard', { name: 'Hacked', kind: 'base' }],
    ['/templates', { name: 'New', kind: 'add_on' }],
    ['/templates/tpl_standard/tasks', task()],
    ['/templates/tpl_standard/tasks/tt_standard_02', task({ title: 'Hacked' })],
    ['/templates/tpl_standard/tasks/tt_standard_02/delete', {}],
    ['/templates/tpl_standard/tasks/tt_standard_02/move', { direction: 'up' }],
    ['/templates/tpl_standard/deactivate', {}],
  ];
  for (const [path, form] of edits) {
    const e = await ben.post(path, form);
    assert.equal(e.status, 403, path);
    assert.equal(alertText(e.text), 'Only the people team can do this.');
  }
  const s = t.db.prepare("SELECT * FROM template WHERE id = 'tpl_standard'").get();
  assert.equal(s.name, 'Standard');
  assert.equal(s.active, 1);
  assert.equal(t.db.prepare("SELECT title FROM template_task WHERE id = 'tt_standard_02'").get().title, 'Order laptop');
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM template').get().n, 3);
});

test('R6: editing, renaming and deactivating a template never changes existing onboardings', async () => {
  const before = t.db.prepare('SELECT * FROM task ORDER BY id').all();
  const onbBefore = t.db.prepare('SELECT * FROM onboarding ORDER BY id').all();
  assert.equal((await dana.post('/templates/tpl_standard/tasks/tt_standard_02', task({ title: 'Order a laptop and monitor', offset_days: '-14' }))).status, 303);
  assert.equal((await dana.post('/templates/tpl_standard', { name: 'Standard 2027', kind: 'base' })).status, 303);
  assert.equal((await dana.post('/templates/tpl_standard/tasks', task({ title: 'Brand new step' }))).status, 303);
  assert.equal((await dana.post('/templates/tpl_standard/tasks/tt_standard_05/delete')).status, 303);
  assert.equal((await dana.post('/templates/tpl_standard/deactivate')).status, 303);
  assert.deepEqual(t.db.prepare('SELECT * FROM task ORDER BY id').all(), before);
  assert.deepEqual(t.db.prepare('SELECT * FROM onboarding ORDER BY id').all(), onbBefore);
  const s = t.db.prepare("SELECT * FROM template WHERE id = 'tpl_standard'").get();
  assert.equal(s.name, 'Standard 2027');
  assert.equal(s.active, 0);
  assert.equal(t.db.prepare("SELECT offset_days FROM template_task WHERE id = 'tt_standard_02'").get().offset_days, -14);
});

test('R6: offsets must be between -60 and 120', async () => {
  for (const bad of ['121', '-61', '1.5', 'soon', '']) {
    const r = await dana.post('/templates/tpl_sales/tasks', task({ offset_days: bad }));
    assert.equal(r.status, 422, `offset ${bad}`);
    assert.match(alertText(r.text), /between -60 and 120/);
  }
  for (const ok of ['120', '-60', '0']) assert.equal((await dana.post('/templates/tpl_sales/tasks', task({ offset_days: ok }))).status, 303);
  const e = await dana.post('/templates/tpl_standard/tasks/tt_standard_02', task({ offset_days: '200' }));
  assert.equal(e.status, 422);
  assert.equal(t.db.prepare("SELECT offset_days FROM template_task WHERE id = 'tt_standard_02'").get().offset_days, -7);
});

test('R6: a base template needs at least one task', async () => {
  const r = await dana.post('/templates', { name: 'Engineering', kind: 'base', title: '', owner_role: 'it', offset_days: '0' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /A base template needs at least one task/);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM template WHERE name = 'Engineering'").get().n, 0);

  const ok = await dana.post('/templates', { name: 'Engineering', kind: 'base', title: 'Set up dev environment', owner_role: 'new_hire', offset_days: '1' });
  assert.equal(ok.status, 303);
  const id = ok.location.split('/').pop();
  const tasks = t.db.prepare('SELECT * FROM template_task WHERE template_id = ?').all(id);
  assert.equal(tasks.length, 1);
  const del = await dana.post(`/templates/${id}/tasks/${tasks[0].id}/delete`);
  assert.equal(del.status, 422);
  assert.match(alertText(del.text), /needs at least one task/);

  // An empty add-on cannot be turned into a base template.
  const addOn = await dana.post('/templates', { name: 'Empty add-on', kind: 'add_on' });
  assert.equal(addOn.status, 303);
  const addOnId = addOn.location.split('/').pop();
  const conv = await dana.post(`/templates/${addOnId}`, { name: 'Empty add-on', kind: 'base' });
  assert.equal(conv.status, 422);
  assert.match(alertText(conv.text), /needs at least one task/);
  // An add-on can lose its last task.
  assert.equal((await dana.post('/templates/tpl_design/tasks/tt_design_01/delete')).status, 303);
});

test('template names are unique (case-insensitive) and 1 to 80 characters; task fields are validated', async () => {
  let r = await dana.post('/templates', { name: 'sales', kind: 'add_on' });
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /already exists/);
  r = await dana.post('/templates', { name: 'x'.repeat(81), kind: 'add_on' });
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales', { name: 'Design', kind: 'add_on' });
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales', { name: '  ', kind: 'add_on' });
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales/tasks', task({ title: 'x'.repeat(121) }));
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales/tasks', task({ description: 'x'.repeat(1001) }));
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales/tasks', task({ owner_role: 'ceo' }));
  assert.equal(r.status, 422);
  r = await dana.post('/templates/tpl_sales/tasks', task({ owner_role: 'buddy', is_check_in: '1' }));
  assert.equal(r.status, 422);
  assert.match(alertText(r.text), /Check-ins must be owned by the manager or the people team/);
  r = await dana.post('/templates/tpl_sales', { name: 'Sales', kind: 'manager' });
  assert.equal(r.status, 422);
});

test('tasks can be reordered and templates reactivated', async () => {
  assert.equal((await dana.post('/templates/tpl_sales/tasks/tt_sales_02/move', { direction: 'up' })).status, 303);
  const order = t.db.prepare("SELECT title FROM template_task WHERE template_id = 'tpl_sales' ORDER BY position").all().map((x) => x.title);
  assert.deepEqual(order, ['CRM training', 'Shadow three sales calls']);
  await dana.post('/templates/tpl_sales/deactivate');
  assert.match((await dana.get('/templates')).text, /Sales <span class="tag">Add-on<\/span><span class="tag off">Inactive/);
  await dana.post('/templates/tpl_sales/activate');
  assert.equal(t.db.prepare("SELECT active FROM template WHERE id = 'tpl_sales'").get().active, 1);
});

test('unknown templates and template tasks are 404', async () => {
  assert.equal((await dana.get('/templates/nope')).status, 404);
  assert.equal((await dana.post('/templates/nope/tasks', task())).status, 404);
  assert.equal((await dana.get('/templates/tpl_sales/tasks/tt_standard_01')).status, 404);
  assert.equal((await dana.post('/templates/tpl_sales/tasks/tt_standard_01/delete')).status, 404);
});
