'use strict';
// Phase 2 over HTTP: the Schedule, week detail, booking form and Time off,
// with R1 to R7 and R11 to R13 enforced by the server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, personByName } = require('./helpers');

function phaseId(ctx, project, phase) {
  return ctx.db
    .prepare('SELECT ph.id FROM phase ph JOIN project pr ON pr.id = ph.project_id WHERE pr.name = ? AND ph.name = ?')
    .get(project, phase).id;
}

function bookingRow(ctx, person, project, phase) {
  return ctx.db
    .prepare(
      `SELECT b.* FROM booking b JOIN person p ON p.id = b.person_id JOIN phase ph ON ph.id = b.phase_id
       JOIN project pr ON pr.id = ph.project_id WHERE p.name = ? AND pr.name = ? AND ph.name = ?`
    )
    .get(person, project, phase);
}

function timeOffRow(ctx, person, start) {
  return ctx.db
    .prepare('SELECT t.* FROM time_off t JOIN person p ON p.id = t.person_id WHERE p.name = ? AND t.start_date = ?')
    .get(person, start);
}

async function cell(c, person, week) {
  const r = await c.get(`/api/schedule${week >= '2027-01-11' ? `?start=${week}` : ''}`);
  const row = r.data.rows.find((x) => x.person.name === person);
  const found = row.cells.find((x) => x.week === week);
  return found.status_label ? `${found.text} ${found.status_label}` : found.text;
}

const sam7Dec = (ctx) => ({
  person_id: personByName(ctx, 'Sam Okafor').id,
  phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
  first_week: '2026-12-07',
  last_week: '2026-12-07',
  hours: 20,
  unit: 'per_week',
  tentative: false,
});

