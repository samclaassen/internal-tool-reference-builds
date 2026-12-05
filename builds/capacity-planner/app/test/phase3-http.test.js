'use strict';
// Phase 3 over HTTP: Projects, the Project page, the section 7 transitions,
// budget arithmetic and flags, R5, R10 and R12, and Who has time with Book.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, freshApp, personByName } = require('./helpers');
const projects = require('../src/projects');

const projectId = (ctx, name) => ctx.db.prepare('SELECT id FROM project WHERE name = ?').get(name).id;
const phaseId = (ctx, project, phase) =>
  ctx.db.prepare('SELECT ph.id FROM phase ph JOIN project pr ON pr.id = ph.project_id WHERE pr.name = ? AND ph.name = ?').get(project, phase).id;

async function cell(c, person, week) {
  const r = await c.get('/api/schedule');
  const found = r.data.rows.find((x) => x.person.name === person).cells.find((x) => x.week === week);
  return found.status_label ? `${found.text} ${found.status_label}` : found.text;
}

const listRow = (list, name) => [...list.active, ...list.closed_and_lost].find((p) => p.name === name);
const brief = (p) => [p.name, p.client || '', p.status_text, p.budget_text, p.booked_text, p.flag_text];

// ---- Section 7 worked examples (budget arithmetic) through the project page function ----

test('§7 worked examples: every phase row from the seed', () => {
  const app = freshApp();
  const phase = (project, name) => projects.getProject(app.ctx, projectId(app.ctx, project)).phases.find((p) => p.name === name);
  const row = (ph) => [ph.budget_text, ph.confirmed_text, ph.tentative_text, ph.left_text, ph.used_text, ph.flag_text];
  assert.deepEqual(row(phase('Brightline website', 'Design')), ['100 h', '124 h', '0 h', 'Over by 24 h', '124%', 'Over budget']);
  assert.deepEqual(row(phase('Brightline website', 'Build')), ['430 h', '428 h', '12 h', 'Over by 10 h', '102%', 'Tentative over budget']);
  assert.deepEqual(row(phase('Orchard app redesign', 'Discovery')), ['40 h', '40 h', '0 h', '0 h left', '100%', '']);
  assert.deepEqual(row(phase('Orchard app redesign', 'Design')), ['160 h', '144 h', '0 h', '16 h left', '90%', '']);
  assert.deepEqual(row(phase('Lumen rebrand', 'Identity')), ['90 h', '0 h', '90 h', '0 h left', '100%', '']);
  assert.deepEqual(row(phase('Studio website', 'Refresh')), ['No budget', '46 h', '0 h', '–', '–', '']);
  assert.deepEqual(row(phase('Pinecrest campaign', 'Concepts')), ['40 h', '0 h', '20 h', '20 h left', '50%', '']);
  const bright = projects.getProject(app.ctx, projectId(app.ctx, 'Brightline website'));
  assert.deepEqual([bright.budget_text, bright.booked_text, bright.flag_text], ['530 h', '564 h', 'Over budget']);
});

// ---- Acceptance checks, in order on the same data ----

