// Phase 3: My shifts, Requests, claims, swaps and drops (section 7).
// The acceptance checks continue from the end of the Phase 2 checks on the
// same data (no reset in between), so this file replays the Phase 2 checks
// first, with the spec's own dates (today = Oct 15, 2026, clock Thu 09:00).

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
const req = (id) => t.db.prepare('SELECT * FROM shift_request WHERE id = ?').get(id);
const formOf = (id, changes = {}) => {
  const s = shift(id);
  const a = toLocal(new Date(s.starts_at), NY);
  const b = toLocal(new Date(s.ends_at), NY);
  return { date: a.date, position_id: s.position_id, start_time: a.time, end_time: b.time, person_id: s.person_id || '', note: s.note || '', ...changes };
};
const outbox = (where = '1=1', ...args) => t.db.prepare(`SELECT * FROM notification WHERE ${where} ORDER BY rowid`).all(...args);
const lastId = () => t.db.prepare('SELECT max(rowid) n FROM notification').get().n || 0;
const since = (n) => t.db.prepare('SELECT * FROM notification WHERE rowid > ? ORDER BY rowid').all(n);
const em = (k) => `${k}@harborcafe.example`;

// The Phase 2 checks, as clicked through in a browser (ends with the week of
// Oct 19 published and Lee's Monday closing moved to 15:00).
async function phase2Checks(rosa) {
  let r = await rosa.post('/shifts/shf_next_opening_2', formOf('shf_next_opening_2', { person_id: 'per_jo' }));
  assert.ok(textOf(r.text).includes('Jo is unavailable on Tuesdays (classes).'));
  r = await rosa.post('/shifts/shf_next_opening_5', formOf('shf_next_opening_5', { person_id: 'per_ana' }));
  assert.ok(textOf(r.text).includes("Only 8 hours of rest after Thursday's shift (10 hours minimum)."));
  r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben' }));
  assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
  r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben', override_note: 'Covering this week' }));
  assert.equal(shift('shf_next_weekend_6').person_id, 'per_ben');
  r = await rosa.post('/shifts/shf_next_weekend_6/open');
  assert.equal(shift('shf_next_weekend_6').person_id, null);
  r = await rosa.post('/shifts/shf_next_kitchen_6', formOf('shf_next_kitchen_6', { person_id: 'per_kai' }));
  assert.ok(textOf(r.text).includes('Kai has approved time off Oct 24 to 25.'));
  r = await rosa.post('/shifts/shf_next_kitchen_3', formOf('shf_next_kitchen_3', { person_id: 'per_lee' }));
  assert.ok(textOf(r.text).includes("Lee isn't set up for Kitchen."));
  r = await rosa.post('/weeks/wk_next/publish');
  assert.equal(flashOf(r.text), 'Published the week of Oct 19. Emailed 8 people their shifts and announced 1 open shift (5 emails).');
  r = await rosa.post('/shifts/shf_next_closing_1', formOf('shf_next_closing_1', { start_time: '15:00' }));
  assert.equal(flashOf(r.text), 'Shift saved. Emailed Lee the change.');
}