test('Schedule page for Maya: 8 weeks, 8 rows, cells, statuses, Team row, her row highlighted, no Add booking', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Maya Chen');
  const r = await c.get('/');
  assert.equal(r.status, 200);
  const html = r.data;
  assert.match(html, /data-testid="schedule-week-2026-11-16" data-current="true">16 Nov</);
  assert.match(html, /data-testid="schedule-week-2027-01-04" data-current="false">4 Jan 2027</);
  const rows = [...html.matchAll(/data-testid="schedule-row-([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['ana-lima', 'ben-cho', 'jo-park', 'lee-park', 'maya-chen', 'priya-nair', 'sam-okafor', 'tom-bennett']);
  assert.match(html, /data-testid="cell-hours-lee-park-2026-11-16">40\/36</);
  assert.match(html, /data-testid="cell-status-lee-park-2026-11-16">Over</);
  assert.match(html, /data-testid="cell-hours-ben-cho-2026-11-23">32\/24</);
  assert.match(html, /data-testid="cell-status-ben-cho-2026-11-23">Over</);
  assert.match(html, /data-testid="cell-hours-maya-chen-2026-11-23">0\/0</);
  assert.match(html, /data-testid="cell-status-maya-chen-2026-11-23">Off</);
  assert.match(html, /data-testid="cell-status-maya-chen-2026-11-30">Tentative over</);
  assert.match(html, /data-testid="cell-status-jo-park-2026-12-21">Off</);
  assert.match(html, /data-testid="cell-status-jo-park-2026-11-16"><\/span>/);
  assert.match(html, /data-testid="team-hours-2026-11-16">138\/282</);
  assert.match(html, /data-testid="team-util-2026-11-16">49%</);
  assert.match(html, /data-testid="team-hours-2026-11-23">92\/156</);
  assert.match(html, /data-testid="team-util-2026-11-23">59%</);
  assert.match(html, /data-testid="cell-8w-util-maya-chen">52%</);
  assert.match(html, /data-testid="cell-8w-tentative-maya-chen">74% with tentative</);
  assert.match(html, /data-testid="cell-8w-util-tom-bennett">0%</);
  assert.doesNotMatch(html, /cell-8w-tentative-tom-bennett/);
  assert.match(html, /data-testid="schedule-row-maya-chen" data-person-id="[^"]+" data-me="true"/);
  assert.match(html, /data-testid="schedule-person-sub-jo-park">Designer · 24 h a week</);
  assert.doesNotMatch(html, /schedule-add-booking/);
  assert.match(html, /data-testid="nav-time-off"/);
});

test('Skill filter by URL (id or name), and the empty message', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Maya Chen');
  let r = await c.get('/?skill=Frontend');
  const rows = [...r.data.matchAll(/data-testid="schedule-row-([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['lee-park', 'sam-okafor', 'tom-bennett']);
  assert.match(r.data, /data-testid="team-hours-2026-11-23">40\/72</);
  assert.match(r.data, /data-testid="team-util-2026-11-23">56%</);
  // Strategy: only Dana, who is not on the schedule.
  r = await c.get('/?skill=Strategy');
  assert.match(r.data, /data-testid="schedule-empty">Nobody on the schedule has this skill\.</);
  // Previous/Next 4 weeks.
  r = await c.get('/api/schedule?start=2026-12-14');
  assert.equal(r.data.weeks[0].label, '14 Dec');
  r = await c.get('/api/schedule?start=2026-12-15');
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'Weeks start on a Monday.');
});

test('Week detail panel: Priya 23 Nov and Lee 16 Nov', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Maya Chen');
  const priya = personByName(s.app.ctx, 'Priya Nair').id;
  const r = await c.get(`/?person=${priya}&week=2026-11-23`);
  const html = r.data;
  assert.match(html, /data-testid="week-detail-heading">Priya Nair, week of 23 Nov</);
  for (const [d, text] of [
    ['2026-11-23', 'Mon 23 Nov: 6 h'],
    ['2026-11-24', 'Tue 24 Nov: 6 h'],
    ['2026-11-25', 'Wed 25 Nov: Time off'],
    ['2026-11-26', 'Thu 26 Nov: Thanksgiving'],
    ['2026-11-27', 'Fri 27 Nov: Day after Thanksgiving'],
    ['2026-11-28', 'Sat 28 Nov: Not a working day'],
    ['2026-11-29', 'Sun 29 Nov: Not a working day'],
  ]) {
    assert.ok(html.includes(`data-testid="week-detail-day-${d}">${text}<`), text);
  }
  assert.match(html, /data-testid="week-detail-capacity"><strong>Capacity: 12 h</);
  assert.match(html, /data-testid="week-detail-booking-studio-website-refresh">Studio website \(Refresh\): 4 h · 2 h a day · Confirmed</);
  assert.match(html, /data-testid="week-detail-booked"><strong>Booked: 4 h of 12 h</);
  assert.doesNotMatch(html, /week-detail-edit-/, 'members get no Edit');
  assert.doesNotMatch(html, /week-detail-add-booking/);

  const lee = personByName(s.app.ctx, 'Lee Park').id;
  const d = await c.get(`/api/week-detail?person_id=${lee}&week=2026-11-16`);
  assert.equal(d.data.days[4].text, 'Fri 20 Nov: 4 h (time off 4 h)');

  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const a = await ana.get(`/?person=${priya}&week=2026-11-23`);
  assert.match(a.data, /data-testid="week-detail-edit-studio-website-refresh" href="\/bookings\/[^"]+\/edit/);
  assert.match(a.data, new RegExp(`data-testid="week-detail-add-booking" href="/bookings/new\\?person=${priya}&amp;week=2026-11-23`));
});

test('Members: no booking form ("Planners only." by URL) and booking requests refused', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Maya Chen');
  let r = await c.get('/bookings/new');
  assert.equal(r.status, 403);
  assert.match(r.data, /data-testid="page-error">Planners only\.</);
  const b = bookingRow(s.app.ctx, 'Ben Cho', 'Brightline website', 'Build');
  r = await c.get(`/bookings/${b.id}/edit`);
  assert.equal(r.status, 403);
  const before = s.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n;
  for (const res of [
    await c.post('/api/bookings', sam7Dec(s.app.ctx)),
    await c.post('/api/bookings/preview', sam7Dec(s.app.ctx)),
    await c.patch(`/api/bookings/${b.id}`, { hours: 16, updated_at: b.updated_at }),
    await c.del(`/api/bookings/${b.id}`),
  ]) {
    assert.equal(res.status, 403);
    assert.equal(res.data.error, 'Planners only.');
  }
  assert.equal(s.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n, before);
  assert.equal(bookingRow(s.app.ctx, 'Ben Cho', 'Brightline website', 'Build').minutes, 24 * 60);
});

