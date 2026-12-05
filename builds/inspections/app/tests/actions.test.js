'use strict';
// Phase 2 end-to-end: actions from failed answers (section 6), the Actions
// screen with R4 and R7, the outbox (section 10), and the Phase 2 acceptance checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, tinyPng } = require('./helpers');
const { auditSections } = require('../src/seed');
const engine = require('../src/engine');

let t;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.stop(); });

async function reset() {
  const r = await t.client().post('/dev/reset', {}, { accept: 'application/json' });
  assert.equal(r.status, 200);
}
async function signedIn(email) {
  const c = t.client();
  const r = await c.login(email);
  assert.equal(r.status, 303);
  return c;
}
const outboxRows = () => t.app.db.all('SELECT * FROM notification ORDER BY id');

// Sam completes today's Harbor checklist with the given fridge reading.
async function harborChecklist(sam, fridge = '9') {
  let r = await sam.getJ('/');
  const due = r.json.inspections.find((i) => i.site_id === 's_harbor' && i.status === 'due');
  assert.ok(due, 'today\'s Harbor checklist is due');
  r = await sam.post(`/inspections/${due.number}/start`, {});
  assert.equal(r.status, 303);
  for (const [qid, choice, value] of [['dl-lights', 'yes'], ['dl-fridge', 'answer', fridge], ['dl-floor', 'yes'], ['dl-cash', 'yes']]) {
    r = await sam.postJ(`/inspections/${due.number}/answer`, { question_id: qid, choice, value: value || '' });
    assert.equal(r.status, 200);
  }
  r = await sam.postJ(`/inspections/${due.number}/complete`, {});
  assert.equal(r.status, 200, r.text);
  return { number: due.number, result: r.json };
}

// Someone completes a Monthly store audit at a site with some answers overridden.
async function audit(c, siteId, overrides, { photoFor = [] } = {}) {
  let r = await c.post('/inspections', { template_id: 't_audit', site_id: siteId });
  assert.equal(r.status, 303, r.text);
  const num = r.location.split('/').pop();
  for (const q of engine.questionsOf(auditSections(3))) {
    if (q.kind === 'signature') continue;
    const choice = overrides[q.id] || (q.kind === 'rating' ? '5' : 'yes');
    r = await c.postJ(`/inspections/${num}/answer`, { question_id: q.id, choice, s: String(q.sectionIndex) });
    assert.equal(r.status, 200, `${q.id}: ${r.text}`);
  }
  for (const qid of photoFor) {
    r = await c.upload(`/inspections/${num}/answer`, { op: 'photo', question_id: qid }, { data: tinyPng(), name: 'p.png' });
    assert.equal(r.status, 200, r.text);
  }
  r = await c.postJ(`/inspections/${num}/signature`, { name: 'Signer' });
  assert.equal(r.status, 200);
  r = await c.postJ(`/inspections/${num}/complete`, {});
  assert.equal(r.status, 200, r.text);
  return { number: num, result: r.json };
}