test('Phase 3 acceptance checks, in order', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const maya = s.client();
  const ana = s.client();
  await maya.signInAs('Maya Chen');
  await ana.signInAs('Ana Lima');

  await t.test('1. Projects list for Maya; no New project; create refused with "Planners only."', async () => {
    const r = await maya.get('/api/projects');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.active.map(brief), [
      ['Brightline website', 'Brightline Bikes', 'Confirmed', '530 h', '564 h', 'Over budget'],
      ['Lumen rebrand', 'Lumen Coffee', 'Tentative', '90 h', '90 h', ''],
      ['Orchard app redesign', 'Orchard Health', 'Confirmed', '200 h', '184 h', ''],
      ['Studio website', '', 'Confirmed', 'No budget', '46 h', ''],
    ]);
    assert.deepEqual(r.data.closed_and_lost.map(brief), [['Pinecrest campaign', 'Pinecrest Bank', 'Lost', '40 h', '20 h', '']]);
    const page = await maya.get('/projects');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.data, /data-testid="project-new"/);
    assert.match(page.data, /data-testid="project-booked-brightline-website">564 h</);
    assert.match(page.data, /data-testid="project-flag-brightline-website"[^>]*>Over budget</);
    assert.match(page.data, /<section data-testid="projects-closed-lost">\s*<h2>Closed and lost<\/h2>[\s\S]*project-row-pinecrest-campaign/);
    const refused = await maya.post('/api/projects', { name: 'X', status: 'tentative', phase_name: 'A' });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.data, { error: 'Planners only.' });
  });

  await t.test('2. Brightline website and Orchard app redesign pages', async () => {
    const r = await maya.get(`/api/projects/${projectId(ctx, 'Brightline website')}`);
    const design = r.data.phases.find((p) => p.name === 'Design');
    const build = r.data.phases.find((p) => p.name === 'Build');
    assert.deepEqual([design.budget_text, design.confirmed_text, design.tentative_text, design.left_text, design.used_text, design.flag_text], ['100 h', '124 h', '0 h', 'Over by 24 h', '124%', 'Over budget']);
    assert.deepEqual([build.budget_text, build.confirmed_text, build.tentative_text, build.left_text, build.used_text, build.flag_text], ['430 h', '428 h', '12 h', 'Over by 10 h', '102%', 'Tentative over budget']);
    assert.equal(r.data.bookings.length, 7);
    const tom = r.data.bookings.find((b) => b.person_name === 'Tom Bennett');
    assert.equal(tom.weeks_text, 'weeks of 26 Oct to 9 Nov');
    assert.equal(tom.total_text, '60 h');
    assert.equal(tom.amount_text, '20 h a week');
    // Ordered by first week, then person.
    assert.deepEqual(r.data.bookings.map((b) => `${b.first_week} ${b.person_name}`), [
      '2026-10-26 Tom Bennett', '2026-11-02 Jo Park', '2026-11-02 Maya Chen', '2026-11-16 Ben Cho', '2026-11-16 Lee Park',
      '2026-11-23 Sam Okafor', '2026-11-30 Ana Lima',
    ]);
    const lee = r.data.bookings.find((b) => b.person_name === 'Lee Park');
    assert.deepEqual([lee.weeks_text, lee.amount_text, lee.status_text, lee.total_text], ['weeks of 16 Nov to 14 Dec', '8 h a day', 'Confirmed', '184 h']);
    const page = await maya.get(`/projects/${projectId(ctx, 'Brightline website')}`);
    assert.match(page.data, /data-testid="phase-left-design"[^>]*>Over by 24 h</);
    assert.match(page.data, /data-testid="phase-flag-build"[^>]*>Tentative over budget</);
    assert.match(page.data, /data-testid="project-booking-total-tom-bennett-build">60 h</);
    assert.doesNotMatch(page.data, /data-testid="project-confirm"|data-testid="project-close"|data-testid="phase-add"|data-testid="project-add-booking"/);

    const o = await maya.get(`/api/projects/${projectId(ctx, 'Orchard app redesign')}`);
    const disc = o.data.phases.find((p) => p.name === 'Discovery');
    const des = o.data.phases.find((p) => p.name === 'Design');
    assert.deepEqual([disc.confirmed_text, disc.budget_text, disc.left_text, disc.used_text, disc.flag_text], ['40 h', '40 h', '0 h left', '100%', '']);
    assert.deepEqual([des.confirmed_text, des.left_text, des.used_text], ['144 h', '16 h left', '90%']);
  });

  await t.test('3. Who has time for UI design, 30 Nov to 14 Dec, ticked and unticked', async () => {
    const r = await maya.get('/api/who-has-time?skill=UI%20design&first_week=2026-11-30&last_week=2026-12-14');
    assert.deepEqual(r.data.rows.map((x) => [x.name, x.capacity_text, x.confirmed_text, x.tentative_text, x.free_text, x.weeks.map((w) => w.text)]), [
      ['Jo Park', '72 h', '48 h', '0 h', '24 h free', ['0', '0', '24']],
      ['Maya Chen', '120 h', '72 h', '60 h', 'Over by 12 h', ['-4', '-4', '-4']],
    ]);
    const skill = ctx.db.prepare("SELECT id FROM skill WHERE name = 'UI design'").get().id;
    const page = await maya.get(`/who-has-time?searched=1&skill=${skill}&first_week=2026-11-30&last_week=2026-12-14&count_tentative=1`);
    const rows = [...page.data.matchAll(/data-testid="wht-row-([a-z-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(rows, ['jo-park', 'maya-chen']);
    assert.match(page.data, /data-testid="wht-free-maya-chen" class="neg">Over by 12 h</);
    assert.match(page.data, /data-testid="wht-week-maya-chen-2026-12-07" data-negative="true">-4</);
    assert.match(page.data, /data-testid="wht-week-jo-park-2026-12-14" data-negative="false">24</);
    assert.doesNotMatch(page.data, /data-testid="wht-book-/, 'members get no Book button');
    // Unticked: the form sends searched=1 and no count_tentative.
    const un = await maya.get(`/who-has-time?searched=1&skill=${skill}&first_week=2026-11-30&last_week=2026-12-14`);
    const unRows = [...un.data.matchAll(/data-testid="wht-row-([a-z-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(unRows, ['maya-chen', 'jo-park']);
    assert.match(un.data, /data-testid="wht-free-maya-chen">48 h free</);
    assert.match(un.data, /data-testid="wht-free-jo-park">24 h free</);
    assert.doesNotMatch(un.data, /data-testid="wht-count-tentative" checked/);
  });

  await t.test('4. Frontend, week of 23 Nov; Book for Ana opens the form with Tom and the week', async () => {
    const r = await ana.get('/who-has-time?searched=1&skill=Frontend&first_week=2026-11-23&last_week=2026-11-23&count_tentative=1');
    const rows = [...r.data.matchAll(/data-testid="wht-row-([a-z-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(rows, ['tom-bennett', 'sam-okafor', 'lee-park']);
    assert.match(r.data, /data-testid="wht-free-tom-bennett">24 h free</);
    assert.match(r.data, /data-testid="wht-free-sam-okafor">8 h free</);
    assert.match(r.data, /data-testid="wht-free-lee-park">0 h free</);
    const href = /data-testid="wht-book-tom-bennett" href="([^"]+)"/.exec(r.data)[1].replace(/&amp;/g, '&');
    const tom = personByName(ctx, 'Tom Bennett');
    assert.ok(href.includes(`person=${tom.id}`));
    const form = await ana.get(href);
    assert.equal(form.status, 200);
    assert.match(form.data, new RegExp(`<option value="${tom.id}" selected>Tom Bennett</option>`));
    assert.match(form.data, /data-testid="booking-first-week" value="2026-11-23"/);
    assert.match(form.data, /data-testid="booking-last-week" value="2026-11-23"/);
  });

  await t.test('5. Pinecrest campaign: Lost, lost note, no edit controls for Ana; booking refused; Priya 30 Nov is 10/30', async () => {
    const id = projectId(ctx, 'Pinecrest campaign');
    const page = await ana.get(`/projects/${id}`);
    assert.match(page.data, /data-testid="project-status">Lost</);
    assert.match(page.data, /data-testid="project-lost-notice">Lost: these hours don&#39;t count on the schedule.</);
    assert.match(page.data, /data-testid="phase-tentative-concepts">20 h</);
    assert.match(page.data, /data-testid="phase-flag-concepts">\s*</);
    for (const tid of ['project-confirm', 'project-mark-lost', 'project-close', 'project-edit', 'phase-add', 'phase-edit-', 'phase-delete-', 'project-add-booking', 'project-booking-edit-']) {
      assert.ok(!page.data.includes(`data-testid="${tid}`), tid);
    }
    const r = await ana.post('/api/bookings', {
      person_id: personByName(ctx, 'Priya Nair').id, phase_id: phaseId(ctx, 'Pinecrest campaign', 'Concepts'),
      first_week: '2026-11-30', last_week: '2026-11-30', unit: 'per_week', hours: 4, tentative: true,
    });
    assert.equal(r.status, 409);
    assert.deepEqual(r.data, { error: 'Pinecrest campaign is lost, so it can\'t change.' });
    assert.equal(await cell(ana, 'Priya Nair', '2026-11-30'), '10/30');
    // Every other change to a lost project is refused too (R5).
    const msg = "Pinecrest campaign is lost, so it can't change.";
    assert.equal((await ana.patch(`/api/projects/${id}`, { name: 'Pinecrest 2' })).data.error, msg);
    assert.equal((await ana.post(`/api/projects/${id}/phases`, { name: 'More' })).data.error, msg);
    assert.equal((await ana.patch(`/api/phases/${phaseId(ctx, 'Pinecrest campaign', 'Concepts')}`, { budget: 50 })).data.error, msg);
    assert.equal((await ana.del(`/api/phases/${phaseId(ctx, 'Pinecrest campaign', 'Concepts')}`)).data.error, msg);
    assert.equal((await ana.post(`/api/projects/${id}/confirm`)).data.error, 'Only tentative projects can be confirmed.');
    assert.equal((await ana.post(`/api/projects/${id}/mark-lost`)).data.error, 'Only tentative projects can be marked lost.');
    assert.equal((await ana.post(`/api/projects/${id}/close`)).data.error, 'Only confirmed projects can be closed.');
  });

  await t.test('6. Ana confirms Lumen rebrand: bookings confirmed, Maya Over; confirming again refused', async () => {
    const id = projectId(ctx, 'Lumen rebrand');
    const r = await ana.post(`/api/projects/${id}/confirm`);
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'confirmed');
    const identity = r.data.phases.find((p) => p.name === 'Identity');
    assert.deepEqual([identity.confirmed_text, identity.tentative_text], ['90 h', '0 h']);
    assert.ok(r.data.bookings.every((b) => b.status_text === 'Confirmed'));
    const row = ctx.db.prepare('SELECT * FROM project WHERE id = ?').get(id);
    assert.equal(row.status_changed_by, personByName(ctx, 'Ana Lima').id);
    assert.equal(row.status_changed_at, '2026-11-18T14:00:00.000Z');
    for (const w of ['2026-11-30', '2026-12-07', '2026-12-14']) assert.equal(await cell(maya, 'Maya Chen', w), '44/40 Over');
    const again = await ana.post(`/api/projects/${id}/confirm`);
    assert.equal(again.status, 409);
    assert.deepEqual(again.data, { error: 'Only tentative projects can be confirmed.' });
    // Members can't change status.
    assert.deepEqual((await maya.post(`/api/projects/${projectId(ctx, 'Studio website')}/close`)).data, { error: 'Planners only.' });
  });

  await t.test('7. Close Brightline refused; Harbor app created; duplicate name refused', async () => {
    const r = await ana.post(`/api/projects/${projectId(ctx, 'Brightline website')}/close`);
    assert.equal(r.status, 409);
    assert.deepEqual(r.data, { error: 'Brightline website has 6 bookings that run after this week. End or delete them first.' });
    const created = await ana.post('/api/projects', { name: 'Harbor app', client: 'Harbor Ferries', status: 'tentative', phase_name: 'Discovery', phase_budget: '60' });
    assert.equal(created.status, 201);
    const list = (await ana.get('/api/projects')).data;
    assert.deepEqual(brief(listRow(list, 'Harbor app')), ['Harbor app', 'Harbor Ferries', 'Tentative', '60 h', '0 h', '']);
    assert.ok(list.active.some((p) => p.name === 'Harbor app'));
    const dup = await ana.post('/api/projects', { name: 'brightline website', status: 'confirmed', phase_name: 'A' });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.data, { error: "There's already a project called Brightline website." });
  });

  await t.test('8. Phase delete refusals; Harbor app marked lost moves under Closed and lost', async () => {
    const harbor = projectId(ctx, 'Harbor app');
    const one = await ana.del(`/api/phases/${phaseId(ctx, 'Harbor app', 'Discovery')}`);
    assert.deepEqual(one.data, { error: 'A project needs at least one phase.' });
    const booked = await ana.del(`/api/phases/${phaseId(ctx, 'Orchard app redesign', 'Discovery')}`);
    assert.deepEqual(booked.data, { error: 'Discovery has 1 booking. Move or delete it first.' });
    const lost = await ana.post(`/api/projects/${harbor}/mark-lost`);
    assert.equal(lost.status, 200);
    const list = (await ana.get('/api/projects')).data;
    assert.ok(list.closed_and_lost.some((p) => p.name === 'Harbor app' && p.status_text === 'Lost'));
    assert.ok(!list.active.some((p) => p.name === 'Harbor app'));
    const page = await ana.get('/projects');
    assert.match(page.data, /<section data-testid="projects-closed-lost">[\s\S]*project-row-harbor-app/);
  });
});

// ---- More rules ----

test('Closing: one booking left gives the singular message; with none it closes and becomes read-only', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const studio = projectId(ctx, 'Studio website');
  // Ben's Refresh booking runs to 7 Dec (after this week); Priya's ends 23 Nov (also after the week of 16 Nov).
  ctx.db
    .prepare("UPDATE booking SET last_week = '2026-11-16' WHERE person_id = ? AND phase_id = ?")
    .run(personByName(ctx, 'Priya Nair').id, phaseId(ctx, 'Studio website', 'Refresh'));
  let r = await ana.post(`/api/projects/${studio}/close`);
  assert.deepEqual(r.data, { error: 'Studio website has 1 booking that runs after this week. End or delete it first.' });
  // End Ben's booking this week: a booking that ends in the current week doesn't block.
  const ben = ctx.db.prepare('SELECT * FROM booking WHERE person_id = ? AND phase_id = ?').get(personByName(ctx, 'Ben Cho').id, phaseId(ctx, 'Studio website', 'Refresh'));
  const ch = await ana.patch(`/api/bookings/${ben.id}`, { last_week: '2026-11-16', updated_at: ben.updated_at });
  assert.equal(ch.status, 200);
  r = await ana.post(`/api/projects/${studio}/close`);
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'closed');
  assert.equal(r.data.editable, false);
  const msg = "Studio website is closed, so it can't change.";
  assert.equal((await ana.patch(`/api/projects/${studio}`, { client: 'Us' })).data.error, msg);
  assert.equal((await ana.post(`/api/projects/${studio}/phases`, { name: 'Two' })).data.error, msg);
  assert.equal((await ana.patch(`/api/bookings/${ben.id}`, { hours: 4, updated_at: ch.data.booking.updated_at })).data.error, msg);
  assert.equal((await ana.del(`/api/bookings/${ben.id}`)).data.error, msg);
  // A closed project's bookings keep counting on the schedule (past work).
  assert.equal(await cell(ana, 'Ben Cho', '2026-11-16'), '32/32');
  const page = await ana.get(`/projects/${studio}`);
  assert.doesNotMatch(page.data, /data-testid="(project-edit|phase-add|project-add-booking|project-booking-edit-)/);
  assert.match(page.data, /data-testid="project-status">Closed</);
});

test('Projects: create, edit and phases follow R3 and R10; status from the wrong state refused', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const budgetMsg = 'Enter a whole number of hours from 1 to 100,000, or leave it empty.';
  for (const b of ['0', '1.5', '100001', 'abc', -3]) {
    const r = await ana.post('/api/projects', { name: `P ${b}`, status: 'confirmed', phase_name: 'A', phase_budget: b });
    assert.deepEqual(r.data, { error: budgetMsg }, String(b));
  }
  let r = await ana.post('/api/projects', { name: 'Max', status: 'confirmed', phase_name: 'A', phase_budget: 100000 });
  assert.equal(r.status, 201);
  assert.equal(r.data.phases[0].budget_text, '100000 h');
  r = await ana.post('/api/projects', { name: 'NoBudget', client: '', status: 'confirmed', phase_name: 'A', phase_budget: '' });
  assert.equal(r.status, 201);
  assert.equal(r.data.budget_text, 'No budget');
  assert.equal(r.data.client, null);
  assert.deepEqual((await ana.post('/api/projects', { name: 'S', status: 'closed', phase_name: 'A' })).data, { error: 'Choose Tentative or Confirmed.' });
  assert.deepEqual((await ana.post('/api/projects', { name: '', status: 'confirmed', phase_name: 'A' })).data, { error: 'Enter a project name of 1 to 80 characters.' });
  assert.deepEqual((await ana.post('/api/projects', { name: 'Y', status: 'confirmed', phase_name: '' })).data, { error: 'Enter a phase name of 1 to 60 characters.' });

  const orchard = projectId(ctx, 'Orchard app redesign');
  assert.deepEqual((await ana.post(`/api/projects/${orchard}/phases`, { name: 'design' })).data, { error: 'This project already has a phase called Design.' });
  r = await ana.post(`/api/projects/${orchard}/phases`, { name: 'Handoff', budget: '20' });
  assert.equal(r.status, 201);
  assert.deepEqual(r.data.phases.map((p) => p.name), ['Discovery', 'Design', 'Handoff']);
  assert.equal(r.data.budget_text, '220 h');
  const handoff = phaseId(ctx, 'Orchard app redesign', 'Handoff');
  assert.deepEqual((await ana.patch(`/api/phases/${handoff}`, { name: 'DISCOVERY' })).data, { error: 'This project already has a phase called Discovery.' });
  r = await ana.patch(`/api/phases/${handoff}`, { name: 'Launch', budget: '' });
  assert.equal(r.data.phases.find((p) => p.name === 'Launch').budget_text, 'No budget');
  r = await ana.del(`/api/phases/${handoff}`);
  assert.equal(r.status, 200);
  assert.deepEqual((await ana.del(`/api/phases/${handoff}`)).data, { error: 'This was already deleted.' });
  assert.deepEqual((await ana.del(`/api/phases/${phaseId(ctx, 'Brightline website', 'Build')}`)).data, { error: 'Build has 5 bookings. Move or delete them first.' }); // R10's "6" is a wording example; the seed has 5

  // Rename: other names clash ignoring case; the project's own name in another case is fine.
  assert.deepEqual((await ana.patch(`/api/projects/${orchard}`, { name: 'LUMEN REBRAND' })).data, { error: "There's already a project called Lumen rebrand." });
  r = await ana.patch(`/api/projects/${orchard}`, { name: 'Orchard App Redesign', client: 'Orchard' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.name, r.data.client], ['Orchard App Redesign', 'Orchard']);

  assert.deepEqual((await ana.post(`/api/projects/${orchard}/confirm`)).data, { error: 'Only tentative projects can be confirmed.' });
  assert.deepEqual((await ana.post(`/api/projects/${orchard}/mark-lost`)).data, { error: 'Only tentative projects can be marked lost.' });
  assert.deepEqual((await ana.post(`/api/projects/${projectId(ctx, 'Lumen rebrand')}/close`)).data, { error: 'Only confirmed projects can be closed.' });
  assert.equal((await ana.post('/api/projects/nope/confirm')).status, 404);
});