test('Ana books Sam on Orchard (Design) 20 h a week for 7 Dec: preview, save, cell 36/16 Over', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Ana Lima');
  const page = await c.get('/bookings/new');
  assert.equal(page.status, 200);
  assert.match(page.data, /data-testid="booking-form"/);
  let r = await c.post('/api/bookings/preview', sam7Dec(s.app.ctx));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.weeks.map((w) => w.text), ['Week of 7 Dec: 36 h of 16 h · Over by 20 h']);
  assert.equal(r.data.phase.text, 'Orchard app redesign (Design): 164 h of 160 h · Over by 4 h');
  assert.equal(s.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n, 15, 'preview saves nothing');
  r = await c.post('/api/bookings', sam7Dec(s.app.ctx));
  assert.equal(r.status, 201);
  assert.equal(r.data.after.weeks[0].text, 'Week of 7 Dec: 36 h of 16 h · Over by 20 h', 'save uses the same functions');
  assert.equal(await cell(c, 'Sam Okafor', '2026-12-07'), '36/16 Over');
});

test('Preview lines: Tentative over, Off, plain hours, and phase "16 h left" / "No budget"', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Ana Lima');
  const ctx = s.app.ctx;
  let r = await c.post('/api/bookings/preview', {
    person_id: personByName(ctx, 'Maya Chen').id,
    phase_id: phaseId(ctx, 'Studio website', 'Refresh'),
    first_week: '2026-11-23',
    last_week: '2026-11-30',
    hours: 0.25,
    unit: 'per_day',
  });
  assert.deepEqual(r.data.weeks.map((w) => w.text), ['Week of 23 Nov: 0 h of 0 h · Off', 'Week of 30 Nov: 45.25 h of 40 h · Tentative over by 5.25 h']);
  assert.equal(r.data.phase.text, 'Studio website (Refresh): 47.25 h · No budget');
  r = await c.post('/api/bookings/preview', {
    person_id: personByName(ctx, 'Tom Bennett').id,
    phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
    first_week: '2026-11-30',
    hours: 0.25,
    unit: 'per_week',
  });
  assert.deepEqual(r.data.weeks.map((w) => w.text), ['Week of 30 Nov: 0.25 h of 40 h']);
  assert.equal(r.data.phase.text, 'Orchard app redesign (Design): 144.25 h of 160 h · 15.75 h left');
});

test('Tentative projects: Priya on Lumen saves as tentative (20/30), a confirmed one is refused (R5)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Ana Lima');
  const ctx = s.app.ctx;
  const base = {
    person_id: personByName(ctx, 'Priya Nair').id,
    phase_id: phaseId(ctx, 'Lumen rebrand', 'Identity'),
    first_week: '2026-11-30',
    last_week: '2026-11-30',
    hours: 2,
    unit: 'per_day',
  };
  let r = await c.post('/api/bookings', { ...base, tentative: false });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'Lumen rebrand is tentative, so its bookings are too.');
  r = await c.post('/api/bookings', { ...base, tentative: true });
  assert.equal(r.status, 201);
  assert.equal(r.data.booking.tentative, true);
  assert.equal(await cell(c, 'Priya Nair', '2026-11-30'), '20/30');
  // The form ticks the box and locks it on a tentative project (client side); the server is the check.
  const form = await c.get(`/bookings/new?project=${ctx.db.prepare("SELECT id FROM project WHERE name = 'Lumen rebrand'").get().id}`);
  assert.match(form.data, /data-testid="booking-tentative" checked/);
});

