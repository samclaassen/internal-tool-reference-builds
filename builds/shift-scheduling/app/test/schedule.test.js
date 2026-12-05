// Phase 2: the Schedule grid, conflict checks (section 6), override notes (R4),
// publishing (R2), labor cost (R6) and the publish / changed-shift /
// open-shift emails. The acceptance checks run in order on the same data,
// starting from a fresh reset, with the spec's own dates (today = Oct 15, 2026).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client, textOf, flashOf } from './helpers.js';
import { toLocal } from '../src/time.js';

const NY = 'America/New_York';
let t;
before(async () => {
  t = await startApp();
});
after(async () => {
  await t.stop();
});

const reset = async () => {
  const r = await client(t.base).post('/dev/reset', { back: '/signin' });
  assert.equal(r.status, 200);
};
const signedIn = async (email) => {
  const c = client(t.base);
  const r = await c.signIn(email);
  assert.equal(r.status, 200, `sign in as ${email}`);
  return c;
};
const shift = (id) => t.db.prepare('SELECT * FROM shift WHERE id = ?').get(id);
// The edit form's current values, as a browser would submit them.
const formOf = (id, changes = {}) => {
  const s = shift(id);
  const a = toLocal(new Date(s.starts_at), NY);
  const b = toLocal(new Date(s.ends_at), NY);
  return { date: a.date, position_id: s.position_id, start_time: a.time, end_time: b.time, person_id: s.person_id || '', note: s.note || '', ...changes };
};
const outbox = (where = '1=1', ...args) => t.db.prepare(`SELECT * FROM notification WHERE ${where} ORDER BY rowid`).all(...args);
const events = (type) => t.db.prepare('SELECT * FROM event WHERE type = ? ORDER BY rowid').all(type);