test('Mark lost: bookings stay, count only on the project page; confirming sets every booking confirmed in one transaction', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const lumen = projectId(ctx, 'Lumen rebrand');
  const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n;
  const r = await ana.post(`/api/projects/${lumen}/mark-lost`);
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'lost');
  assert.equal(r.data.flag, null);
  assert.equal(r.data.lost_note, "Lost: these hours don't count on the schedule.");
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n, before, 'bookings stay');
  assert.equal(r.data.bookings.length, 2);
  assert.equal(await cell(ana, 'Maya Chen', '2026-11-30'), '24/40', 'lost bookings leave the schedule');
  assert.equal(await cell(ana, 'Priya Nair', '2026-11-30'), '0/30');

  // Confirm: a failure part-way leaves everything as it was (one transaction).
  const s2 = freshApp();
  const ana2 = personByName(s2.ctx, 'Ana Lima');
  const id2 = projectId(s2.ctx, 'Lumen rebrand');
  s2.db.exec("CREATE TRIGGER fail_project AFTER UPDATE OF status ON project BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  assert.throws(() => projects.changeStatus(s2.ctx, ana2, id2, 'confirm'));
  assert.equal(s2.db.prepare('SELECT COUNT(*) AS n FROM booking b JOIN phase ph ON ph.id = b.phase_id WHERE ph.project_id = ? AND b.tentative = 1').get(id2).n, 2, 'rolled back');
  s2.db.exec('DROP TRIGGER fail_project');
  const done = projects.changeStatus(s2.ctx, ana2, id2, 'confirm');
  assert.equal(done.status, 'confirmed');
  assert.equal(s2.db.prepare('SELECT COUNT(*) AS n FROM booking b JOIN phase ph ON ph.id = b.phase_id WHERE ph.project_id = ? AND b.tentative = 1').get(id2).n, 0);
});