test('Booking validation messages (R2, R3, R4, R5)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const c = s.client();
  await c.signInAs('Ana Lima');
  const ctx = s.app.ctx;
  const base = sam7Dec(ctx);
  const cases = [
    [{ hours: 25, unit: 'per_day' }, 'Enter 0.25 to 24 hours a day, in steps of 0.25.'],
    [{ hours: 10.1, unit: 'per_week' }, 'Enter 0.25 to 168 hours a week, in steps of 0.25.'],
    [{ hours: 169, unit: 'per_week' }, 'Enter 0.25 to 168 hours a week, in steps of 0.25.'],
    [{ hours: 0, unit: 'per_day' }, 'Enter 0.25 to 24 hours a day, in steps of 0.25.'],
    [{ first_week: '2026-12-14', last_week: '2026-12-07' }, "The last week can't be before the first week."],
    [{ first_week: '2026-11-18', last_week: '2026-11-23' }, 'Weeks start on a Monday.'],
    [{ first_week: '2026-02-30' }, 'Enter a real date.'],
    [{ first_week: '2026-11-16', last_week: '2027-11-15' }, 'A booking can cover at most 52 weeks.'],
    [{ person_id: personByName(ctx, 'Dana Ruiz').id }, "Dana Ruiz can't be booked. Only active people on the schedule can."],
    [{ phase_id: phaseId(ctx, 'Pinecrest campaign', 'Concepts'), tentative: true }, 'Pinecrest campaign is lost, so it can\'t change.'],
  ];
  for (const [patch, message] of cases) {
    const r = await c.post('/api/bookings', { ...base, ...patch });
    assert.equal(r.data.error, message, JSON.stringify(patch));
    assert.ok(r.status >= 400 && r.status < 500);
    const p = await c.post('/api/bookings/preview', { ...base, ...patch });
    assert.equal(p.data.error, message, `preview ${JSON.stringify(patch)}`);
  }
  // 52 weeks exactly is fine.
  const ok = await c.post('/api/bookings/preview', { ...base, first_week: '2026-11-16', last_week: '2027-11-08' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.weeks.length, 52);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM booking').get().n, 15);
});

test('Change and delete: Ben 24 -> 16 h a week, delete Jo Brightline (Design); R12 updated_at check', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const ben = bookingRow(ctx, 'Ben Cho', 'Brightline website', 'Build');
  // The edit page carries the updated_at it loaded.
  const page = await ana.get(`/bookings/${ben.id}/edit`);
  assert.equal(page.status, 200);
  assert.ok(page.data.includes(`data-testid="booking-updated-at" value="${ben.updated_at}"`));
  let r = await ana.patch(`/api/bookings/${ben.id}`, { hours: 16, unit: 'per_week', updated_at: ben.updated_at });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(await cell(ana, 'Ben Cho', '2026-11-16'), '24/32');
  assert.equal(await cell(ana, 'Ben Cho', '2026-11-23'), '24/24');
  assert.notEqual(r.data.booking.updated_at, ben.updated_at);
  // A second planner saving with the old updated_at is refused (even with the clock standing still).
  r = await ana.patch(`/api/bookings/${ben.id}`, { hours: 20, updated_at: ben.updated_at });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'Someone else changed this booking. Reload to see the latest.');
  r = await ana.patch(`/api/bookings/${ben.id}`, { hours: 20 });
  assert.equal(r.data.error, 'Someone else changed this booking. Reload to see the latest.');
  assert.equal(bookingRow(ctx, 'Ben Cho', 'Brightline website', 'Build').minutes, 16 * 60);

  const jo = bookingRow(ctx, 'Jo Park', 'Brightline website', 'Design');
  r = await ana.del(`/api/bookings/${jo.id}`);
  assert.equal(r.status, 200);
  assert.equal(await cell(ana, 'Jo Park', '2026-11-16'), '0/24');
  assert.equal(await cell(ana, 'Jo Park', '2026-11-23'), '0/24');
  r = await ana.del(`/api/bookings/${jo.id}`);
  assert.equal(r.status, 404);
  assert.equal(r.data.error, 'This was already deleted.');
  r = await ana.patch(`/api/bookings/${jo.id}`, { hours: 4, updated_at: jo.updated_at });
  assert.equal(r.data.error, 'This was already deleted.');
});