test('Phase 2 acceptance checks, in order from a fresh reset', async (tt) => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');

  await tt.test('the schedule is the manager home and shows the draft week', async () => {
    const r = await rosa.get('/');
    assert.equal(r.status, 200);
    const text = textOf(r.text);
    assert.ok(text.includes('Week of Oct 19 Draft'));
    assert.ok(text.includes('Open shifts'));
    assert.ok(r.text.includes('href="/shifts/shf_next_opening_2"'));
  });

  await tt.test('Check 1: Tuesday opening, Ben to Jo: unavailable warning, needs an override note; cancel', async () => {
    const page = await rosa.get('/shifts/shf_next_opening_2');
    assert.equal(page.status, 200);
    let r = await rosa.post('/shifts/shf_next_opening_2', formOf('shf_next_opening_2', { person_id: 'per_jo' }));
    assert.equal(r.status, 422);
    let text = textOf(r.text);
    assert.ok(text.includes('Jo is unavailable on Tuesdays (classes).'));
    assert.ok(text.includes('Override note'));
    assert.equal(shift('shf_next_opening_2').person_id, 'per_ben');
    // Submitting again without a note is still refused
    r = await rosa.post('/shifts/shf_next_opening_2', formOf('shf_next_opening_2', { person_id: 'per_jo', override_note: '' }));
    assert.equal(r.status, 422);
    text = textOf(r.text);
    assert.ok(text.includes('Add an override note (5 to 200 characters) to save despite the warning.'));
    // A note that is too short is refused too
    r = await rosa.post('/shifts/shf_next_opening_2', formOf('shf_next_opening_2', { person_id: 'per_jo', override_note: 'ok' }));
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes('The override note must be 5 to 200 characters.'));
    assert.equal(shift('shf_next_opening_2').person_id, 'per_ben');
    // Cancel is a link back to the week
    assert.ok(r.text.includes('href="/schedule?week=2026-10-19">Cancel</a>'));
  });

  await tt.test('Check 2: Friday opening, Jo to Ana: short rest warning; cancel', async () => {
    const r = await rosa.post('/shifts/shf_next_opening_5', formOf('shf_next_opening_5', { person_id: 'per_ana' }));
    assert.equal(r.status, 422);
    const text = textOf(r.text);
    assert.ok(text.includes("Only 8 hours of rest after Thursday's shift (10 hours minimum)."), text);
    assert.equal(shift('shf_next_opening_5').person_id, 'per_jo');
  });

  await tt.test('Check 3: open Saturday to Ben warns about 40 hours; the note is saved to the event log; then open again', async () => {
    let r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben' }));
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
    assert.equal(shift('shf_next_weekend_6').person_id, null);

    r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben', override_note: 'Covering this week' }));
    assert.equal(r.status, 200);
    assert.match(r.url, /\/schedule\?week=2026-10-19$/);
    assert.equal(flashOf(r.text), 'Shift saved.');
    const s = shift('shf_next_weekend_6');
    assert.equal(s.person_id, 'per_ben');
    assert.equal(s.override_note, 'Covering this week');
    const ev = events('shift.assigned').at(-1);
    assert.equal(ev.shift_id, 'shf_next_weekend_6');
    const data = JSON.parse(ev.data);
    assert.equal(data.override_note, 'Covering this week');
    assert.deepEqual(data.warnings, ['Ben would have 40 hours this week (35 maximum).']);
    // The grid marks the overridden warning and the hours panel shows Ben over his maximum
    const grid = textOf((await rosa.get('/schedule?week=2026-10-19')).text);
    assert.ok(grid.includes('Overridden'));
    assert.match(grid, /Ben Cho 40 \/ 35 h over/);
    // The event log and the shift's history show the note
    assert.ok(textOf((await rosa.get('/events')).text).includes('Override note: “Covering this week”'));
    const editPage = await rosa.get('/shifts/shf_next_weekend_6');
    assert.ok(textOf(editPage.text).includes('Override note: “Covering this week”'));
    // R4: editing again asks for the note again because the warning still applies
    assert.ok(textOf(editPage.text).includes('Saving it again needs an override note'));
    r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { note: 'Bring keys' }));
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));

    // Make the shift open again
    r = await rosa.post('/shifts/shf_next_weekend_6/open');
    assert.equal(r.status, 200);
    assert.equal(shift('shf_next_weekend_6').person_id, null);
    assert.equal(shift('shf_next_weekend_6').override_note, null);
    assert.equal(events('shift.opened').length, 1);
    // Draft week: nobody is emailed
    assert.equal(outbox().length, 0);
  });

  await tt.test('Check 4: hard conflicts are refused, even with an override note', async () => {
    let r = await rosa.post('/shifts/shf_next_kitchen_6', formOf('shf_next_kitchen_6', { person_id: 'per_kai', override_note: 'Please let me' }));
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes('Kai has approved time off Oct 24 to 25.'));
    assert.equal(shift('shf_next_kitchen_6').person_id, 'per_mia');

    r = await rosa.post('/shifts/shf_next_kitchen_3', formOf('shf_next_kitchen_3', { person_id: 'per_lee' }));
    assert.equal(r.status, 422);
    const text = textOf(r.text);
    assert.ok(text.includes("Lee isn't set up for Kitchen."));
    // Every conflict that applies is shown, not only the first
    assert.ok(text.includes("Only 9 hours of rest after Tuesday's shift (10 hours minimum)."));
    assert.equal(shift('shf_next_kitchen_3').person_id, 'per_kai');
  });

  await tt.test('Check 5: footer shows Monday $632.00, week 192 hours and $3,792.00, open Saturday $144.00', async () => {
    const r = await rosa.get('/schedule?week=2026-10-19');
    const text = textOf(r.text);
    assert.match(text, /Labor \$632\.00 \$632\.00 \$648\.00 \$648\.00 \$648\.00 \$292\.00 \$292\.00/);
    assert.match(text, /Hours 32 h 32 h 32 h 32 h 32 h 16 h 16 h/);
    assert.ok(text.includes('Week total: 192 hours, $3,792.00 labor'));
    assert.match(text, /Open shifts 1 .*Barista 08:00–16:00 \$144\.00/);
    const api = JSON.parse((await rosa.get('/api/schedule?week=2026-10-19')).text);
    assert.equal(api.total_minutes, 192 * 60);
    assert.equal(api.total_cost_cents, 379200);
    assert.equal(api.days[0].cost_cents, 63200);
    assert.equal(api.shifts.find((s) => !s.person_id).cost_cents, 14400);
  });

  await tt.test('Check 6: publishing emails the eight people once each, announces the open shift to five baristas, and shows staff the week', async () => {
    const ben = await signedIn('ben@harborcafe.example');
    assert.equal((await ben.get('/schedule?week=2026-10-19')).status, 404);
    assert.equal((await ben.get('/api/schedule?week=2026-10-19')).status, 404);

    const r = await rosa.post(`/weeks/wk_next/publish`);
    assert.equal(r.status, 200);
    assert.equal(flashOf(r.text), 'Published the week of Oct 19. Emailed 8 people their shifts and announced 1 open shift (5 emails).');
    const week = t.db.prepare("SELECT * FROM week WHERE id = 'wk_next'").get();
    assert.equal(week.status, 'published');
    assert.equal(week.published_by, 'per_rosa');

    const pub = outbox("kind = 'week_published'");
    assert.equal(pub.length, 8);
    assert.deepEqual(pub.map((n) => n.to_email).sort(), ['ana', 'ben', 'jo', 'kai', 'lee', 'mia', 'rosa', 'sam'].map((k) => `${k}@harborcafe.example`));
    assert.ok(pub.every((n) => n.subject === 'Your shifts for the week of Oct 19' && n.status === 'logged'));
    const benMail = pub.find((n) => n.to_email === 'ben@harborcafe.example');
    assert.ok(benMail.body.includes('Mon Oct 19: Barista, 06:00 to 14:00'));
    assert.ok(benMail.body.includes('Total: 32 hours.'));
    const open = outbox("kind = 'open_shift'");
    assert.deepEqual(open.map((n) => n.to_email).sort(), ['ana', 'ben', 'jo', 'lee', 'sam'].map((k) => `${k}@harborcafe.example`));
    assert.ok(open.every((n) => n.subject === 'Open shift: Barista, Sat Oct 24, 08:00 to 16:00'));
    assert.equal(outbox().length, 13);

    // The outbox screen lists them
    const ob = textOf((await rosa.get('/outbox?kind=open_shift')).text);
    assert.ok(ob.includes('5 emails match'));
    assert.ok(ob.includes('Open shift: Barista, Sat Oct 24, 08:00 to 16:00'));

    // Staff now see the week (names and times, never money or override notes)
    const page = await ben.get('/schedule?week=2026-10-19');
    assert.equal(page.status, 200);
    const text = textOf(page.text);
    assert.ok(text.includes('Mon Oct 19 Barista, 06:00 to 14:00'));
    assert.ok(text.includes('Lee Grant'));
    const grid = text.slice(text.indexOf('Schedule for your positions'));
    assert.ok(grid.includes('Lee Grant'));
    assert.ok(!grid.includes('Mia Torres') && !grid.includes('Kitchen'), 'Kitchen shifts are not shown to a barista');
    assert.ok(!/\$\d/.test(page.text));
    const api = JSON.parse((await ben.get('/api/schedule?week=2026-10-19')).text);
    assert.ok(api.shifts.every((s) => s.position === 'Barista'));
    assert.ok(api.shifts.every((s) => !('cost_cents' in s) && !('override_note' in s)));
    // Publishing twice does nothing
    const again = await rosa.post('/weeks/wk_next/publish');
    assert.equal(flashOf(again.text), 'That week is already published.');
    assert.equal(outbox().length, 13);
  });

  await tt.test("Check 7: moving Lee's Monday closing shift to 15:00 emails Lee the before and after times", async () => {
    const r = await rosa.post('/shifts/shf_next_closing_1', formOf('shf_next_closing_1', { start_time: '15:00' }));
    assert.equal(r.status, 200);
    assert.equal(flashOf(r.text), 'Shift saved. Emailed Lee the change.');
    const mail = outbox("kind = 'shift_changed'");
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to_email, 'lee@harborcafe.example');
    assert.equal(mail[0].subject, 'Your shift on Mon Oct 19 changed');
    assert.ok(mail[0].body.includes('Before: Mon Oct 19, 14:00 to 22:00, Barista'));
    assert.ok(mail[0].body.includes('After: Mon Oct 19, 15:00 to 22:00, Barista'));
    const text = textOf((await rosa.get('/schedule?week=2026-10-19')).text);
    assert.ok(text.includes('Week total: 191 hours'));
  });
});

