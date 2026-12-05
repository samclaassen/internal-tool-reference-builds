'use strict';
// Phase 3 end-to-end: the hourly job (R8 reminders, R9 summary), Cycles with
// activate, close with carry-forward (R7) and reopen, read-only closed cycles.
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, client, card, krRow, byId } = require('./helpers');
const { loadSeed } = require('../src/seed');
const T = require('../src/time');

const TZ = 'America/New_York';
const count = (db, sql, ...args) => db.prepare(sql).get(...args).n;

/** Load the seed as if today were Thursday, October 15, 2026 (the spec's examples). */
function seedOnThursday(app) {
  app.clock.setOffset(T.zonedToUtc('2026-10-15', '12:00', TZ).getTime() - Date.now());
  loadSeed(app.db, app.clock.now());
}

async function setClock(c, datetime) {
  const r = await c.post('/dev/clock/set', { datetime });
  assert.equal(r.status, 303);
}

function emails(db, kind) {
  return db.prepare('SELECT * FROM notification WHERE kind = ? ORDER BY rowid').all(kind);
}

test('Phase 3 acceptance checks', async (t) => {
  const { base, stop, app } = await start();
  t.after(stop);
  const db = app.db;
  seedOnThursday(app);
  const nora = client(base), ben = client(base), mia = client(base);
  await nora.signInAs('person_nora');
  await ben.signInAs('person_ben');
  await mia.signInAs('person_mia');

  await t.test('the development panel has the run-job control and next slot times', async () => {
    const home = await nora.get('/');
    assert.match(home.text, /Run hourly job now/);
    assert.match(home.text, /Set clock to next reminder time \(Mon, Oct 19, 2026, 09:00\)/);
    assert.match(home.text, /Set clock to next summary time \(Fri, Oct 16, 2026, 16:00\)/);
    assert.match(home.html, /<a href="\/cycles"[^>]*>Cycles<\/a>/);
  });

  await t.test('before Monday 09:00 the job sends nothing', async () => {
    await setClock(nora, '2026-10-19T08:59');
    const r = await nora.post('/dev/jobs/hourly');
    assert.equal(r.status, 303);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 0);
  });

  await t.test('Monday 09:00: Ben gets the partner page, Sam the help articles, one each, nobody else', async () => {
    await nora.post('/dev/clock/next', { slot: 'reminder' });
    assert.equal(T.formatDateTime(app.clock.now(), TZ), 'Mon, Oct 19, 2026, 09:00');
    const r = await nora.post('/dev/jobs/hourly');
    assert.equal(r.status, 303);
    const home = await nora.get('/');
    assert.match(home.text, /Reminders: 2 emails to Ben Ortiz, Sam Lee\./);
    assert.match(home.text, /Summary: not due \(Friday 16:00\)\./);
    const sent = emails(db, 'reminder');
    assert.deepEqual(sent.map((n) => n.to_email), ['ben@fernway.example', 'sam@fernway.example']);
    assert.equal(sent[0].subject, '1 key result needs a check-in');
    assert.match(sent[0].body, /Launch the partner program page \(Build a partner channel\): last check-in 13 days ago/);
    assert.doesNotMatch(sent[0].body, /Self-serve MRR/);
    assert.match(sent[1].body, /Publish 20 help articles \(Answer customers faster\): last check-in 12 days ago/);
    assert.ok(sent.every((n) => n.status === 'logged'), 'no provider configured, so emails are logged');
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 2);
    const outbox = await nora.get('/outbox');
    assert.match(outbox.text, /reminder ben@fernway\.example 1 key result needs a check-in/);
  });

  await t.test('running the job again sends nothing more', async () => {
    await nora.post('/dev/jobs/hourly');
    await setClock(nora, '2026-10-19T15:00');
    await nora.post('/dev/jobs/hourly');
    assert.match((await nora.get('/')).text, /Reminders: already sent today, nothing more sent\./);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 2);
    // Tuesday: not due.
    await setClock(nora, '2026-10-20T09:00');
    await nora.post('/dev/jobs/hourly');
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 2);
  });

  await t.test('Friday 16:00: Nora, Ben, Priya and Sam get one summary each listing Self-serve MRR behind pace and at risk', async () => {
    await nora.post('/dev/clock/next', { slot: 'summary' });
    assert.equal(T.formatDateTime(app.clock.now(), TZ), 'Fri, Oct 23, 2026, 16:00');
    await nora.post('/dev/jobs/hourly');
    const sent = emails(db, 'summary');
    assert.deepEqual(sent.map((n) => n.to_email), ['nora@fernway.example', 'ben@fernway.example', 'priya@fernway.example', 'sam@fernway.example']);
    for (const n of sent) {
      assert.equal(n.subject, 'Q4 2026, day 23 of 92: 1 key result behind pace, 2 at risk');
      assert.match(n.body, /Behind pace \(1\):\n- Grow self-serve MRR from \$40,000 to \$55,000 \(Grow revenue from self-serve customers, owner Ben Ortiz\): 3%/);
      assert.match(n.body, /At risk or off track \(2\):\n- Grow self-serve MRR from \$40,000 to \$55,000 .*At risk\n- Launch the partner program page .*At risk/);
      assert.match(n.body, /Overall progress: 41% \(the average of 5 objectives\)\./);
    }
    assert.match(sent[0].body, /Not checked in for 7 days \((\d+)\):/);
    assert.match(sent[0].body, /Launch the partner program page .*last check-in 17 days ago/);
    await nora.post('/dev/jobs/hourly');
    assert.equal(emails(db, 'summary').length, 4, 'safe to run twice');
    assert.equal(emails(db, 'reminder').length, 2);
  });

  await t.test('members cannot see or use Cycles, and direct requests are refused with 403', async () => {
    const page = await mia.get('/cycles');
    assert.equal(page.status, 403);
    assert.match(page.text, /Only an admin can manage cycles\./);
    assert.doesNotMatch((await mia.get('/')).html, /href="\/cycles"/);
    for (const [path, form] of [
      ['/cycles', { name: 'Q1 2027', starts_on: '2027-01-15', ends_on: '2027-04-14' }],
      ['/cycles/cycle_q4_2026/close', { carry_kr_partners_1: '1' }],
      ['/cycles/cycle_q3_2026/reopen', { reason: 'I want to change it' }],
    ]) {
      const r = await ben.post(path, form);
      assert.equal(r.status, 403, path);
      assert.match(r.text, /Only an admin can/);
    }
    assert.equal((await ben.get('/cycles/cycle_q4_2026/close')).status, 403);
    assert.equal(db.prepare("SELECT status FROM cycle WHERE id = 'cycle_q4_2026'").get().status, 'active');
  });

  await t.test('the Cycles screen lists cycles with their actions; Q3 cannot be reopened while Q4 is active', async () => {
    const page = await nora.get('/cycles');
    assert.equal(page.status, 200);
    assert.match(page.text, /Q4 2026 .* Active Day 23 of 92/);
    assert.match(page.text, /Close Q4 2026/);
    assert.match(page.text, /Reopen Q3 2026/);
    assert.match(page.html, /<label for="new-cycle-name">Cycle name<\/label>/);
    const r = await nora.post('/cycles/cycle_q3_2026/reopen', { reason: 'Recount the signups' });
    assert.equal(r.status, 409);
    assert.match(r.text, /Only one cycle can be active at a time\. Close Q4 2026 before reopening Q3 2026\./);
  });

  await t.test('creating a cycle with overlapping dates is refused', async () => {
    const q4 = db.prepare("SELECT * FROM cycle WHERE id = 'cycle_q4_2026'").get();
    const overlap = await nora.post('/cycles', { name: 'Overlap', starts_on: q4.ends_on, ends_on: T.addDays(q4.ends_on, 30) });
    assert.equal(overlap.status, 422);
    assert.match(overlap.text, /These dates overlap Q4 2026/);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM cycle'), 2);
  });

  await t.test('the close screen offers carry-forward for key results under 100%', async () => {
    const page = await nora.get('/cycles/cycle_q4_2026/close');
    assert.equal(page.status, 200);
    assert.match(page.text, /Close Q4 2026/);
    assert.match(page.text, /Answer customers faster: final score 0\.7/);
    assert.match(page.text, /Carry forward "Sign 10 new partners" to Q1 2027/);
    assert.match(page.text, /which will be created in planning/);
    assert.match(krRow(page.html, 'kr_support_2'), /Done, nothing to carry/);
    // A done key result cannot be carried forward, even by a direct request.
    const r = await nora.post('/cycles/cycle_q4_2026/close', { carry_kr_support_2: '1' });
    assert.equal(r.status, 422);
    assert.match(r.text, /"Publish 20 help articles" is at 100%, so it can't be carried forward\./);
    assert.equal(db.prepare("SELECT status FROM cycle WHERE id = 'cycle_q4_2026'").get().status, 'active');
  });

  await t.test('Nora closes Q4 2026: final scores, final progress, carry-forward into a new Q1 2027', async () => {
    const r = await nora.post('/cycles/cycle_q4_2026/close', { carry_kr_partners_1: '1' });
    assert.equal(r.status, 303);
    assert.equal(r.location, '/?cycle=cycle_q4_2026');
    const q4 = db.prepare("SELECT * FROM cycle WHERE id = 'cycle_q4_2026'").get();
    assert.equal(q4.status, 'closed');
    assert.equal(q4.closed_by, 'person_nora');
    assert.ok(q4.closed_at);
    const finals = Object.fromEntries(db.prepare("SELECT k.id, k.final_progress_bp FROM key_result k JOIN objective o ON o.id = k.objective_id WHERE o.cycle_id = 'cycle_q4_2026'").all().map((x) => [x.id, x.final_progress_bp]));
    assert.deepEqual(finals, {
      kr_revenue_1: 2500, kr_revenue_2: 333, kr_retention_1: 2000, kr_retention_2: 5000, kr_partners_1: 3000,
      kr_partners_2: 0, kr_trial_1: 4000, kr_trial_2: 10000, kr_support_1: 3750, kr_support_2: 10000,
    });
    assert.equal(db.prepare("SELECT final_score FROM objective WHERE id = 'obj_support'").get().final_score, 6875);

    const home = await nora.get('/?cycle=cycle_q4_2026');
    assert.match(home.text, /Q4 2026 closed\. Final scores are recorded and 6 people were emailed\. Carried forward 1 key result to Q1 2027 \(created, in planning\)\./);
    assert.match(card(home.html, 'obj_support'), /Final score: 0\.7/);
    assert.match(card(home.html, 'obj_support'), /69%/);
    assert.match(card(home.html, 'obj_revenue'), /Final score: 0\.1/);
    assert.match(krRow(home.html, 'kr_support_1'), /38%.*Cycle closed/);
    assert.match(krRow(home.html, 'kr_partners_1'), /30%/);
    assert.match(card(home.html, 'obj_partners'), /Carried forward to Q1 2027/);
    assert.match(byId(home.html, 'cycle-closed-note'), /Q4 2026 is closed .*by Nora Quinn/);
    assert.doesNotMatch(home.html, /Edit objective/);
    assert.doesNotMatch(home.html, /href="\/key-results\/[\w-]+\/check-in"/);

    const q1 = db.prepare("SELECT * FROM cycle WHERE name = 'Q1 2027'").get();
    assert.equal(q1.status, 'planning');
    assert.equal(q1.starts_on, T.addDays(q4.ends_on, 1));
    const copy = db.prepare('SELECT * FROM objective WHERE cycle_id = ?').all(q1.id);
    assert.equal(copy.length, 1);
    assert.equal(copy[0].title, 'Build a partner channel');
    assert.equal(copy[0].carried_from_id, 'obj_partners');
    assert.equal(copy[0].team_id, 'team_sales');
    assert.equal(copy[0].owner_id, 'person_ben');
    assert.equal(copy[0].aligned_to_id, null);
    const krs = db.prepare('SELECT * FROM key_result WHERE objective_id = ?').all(copy[0].id);
    assert.equal(krs.length, 1);
    assert.equal(krs[0].title, 'Sign 10 new partners');
    assert.equal(krs[0].owner_id, 'person_mia');
    assert.deepEqual([krs[0].start_x100, krs[0].target_x100, krs[0].current_x100], [300, 1000, 300]);
    const q1Home = await nora.get(`/?cycle=${q1.id}`);
    assert.match(card(q1Home.html, copy[0].id), /Carried forward from Q4 2026/);
    assert.match(krRow(q1Home.html, krs[0].id), /Sign 10 new partners.*3 partners → 10 partners.*0%/);

    const closedMails = emails(db, 'cycle_closed');
    assert.equal(closedMails.length, 6);
    assert.equal(closedMails[0].subject, 'Q4 2026 closed: final scores');
    assert.match(closedMails[0].body, /- Answer customers faster: 0\.7/);
    assert.match(closedMails[0].body, /Carried forward to Q1 2027 \(1 key result\):\n- Sign 10 new partners: start 3 partners, target 10 partners/);
  });

  await t.test('after closing, Q4 check-ins and edits are refused with "Q4 2026 is closed."', async () => {
    const r = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', confidence: 'at_risk', comment: 'Late update' });
    assert.equal(r.status, 409);
    assert.match(r.text, /Q4 2026 is closed\./);
    const page = await ben.get('/key-results/kr_revenue_2');
    assert.match(byId(page.html, 'check-in-refusal'), /Q4 2026 is closed\./);
    const edit = await nora.post('/objectives/obj_revenue', { title: 'Changed', owner_id: 'person_nora' });
    assert.equal(edit.status, 409);
    assert.match(edit.text, /Q4 2026 is closed\./);
    const tc = await nora.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason: 'Too late to move' });
    assert.equal(tc.status, 409);
    assert.equal((await nora.post('/cycles/cycle_q4_2026/close', {})).status, 409);
    assert.equal(db.prepare("SELECT current_x100 FROM key_result WHERE id = 'kr_revenue_2'").get().current_x100, 4050000);
  });

  await t.test('the job does not remind or summarise when no cycle is active', async () => {
    const before = count(db, 'SELECT COUNT(*) AS n FROM notification');
    await setClock(nora, '2026-10-26T09:00');
    await nora.post('/dev/jobs/hourly');
    assert.match((await nora.get('/')).text, /Reminders: due, but there is no active cycle, so nothing was sent\./);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), before);
  });

  await t.test('Q3 2026 shows Launch self-serve checkout with a final score of 0.8', async () => {
    const q3 = await nora.get('/?cycle=cycle_q3_2026');
    assert.match(card(q3.html, 'obj_checkout'), /Launch self-serve checkout/);
    assert.match(card(q3.html, 'obj_checkout'), /Final score: 0\.8/);
  });

  await t.test('reopen: only the most recently closed cycle, with a reason; final scores are cleared', async () => {
    const q3 = await nora.post('/cycles/cycle_q3_2026/reopen', { reason: 'Recount the signups' });
    assert.equal(q3.status, 409);
    assert.match(q3.text, /Only the most recently closed cycle \(Q4 2026\) can be reopened\./);
    const noReason = await nora.post('/cycles/cycle_q4_2026/reopen', { reason: 'no' });
    assert.equal(noReason.status, 422);
    assert.match(noReason.text, /needs a reason of 5 to 300 characters/);
    const ok = await nora.post('/cycles/cycle_q4_2026/reopen', { reason: 'MRR numbers arrived late' });
    assert.equal(ok.status, 303);
    const q4 = db.prepare("SELECT * FROM cycle WHERE id = 'cycle_q4_2026'").get();
    assert.equal(q4.status, 'active');
    assert.equal(q4.closed_at, null);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM objective WHERE cycle_id = 'cycle_q4_2026' AND final_score IS NOT NULL"), 0);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM key_result k JOIN objective o ON o.id = k.objective_id WHERE o.cycle_id = 'cycle_q4_2026' AND k.final_progress_bp IS NOT NULL"), 0);
    const ev = db.prepare("SELECT data FROM event WHERE type = 'cycle.reopened'").get();
    assert.equal(JSON.parse(ev.data).reason, 'MRR numbers arrived late');
    // Check-ins work again.
    const ci = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', confidence: 'at_risk', comment: 'Late MRR number' });
    assert.equal(ci.status, 303);
    assert.match(card((await nora.get('/?cycle=cycle_q4_2026')).html, 'obj_revenue'), /36%/);
  });

  await t.test('closing again reuses Q1 2027 and does not copy the same key result twice', async () => {
    const q1 = db.prepare("SELECT * FROM cycle WHERE name = 'Q1 2027'").get();
    const r = await nora.post('/cycles/cycle_q4_2026/close', { carry_kr_partners_1: '1', carry_kr_revenue_2: '1', carry_kr_trial_1: '1' });
    assert.equal(r.status, 303);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM cycle WHERE name LIKE 'Q1 2027%'"), 1);
    const objs = db.prepare('SELECT * FROM objective WHERE cycle_id = ? ORDER BY rowid').all(q1.id);
    assert.deepEqual(objs.map((o) => o.title), ['Build a partner channel', 'Grow revenue from self-serve customers', 'Make the trial easier to start']);
    // The Product copy aligns to the copy of the company objective it supported.
    assert.equal(objs[2].aligned_to_id, objs[1].id);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM key_result WHERE title = 'Sign 10 new partners'"), 2);
    const mrr = db.prepare('SELECT * FROM key_result WHERE objective_id = ?').get(objs[1].id);
    assert.deepEqual([mrr.start_x100, mrr.target_x100], [4700000, 5500000]);
    const trial = db.prepare('SELECT * FROM key_result WHERE objective_id = ?').get(objs[2].id);
    assert.deepEqual([trial.direction, trial.start_x100, trial.target_x100], ['decrease', 1400, 500]);
    assert.match((await nora.get('/?cycle=cycle_q4_2026')).text, /Already in Q1 2027, not copied again: Sign 10 new partners\./);
    // Q1 2027 can now be activated, and check-ins open there.
    assert.equal((await nora.post(`/cycles/${q1.id}/activate`)).status, 303);
    assert.equal(db.prepare('SELECT status FROM cycle WHERE id = ?').get(q1.id).status, 'active');
  });

  await t.test('a new planning cycle can be created but not activated while another cycle is active', async () => {
    const q1 = db.prepare("SELECT * FROM cycle WHERE name = 'Q1 2027'").get();
    const form = await nora.get('/cycles');
    assert.match(form.html, /id="new-cycle-name" type="text" name="name" required maxlength="50" value="Q2 2027"/);
    const r = await nora.post('/cycles', { name: 'Q2 2027', starts_on: T.addDays(q1.ends_on, 1), ends_on: T.addDays(q1.ends_on, 91) });
    assert.equal(r.status, 303);
    const q2 = db.prepare("SELECT * FROM cycle WHERE name = 'Q2 2027'").get();
    assert.equal(q2.status, 'planning');
    const act = await nora.post(`/cycles/${q2.id}/activate`);
    assert.equal(act.status, 409);
    assert.match(act.text, /Only one cycle can be active at a time\. Close Q1 2027 before activating Q2 2027\./);
    assert.equal((await mia.post(`/cycles/${q2.id}/activate`)).status, 403);
  });
});

