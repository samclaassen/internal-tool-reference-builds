// Replays of earlier phases' acceptance checks, as clicked through in a
// browser, so later phases can continue from the same data (section 15:
// Phase 3 continues from the end of Phase 2, Phase 4 from the end of Phase 3).
// Spec dates: today Oct 15, 2026; published week Oct 12; draft week Oct 19.

import assert from 'node:assert/strict';
import { client, textOf, flashOf } from './helpers.js';
import { toLocal } from '../src/time.js';

const NY = 'America/New_York';

export function flowKit(t) {
  const shift = (id) => t.db.prepare('SELECT * FROM shift WHERE id = ?').get(id);
  const formOf = (id, changes = {}) => {
    const s = shift(id);
    const a = toLocal(new Date(s.starts_at), NY);
    const b = toLocal(new Date(s.ends_at), NY);
    return { date: a.date, position_id: s.position_id, start_time: a.time, end_time: b.time, person_id: s.person_id || '', note: s.note || '', ...changes };
  };
  const signedIn = async (email) => {
    const c = client(t.base);
    const r = await c.signIn(email);
    assert.equal(r.status, 200, `sign in as ${email}`);
    return c;
  };
  const reset = async () => {
    const r = await client(t.base).post('/dev/reset', { back: '/signin' });
    assert.equal(r.status, 200);
  };
  return { shift, formOf, signedIn, reset };
}

// Phase 2 checks, from a fresh reset. Ends with the week of Oct 19 published
// and Lee's Monday closing shift moved to 15:00.
export async function phase2Checks(t, rosa) {
  const { shift, formOf } = flowKit(t);
  let r = await rosa.post('/shifts/shf_next_opening_2', formOf('shf_next_opening_2', { person_id: 'per_jo' }));
  assert.ok(textOf(r.text).includes('Jo is unavailable on Tuesdays (classes).'));
  r = await rosa.post('/shifts/shf_next_opening_5', formOf('shf_next_opening_5', { person_id: 'per_ana' }));
  assert.ok(textOf(r.text).includes("Only 8 hours of rest after Thursday's shift (10 hours minimum)."));
  r = await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben' }));
  assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
  await rosa.post('/shifts/shf_next_weekend_6', formOf('shf_next_weekend_6', { person_id: 'per_ben', override_note: 'Covering this week' }));
  assert.equal(shift('shf_next_weekend_6').person_id, 'per_ben');
  await rosa.post('/shifts/shf_next_weekend_6/open');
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

// Phase 3 checks, continuing from phase2Checks. Ends with Lee holding Sat
// Oct 17 and Sat Oct 24, Ana's Wed Oct 21 shift open, and a draft week of
// Oct 26 copied from Oct 19.
export async function phase3Checks(t, rosa) {
  const { shift, signedIn } = flowKit(t);
  // 1. Lee accepts Jo's swap; Rosa approves.
  const lee = await signedIn('lee@harborcafe.example');
  let r = await lee.post('/requests/req_seed_swap/accept', { back: '/' });
  assert.equal(flashOf(r.text), "You accepted Jo Park's swap. It is now waiting for a manager.");
  r = await rosa.post('/requests/req_seed_swap/approve', {});
  assert.equal(shift('shf_cur_weekend_6').person_id, 'per_lee');
  // 2. Ben's claim of the open Saturday is refused.
  const ben = await signedIn('ben@harborcafe.example');
  r = await ben.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
  assert.equal(r.status, 422);
  assert.ok(textOf(r.text).includes('Ben would have 40 hours this week (35 maximum).'));
  // 3. Mia can't claim it.
  const mia = await signedIn('mia@harborcafe.example');
  r = await mia.post('/my/claims', { shift_id: 'shf_next_weekend_6' });
  assert.equal(r.status, 403);
  // 4. Lee claims, Ana is 2nd in line; Rosa approves Lee's.
  r = await lee.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
  assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 1st in line.');
  const ana = await signedIn('ana@harborcafe.example');
  r = await ana.post('/my/claims', { shift_id: 'shf_next_weekend_6', back: '/' });
  assert.equal(flashOf(r.text), 'Claim sent to a manager. You are 2nd in line.');
  const leeClaim = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'claim' AND requested_by = 'per_lee'").get();
  await rosa.post(`/requests/${leeClaim.id}/approve`, {});
  assert.equal(shift('shf_next_weekend_6').person_id, 'per_lee');
  // 5. Ana drops Wed Oct 21; Rosa approves; the shift is open.
  r = await ana.post('/my/drops', { shift_id: 'shf_next_closing_3', reason: 'Family wedding', back: '/' });
  assert.equal(flashOf(r.text), 'Drop request sent to a manager.');
  const drop = t.db.prepare("SELECT * FROM shift_request WHERE kind = 'drop'").get();
  r = await rosa.post(`/requests/${drop.id}/approve`, {});
  assert.equal(flashOf(r.text), "Approved: Ana Lima's Wed Oct 21 Barista shift is now open and was announced to 4 eligible people.");
  assert.equal(shift('shf_next_closing_3').person_id, null);
  // 6. Copy Oct 19 into a draft for Oct 26; Ben can't see it.
  r = await rosa.post('/weeks', { week_start: '2026-10-26', mode: 'copy' });
  assert.equal(flashOf(r.text), 'Copied 24 shifts from the week of Oct 19 into a new draft.');
  assert.equal((await ben.get('/schedule?week=2026-10-26')).status, 404);
}