test('Pages: Projects and project page for planners show the controls; unknown project; nav links', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const list = await ana.get('/projects');
  assert.match(list.data, /data-testid="project-new"/);
  assert.match(list.data, /data-testid="nav-projects"/);
  assert.match(list.data, /data-testid="nav-who-has-time"/);
  const lumen = await ana.get(`/projects/${projectId(ctx, 'Lumen rebrand')}`);
  for (const tid of ['project-confirm', 'project-mark-lost', 'project-edit', 'phase-add', 'phase-edit-identity', 'phase-delete-identity', 'project-add-booking', 'project-booking-edit-maya-chen-identity']) {
    assert.ok(lumen.data.includes(`data-testid="${tid}"`), tid);
  }
  assert.doesNotMatch(lumen.data, /data-testid="project-close"/);
  const bright = await ana.get(`/projects/${projectId(ctx, 'Brightline website')}`);
  assert.match(bright.data, /data-testid="project-close"/);
  assert.doesNotMatch(bright.data, /data-testid="project-confirm"/);
  const missing = await ana.get('/projects/nope');
  assert.equal(missing.status, 404);
  const wht = await ana.get('/who-has-time');
  assert.equal(wht.status, 200);
  assert.match(wht.data, /data-testid="wht-first-week" value="2026-11-16"/);
  assert.match(wht.data, /data-testid="wht-last-week" value="2026-12-07"/);
  assert.match(wht.data, /data-testid="wht-count-tentative" checked/);
  assert.match(wht.data, /data-testid="wht-book-tom-bennett"/);
  const bad = await ana.get('/who-has-time?searched=1&first_week=2026-11-18&last_week=2026-11-30&count_tentative=1');
  assert.match(bad.data, /data-testid="wht-error" id="wht-error">Weeks start on a Monday.</);
  assert.match(bad.data, /data-testid="wht-first-week" value="2026-11-18"/, 'keeps what was typed');
  const tooMany = await ana.get('/api/who-has-time?first_week=2026-11-16&last_week=2027-06-28');
  assert.deepEqual(tooMany.data, { error: 'Pick up to 26 weeks.' });
  const signedOut = await s.client().get('/api/projects');
  assert.equal(signedOut.status, 401);
});