test('Friday right after the seed: "Q4 2026, day 16 of 92: 1 key result behind pace, 2 at risk"', async (t) => {
  const { base, stop, app } = await start();
  t.after(stop);
  seedOnThursday(app);
  const nora = client(base);
  await nora.signInAs('person_nora');
  await nora.post('/dev/clock/next', { slot: 'summary' });
  await nora.post('/dev/jobs/hourly');
  const sent = emails(app.db, 'summary');
  assert.equal(sent.length, 4);
  assert.equal(sent[0].subject, 'Q4 2026, day 16 of 92: 1 key result behind pace, 2 at risk');
  assert.match(sent[0].body, /Not checked in for 7 days \(2\):\n- Launch the partner program page .*last check-in 10 days ago\n- Publish 20 help articles .*last check-in 9 days ago/);
  assert.equal(emails(app.db, 'reminder').length, 0, 'Friday is not reminder day');
});

test('the scheduler endpoint needs the CRON_SECRET header', async (t) => {
  const { base, stop, app } = await start({ cronSecret: 'let-me-run' });
  t.after(stop);
  seedOnThursday(app);
  app.clock.setOffset(T.zonedToUtc('2026-10-19', '09:30', TZ).getTime() - Date.now());
  const call = (headers) => fetch(`${base}/jobs/hourly`, { method: 'POST', headers });
  const none = await call({});
  assert.equal(none.status, 403);
  assert.match((await none.json()).error, /Missing or wrong CRON_SECRET/);
  assert.equal((await call({ 'X-Cron-Secret': 'wrong' })).status, 403);
  assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM notification'), 0);
  const ok = await call({ 'X-Cron-Secret': 'let-me-run' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.reminders.emails.map((e) => e.to), ['Ben Ortiz', 'Sam Lee']);
  assert.equal(body.summary.due, false);
  const again = await (await call({ Authorization: 'Bearer let-me-run' })).json();
  assert.equal(again.reminders.alreadyRan, true);
  assert.equal(again.reminders.emails.length, 0);
  assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM notification WHERE kind = 'reminder'"), 2);
  assert.equal((await fetch(`${base}/jobs/hourly`)).status, 405);
});

test('without CRON_SECRET the endpoint is disabled; in production the run-job control is hidden', async (t) => {
  const { base, stop } = await start({ cronSecret: '' });
  t.after(stop);
  const r = await fetch(`${base}/jobs/hourly`, { method: 'POST', headers: { 'X-Cron-Secret': '' } });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /CRON_SECRET is not set/);
  const prod = await start({ dev: false, cronSecret: 'x' });
  t.after(prod.stop);
  assert.equal((await fetch(`${prod.base}/dev/jobs/hourly`, { method: 'POST' })).status, 404);
  assert.doesNotMatch(await (await fetch(`${prod.base}/signin`)).text(), /Run hourly job now/);
});