test('acceptance 1: fridge 9 at Harbor creates a high-priority "Fridge temperature" action for Amy, due tomorrow, and emails her', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  const { number, result } = await harborChecklist(sam, '9');
  assert.equal(result.actions.length, 1);
  const a = result.actions[0];
  assert.equal(a.number, 'A-0033');
  assert.equal(a.title, 'Fridge temperature');
  assert.equal(a.priority, 'high');
  assert.equal(a.assignee_id, 'p_amy');
  assert.equal(a.due_on, '2026-10-16');
  const row = t.app.db.get("SELECT * FROM action WHERE number = 'A-0033'");
  assert.equal(row.inspection_id, t.app.db.get('SELECT id FROM inspection WHERE number = ?', number).id);
  assert.equal(row.site_id, 's_harbor');
  assert.equal(row.status, 'open');

  const mail = outboxRows();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].kind, 'action_created');
  assert.equal(mail[0].to_email, 'amy@northline.example');
  assert.equal(mail[0].subject, 'New action at Harbor: Fridge temperature (due Oct 16)');
  assert.equal(mail[0].status, 'logged');
  assert.match(mail[0].body, /A-0033 Fridge temperature/);
  assert.match(mail[0].body, /Failed answer: 9/);

  // The report lists the action under the failed answer, with a notice.
  let r = await sam.get(`/inspections/${number}/report?notice=x`);
  assert.match(r.text, /data-testid="action-A-0033"/);
  // Amy sees it on Actions, open (not overdue), high priority.
  const amy = await signedIn('amy@northline.example');
  r = await amy.get('/actions');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="action-row-A-0033"[^>]*data-status="open" data-overdue="0"/);
  assert.match(r.text, /data-testid="action-priority-A-0033">High</);
  assert.match(r.text, /data-testid="action-assignee-A-0033">Amy Chen</);
  assert.match(r.text, /data-testid="action-due-today-A-0033"|data-testid="action-due-A-0033">Oct 16</);
  // Outbox screen shows the email to Dana (admin).
  const dana = await signedIn('dana@northline.example');
  r = await dana.get('/outbox');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="outbox-row-N-0001" data-kind="action_created" data-to="amy@northline.example" data-status="logged"/);
  assert.match(r.text, /data-testid="outbox-subject-N-0001">New action at Harbor: Fridge temperature \(due Oct 16\)</);
  assert.match(r.text, /data-testid="outbox-status-N-0001">Logged</);
  assert.match(r.text, /No email provider is configured/);
});