test('R4/R5 on existing bookings: lost-project bookings are read-only; inactive people can be deleted but not changed', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const pine = bookingRow(ctx, 'Priya Nair', 'Pinecrest campaign', 'Concepts');
  let r = await ana.patch(`/api/bookings/${pine.id}`, { hours: 8, updated_at: pine.updated_at });
  assert.equal(r.data.error, "Pinecrest campaign is lost, so it can't change.");
  r = await ana.del(`/api/bookings/${pine.id}`);
  assert.equal(r.data.error, "Pinecrest campaign is lost, so it can't change.");
  const page = await ana.get(`/bookings/${pine.id}/edit`);
  assert.match(page.data, /data-testid="page-error">Pinecrest campaign is lost, so it can&#39;t change\.</);
  assert.doesNotMatch(page.data, /booking-save/);
  // Moving a booking onto a lost project is refused.
  const ben = bookingRow(ctx, 'Ben Cho', 'Studio website', 'Refresh');
  r = await ana.patch(`/api/bookings/${ben.id}`, { phase_id: phaseId(ctx, 'Pinecrest campaign', 'Concepts'), tentative: true, updated_at: ben.updated_at });
  assert.equal(r.data.error, "Pinecrest campaign is lost, so it can't change.");

  // Tom is deactivated (his booking ended before this week): it can be deleted, not changed.
  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  r = await dana.post(`/api/admin/people/${personByName(ctx, 'Tom Bennett').id}/deactivate`);
  assert.equal(r.status, 200);
  const tom = bookingRow(ctx, 'Tom Bennett', 'Brightline website', 'Build');
  r = await ana.patch(`/api/bookings/${tom.id}`, { note: 'x', updated_at: tom.updated_at });
  assert.equal(r.data.error, "Tom Bennett can't be booked. Only active people on the schedule can.");
  r = await ana.post('/api/bookings', { ...sam7Dec(ctx), person_id: personByName(ctx, 'Tom Bennett').id });
  assert.equal(r.data.error, "Tom Bennett can't be booked. Only active people on the schedule can.");
  r = await ana.del(`/api/bookings/${tom.id}`);
  assert.equal(r.status, 200);
});

test('Time off as Maya: Fri 4 Dec makes 30 Nov 44/32 Tentative over; past, overlap and others refused', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const maya = s.client();
  await maya.signInAs('Maya Chen');
  let r = await maya.post('/api/time-off', { start_date: '2026-12-04', end_date: '2026-12-04' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.text, 'Maya Chen · Fri 4 Dec · full days');
  assert.equal(await cell(maya, 'Maya Chen', '2026-11-30'), '44/32 Tentative over');

  r = await maya.post('/api/time-off', { start_date: '2026-11-16', end_date: '2026-11-16' });
  assert.equal(r.data.error, "Time off can't start in the past. Ask a planner to record it.");
  r = await maya.post('/api/time-off', { start_date: '2026-11-24', end_date: '2026-11-24' });
  assert.equal(r.data.error, 'Overlaps your time off, Mon 23 – Wed 25 Nov.');
  const lee = timeOffRow(ctx, 'Lee Park', '2026-11-20');
  r = await maya.del(`/api/time-off/${lee.id}`);
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'You can only remove your own time off.');
  r = await maya.post('/api/time-off', { person_id: personByName(ctx, 'Lee Park').id, start_date: '2026-12-01' });
  assert.equal(r.data.error, 'Planners only.');
  r = await maya.post('/api/time-off', { start_date: '2026-12-10', end_date: '2026-12-09' });
  assert.equal(r.data.error, "The last day can't be before the first day.");
  r = await maya.post('/api/time-off', { start_date: '2026-12-10', end_date: '2027-12-11' });
  assert.equal(r.data.error, 'Time off can cover at most 366 days.');
  r = await maya.post('/api/time-off', { start_date: '2026-12-10', kind: 'part', part_day_hours: 25 });
  assert.equal(r.data.error, 'Enter 0.25 to 24 hours a day, in steps of 0.25.');
  r = await maya.post('/api/time-off', { start_date: '2026-02-30' });
  assert.equal(r.data.error, 'Enter a real date.');

  // Her own time off that has started can't be removed by her (clock to Tue 24 Nov).
  await maya.post('/api/dev/clock/advance', { days: 6 });
  r = await maya.del(`/api/time-off/${timeOffRow(ctx, 'Maya Chen', '2026-11-23').id}`);
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'This time off has started. Ask a planner to remove it.');
  // ... but her upcoming one can.
  r = await maya.del(`/api/time-off/${timeOffRow(ctx, 'Maya Chen', '2026-12-04').id}`);
  assert.equal(r.status, 200);
  r = await maya.del(`/api/time-off/${r.data.deleted.id}`);
  assert.equal(r.data.error, 'This was already deleted.');
});