test('staff cannot reach manager schedule routes; draft weeks stay invisible', async () => {
  await reset();
  const ben = await signedIn('ben@harborcafe.example');
  for (const path of ['/shifts/shf_next_opening_1', '/shifts/new?week=2026-10-19', '/events']) {
    assert.equal((await ben.get(path)).status, 403, path);
  }
  for (const [path, form] of [['/shifts/shf_next_opening_1', formOf('shf_next_opening_1', { person_id: 'per_jo' })], ['/shifts/shf_next_opening_1/open', {}], ['/shifts/shf_next_opening_1/delete', {}], ['/weeks/wk_next/publish', {}], ['/weeks', { week_start: '2026-10-26', mode: 'copy' }], ['/shifts', { week_id: 'wk_next' }]]) {
    assert.equal((await ben.post(path, form)).status, 403, path);
  }
  assert.equal(shift('shf_next_opening_1').person_id, 'per_ben');
  assert.equal(t.db.prepare("SELECT status FROM week WHERE id = 'wk_next'").get().status, 'draft');
  // The current (published) week is visible; the draft is not
  const cur = await ben.get('/schedule');
  assert.equal(cur.status, 200);
  assert.ok(textOf(cur.text).includes('Week of Oct 12'));
  assert.ok(!/\$\d/.test(cur.text));
  assert.equal((await ben.get('/schedule?week=2026-10-19')).status, 404);
});