test('acceptance 2: A-0032 is overdue; closing it without a note is refused; closing a high-priority action without a photo is refused', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  await harborChecklist(sam, '9');
  const dana = await signedIn('dana@northline.example');

  let r = await dana.get('/actions');
  assert.match(r.text, /data-testid="action-row-A-0032"[^>]*data-overdue="1"/);
  assert.match(r.text, /data-testid="action-overdue-A-0032">Overdue</);
  assert.doesNotMatch(r.text, /data-testid="action-overdue-A-0033"/);
  // Overdue first, then open, then done.
  const i32 = r.text.indexOf('action-row-A-0032');
  const i33 = r.text.indexOf('action-row-A-0033');
  const i31 = r.text.indexOf('action-row-A-0031');
  assert.ok(i32 < i33 && i33 < i31, 'overdue, then open, then done');
  r = await dana.getJ('/actions/A-0032');
  assert.equal(r.json.action.overdue, true);
  assert.equal(r.json.action.due_on, '2026-10-13');

  // No note: refused with a visible error, from the list and from the action page.
  r = await dana.upload('/actions/A-0032/close', { note: '   ', from: 'list' }, null, { html: true });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Add a note/);
  assert.match(r.text, /data-testid="close-error-A-0032"/);
  r = await dana.post('/actions/A-0032/close', { note: '' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Add a note/);
  r = await dana.postJ('/actions/A-0032/close', {});
  assert.equal(r.status, 400);
  assert.equal(t.app.db.get("SELECT status FROM action WHERE number = 'A-0032'").status, 'open');

  // High priority without a photo: refused, and the typed note is kept on the page.
  r = await dana.upload('/actions/A-0033/close', { note: 'Fridge serviced; reads 3 °C now.' }, null, { html: true });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Add a photo of the fix/);
  assert.match(r.text, /Fridge serviced; reads 3 °C now\./);
  // Not an image: refused.
  r = await dana.upload('/actions/A-0033/close', { note: 'Fixed' }, { data: Buffer.from('nope, not a photo'), name: 'x.png' });
  assert.equal(r.status, 400);
  assert.equal(t.app.db.get("SELECT status FROM action WHERE number = 'A-0033'").status, 'open');

  // With a note and a photo it closes; the photo is served to people who can see the action.
  r = await dana.upload('/actions/A-0033/close', { note: 'Fridge serviced; reads 3 °C now.' }, { data: tinyPng(), name: 'fridge.png' });
  assert.equal(r.status, 200, r.text);
  const done = (await dana.getJ('/actions/A-0033')).json.action;
  assert.equal(done.status, 'done');
  assert.equal(done.done_note, 'Fridge serviced; reads 3 °C now.');
  assert.equal(done.done_photos.length, 1);
  assert.ok(done.done_at);
  r = await dana.get(`/actions/A-0033/photos/${done.done_photos[0].id}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  const luis = await signedIn('luis@northline.example');
  assert.equal((await luis.get(`/actions/A-0033/photos/${done.done_photos[0].id}`)).status, 403);
  // Closing again is refused.
  r = await dana.upload('/actions/A-0033/close', { note: 'again' }, { data: tinyPng() });
  assert.equal(r.status, 400);
  // A normal-priority action closes with a note alone.
  r = await dana.post('/actions/A-0032/close', { note: 'Cartons flattened and recycled.' });
  assert.equal(r.status, 303);
  assert.equal(r.location.split('?')[0], '/actions/A-0032');
  r = await dana.get(r.location);
  assert.match(r.text, /data-testid="action-status-A-0032">Done</);
  assert.match(r.text, /data-testid="action-done-note">Cartons flattened and recycled\.</);
  assert.doesNotMatch(r.text, /data-testid="action-overdue-A-0032"/);
  // Events are written for each change.
  const evs = t.app.db.all("SELECT type FROM event WHERE type LIKE 'action.%'").map((e) => e.type);
  assert.deepEqual(evs, ['action.created', 'action.closed', 'action.closed']);
});

test('acceptance 3: another Riverside audit with Fire exit clear = No is a repeat failure and emails Dana', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  const { number, result } = await audit(sam, 's_riverside', { 'sf-fire-exit': 'no' }, { photoFor: ['sf-fire-exit'] });
  assert.deepEqual(result.repeat_failure_question_ids, ['sf-fire-exit']);
  assert.equal(result.actions.length, 1);
  const a = result.actions[0];
  assert.equal(a.title, 'Fire exit clear');
  assert.equal(a.priority, 'high');
  assert.equal(a.assignee_id, 'p_luis');
  assert.equal(a.due_on, '2026-10-16');
  assert.equal(a.repeat_failure, true);

  const mail = outboxRows();
  const repeat = mail.filter((m) => m.kind === 'repeat_failure');
  assert.equal(repeat.length, 1);
  assert.equal(repeat[0].to_email, 'dana@northline.example');
  assert.equal(repeat[0].subject, 'Repeat failure at Riverside: Fire exit clear');
  assert.equal(repeat[0].status, 'logged');
  assert.match(repeat[0].body, /I-0042/);
  const created = mail.filter((m) => m.kind === 'action_created');
  assert.equal(created.length, 1);
  assert.equal(created[0].to_email, 'luis@northline.example');
  assert.match(created[0].body, /Repeat failure/);

  // Flagged on the inspection (report), the action and the actions list.
  const dana = await signedIn('dana@northline.example');
  let r = await dana.get(`/inspections/${number}/report`);
  assert.match(r.text, /data-testid="repeat-badge-sf-fire-exit"/);
  assert.match(r.text, /data-testid="report-repeat-count">1</);
  r = await dana.getJ(`/inspections/${number}/report`);
  assert.deepEqual(r.json.repeat_failure_question_ids, ['sf-fire-exit']);
  assert.equal(r.json.previous_inspection, 'I-0042');
  r = await dana.get('/actions');
  assert.match(r.text, new RegExp(`data-testid="action-repeat-${a.number}"`));
  assert.doesNotMatch(r.text, /data-testid="action-repeat-A-0031"/, 'I-0042 had no earlier audit, so its actions are not repeats');
  r = await dana.getJ(`/actions/${a.number}`);
  assert.equal(r.json.action.repeat_failure, true);
  assert.equal(r.json.action.previous_inspection, 'I-0042');
  r = await dana.get('/outbox?kind=repeat_failure');
  assert.match(r.text, /data-kind="repeat_failure" data-to="dana@northline.example"/);
  assert.doesNotMatch(r.text, /data-kind="action_created"/);
});

test('a question that passed last time is not a repeat; the comparison is with the previous completed inspection only', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  // Riverside audit #2 passes everything: no repeats, no actions, no emails.
  const second = await audit(luis, 's_riverside', {});
  assert.deepEqual(second.result.actions, []);
  assert.equal(outboxRows().length, 0);
  // Audit #3 fails Fire exit again: I-0042 failed it, but the previous audit (#2) passed, so no repeat.
  const third = await audit(luis, 's_riverside', { 'sf-fire-exit': 'no', 'sr-tidy': '2' }, { photoFor: ['sf-fire-exit'] });
  assert.deepEqual(third.result.repeat_failure_question_ids, []);
  assert.deepEqual(third.result.actions.map((x) => `${x.title}|${x.priority}|${x.due_on}`), ['Stockroom tidy|normal|2026-10-22', 'Fire exit clear|high|2026-10-16']);
  // Template order: Stockroom section comes before Safety.
  assert.equal(outboxRows().filter((m) => m.kind === 'repeat_failure').length, 0);
  // Audit #4 at Harbor fails Fire exit: a different site, so not a repeat of Riverside.
  const sam = await signedIn('sam@northline.example');
  const harbor = await audit(sam, 's_harbor', { 'sf-fire-exit': 'no', 'fs-shelves': 'no' }, { photoFor: ['sf-fire-exit'] });
  // Harbor's previous audit (I-0040) failed "Shelves fully stocked", so that one is a repeat.
  assert.deepEqual(harbor.result.repeat_failure_question_ids, ['fs-shelves']);
  assert.equal(harbor.result.actions.find((x) => x.title === 'Shelves fully stocked').repeat_failure, true);
  assert.equal(harbor.result.actions.find((x) => x.title === 'Fire exit clear').repeat_failure, false);
});

test('acceptance 4: Luis can close Riverside\'s actions but not Harbor\'s, including by direct request', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  await harborChecklist(sam, '9'); // A-0033 at Harbor
  const luis = await signedIn('luis@northline.example');
  let r = await luis.get('/actions');
  assert.match(r.text, /data-testid="action-row-A-0032"/);
  assert.match(r.text, /data-testid="close-form-A-0032"/);
  assert.doesNotMatch(r.text, /action-row-A-0033/);
  assert.doesNotMatch(r.text, /action-row-A-0030/, 'Harbor\'s done action is not visible either');
  r = await luis.getJ('/actions');
  assert.ok(r.json.actions.every((x) => x.site_id === 's_riverside'));

  // Direct requests for Harbor's action are refused with a visible message.
  r = await luis.get('/actions/A-0033');
  assert.equal(r.status, 403);
  assert.match(r.text, /data-testid="error-message"/);
  r = await luis.upload('/actions/A-0033/close', { note: 'Done' }, { data: tinyPng() }, { html: true });
  assert.equal(r.status, 403);
  assert.match(r.text, /data-testid="error-message">You don&#39;t have access to action A-0033/);
  r = await luis.postJ('/actions/A-0033/close', { note: 'Done' });
  assert.equal(r.status, 403);
  r = await luis.post('/actions/A-0033/assign', { assignee_id: 'p_luis' });
  assert.equal(r.status, 403);
  assert.equal(t.app.db.get("SELECT status FROM action WHERE number = 'A-0033'").status, 'open');

  // Riverside's A-0032 closes for him.
  r = await luis.post('/actions/A-0032/close', { note: 'Stockroom cleared.', from: 'list' });
  assert.equal(r.status, 303);
  assert.equal(r.location.split('?')[0], '/actions');
  assert.equal(t.app.db.get("SELECT status FROM action WHERE number = 'A-0032'").status, 'done');
});

test('inspectors see only actions assigned to them and cannot close them; managers assign within the site', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  await harborChecklist(sam, '9');
  let r = await sam.getJ('/actions');
  assert.deepEqual(r.json.actions, []);
  assert.equal((await sam.get('/actions/A-0033')).status, 403);

  const amy = await signedIn('amy@northline.example');
  // Luis doesn't work at Harbor, so he can't be assigned Harbor's action.
  r = await amy.post('/actions/A-0033/assign', { assignee_id: 'p_luis' });
  assert.equal(r.status, 400);
  assert.match(r.text, /data-testid="error-message">Choose an active person who works at Harbor/);
  r = await amy.post('/actions/A-0033/assign', { assignee_id: 'p_sam' });
  assert.equal(r.status, 303);
  assert.equal(t.app.db.get("SELECT assignee_id FROM action WHERE number = 'A-0033'").assignee_id, 'p_sam');

  r = await sam.getJ('/actions');
  assert.deepEqual(r.json.actions.map((x) => x.number), ['A-0033']);
  r = await sam.get('/actions/A-0033');
  assert.equal(r.status, 200);
  assert.match(r.text, /data-testid="close-not-allowed"/);
  assert.doesNotMatch(r.text, /data-testid="close-form-A-0033"/);
  r = await sam.upload('/actions/A-0033/close', { note: 'Fixed it' }, { data: tinyPng() }, { html: true });
  assert.equal(r.status, 403);
  assert.match(r.text, /data-testid="error-message">You can&#39;t close A-0033/);
  // Sam still can't see A-0032 (Riverside, assigned to Luis).
  assert.equal((await sam.get('/actions/A-0032')).status, 403);
  // Outbox is admin-only.
  assert.equal((await sam.get('/outbox')).status, 403);
  assert.equal((await amy.get('/outbox')).status, 403);
  assert.equal((await amy.getJ('/outbox')).status, 403);
});

test('photos of a fix follow action visibility; seeded A-0031 photo', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  let r = await luis.get('/actions/A-0031/photos/ph_seed_fire_exit_fixed');
  assert.equal(r.status, 200);
  const amy = await signedIn('amy@northline.example');
  r = await amy.get('/actions/A-0031/photos/ph_seed_fire_exit_fixed');
  assert.equal(r.status, 403);
  r = await luis.get('/actions/A-0031');
  assert.match(r.text, /data-testid="action-done-note">Boxes moved/);
  assert.match(r.text, /data-testid="action-source-answer">No</);
});

test('due days come from Settings; a passing inspection creates no actions or emails', async () => {
  await reset();
  const dana = await signedIn('dana@northline.example');
  let r = await dana.post('/settings', { company_name: 'Northline Retail', time_zone: 'America/New_York', action_due_days_high: '2', action_due_days_normal: '3' });
  assert.equal(r.status, 303);
  const sam = await signedIn('sam@northline.example');
  await harborChecklist(sam, '4');
  assert.equal(t.app.db.get('SELECT COUNT(*) AS n FROM action').n, 3);
  assert.equal(outboxRows().length, 0);
  const res = await audit(sam, 's_harbor', { 'fs-prices': 'no', 'sf-fire-exit': 'no' }, { photoFor: ['sf-fire-exit'] });
  assert.deepEqual(res.result.actions.map((x) => `${x.title}|${x.due_on}`), ['Price labels correct|2026-10-18', 'Fire exit clear|2026-10-17']);
});

test('moving the clock makes an open action overdue the day after it is due', async () => {
  await reset();
  const sam = await signedIn('sam@northline.example');
  await harborChecklist(sam, '9'); // due Oct 16
  const amy = await signedIn('amy@northline.example');
  await t.client().post('/dev/clock', { set: '2026-10-16T08:00' });
  let r = await amy.getJ('/actions/A-0033');
  assert.equal(r.json.action.overdue, false);
  assert.equal(r.json.action.due_today, true);
  await t.client().post('/dev/clock', { set: '2026-10-17T00:01' });
  r = await amy.getJ('/actions/A-0033');
  assert.equal(r.json.action.overdue, true);
  r = await amy.get('/actions?status=overdue');
  assert.match(r.text, /action-row-A-0033/);
  await t.client().post('/dev/clock', { set: '2026-10-15T10:00' });
});

test('the inspection screen flags a repeat failure while it is being filled in', async () => {
  await reset();
  const luis = await signedIn('luis@northline.example');
  let r = await luis.post('/inspections', { template_id: 't_audit', site_id: 's_riverside' });
  const num = r.location.split('/').pop();
  r = await luis.postJ(`/inspections/${num}/answer`, { question_id: 'sr-tidy', choice: '1' });
  assert.equal(r.status, 200);
  r = await luis.get(`/inspections/${num}?s=1`);
  assert.match(r.text, /data-testid="repeat-badge-sr-tidy"/);
  assert.match(r.text, /data-testid="repeat-count"[^>]*>1</);
  r = await luis.getJ(`/inspections/${num}`);
  assert.deepEqual(r.json.repeat_failure_question_ids, ['sr-tidy']);
});