test('Phase 3 acceptance checks, continuing from the end of the Phase 2 checks', async (tt) => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  await phase2Checks(rosa);

  await tt.test("Check 1: Lee sees Jo's swap for Sat Oct 17, accepts it, Rosa approves; the shift moves to Lee and both are emailed", async () => {
    const lee = await signedIn('lee@harborcafe.example');
    const home = await lee.get('/');
    assert.equal(home.status, 200);
    let text = textOf(home.text);
    assert.ok(text.includes('My shifts'));
    assert.ok(text.includes('Waiting for you'));
    assert.ok(text.includes('Jo Park asked you to take their shift: Sat Oct 17 · Barista 08:00 to 16:00'), text);
    // Not yet in Rosa's Requests (it is waiting for Lee)
    let reqs = textOf((await rosa.get('/requests')).text);
    assert.ok(reqs.includes('Swaps waiting for the other person Swap Jo Park asked Lee Grant to take their shift'));

    let r = await lee.post('/requests/req_seed_swap/accept', { back: '/' });
    assert.equal(r.status, 200);
    assert.equal(flashOf(r.text), "You accepted Jo Park's swap. It is now waiting for a manager.");
    assert.equal(req('req_seed_swap').status, 'pending_manager');
    text = textOf(r.text);
    assert.ok(text.includes("Swap: you take Jo Park's shift Sat Oct 17, 08:00 to 16:00, Barista Waiting for a manager"));

    const page = await rosa.get('/requests');
    reqs = textOf(page.text);
    assert.ok(reqs.includes('Swap Jo Park swaps their shift to Lee Grant (Lee Grant accepted) Sat Oct 17, 08:00 to 16:00, Barista'), reqs);
    assert.ok(reqs.includes('No conflicts for Lee.'));
    assert.ok(page.text.includes('action="/requests/req_seed_swap/approve"'));
    assert.ok(textOf((await rosa.get('/schedule')).text).includes('Requests 1'));

    const mark = lastId();
    r = await rosa.post('/requests/req_seed_swap/approve', {});
    assert.equal(r.status, 200);
    assert.match(r.url, /\/requests$/);
    assert.equal(flashOf(r.text), 'Approved: the Sat Oct 17 Barista shift moved from Jo Park to Lee Grant. Both were emailed.');
    assert.equal(shift('shf_cur_weekend_6').person_id, 'per_lee');
    assert.equal(req('req_seed_swap').status, 'approved');
    assert.equal(req('req_seed_swap').decided_by, 'per_rosa');
    const mails = since(mark);
    assert.deepEqual(mails.map((n) => [n.to_email, n.subject]), [
      [em('jo'), 'Approved: your swap for Sat Oct 17'],
      [em('lee'), 'Approved: your swap for Sat Oct 17'],
    ]);
    assert.ok(mails.every((n) => n.status === 'logged'));
    // Lee's My shifts now lists the Saturday shift; Jo's no longer does
    assert.ok(textOf((await lee.get('/')).text).includes('Sat Oct 17 Barista 08:00 to 16:00'));
    const jo = await signedIn('jo@harborcafe.example');
    assert.ok(!textOf((await jo.get('/')).text).includes('Sat Oct 17 Barista'));
    // The event log has it
    assert.ok(textOf((await rosa.get('/events')).text).includes("approved Jo Park's swap: Sat Oct 17, 08:00 to 16:00, Barista moves to Lee Grant"));
  });

  await tt.test('Check 2: Ben claiming the open Saturday Oct 24 shift is refused with the weekly hours warning', async () => {
    const ben = await signedIn('ben@harborcafe.example');
    const home = await ben.get('/');
    assert.ok(textOf(home.text).includes('Open shifts you can claim Sat Oct 24 · Barista 08:00 to 16:00'));
    assert.ok(home.text.includes('value="shf_next_weekend_6"'));
    const r = await ben.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes("You can't claim this shift: Ben would have 40 hours this week (35 maximum)."));
    assert.equal(t.db.prepare("SELECT COUNT(*) n FROM shift_request WHERE kind = 'claim'").get().n, 0);
  });

  await tt.test('Check 3: Mia (Kitchen only) is not offered the Barista shift, and a direct claim is refused', async () => {
    const mia = await signedIn('mia@harborcafe.example');
    const home = await mia.get('/');
    assert.ok(!home.text.includes('shf_next_weekend_6'));
    assert.ok(!textOf(home.text).includes('Barista'));
    assert.ok(textOf(home.text).includes('No open shifts for your positions right now.'));
    const r = await mia.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
    assert.equal(r.status, 403);
    assert.ok(textOf(r.text).includes('You can only claim open shifts for positions you hold.'));
    assert.equal(t.db.prepare("SELECT COUNT(*) n FROM shift_request WHERE kind = 'claim'").get().n, 0);
  });

  await tt.test("Check 4: Lee claims, Ana's later claim is 2nd in line; approving Lee's declines Ana's with an email", async () => {
    const lee = await signedIn('lee@harborcafe.example');
    let r = await lee.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
    assert.equal(r.status, 200);
    assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 1st in line.');
    let reqs = textOf((await rosa.get('/requests')).text);
    assert.ok(reqs.includes('Claim Lee Grant claims the open shift 1st in line Sat Oct 24, 08:00 to 16:00, Barista'), reqs);

    const ana = await signedIn('ana@harborcafe.example');
    r = await ana.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
    assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 2nd in line.');
    assert.ok(textOf(r.text).includes('You claimed this shift: Waiting for a manager 2nd in line'));
    // Claiming twice is refused
    const again = await ana.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
    assert.equal(again.status, 409);

    const page = await rosa.get('/requests');
    reqs = textOf(page.text);
    assert.ok(reqs.includes('Claim Ana Lima claims the open shift 2nd in line Sat Oct 24, 08:00 to 16:00, Barista'));
    assert.ok(reqs.indexOf('Lee Grant claims') < reqs.indexOf('Ana Lima claims'), 'oldest first');
    const leeClaim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim' AND requested_by = 'per_lee'").get();
    const anaClaim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim' AND requested_by = 'per_ana'").get();

    const mark = lastId();
    r = await rosa.post(`/requests/${leeClaim.id}/approve`, {});
    assert.equal(flashOf(r.text), 'Approved: Lee Grant now works the Sat Oct 24 Barista shift. Declined the other claim (Ana Lima) and emailed them.');
    assert.equal(shift('shf_next_weekend_6').person_id, 'per_lee');
    assert.equal(req(leeClaim.id).status, 'approved');
    assert.equal(req(anaClaim.id).status, 'declined');
    assert.deepEqual(since(mark).map((n) => [n.to_email, n.subject]), [
      [em('lee'), 'Approved: your claim for Sat Oct 24'],
      [em('ana'), 'Declined: your claim for Sat Oct 24'],
    ]);
    assert.ok(since(mark)[1].body.includes('The shift went to Lee Grant.'));
  });

  await tt.test('Check 5: Ana drops her Wednesday Oct 21 shift with a reason; after approval it is open and announced to the baristas', async () => {
    const ana = await signedIn('ana@harborcafe.example');
    // A reason is required
    let r = await ana.post('/my/drops', { shift_id: 'shf_next_closing_3', reason: '  ' });
    assert.equal(r.status, 422);
    assert.ok(textOf(r.text).includes('Give a reason for dropping the shift.'));
    r = await ana.post('/my/drops', { shift_id: 'shf_next_closing_3', reason: 'Family wedding', back: '/' });
    assert.equal(flashOf(r.text), 'Drop request sent to a manager.');
    assert.ok(textOf(r.text).includes('Drop requested (Family wedding): Waiting for a manager'));
    const drop = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'drop'").get();
    assert.equal(drop.status, 'pending_manager');
    assert.equal(drop.reason, 'Family wedding');
    // Only one pending swap or drop per shift
    r = await ana.post('/my/swaps', { shift_id: 'shf_next_closing_3', target_person_id: 'per_ben' });
    assert.equal(r.status, 409);

    const reqs = textOf((await rosa.get('/requests')).text);
    assert.ok(reqs.includes('Drop Ana Lima asks to drop the shift. Reason: “Family wedding” Wed Oct 21, 14:00 to 22:00, Barista'));
    const mark = lastId();
    r = await rosa.post(`/requests/${drop.id}/approve`, {});
    assert.equal(flashOf(r.text), "Approved: Ana Lima's Wed Oct 21 Barista shift is now open and was announced to 4 eligible people.");
    assert.equal(shift('shf_next_closing_3').person_id, null);
    const mails = since(mark);
    assert.deepEqual(mails[0] && [mails[0].to_email, mails[0].subject], [em('ana'), 'Approved: your drop for Wed Oct 21']);
    const ann = mails.filter((n) => n.kind === 'open_shift');
    assert.deepEqual(ann.map((n) => n.to_email).sort(), ['ben', 'jo', 'lee', 'sam'].map(em));
    assert.ok(ann.every((n) => n.subject === 'Open shift: Barista, Wed Oct 21, 14:00 to 22:00'));
    // It is offered to the baristas on My shifts
    const ben = await signedIn('ben@harborcafe.example');
    assert.ok(textOf((await ben.get('/')).text).includes('Wed Oct 21 · Barista 14:00 to 22:00'));
    // The manager grid shows it in the open row
    const grid = textOf((await rosa.get('/schedule?week=2026-10-19')).text);
    assert.match(grid, /Open shifts 1 .*Barista 14:00–22:00/);
  });

  await tt.test('Check 6: Rosa copies Oct 19 into a draft for Oct 26; Ben cannot see that week or its shifts', async () => {
    let r = await rosa.post('/weeks', { week_start: '2026-10-26', mode: 'copy' });
    assert.equal(flashOf(r.text), 'Copied 24 shifts from the week of Oct 19 into a new draft.');
    const wk = t.db.prepare("SELECT * FROM week WHERE week_start = '2026-10-26'").get();
    assert.equal(wk.status, 'draft');
    const draftShifts = t.db.prepare('SELECT * FROM shift WHERE week_id = ?').all(wk.id);
    const benShift = draftShifts.find((s) => s.person_id === 'per_ben');
    const openShift = draftShifts.find((s) => !s.person_id);
    assert.ok(benShift && openShift);

    const ben = await signedIn('ben@harborcafe.example');
    assert.equal((await ben.get('/schedule?week=2026-10-26')).status, 404);
    assert.equal((await ben.get('/api/schedule?week=2026-10-26')).status, 404);
    assert.equal((await ben.get(`/shifts/${benShift.id}`)).status, 403);
    const home = await ben.get('/');
    assert.ok(!home.text.includes(benShift.id) && !home.text.includes(openShift.id));
    assert.ok(!textOf(home.text).includes('Oct 26') && !textOf(home.text).includes('Oct 28'));
    r = await ben.post('/my/claims', { shift_id: openShift.id });
    assert.equal(r.status, 404);
    r = await ben.post('/my/drops', { shift_id: benShift.id, reason: 'test' });
    assert.equal(r.status, 404);
    r = await ben.post('/my/swaps', { shift_id: benShift.id, target_person_id: 'per_jo' });
    assert.equal(r.status, 404);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM shift_request r JOIN shift s ON s.id = r.shift_id WHERE s.week_id = ?').get(wk.id).n, 0);
  });
});