test("Time off as Ana: overlap names the person; removing Lee's Fri 20 Nov makes 16 Nov 40/40; past dates allowed", async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  let r = await ana.post('/api/time-off', { person_id: personByName(ctx, 'Maya Chen').id, start_date: '2026-11-25', end_date: '2026-11-27' });
  assert.equal(r.data.error, "Overlaps Maya Chen's time off, Mon 23 – Wed 25 Nov.");
  r = await ana.del(`/api/time-off/${timeOffRow(ctx, 'Lee Park', '2026-11-20').id}`);
  assert.equal(r.status, 200);
  assert.equal(await cell(ana, 'Lee Park', '2026-11-16'), '40/40');
  r = await ana.post('/api/time-off', { person_id: personByName(ctx, 'Ben Cho').id, start_date: '2026-11-16', end_date: '2026-11-17', kind: 'part', part_day_hours: 4 });
  assert.equal(r.status, 201);
  assert.equal(r.data.text, 'Ben Cho · Mon 16 – Tue 17 Nov · 4 h a day');
  assert.equal(await cell(ana, 'Ben Cho', '2026-11-16'), '32/24 Over');
  // Inactive people can't be given time off.
  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  await dana.post(`/api/admin/people/${personByName(ctx, 'Tom Bennett').id}/deactivate`);
  r = await ana.post('/api/time-off', { person_id: personByName(ctx, 'Tom Bennett').id, start_date: '2026-12-01' });
  assert.equal(r.data.error, 'Only active people can be given time off.');
});

test('Time off page: Upcoming and Past lists, sorted by first day then name, with delete buttons where R7 allows', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const maya = s.client();
  await maya.signInAs('Maya Chen');
  const r = await maya.get('/time-off');
  assert.equal(r.status, 200);
  const upcoming = r.data.split('data-testid="time-off-upcoming"')[1].split('data-testid="time-off-past"')[0];
  const texts = [...upcoming.matchAll(/data-testid="time-off-text-[^"]+">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(texts, [
    'Lee Park · Fri 20 Nov · 4 h',
    'Maya Chen · Mon 23 – Wed 25 Nov · full days',
    'Priya Nair · Wed 25 – Fri 27 Nov · full days',
    'Sam Okafor · Mon 7 – Wed 9 Dec · full days',
    'Jo Park · Mon 21 – Wed 23 Dec · full days',
  ]);
  assert.match(r.data, /data-testid="time-off-past-empty"/);
  assert.match(r.data, /data-testid="time-off-delete-maya-chen-2026-11-23"/);
  assert.doesNotMatch(r.data, /data-testid="time-off-delete-lee-park/);
  assert.match(r.data, /data-testid="time-off-person" disabled/);
  // After a week passes Lee's time off is in Past.
  await maya.post('/api/dev/clock/advance', { days: 7 });
  const list = (await maya.get('/api/time-off')).data;
  assert.deepEqual(list.past.map((x) => x.text), ['Lee Park · Fri 20 Nov · 4 h']);
});

test('Reading pages changes nothing (R1)', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const snapshot = () =>
    ['booking', 'time_off', 'notification'].map((tb) => ctx.db.prepare(`SELECT * FROM ${tb} ORDER BY id`).all());
  const before = JSON.stringify(snapshot());
  const ben = bookingRow(ctx, 'Ben Cho', 'Brightline website', 'Build');
  for (const p of ['/', '/?skill=Frontend', `/?person=${ben.person_id}&week=2026-11-23`, '/bookings/new', `/bookings/${ben.id}/edit`, '/time-off', '/api/schedule', '/api/time-off']) {
    const r = await ana.get(p);
    assert.equal(r.status, 200, p);
  }
  await ana.post('/api/bookings/preview', sam7Dec(ctx));
  assert.equal(JSON.stringify(snapshot()), before);
});