test('adding shifts: from a template or blank, shape rules (R1), overlap, midnight and exact limits', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  // Template prefill
  const page = await rosa.get('/shifts/new?week=2026-10-19&date=2026-10-24&template=tpl_weekend');
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<option value="08:00" selected>'));
  assert.ok(page.text.includes('<option value="16:00" selected>'));

  const base = { week_id: 'wk_next', date: '2026-10-25', position_id: 'pos_barista', start_time: '08:00', end_time: '16:00', person_id: '', note: '' };
  // Too short, too long, off-step
  let r = await rosa.post('/shifts', { ...base, end_time: '09:00' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('A shift lasts 2 to 12 hours; this one would be 1 hours.'));
  r = await rosa.post('/shifts', { ...base, start_time: '06:00', end_time: '18:15' });
  assert.equal(r.status, 422);
  r = await rosa.post('/shifts', { ...base, start_time: '08:10' });
  assert.equal(r.status, 422);
  r = await rosa.post('/shifts', { ...base, date: '2026-10-26' });
  assert.equal(r.status, 422);

  // Overlap is a hard conflict: Jo already works Sunday 08:00 to 16:00
  r = await rosa.post('/shifts', { ...base, person_id: 'per_jo', start_time: '12:00', end_time: '18:00' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Jo already has a shift that overlaps: Sun Oct 25, 08:00 to 16:00, Barista.'));

  // A shift that crosses midnight counts for the day it starts: Sunday 22:00 to Monday 06:00, open
  r = await rosa.post('/shifts', { ...base, start_time: '22:00', end_time: '06:00' });
  assert.equal(r.status, 200);
  assert.equal(flashOf(r.text), 'Shift added.');
  const api = JSON.parse((await rosa.get('/api/schedule?week=2026-10-19')).text);
  const night = api.shifts.find((s) => s.start === '22:00');
  assert.equal(night.date, '2026-10-25');
  assert.equal(night.minutes, 480);
  assert.equal(api.days[6].minutes, 24 * 60);

  // Exactly 10 hours of rest is fine: Lee closes Tue 22:00; Wed 08:00 is 10 hours later
  const lee = { ...base, date: '2026-10-21', start_time: '08:00', end_time: '12:00', person_id: 'per_lee' };
  r = await rosa.post('/shifts', lee);
  assert.equal(r.status, 200, textOf(r.text).slice(0, 400));
  // Exactly the maximum is fine: Ben 32 + 3 = 35 hours
  r = await rosa.post('/shifts', { ...base, date: '2026-10-24', start_time: '08:00', end_time: '11:00', person_id: 'per_ben' });
  assert.equal(r.status, 200, 'exactly 35 hours is not over the maximum');
  // One more hour is
  r = await rosa.post('/shifts', { ...base, date: '2026-10-25', start_time: '17:00', end_time: '19:00', person_id: 'per_ben' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Ben would have 37 hours this week (35 maximum).'));
});

test('R2: a week with a warning lacking a note, or a hard conflict, cannot be published', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  // Availability changed after the shift was saved: Ben becomes unavailable on Monday mornings.
  t.db.prepare("INSERT INTO availability (id, person_id, weekday, start_time, end_time, note) VALUES ('avl_x', 'per_ben', 1, '05:00', '09:00', 'gym')").run();
  let grid = textOf((await rosa.get('/schedule?week=2026-10-19')).text);
  assert.ok(grid.includes('Needs note'));
  assert.ok(grid.includes('Ben is unavailable on Mondays from 05:00 to 09:00 (gym).'));
  let r = await rosa.post('/weeks/wk_next/publish');
  assert.equal(r.status, 422);
  let text = textOf(r.text);
  assert.ok(text.includes('The week was not published.'));
  assert.ok(text.includes('Ben Cho, Mon Oct 19, 06:00 to 14:00, Barista: Ben is unavailable on Mondays from 05:00 to 09:00 (gym). Add an override note or change the shift.'));
  assert.equal(t.db.prepare("SELECT status FROM week WHERE id = 'wk_next'").get().status, 'draft');
  assert.equal(outbox().length, 0);

  // Adding the override note fixes it
  r = await rosa.post('/shifts/shf_next_opening_1', formOf('shf_next_opening_1', { override_note: 'Ben agreed to skip the gym' }));
  assert.equal(r.status, 200);

  // A hard conflict blocks publishing (Sam deactivated directly in the database, bypassing R8)
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'per_sam'").run();
  r = await rosa.post('/weeks/wk_next/publish');
  assert.equal(r.status, 422);
  text = textOf(r.text);
  assert.ok(text.includes('Sam Okafor, Fri Oct 23, 14:00 to 22:00, Barista: Sam is inactive.'));
  assert.ok(text.includes('Conflict'));
  t.db.prepare("UPDATE person SET active = 1 WHERE id = 'per_sam'").run();
  r = await rosa.post('/weeks/wk_next/publish');
  assert.equal(r.status, 200);
  assert.equal(t.db.prepare("SELECT status FROM week WHERE id = 'wk_next'").get().status, 'published');
});

test('copy last week into a new draft; staff cannot see it', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  let page = await rosa.get('/schedule?week=2026-10-26');
  let text = textOf(page.text);
  assert.ok(text.includes('There is no schedule for the week of Oct 26 yet.'));
  assert.ok(text.includes('Copy last week (Oct 19, 24 shifts) into a new draft'));
  let r = await rosa.post('/weeks', { week_start: '2026-10-26', mode: 'copy' });
  assert.equal(r.status, 200);
  assert.equal(flashOf(r.text), 'Copied 24 shifts from the week of Oct 19 into a new draft.');
  const wk = t.db.prepare("SELECT * FROM week WHERE week_start = '2026-10-26'").get();
  assert.equal(wk.status, 'draft');
  const api = JSON.parse((await rosa.get('/api/schedule?week=2026-10-26')).text);
  assert.equal(api.shifts.length, 24);
  assert.equal(api.total_cost_cents, 379200);
  assert.ok(api.shifts.some((s) => s.date === '2026-10-26' && s.start === '06:00' && s.person === 'Ben Cho'));
  // Copying again is refused
  r = await rosa.post('/weeks', { week_start: '2026-10-26', mode: 'copy' });
  assert.ok(flashOf(r.text).includes('already has shifts'));
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM shift WHERE week_id = ?').get(wk.id).n, 24);
  // Staff cannot see the draft
  const ben = await signedIn('ben@harborcafe.example');
  assert.equal((await ben.get('/schedule?week=2026-10-26')).status, 404);
  assert.equal((await ben.get('/api/schedule?week=2026-10-26')).status, 404);

  // The copy can be copied again, across the daylight-saving change (Nov 1), keeping local times
  r = await rosa.post('/weeks', { week_start: '2026-11-02', mode: 'copy' });
  const nov = JSON.parse((await rosa.get('/api/schedule?week=2026-11-02')).text);
  assert.ok(nov.shifts.some((s) => s.date === '2026-11-02' && s.start === '06:00' && s.end === '14:00'));
  assert.equal(nov.total_minutes, 192 * 60);
  assert.equal(flashOf(r.text), 'Copied 24 shifts from the week of Oct 26 into a new draft.');
  // A blank draft
  r = await rosa.post('/weeks', { week_start: '2026-11-16', mode: 'blank' });
  assert.equal(flashOf(r.text), 'Started a blank draft for the week of Nov 16.');
  page = await rosa.get('/schedule?week=2026-11-16');
  assert.ok(textOf(page.text).includes('The week of Nov 16 has no shifts yet.'));
});

test('copy opens shifts whose person has a hard conflict in the new week', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  t.db.prepare("INSERT INTO time_off (id, person_id, start_date, end_date, status) VALUES ('tof_y', 'per_ben', '2026-10-26', '2026-10-26', 'approved')").run();
  const r = await rosa.post('/weeks', { week_start: '2026-10-26', mode: 'copy' });
  const msg = flashOf(r.text);
  assert.ok(msg.startsWith('Copied 24 shifts from the week of Oct 19 into a new draft. 1 left open because of a conflict: Ben Cho, Mon Oct 26: Ben has approved time off Oct 26.'), msg);
  const api = JSON.parse((await rosa.get('/api/schedule?week=2026-10-26')).text);
  assert.equal(api.shifts.filter((s) => !s.person_id).length, 2);
});

test('published changes: reassigning emails both people; a pending swap is cancelled and both told; opening announces', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  // The current week (published) has Jo's Saturday shift with a swap waiting for Lee.
  let r = await rosa.post('/shifts/shf_cur_weekend_6', formOf('shf_cur_weekend_6', { person_id: 'per_ana' }));
  assert.equal(r.status, 200);
  assert.equal(flashOf(r.text), 'Shift saved. Emailed Jo and Ana the change. 1 pending request was cancelled and the people told.');
  assert.equal(t.db.prepare("SELECT status FROM shift_request WHERE id = 'req_seed_swap'").get().status, 'cancelled');
  const changed = outbox("kind = 'shift_changed'");
  assert.deepEqual(changed.map((n) => n.to_email), ['jo@harborcafe.example', 'ana@harborcafe.example']);
  assert.ok(changed.every((n) => n.subject === 'Your shift on Sat Oct 17 changed'));
  assert.ok(changed[0].body.includes("After: No longer your shift (now Ana Lima's)"));
  const cancelled = outbox("kind = 'request_cancelled'");
  assert.deepEqual(cancelled.map((n) => [n.to_email, n.subject]), [
    ['jo@harborcafe.example', 'Cancelled: your swap for Sat Oct 17'],
    ['lee@harborcafe.example', "Cancelled: Jo Park's swap for Sat Oct 17"],
  ]);
  // Opening a published shift tells the person and announces it to the other eligible people
  r = await rosa.post('/shifts/shf_cur_weekend_6/open');
  assert.equal(r.status, 200);
  const ann = outbox("kind = 'open_shift'");
  assert.deepEqual(ann.map((n) => n.to_email).sort(), ['ben', 'jo', 'lee', 'sam'].map((k) => `${k}@harborcafe.example`));
  assert.equal(outbox("kind = 'shift_changed'").length, 3);
  // Shifts with request history cannot be deleted
  r = await rosa.post('/shifts/shf_cur_weekend_6/delete');
  assert.ok(flashOf(r.text).includes('cannot be deleted'));
  // A draft shift can be deleted without emails
  r = await rosa.post('/shifts/shf_next_lead_1/delete');
  assert.equal(flashOf(r.text), 'Shift deleted.');
  assert.equal(shift('shf_next_lead_1'), undefined);
  assert.equal(events('shift.deleted').length, 1);
});