test('swap flow: request emails the target; target declines; cancel; one pending per shift; eligibility', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  await rosa.post('/weeks/wk_next/publish');
  const ben = await signedIn('ben@harborcafe.example');
  const mark = lastId();
  // Target must be eligible: Mia doesn't work Barista; Ben can't pick himself
  let r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_1', target_person_id: 'per_mia' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Choose a colleague who works Barista.'));
  r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_1', target_person_id: 'per_ben' });
  assert.equal(r.status, 422);
  // Only the shift's person can ask
  r = await ben.post('/my/swaps', { shift_id: 'shf_next_closing_1', target_person_id: 'per_jo' });
  assert.equal(r.status, 403);
  // Kitchen shifts are invisible to Ben (R3)
  r = await ben.post('/my/drops', { shift_id: 'shf_next_kitchen_1', reason: 'x' });
  assert.equal(r.status, 404);

  r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_1', target_person_id: 'per_sam', back: '/' });
  assert.equal(flashOf(r.text), 'Swap request sent to Sam Okafor. If Sam accepts, a manager approves it.');
  assert.ok(textOf(r.text).includes('Swap with Sam Okafor : Waiting for Sam Okafor to accept'));
  const swap = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'swap' AND requested_by = 'per_ben'").get();
  assert.equal(swap.status, 'pending_target');
  assert.deepEqual(since(mark).map((n) => [n.to_email, n.subject, n.kind]), [[em('sam'), 'Ben Cho asked you to take their shift on Mon Oct 19', 'swap_requested']]);
  // A second swap or a drop on the same shift is refused
  r = await ben.post('/my/drops', { shift_id: 'shf_next_opening_1', reason: 'Sick' });
  assert.equal(r.status, 409);
  assert.ok(textOf(r.text).includes('This shift already has a pending swap. Cancel it first.'));
  // Someone else can't accept or decline it, and Rosa can't approve it before Sam accepts
  const jo = await signedIn('jo@harborcafe.example');
  assert.equal((await jo.post(`/requests/${swap.id}/accept`)).status, 404);
  assert.equal((await jo.post(`/requests/${swap.id}/decline`)).status, 404);
  assert.equal((await ben.post(`/requests/${swap.id}/decline`)).status, 403);
  r = await rosa.post(`/requests/${swap.id}/approve`, {});
  assert.equal(r.status, 409);
  assert.ok(textOf(r.text).includes('That swap is still waiting for the other person to accept it.'));

  // Sam declines: Ben is emailed, nothing changes
  const sam = await signedIn('sam@harborcafe.example');
  assert.ok(textOf((await sam.get('/')).text).includes('Ben Cho asked you to take their shift: Mon Oct 19 · Barista 06:00 to 14:00'));
  const m2 = lastId();
  r = await sam.post(`/requests/${swap.id}/decline`, { back: '/' });
  assert.equal(flashOf(r.text), "Declined Ben Cho's swap. Emailed Ben Cho.");
  assert.equal(req(swap.id).status, 'declined');
  assert.equal(req(swap.id).decided_by, 'per_sam');
  assert.equal(shift('shf_next_opening_1').person_id, 'per_ben');
  assert.deepEqual(since(m2).map((n) => [n.to_email, n.subject]), [[em('ben'), 'Declined: your swap for Mon Oct 19']]);

  // Ask Jo, then cancel: Jo is told, nothing changes
  r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_1', target_person_id: 'per_jo' });
  const swap2 = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'swap' AND requested_by = 'per_ben' AND status = 'pending_target'").get();
  const m3 = lastId();
  r = await ben.post(`/requests/${swap2.id}/cancel`, { back: '/' });
  assert.equal(flashOf(r.text), 'Your swap request was cancelled.');
  assert.equal(req(swap2.id).status, 'cancelled');
  assert.deepEqual(since(m3).map((n) => [n.to_email, n.subject]), [[em('jo'), "Cancelled: Ben Cho's swap for Mon Oct 19"]]);
  // Cancelling again is refused
  assert.equal((await ben.post(`/requests/${swap2.id}/cancel`)).status, 409);

  // Jo can't accept a swap that would give her a warning: Tuesday (classes)
  r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_2', target_person_id: 'per_jo' });
  const swap3 = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'swap' AND requested_by = 'per_ben' AND status = 'pending_target'").get();
  r = await jo.post(`/requests/${swap3.id}/accept`, {});
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes("You can't take this shift: Jo is unavailable on Tuesdays (classes)."));
  assert.equal(req(swap3.id).status, 'pending_target');
  // A manager can decline a swap waiting for the target: both are emailed
  const m4 = lastId();
  r = await rosa.post(`/requests/${swap3.id}/decline`, { back: '/requests' });
  assert.match(r.url, /\/requests$/);
  assert.equal(flashOf(r.text), "Declined Ben Cho's swap. Emailed Ben Cho and Jo Park.");
  assert.deepEqual(since(m4).map((n) => [n.to_email, n.subject]), [[em('ben'), 'Declined: your swap for Tue Oct 20'], [em('jo'), 'Declined: your swap for Tue Oct 20']]);
  // Staff can't approve
  assert.equal((await ben.post(`/requests/${swap3.id}/approve`)).status, 403);
  assert.equal((await ben.get('/requests')).status, 403);
});