test('reminders go to the objective owner while a key result owner is inactive (section 13)', async (t) => {
  const { base, stop, app } = await start();
  t.after(stop);
  seedOnThursday(app);
  const nora = client(base);
  await nora.signInAs('person_nora');
  // Leo owns both Product key results; make them stale and deactivate him.
  assert.equal((await nora.post('/people/person_leo/deactivate')).status, 303);
  await nora.post('/dev/clock/set', { datetime: '2026-10-26T09:00' });
  await nora.post('/dev/jobs/hourly');
  const sent = emails(app.db, 'reminder');
  const priya = sent.find((n) => n.to_email === 'priya@fernway.example');
  assert.ok(priya, 'Priya (objective owner) is reminded');
  assert.match(priya.body, /Cut median time to first invoice.*\n  Leo Park owns it but is inactive, so you get this reminder as the objective owner/);
  assert.ok(!sent.some((n) => n.to_email === 'leo@fernway.example'));
  assert.equal(new Set(sent.map((n) => n.to_email)).size, sent.length, 'one email per person');
});

test('email provider failures do not block the job, closing or the next run', async (t) => {
  const { base, stop, app } = await start({ sendEmail: async () => { throw new Error('provider down'); } });
  t.after(stop);
  seedOnThursday(app);
  const nora = client(base);
  await nora.signInAs('person_nora');
  await nora.post('/dev/clock/set', { datetime: '2026-10-19T09:00' });
  assert.equal((await nora.post('/dev/jobs/hourly')).status, 303);
  await app.flushEmails();
  const rows = emails(app.db, 'reminder');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((n) => n.status === 'failed' && /provider down/.test(n.error)));
  assert.equal((await nora.post('/cycles/cycle_q4_2026/close', {})).status, 303);
  await app.flushEmails();
  assert.equal(app.db.prepare("SELECT status FROM cycle WHERE id = 'cycle_q4_2026'").get().status, 'closed');
  assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM notification WHERE kind = 'cycle_closed' AND status = 'failed'"), 6);
  // Closing with nothing carried forward creates no next cycle.
  assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM cycle WHERE name = 'Q1 2027'"), 0);
});
