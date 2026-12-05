'use strict';
// Phase 4 over HTTP: notifications on every change (section 11), the outbox
// (screen 12) with Retry failed, and Export (screen 8) with both CSV files.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, freshApp, personByName } = require('./helpers');
const notify = require('../src/notify');
const bookings = require('../src/bookings');

const projectId = (ctx, name) => ctx.db.prepare('SELECT id FROM project WHERE name = ?').get(name).id;
const phaseId = (ctx, project, phase) =>
  ctx.db.prepare('SELECT ph.id FROM phase ph JOIN project pr ON pr.id = ph.project_id WHERE pr.name = ? AND ph.name = ?').get(project, phase).id;
const bookingOf = (ctx, person, project, phase) =>
  ctx.db
    .prepare(
      `SELECT b.* FROM booking b JOIN phase ph ON ph.id = b.phase_id JOIN project pr ON pr.id = ph.project_id
       JOIN person p ON p.id = b.person_id WHERE p.name = ? AND pr.name = ? AND ph.name = ?`
    )
    .get(person, project, phase);

/** Outbox rows as [recipient, kind, subject, status] (newest first). */
const brief = (list) => list.map((n) => [n.recipient_name, n.kind, n.subject, n.status]);
const sortBrief = (rows) => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/** Parse CSV text (RFC 4180 quoting). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n') row.push(field), rows.push(row), (row = []), (field = '');
    else if (c !== '\r') field += c;
  }
  row.push(field);
  rows.push(row);
  return rows;
}
const asObjects = (rows) => rows.slice(1).map((r) => Object.fromEntries(rows[0].map((k, i) => [k, r[i]])));

// ---------------------------------------------------- Acceptance checks, in order

test('Phase 4 acceptance checks, in order', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  const dana = s.client();
  const maya = s.client();
  await ana.signInAs('Ana Lima');
  await dana.signInAs('Dana Ruiz');
  await maya.signInAs('Maya Chen');
  let seen = 0;
  /** The notifications added since the last call. */
  async function newOnes() {
    const r = await dana.get('/api/admin/outbox');
    assert.equal(r.status, 200);
    const fresh = r.data.notifications.slice(0, r.data.total - seen);
    seen = r.data.total;
    return fresh;
  }
  assert.equal((await newOnes()).length, 0, 'the outbox starts empty');

  await t.test('1. Booking for Sam on Orchard Design, 20 h a week, week of 7 Dec: three logged notifications', async () => {
    const r = await ana.post('/api/bookings', {
      person_id: personByName(ctx, 'Sam Okafor').id,
      phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
      first_week: '2026-12-07',
      last_week: '2026-12-07',
      unit: 'per_week',
      hours: 20,
    });
    assert.equal(r.status, 201);
    const fresh = await newOnes();
    assert.deepEqual(sortBrief(brief(fresh)), sortBrief([
      ['Dana Ruiz', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)', 'logged'],
      ['Sam Okafor', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (36 h of 16 h)', 'logged'],
      ['Sam Okafor', 'booking_added', 'New booking: Orchard app redesign (Design)', 'logged'],
    ]));
    assert.equal(fresh.find((n) => n.kind === 'booking_added').body, 'Ana Lima booked you on Orchard app redesign (Design): 20 h a week, week of 7 Dec.');
    assert.ok(!fresh.some((n) => n.recipient_name === 'Ana Lima'));
    for (const n of fresh) assert.equal(n.attempts, 1);
    // The page shows them too, with separate cells.
    const page = await dana.get('/admin/outbox');
    assert.equal(page.status, 200);
    assert.match(page.data, /data-testid="outbox-subject" class="wrap">Over capacity: Sam Okafor, week of 7 Dec \(36 h of 16 h\)</);
    assert.match(page.data, /data-testid="outbox-status"><span class="ob ob-logged">logged</);
    assert.equal((page.data.match(/data-testid="outbox-row"/g) || []).length, 3);
  });

  await t.test('2. Ben Cho Build 24 -> 16 h a week: exactly one "Booking changed"', async () => {
    const b = bookingOf(ctx, 'Ben Cho', 'Brightline website', 'Build');
    const r = await ana.patch(`/api/bookings/${b.id}`, { hours: 16, updated_at: b.updated_at });
    assert.equal(r.status, 200);
    const fresh = await newOnes();
    assert.deepEqual(brief(fresh), [['Ben Cho', 'booking_changed', 'Booking changed: Brightline website (Build)', 'logged']]);
    assert.match(fresh[0].body, /Before: 24 h a week, weeks of 16 Nov to 14 Dec\. Now: 16 h a week, weeks of 16 Nov to 14 Dec\./);
  });

  await t.test('3. Priya Lumen Identity 10 -> 12 h a week: no notifications', async () => {
    const b = bookingOf(ctx, 'Priya Nair', 'Lumen rebrand', 'Identity');
    const r = await ana.patch(`/api/bookings/${b.id}`, { hours: 12, updated_at: b.updated_at });
    assert.equal(r.status, 200);
    assert.deepEqual(await newOnes(), []);
  });

  await t.test('4. Confirm Lumen rebrand: four notifications', async () => {
    const r = await ana.post(`/api/projects/${projectId(ctx, 'Lumen rebrand')}/confirm`);
    assert.equal(r.status, 200);
    const fresh = await newOnes();
    assert.deepEqual(sortBrief(brief(fresh)), sortBrief([
      ['Maya Chen', 'project_confirmed', 'Confirmed: Lumen rebrand', 'logged'],
      ['Priya Nair', 'project_confirmed', 'Confirmed: Lumen rebrand', 'logged'],
      ['Dana Ruiz', 'over_capacity', 'Over capacity: Maya Chen, 3 weeks from 30 Nov', 'logged'],
      ['Maya Chen', 'over_capacity', 'Over capacity: Maya Chen, 3 weeks from 30 Nov', 'logged'],
    ]));
    const priya = fresh.find((n) => n.recipient_name === 'Priya Nair');
    assert.equal(priya.body, 'Ana Lima confirmed Lumen rebrand. Your bookings are now confirmed:\nIdentity, 12 h a week, weeks of 30 Nov to 14 Dec');
    const over = fresh.find((n) => n.recipient_name === 'Maya Chen' && n.kind === 'over_capacity');
    assert.deepEqual(over.body.split('\n'), [
      'Week of 30 Nov: 44 h booked, 40 h capacity, 4 h over.',
      'Week of 7 Dec: 44 h booked, 40 h capacity, 4 h over.',
      'Week of 14 Dec: 44 h booked, 40 h capacity, 4 h over.',
    ]);
    assert.ok(!fresh.some((n) => n.kind === 'booking_changed'));
  });

  await t.test('5. Ana adds full-day time off for Ben, Mon 30 Nov - Tue 1 Dec', async () => {
    const r = await ana.post('/api/time-off', { person_id: personByName(ctx, 'Ben Cho').id, start_date: '2026-11-30', end_date: '2026-12-01', kind: 'full' });
    assert.equal(r.status, 201);
    const fresh = await newOnes();
    assert.deepEqual(sortBrief(brief(fresh)), sortBrief([
      ['Ben Cho', 'time_off_added', 'Time off added: Mon 30 Nov – Tue 1 Dec', 'logged'],
      ['Dana Ruiz', 'over_capacity', 'Over capacity: Ben Cho, week of 30 Nov (24 h of 16 h)', 'logged'],
      ['Ben Cho', 'over_capacity', 'Over capacity: Ben Cho, week of 30 Nov (24 h of 16 h)', 'logged'],
    ]));
    assert.equal(fresh.find((n) => n.kind === 'time_off_added').body, 'Ana Lima added time off for you: Mon 30 Nov – Tue 1 Dec (full days).');
  });

  await t.test('6. Maya adds time off for Fri 4 Dec herself: 44/32 Over, no notifications', async () => {
    const r = await maya.post('/api/time-off', { start_date: '2026-12-04', end_date: '2026-12-04', kind: 'full' });
    assert.equal(r.status, 201);
    const sched = await maya.get('/api/schedule');
    const cell = sched.data.rows.find((x) => x.person.name === 'Maya Chen').cells.find((x) => x.week === '2026-11-30');
    assert.deepEqual([cell.text, cell.status_label], ['44/32', 'Over']);
    assert.deepEqual(await newOnes(), []);
  });

  await t.test('7. Weekly load CSV, 16 Nov to 23 Nov', async () => {
    const r = await ana.get('/api/export/weekly-load.csv?first_week=2026-11-16&last_week=2026-11-23');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/csv/);
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="weekly-load-2026-11-16-to-2026-11-23.csv"');
    const rows = parseCsv(r.data);
    assert.deepEqual(rows[0], ['person', 'email', 'week_start', 'capacity_hours', 'confirmed_hours', 'tentative_hours', 'booked_hours', 'free_hours', 'utilization_pct', 'status']);
    const data = asObjects(rows);
    assert.equal(data.length, 16);
    const lee = data.find((x) => x.person === 'Lee Park' && x.week_start === '2026-11-16');
    assert.deepEqual(
      [lee.capacity_hours, lee.confirmed_hours, lee.tentative_hours, lee.booked_hours, lee.free_hours, lee.utilization_pct, lee.status],
      ['36', '40', '0', '40', '-4', '111', 'over']
    );
    const maya23 = data.find((x) => x.person === 'Maya Chen' && x.week_start === '2026-11-23');
    assert.deepEqual([maya23.capacity_hours, maya23.utilization_pct, maya23.status], ['0', '', 'off']);
    // Ordered by week, then name.
    assert.deepEqual(data.slice(0, 8).map((x) => x.person), ['Ana Lima', 'Ben Cho', 'Jo Park', 'Lee Park', 'Maya Chen', 'Priya Nair', 'Sam Okafor', 'Tom Bennett']);
    assert.ok(data.slice(0, 8).every((x) => x.week_start === '2026-11-16') && data.slice(8).every((x) => x.week_start === '2026-11-23'));
    assert.equal(data.find((x) => x.person === 'Lee Park').email, 'lee@larkspur.example');
  });

  await t.test('8. Bookings CSV for the week of 23 Nov: 6 rows in order, none for Maya', async () => {
    const r = await ana.get('/api/export/bookings.csv?first_week=2026-11-23&last_week=2026-11-23');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="bookings-2026-11-23-to-2026-11-23.csv"');
    const rows = parseCsv(r.data);
    assert.deepEqual(rows[0], ['week_start', 'person', 'email', 'project', 'client', 'phase', 'hours', 'status', 'unit', 'booking_id', 'updated_at']);
    const data = asObjects(rows);
    assert.deepEqual(data.map((x) => [x.person, x.project, x.phase, x.hours]), [
      ['Ben Cho', 'Brightline website', 'Build', '16'],
      ['Ben Cho', 'Studio website', 'Refresh', '8'],
      ['Jo Park', 'Brightline website', 'Design', '16'],
      ['Lee Park', 'Brightline website', 'Build', '24'],
      ['Priya Nair', 'Studio website', 'Refresh', '4'],
      ['Sam Okafor', 'Brightline website', 'Build', '16'],
    ]);
    const jo = data[2];
    assert.deepEqual(
      [jo.week_start, jo.email, jo.client, jo.status, jo.unit, jo.updated_at],
      ['2026-11-23', 'jo@larkspur.example', 'Brightline Bikes', 'confirmed', 'per_week', '2026-10-26T14:00:00Z']
    );
    assert.equal(jo.booking_id, bookingOf(ctx, 'Jo Park', 'Brightline website', 'Design').id);
    assert.equal(data[1].client, '', 'Studio website has no client: empty');
    assert.match(data[0].updated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  await t.test('9. Maya: no Export or Outbox in the navigation; pages and CSVs refused', async () => {
    const home = await maya.get('/');
    assert.doesNotMatch(home.data, /data-testid="nav-export"/);
    assert.doesNotMatch(home.data, /data-testid="nav-admin"/);
    assert.doesNotMatch(home.data, /href="\/admin\/outbox"/);
    const exp = await maya.get('/export');
    assert.equal(exp.status, 403);
    assert.match(exp.data, /data-testid="page-error">Planners only\.</);
    const out = await maya.get('/admin/outbox');
    assert.equal(out.status, 403);
    assert.match(out.data, /data-testid="page-error">Admins only\.</);
    for (const f of ['weekly-load', 'bookings']) {
      const r = await maya.get(`/api/export/${f}.csv?first_week=2026-11-16&last_week=2026-11-23`);
      assert.equal(r.status, 403);
      assert.deepEqual(r.data, { error: 'Planners only.' });
    }
    const list = await maya.get('/api/admin/outbox');
    assert.deepEqual([list.status, list.data], [403, { error: 'Admins only.' }]);
    const retry = await maya.post('/api/admin/outbox/retry-failed');
    assert.deepEqual([retry.status, retry.data], [403, { error: 'Admins only.' }]);
    // Ana (a planner) sees Export but not the outbox.
    const anaHome = await ana.get('/');
    assert.match(anaHome.data, /data-testid="nav-export"/);
    assert.equal((await ana.get('/api/admin/outbox')).status, 403);
    assert.equal((await ana.get('/admin/outbox')).status, 403);
  });
});

// ------------------------------------------------------- Failed sends and Retry failed

test('a failing sender never blocks or undoes the change; Retry failed sends again (fewer than 5 attempts)', async (t) => {
  const failing = { send() { throw new Error('SMTP 550: mailbox unavailable'); } };
  const s = await startServer({ emailProvider: failing });
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  const dana = s.client();
  await ana.signInAs('Ana Lima');
  await dana.signInAs('Dana Ruiz');

  const r = await ana.post('/api/bookings', {
    person_id: personByName(ctx, 'Sam Okafor').id,
    phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
    first_week: '2026-12-07',
    unit: 'per_week',
    hours: 20,
  });
  assert.equal(r.status, 201, 'the booking is saved');
  assert.ok(bookingOf(ctx, 'Sam Okafor', 'Orchard app redesign', 'Design'));
  let list = (await dana.get('/api/admin/outbox')).data;
  assert.equal(list.total, 3);
  for (const n of list.notifications) assert.deepEqual([n.status, n.attempts, n.error, n.sent_at], ['failed', 1, 'SMTP 550: mailbox unavailable', null]);
  assert.equal(list.failed, 3);
  assert.equal(list.retryable, 3);
  const page = await dana.get('/admin/outbox');
  assert.match(page.data, /data-testid="outbox-error" class="wrap">SMTP 550: mailbox unavailable</);
  assert.match(page.data, /data-testid="outbox-attempts">1</);

  // Retry while still failing: attempts go up to 5, then Retry failed leaves them alone.
  for (let i = 2; i <= 5; i++) {
    const retry = await dana.post('/api/admin/outbox/retry-failed');
    assert.equal(retry.status, 200);
    assert.equal(retry.data.retried, 3);
  }
  list = (await dana.get('/api/admin/outbox')).data;
  assert.deepEqual(list.notifications.map((n) => n.attempts), [5, 5, 5]);
  assert.equal(list.retryable, 0);
  const none = await dana.post('/api/admin/outbox/retry-failed');
  assert.equal(none.data.retried, 0);
  assert.deepEqual((await dana.get('/api/admin/outbox')).data.notifications.map((n) => n.attempts), [5, 5, 5]);

  // A new failure, then the sender works again: only failed ones with fewer than 5 attempts are sent.
  const ben = bookingOf(ctx, 'Ben Cho', 'Brightline website', 'Build');
  await ana.patch(`/api/bookings/${ben.id}`, { hours: 16, updated_at: ben.updated_at });
  const sent = [];
  ctx.emailProvider = { send: (m) => { sent.push(m); } };
  const ok = await dana.post('/api/admin/outbox/retry-failed');
  assert.deepEqual([ok.data.retried, ok.data.sent, ok.data.failed], [1, 1, 0]);
  assert.deepEqual(sent.map((m) => [m.to, m.subject]), [['ben@larkspur.example', 'Booking changed: Brightline website (Build)']]);
  const changed = (await dana.get('/api/admin/outbox')).data.notifications.find((n) => n.kind === 'booking_changed');
  assert.equal(changed.status, 'sent');
  assert.equal(changed.attempts, 2);
  assert.equal(changed.error, null);
  assert.ok(changed.sent_at);
  const result = await dana.get('/admin/outbox?retried=1');
  assert.match(result.data, /data-testid="outbox-retry-result">Retried 1 notification\.</);
});

test('an asynchronous sender: queued until it settles, then sent or failed; the response never waits for a failure', async () => {
  const app = freshApp();
  const ctx = app.ctx;
  const ana = personByName(ctx, 'Ana Lima');
  const inFlight = [];
  ctx.emailProvider = { send: (m) => new Promise((resolve, reject) => { inFlight.push({ m, resolve, reject }); }) };
  bookings.createBooking(ctx, ana, {
    person_id: personByName(ctx, 'Sam Okafor').id,
    phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
    first_week: '2026-12-07',
    unit: 'per_week',
    hours: 20,
  });
  // The change is committed while the send is still in flight.
  assert.ok(bookingOf(ctx, 'Sam Okafor', 'Orchard app redesign', 'Design'));
  assert.ok(notify.listOutbox(ctx).notifications.every((n) => n.status === 'queued' && n.attempts === 0));
  assert.equal(inFlight.length, 3);
  inFlight[0].reject(new Error('timeout'));
  inFlight[1].resolve();
  inFlight[2].resolve();
  await notify.idle(ctx);
  const byId = new Map(notify.listOutbox(ctx).notifications.map((n) => [n.id, n]));
  const states = inFlight.map((f) => byId.get(f.m.notification_id)).map((n) => [n.status, n.attempts, n.error]);
  assert.deepEqual(states, [['failed', 1, 'timeout'], ['sent', 1, null], ['sent', 1, null]]);
});

test('notifications are written in the same transaction as the change: a failed write undoes both', () => {
  const app = freshApp();
  const ctx = app.ctx;
  const ana = personByName(ctx, 'Ana Lima');
  const original = notify.bookingNotices;
  notify.bookingNotices = (...args) => original(...args).map((n) => ({ ...n, kind: 'not_a_kind' })); // CHECK fails on insert
  try {
    assert.throws(() =>
      bookings.createBooking(ctx, ana, {
        person_id: personByName(ctx, 'Sam Okafor').id,
        phase_id: phaseId(ctx, 'Orchard app redesign', 'Design'),
        first_week: '2026-12-07',
        unit: 'per_week',
        hours: 20,
      })
    );
  } finally {
    notify.bookingNotices = original;
  }
  assert.equal(bookingOf(ctx, 'Sam Okafor', 'Orchard app redesign', 'Design'), undefined, 'the booking was rolled back');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM notification').get().n, 0);
});

// ------------------------------------------------------------ The other triggers

test('deleting a booking, time off removed by someone else, holidays and working hours', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  const dana = s.client();
  const lee = s.client();
  await ana.signInAs('Ana Lima');
  await dana.signInAs('Dana Ruiz');
  await lee.signInAs('Lee Park');
  let seen = 0;
  async function newOnes() {
    const r = await dana.get('/api/admin/outbox');
    const fresh = r.data.notifications.slice(0, r.data.total - seen);
    seen = r.data.total;
    return fresh;
  }

  await t.test('delete Jo Park\'s Brightline Design booking: "Booking removed"', async () => {
    const b = bookingOf(ctx, 'Jo Park', 'Brightline website', 'Design');
    assert.equal((await ana.del(`/api/bookings/${b.id}`)).status, 200);
    const fresh = await newOnes();
    assert.deepEqual(brief(fresh), [['Jo Park', 'booking_removed', 'Booking removed: Brightline website (Design)', 'logged']]);
    assert.equal(fresh[0].body, 'Ana Lima removed your booking on Brightline website (Design): 16 h a week, weeks of 2 Nov to 23 Nov.');
  });

  await t.test('deleting a booking that ended before this week sends nothing', async () => {
    const b = bookingOf(ctx, 'Tom Bennett', 'Brightline website', 'Build');
    assert.equal((await ana.del(`/api/bookings/${b.id}`)).status, 200);
    assert.deepEqual(await newOnes(), []);
  });

  await t.test('changing only the note sends nothing', async () => {
    const b = bookingOf(ctx, 'Ben Cho', 'Studio website', 'Refresh');
    assert.equal((await ana.patch(`/api/bookings/${b.id}`, { note: 'Homepage only', updated_at: b.updated_at })).status, 200);
    assert.deepEqual(await newOnes(), []);
  });

  await t.test('moving a booking to someone else: "removed" to the old person, "added" to the new one', async () => {
    const b = bookingOf(ctx, 'Ben Cho', 'Studio website', 'Refresh');
    const r = await ana.patch(`/api/bookings/${b.id}`, { person_id: personByName(ctx, 'Tom Bennett').id, updated_at: b.updated_at });
    assert.equal(r.status, 200);
    assert.deepEqual(sortBrief(brief(await newOnes())), sortBrief([
      ['Ben Cho', 'booking_removed', 'Booking removed: Studio website (Refresh)', 'logged'],
      ['Tom Bennett', 'booking_added', 'New booking: Studio website (Refresh)', 'logged'],
    ]));
  });

  await t.test('time off removed by someone else: "Time off removed: Fri 20 Nov" with "(4 h a day)"', async () => {
    const row = ctx.db.prepare('SELECT t.id FROM time_off t JOIN person p ON p.id = t.person_id WHERE p.name = ?').get('Lee Park');
    assert.equal((await ana.del(`/api/time-off/${row.id}`)).status, 200);
    const fresh = await newOnes();
    assert.deepEqual(brief(fresh), [['Lee Park', 'time_off_removed', 'Time off removed: Fri 20 Nov', 'logged']]);
    assert.equal(fresh[0].body, 'Ana Lima removed your time off: Fri 20 Nov (4 h a day).');
  });

  await t.test('time off someone adds for themselves sends no time off notice; part days read "(4 h a day)"', async () => {
    assert.equal((await lee.post('/api/time-off', { start_date: '2027-03-01', kind: 'full' })).status, 201);
    assert.deepEqual(await newOnes(), []);
    assert.equal((await ana.post('/api/time-off', { person_id: personByName(ctx, 'Lee Park').id, start_date: '2027-03-08', end_date: '2027-03-09', kind: 'part', part_day_hours: 4 })).status, 201);
    const fresh = await newOnes();
    assert.deepEqual(brief(fresh), [['Lee Park', 'time_off_added', 'Time off added: Mon 8 – Tue 9 Mar 2027', 'logged']]);
    assert.equal(fresh[0].body, 'Ana Lima added time off for you: Mon 8 – Tue 9 Mar 2027 (4 h a day).');
  });

  await t.test('a holiday that makes weeks Over notifies admins, planners and each person (not the admin who added it)', async () => {
    // Mon 30 Nov and Wed 9 Dec: every week still fits (per-day bookings shrink with the days;
    // Maya's 30 Nov is only Tentative over; Ben's 7 Dec is exactly full at 24/24).
    assert.equal((await dana.post('/api/admin/holidays', { date: '2026-11-30', name: 'Studio day' })).status, 201);
    assert.deepEqual(await newOnes(), []);
    assert.equal((await dana.post('/api/admin/holidays', { date: '2026-12-09', name: 'Offsite' })).status, 201);
    assert.deepEqual(await newOnes(), []);
    // Thu 10 Dec as well: Ben (24 h a week) has 16 h left and Sam (16 h a week, off Mon to Wed) 8 h.
    assert.equal((await dana.post('/api/admin/holidays', { date: '2026-12-10', name: 'Offsite day 2' })).status, 201);
    const fresh = await newOnes();
    assert.deepEqual(sortBrief(brief(fresh)), sortBrief([
      ['Ana Lima', 'over_capacity', 'Over capacity: Ben Cho, week of 7 Dec (24 h of 16 h)', 'logged'],
      ['Ben Cho', 'over_capacity', 'Over capacity: Ben Cho, week of 7 Dec (24 h of 16 h)', 'logged'],
      ['Ana Lima', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (16 h of 8 h)', 'logged'],
      ['Sam Okafor', 'over_capacity', 'Over capacity: Sam Okafor, week of 7 Dec (16 h of 8 h)', 'logged'],
    ]));
    assert.ok(!fresh.some((n) => n.recipient_name === 'Dana Ruiz'), 'the admin who added the holiday gets nothing');
  });

  await t.test('changing working hours: the person\'s weeks that become Over', async () => {
    // Sam: per-week 16 h on Brightline Build. At 2 h a day, 23 Nov, 30 Nov and 14 Dec become Over;
    // 7 Dec was already Over (holidays above), so it isn't in the notice.
    const sam = personByName(ctx, 'Sam Okafor');
    const r = await dana.patch(`/api/admin/people/${sam.id}`, { hours: { mon: 2, tue: 2, wed: 2, thu: 2, fri: 2 } });
    assert.equal(r.status, 200);
    const fresh = await newOnes();
    const subjects = [...new Set(fresh.map((n) => n.subject))];
    assert.deepEqual(subjects, ['Over capacity: Sam Okafor, 3 weeks from 23 Nov']);
    assert.deepEqual(fresh[0].body.split('\n'), [
      'Week of 23 Nov: 16 h booked, 6 h capacity, 10 h over.',
      'Week of 30 Nov: 16 h booked, 8 h capacity, 8 h over.',
      'Week of 14 Dec: 16 h booked, 10 h capacity, 6 h over.',
    ]);
    assert.deepEqual([...new Set(fresh.map((n) => n.recipient_name))].sort(), ['Ana Lima', 'Sam Okafor']);
    // Editing something other than the hours sends nothing.
    assert.equal((await dana.patch(`/api/admin/people/${sam.id}`, { title: 'Engineering director' })).status, 200);
    assert.deepEqual(await newOnes(), []);
  });
});

// --------------------------------------------------------------------- Export

test('Export: R2 messages, at most 52 weeks, empty files keep their header, quoting, page and links', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const err = async (q) => {
    const r = await ana.get(`/api/export/weekly-load.csv?${q}`);
    return [r.status, r.data.error];
  };
  assert.deepEqual(await err('first_week=2026-11-18&last_week=2026-11-23'), [400, 'Weeks start on a Monday.']);
  assert.deepEqual(await err('first_week=2026-02-30&last_week=2026-11-23'), [400, 'Enter a real date.']);
  assert.deepEqual(await err('first_week=2026-11-23&last_week=2026-11-16'), [400, "The last week can't be before the first week."]);
  assert.deepEqual(await err('first_week=2026-11-16&last_week=2027-11-15'), [400, 'Pick up to 52 weeks.']);
  const ok52 = await ana.get('/api/export/check?first_week=2026-11-16&last_week=2027-11-08');
  assert.equal(ok52.status, 200);
  assert.equal(ok52.data.weekly_load_rows, 52 * 8);
  assert.deepEqual((await ana.get('/api/export/bookings.csv?first_week=2026-11-16&last_week=2027-11-15')).data, { error: 'Pick up to 52 weeks.' });

  // No rows: still the header row.
  const empty = await ana.get('/api/export/bookings.csv?first_week=2030-01-07&last_week=2030-01-07');
  assert.equal(empty.data, 'week_start,person,email,project,client,phase,hours,status,unit,booking_id,updated_at');

  // Lost projects are left out; inactive people's bookings stay in the bookings file but not the weekly load.
  const lost = await ana.get('/api/export/bookings.csv?first_week=2026-11-30&last_week=2026-12-07');
  assert.doesNotMatch(lost.data, /Pinecrest/);
  assert.match(lost.data, /Lumen rebrand,Lumen Coffee,Identity,20,tentative,per_week/);

  // Quoting: a client with a comma and a quote.
  assert.equal((await ana.patch(`/api/projects/${projectId(ctx, 'Studio website')}`, { client: 'Larkspur, "in house"' })).status, 200);
  const quoted = await ana.get('/api/export/bookings.csv?first_week=2026-11-16&last_week=2026-11-16');
  assert.match(quoted.data, /,Studio website,"Larkspur, ""in house""",Refresh,8,confirmed,per_week,/);
  const rows = parseCsv(quoted.data);
  assert.ok(rows.slice(1).every((r) => r.length === 11));

  // Decimal hours: 37.5.
  const sam = personByName(ctx, 'Sam Okafor');
  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  await dana.patch(`/api/admin/people/${sam.id}`, { hours: { fri: 5.5 } });
  const wl = await ana.get('/api/export/weekly-load.csv?first_week=2026-11-16&last_week=2026-11-16');
  assert.match(wl.data, /Sam Okafor,sam@larkspur\.example,2026-11-16,37\.5,0,0,0,37\.5,0,ok/);

  // The Export page: inputs, both links with the file names, and the error area.
  const page = await ana.get('/export?first_week=2026-11-16&last_week=2026-11-23');
  assert.equal(page.status, 200);
  assert.match(page.data, /data-testid="export-first-week" value="2026-11-16"/);
  assert.match(page.data, /data-testid="export-weekly-load" href="\/api\/export\/weekly-load\.csv\?first_week=2026-11-16&amp;last_week=2026-11-23"/);
  assert.match(page.data, /data-testid="export-weekly-load-filename" class="muted">weekly-load-2026-11-16-to-2026-11-23\.csv</);
  assert.match(page.data, /data-testid="export-bookings-filename" class="muted">bookings-2026-11-16-to-2026-11-23\.csv</);
  assert.match(page.data, /data-testid="export-weekly-load-rows" class="muted">16 rows</);
  const bad = await ana.get('/export?first_week=2026-11-18&last_week=2026-11-23');
  assert.match(bad.data, /data-testid="export-error">Weeks start on a Monday\.</);
  // Defaults: the current week and the 7 after it (8 weeks, like the Schedule).
  const def = await ana.get('/export');
  assert.match(def.data, /data-testid="export-first-week" value="2026-11-16"/);
  assert.match(def.data, /data-testid="export-last-week" value="2027-01-04"/);
});