test('requests on shifts that have started are refused; manager approval with a warning needs an override note', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  await rosa.post('/weeks/wk_next/publish');
  // Ben claims nothing yet. Sam claims the open Saturday (Sam: Fri closing ends 22:00, Sat 08:00 = 10 hours: fine)
  const sam = await signedIn('sam@harborcafe.example');
  let r = await sam.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
  assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 1st in line.');
  const claim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim'").get();
  // Later, Sam becomes unavailable on Saturday mornings: the approval now shows a warning
  await sam.post('/availability', { weekday: '6', start_time: '06:00', end_time: '09:00', note: 'gym' });
  let page = textOf((await rosa.get('/requests')).text);
  assert.ok(page.includes('Warning (needs your override note to approve): Sam is unavailable on Saturdays from 06:00 to 09:00 (gym).'));
  r = await rosa.post(`/requests/${claim.id}/approve`, {});
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Not approved yet: Sam is unavailable on Saturdays from 06:00 to 09:00 (gym). Add an override note'));
  assert.equal(req(claim.id).status, 'pending_manager');
  r = await rosa.post(`/requests/${claim.id}/approve`, { override_note: 'Sam said gym can move' });
  assert.equal(r.status, 200);
  assert.equal(shift('shf_next_weekend_6').person_id, 'per_sam');
  assert.equal(shift('shf_next_weekend_6').override_note, 'Sam said gym can move');
  const ev = t.db.prepare("SELECT * FROM event WHERE type = 'request.approved' ORDER BY rowid DESC").get();
  assert.equal(JSON.parse(ev.data).override_note, 'Sam said gym can move');
  // Staff never see the override note
  assert.ok(!(await sam.get('/')).text.includes('gym can move'));

  // Hard conflicts block approval: Lee claims a shift, then gets an overlapping one
  r = await rosa.post('/shifts', { week_id: 'wk_next', date: '2026-10-25', position_id: 'pos_barista', start_time: '16:00', end_time: '22:00', person_id: '', note: '' });
  const extra = t.db.prepare("SELECT * FROM shift WHERE week_id = 'wk_next' AND person_id IS NULL").get();
  const lee = await signedIn('lee@harborcafe.example');
  await lee.post('/my/claims', { shift_id: extra.id });
  const leeClaim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim' AND requested_by = 'per_lee'").get();
  await rosa.post('/shifts', { week_id: 'wk_next', date: '2026-10-25', position_id: 'pos_barista', start_time: '17:00', end_time: '21:00', person_id: 'per_lee', note: '' });
  page = textOf((await rosa.get('/requests')).text);
  assert.ok(page.includes('Refused (hard conflict): Lee already has a shift that overlaps: Sun Oct 25, 17:00 to 21:00, Barista.'));
  r = await rosa.post(`/requests/${leeClaim.id}/approve`, { override_note: 'trying anyway' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Not approved: Lee already has a shift that overlaps'));
  assert.equal(shift(extra.id).person_id, null);
  // A manager edit of a shift with pending claims cancels them and tells the claimant
  const m = lastId();
  await rosa.post(`/shifts/${extra.id}`, formOf(extra.id, { start_time: '15:00' }));
  assert.equal(req(leeClaim.id).status, 'cancelled');
  assert.ok(since(m).some((n) => n.to_email === em('lee') && n.subject === 'Cancelled: your claim for Sun Oct 25'));

  // Move the clock to Monday Oct 19 07:00: Ben's opening (06:00) has started
  await rosa.post('/dev/clock', { amount: String(3 * 24 + 22), unit: 'hours' });
  const ben = await signedIn('ben@harborcafe.example');
  const home = textOf((await ben.get('/')).text);
  assert.ok(home.includes("This shift has started, so it can't be swapped or dropped."));
  r = await ben.post('/my/drops', { shift_id: 'shf_next_opening_1', reason: 'Sick' });
  assert.equal(r.status, 409);
  assert.ok(textOf(r.text).includes("That shift has already started, so it can't be dropped."));
  r = await ben.post('/my/swaps', { shift_id: 'shf_next_opening_1', target_person_id: 'per_jo' });
  assert.equal(r.status, 409);
  // Tuesday's has not
  r = await ben.post('/my/drops', { shift_id: 'shf_next_opening_2', reason: 'Sick' });
  assert.equal(r.status, 200);
});

test('R3 on My shifts: names and times only, no wages, costs or other people\'s requests; claims ordered and cancellable', async () => {
  await reset();
  const rosa = await signedIn('rosa@harborcafe.example');
  await rosa.post('/weeks/wk_next/publish');
  const jo = await signedIn('jo@harborcafe.example');
  const page = await jo.get('/');
  assert.equal(page.status, 200);
  assert.ok(!/\$\d/.test(page.text));
  assert.ok(!/wage|cost/i.test(textOf(page.text)));
  // Jo sees her own pending swap to Lee
  assert.ok(textOf(page.text).includes('Swap with Lee Grant : Waiting for Lee Grant to accept'));
  // Jo is unavailable on Tuesdays but Saturday is fine: she can claim; Ben can't see Jo's requests
  const ben = await signedIn('ben@harborcafe.example');
  assert.ok(!textOf((await ben.get('/')).text).includes('Swap with Lee'));
  let r = await jo.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
  // Jo works Sunday 08:00 and Friday opening 06:00 to 14:00: Saturday 08:00 to 16:00 leaves 16 hours before Sunday; fine
  assert.equal(r.status, 200, textOf(r.text).slice(0, 300));
  const sam = await signedIn('sam@harborcafe.example');
  r = await sam.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
  assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 2nd in line.');
  // Jo cancels; Sam moves up to 1st in line
  const joClaim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim' AND requested_by = 'per_jo'").get();
  r = await jo.post(`/requests/${joClaim.id}/cancel`, { back: '/' });
  assert.equal(req(joClaim.id).status, 'cancelled');
  assert.ok(textOf((await sam.get('/')).text).includes('1st in line'));
  // Managers can use My shifts too; the nav shows Requests with a count
  const mine = await rosa.get('/my-shifts');
  assert.equal(mine.status, 200);
  assert.ok(textOf(mine.text).includes('Mon Oct 19 Shift lead 10:00 to 18:00'));
  assert.ok(textOf(mine.text).includes('Requests 1'));
  // The requests list shows time-off requests too, with their conflict check, and deciding returns there
  await ben.post('/time-off', { start_date: '2026-10-21', end_date: '2026-10-21', reason: 'Dentist' });
  const tof = t.db.prepare("SELECT * FROM time_off WHERE status = 'requested'").get();
  let reqs = textOf((await rosa.get('/requests')).text);
  assert.ok(reqs.includes('Time off Ben Cho asks for time off Wed Oct 21 (Dentist)'));
  assert.ok(reqs.includes('Ben has 1 shift on Oct 21. Reassign it first.'));
  assert.ok(reqs.indexOf('Sam Okafor claims') < reqs.indexOf('Ben Cho asks for time off'), 'oldest first');
  r = await rosa.post(`/time-off/${tof.id}/decline`, { back: '/requests' });
  assert.match(r.url, /\/requests$/);
  reqs = textOf(r.text);
  assert.ok(!reqs.includes('Ben Cho asks for time off'));
});

test('with dates relative to a real today (Sat Nov 7, 2026) the Phase 3 flow reads the same, with shifted dates', async () => {
  const app = await startApp({ realNow: () => new Date('2026-11-07T15:00:00Z') });
  try {
    const rosa = client(app.base);
    await rosa.signIn('rosa@harborcafe.example');
    await rosa.post('/weeks/wk_next/publish');
    const lee = client(app.base);
    await lee.signIn('lee@harborcafe.example');
    assert.ok(textOf((await lee.get('/')).text).includes('Jo Park asked you to take their shift: Sat Nov 7 · Barista 08:00 to 16:00'));
    await lee.post('/requests/req_seed_swap/accept');
    let r = await rosa.post('/requests/req_seed_swap/approve', {});
    assert.equal(flashOf(r.text), 'Approved: the Sat Nov 7 Barista shift moved from Jo Park to Lee Grant. Both were emailed.');
    const subjects = app.db.prepare("SELECT subject FROM notification WHERE kind = 'request_decided'").all().map((n) => n.subject);
    assert.deepEqual(subjects, ['Approved: your swap for Sat Nov 7', 'Approved: your swap for Sat Nov 7']);
    const ben = client(app.base);
    await ben.signIn('ben@harborcafe.example');
    r = await ben.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
    assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
  } finally {
    await app.stop();
  }
});