test('with dates relative to a real today (Sat Nov 7, 2026) the checks read the same, with shifted dates', async () => {
  const app = await startApp({ realNow: () => new Date('2026-11-07T15:00:00Z') });
  try {
    const c = client(app.base);
    await c.signIn('rosa@harborcafe.example');
    const home = textOf((await c.get('/')).text);
    assert.ok(home.includes('Week of Nov 9 Draft'));
    assert.ok(home.includes('Week total: 192 hours, $3,792.00 labor'));
    const s = (id) => app.db.prepare('SELECT * FROM shift WHERE id = ?').get(id);
    const form = (id, changes) => {
      const x = s(id);
      const a = toLocal(new Date(x.starts_at), NY);
      const b = toLocal(new Date(x.ends_at), NY);
      return { date: a.date, position_id: x.position_id, start_time: a.time, end_time: b.time, person_id: x.person_id || '', note: '', ...changes };
    };
    let r = await c.post('/shifts/shf_next_opening_2', form('shf_next_opening_2', { person_id: 'per_jo' }));
    assert.ok(textOf(r.text).includes('Jo is unavailable on Tuesdays (classes).'));
    r = await c.post('/shifts/shf_next_opening_5', form('shf_next_opening_5', { person_id: 'per_ana' }));
    assert.ok(textOf(r.text).includes("Only 8 hours of rest after Thursday's shift (10 hours minimum)."));
    r = await c.post('/shifts/shf_next_weekend_6', form('shf_next_weekend_6', { person_id: 'per_ben' }));
    assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
    r = await c.post('/shifts/shf_next_kitchen_6', form('shf_next_kitchen_6', { person_id: 'per_kai' }));
    assert.ok(textOf(r.text).includes('Kai has approved time off Nov 14 to 15.'));
    r = await c.post('/weeks/wk_next/publish');
    assert.equal(flashOf(r.text), 'Published the week of Nov 9. Emailed 8 people their shifts and announced 1 open shift (5 emails).');
    r = await c.post('/shifts/shf_next_closing_1', form('shf_next_closing_1', { start_time: '15:00' }));
    const mail = app.db.prepare("SELECT * FROM notification WHERE kind = 'shift_changed'").get();
    assert.equal(mail.subject, 'Your shift on Mon Nov 9 changed');
  } finally {
    await app.stop();
  }
});