test('Outbox page: newest first, a row opens its body; production has no dev email switch', async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ctx = s.app.ctx;
  const dana = s.client();
  await dana.signInAs('Dana Ruiz');
  const empty = await dana.get('/admin/outbox');
  assert.match(empty.data, /data-testid="outbox-empty"/);
  assert.match(empty.data, /data-testid="outbox-retry-failed"[^>]*>Retry failed</);
  assert.match(empty.data, /data-testid="admin-tab-outbox"/);
  // Dev email switch: every send fails.
  assert.deepEqual((await dana.post('/api/dev/email', { mode: 'fail' })).data, { mode: 'fail' });
  const ana = s.client();
  await ana.signInAs('Ana Lima');
  const b = bookingOf(ctx, 'Ben Cho', 'Brightline website', 'Build');
  await ana.patch(`/api/bookings/${b.id}`, { hours: 16, updated_at: b.updated_at });
  await dana.post('/api/dev/clock/advance', { days: 1 });
  await dana.post('/api/dev/email', { mode: 'log' });
  const jo = bookingOf(ctx, 'Jo Park', 'Brightline website', 'Design');
  await ana.del(`/api/bookings/${jo.id}`);
  const list = (await dana.get('/api/admin/outbox')).data.notifications;
  assert.deepEqual(list.map((n) => [n.kind, n.status, n.time_text]), [
    ['booking_removed', 'logged', 'Thu 19 Nov 09:00'],
    ['booking_changed', 'failed', 'Wed 18 Nov 09:00'],
  ]);
  assert.equal(list[1].error, 'Simulated send failure.');
  const one = await dana.get(`/api/admin/outbox/${list[0].id}`);
  assert.equal(one.data.body, 'Ana Lima removed your booking on Brightline website (Design): 16 h a week, weeks of 2 Nov to 23 Nov.');
  const page = await dana.get('/admin/outbox');
  assert.ok(page.data.indexOf('booking_removed') < page.data.indexOf('booking_changed'));
  assert.match(page.data, /data-testid="outbox-body"/);
  assert.match(page.data, /data-testid="outbox-retryable-count">1</);
  // Reset to seed data empties the outbox and puts the sender back.
  await dana.post('/api/dev/reset');
  assert.deepEqual((await dana.get('/api/dev/email')).data, { mode: 'log' });

  const prod = await startServer({ production: true });
  t.after(prod.close);
  assert.equal((await prod.client().post('/api/dev/email', { mode: 'fail' })).status, 404);
});
