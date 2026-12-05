'use strict';
// Phase 2 end-to-end: My check-ins, the check-in form, the key result page,
// moving targets (R4, R5), the target-changed email and the Outbox.
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, client, card, krRow, byId } = require('./helpers');

const count = (db, sql, ...args) => db.prepare(sql).get(...args).n;

test('Phase 2 acceptance checks (development mode, no email provider)', async (t) => {
  const { base, stop, app, emailLog } = await start();
  t.after(stop);
  const db = app.db;
  const ben = client(base), mia = client(base), priya = client(base), nora = client(base);
  await ben.signInAs('person_ben');
  await mia.signInAs('person_mia');
  await priya.signInAs('person_priya');
  await nora.signInAs('person_nora');

  await t.test('Ben: My check-ins lists Self-serve MRR and the partner page, flagged 9 days, oldest first', async () => {
    const r = await ben.get('/check-ins');
    assert.equal(r.status, 200);
    assert.match(r.text, /My check-ins/);
    const pageRow = krRow(r.html, 'kr_partners_2');
    const mrrRow = krRow(r.html, 'kr_revenue_2');
    assert.match(pageRow, /Launch the partner program page/);
    assert.match(pageRow, /Not checked in for 9 days/);
    assert.match(pageRow, /Check in/);
    assert.match(mrrRow, /Grow self-serve MRR/);
    assert.doesNotMatch(mrrRow, /Not checked in for/);
    assert.match(mrrRow, /You own this key result/);
    // Ben owns Build a partner channel (and leads Sales), so Mia's partner key result is listed too (section 4).
    assert.match(krRow(r.html, 'kr_partners_1'), /You own the objective/);
    assert.equal((r.html.match(/<tr data-kr=/g) || []).length, 3);
    assert.ok(r.html.indexOf('data-kr="kr_partners_2"') < r.html.indexOf('data-kr="kr_revenue_2"'), 'oldest check-in first');
    assert.ok(r.html.indexOf('data-kr="kr_revenue_2"') < r.html.indexOf('data-kr="kr_partners_1"'));
  });

  await t.test('Mia and Sam see only what they may check in; Sam sees help articles flagged 8 days', async () => {
    const m = await mia.get('/check-ins');
    assert.equal((m.html.match(/<tr data-kr=/g) || []).length, 1);
    assert.match(krRow(m.html, 'kr_partners_1'), /Sign 10 new partners/);
    const sam = client(base); await sam.signInAs('person_sam');
    const s = await sam.get('/check-ins');
    assert.match(krRow(s.html, 'kr_support_2'), /Not checked in for 8 days/);
    assert.equal((s.html.match(/<tr data-kr=/g) || []).length, 3);
  });

  await t.test('the check-in form shows the progress and pace a new value would give', async () => {
    const form = await ben.get('/key-results/kr_revenue_2/check-in');
    assert.equal(form.status, 200);
    assert.match(form.text, /Check in: Grow self-serve MRR/);
    assert.match(form.html, /<label for="ci-value">New value/);
    assert.match(form.html, /<label for="ci-comment">Comment/);
    assert.match(form.text, /Confidence/);
    assert.match(byId(form.html, 'checkin-preview'), /With \$40,500: progress 3%, pace Behind; objective 14%\./);
    const json = await ben.get('/key-results/kr_revenue_2/preview?value=47000');
    assert.match(json.type, /application\/json/);
    assert.deepEqual(JSON.parse(json.html), { ok: true, pct: 47, exceeded: false, pace: 'ahead', paceLabel: 'Ahead', objectivePct: 36, valueText: '$47,000' });
    assert.equal(JSON.parse((await ben.get('/key-results/kr_revenue_2/preview?value=abc')).html).ok, false);
    const over = JSON.parse((await ben.get('/key-results/kr_revenue_2/preview?value=60000')).html);
    assert.equal(over.pct, 100);
    assert.equal(over.exceeded, true);
    assert.equal(over.paceLabel, 'Done');
    // The no-JavaScript preview button renders the preview without saving.
    const before = count(db, 'SELECT COUNT(*) AS n FROM check_in');
    const pv = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', intent: 'preview' });
    assert.equal(pv.status, 200);
    assert.match(byId(pv.html, 'checkin-preview'), /progress 47%, pace Ahead; objective 36%/);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM check_in'), before);
  });

  await t.test('invalid check-ins are refused with messages and nothing is stored', async () => {
    const before = count(db, 'SELECT COUNT(*) AS n FROM check_in');
    const r = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', confidence: '', comment: 'ok' });
    assert.equal(r.status, 422);
    assert.match(r.text, /Choose a confidence/);
    assert.match(r.text, /at least 3 characters/);
    assert.match(r.html, /value="47000"/, 'the form keeps what was typed');
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM check_in'), before);
  });

  await t.test('Ben checks in Self-serve MRR at $47,000, At risk: 47%, Ahead, objective 36%, history lists it', async () => {
    const comment = 'Two big annual upgrades closed this week.';
    const r = await ben.post('/key-results/kr_revenue_2/check-ins', { value: '47000', confidence: 'at_risk', comment });
    assert.equal(r.status, 303);
    assert.equal(r.location, '/key-results/kr_revenue_2');
    const page = await ben.get(r.location);
    assert.match(page.text, /Checked in "Grow self-serve MRR from \$40,000 to \$55,000" at \$47,000: 47%, Ahead\./);
    assert.equal(byId(page.html, 'kr-progress').trim(), '47%');
    assert.match(byId(page.html, 'kr-pace'), /Ahead/);
    assert.match(byId(page.html, 'kr-confidence'), /At risk/);
    assert.equal(byId(page.html, 'objective-progress').trim(), '36%');
    const history = byId(page.html, 'check-in-history');
    assert.match(history, new RegExp(`Ben Ortiz \\$47,000 At risk ${comment}`));
    assert.ok(history.indexOf('$47,000') < history.indexOf('$40,500'), 'newest check-in first');
    assert.match(history, /Upgrades are slower than planned/);
    const home = await ben.get('/');
    assert.match(krRow(home.html, 'kr_revenue_2'), /47%.*Ahead.*At risk.*Ben Ortiz.*today/);
    assert.match(card(home.html, 'obj_revenue'), /36%/);
    const kr = db.prepare("SELECT * FROM key_result WHERE id = 'kr_revenue_2'").get();
    assert.equal(kr.current_x100, 4700000);
    assert.equal(kr.confidence, 'at_risk');
    assert.equal(kr.last_check_in_at, db.prepare("SELECT at FROM check_in WHERE key_result_id = 'kr_revenue_2' ORDER BY at DESC LIMIT 1").get().at);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM event WHERE type = 'check_in.created'"), 1);
    // My check-ins now lists MRR last (newest check-in).
    const list = await ben.get('/check-ins');
    assert.ok(list.html.indexOf('data-kr="kr_partners_1"') < list.html.indexOf('data-kr="kr_revenue_2"'));
  });

  await t.test('Mia cannot check in Self-serve MRR, in the screen or as a direct request', async () => {
    const page = await mia.get('/key-results/kr_revenue_2');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.html, /href="\/key-results\/kr_revenue_2\/check-in"/);
    assert.match(byId(page.html, 'check-in-refusal'), /You can't check in this key result/);
    assert.doesNotMatch(krRow((await mia.get('/')).html, 'kr_revenue_2'), /Check in/);
    const form = await mia.get('/key-results/kr_revenue_2/check-in');
    assert.equal(form.status, 403);
    assert.match(form.text, /You can't check in/);
    const before = count(db, 'SELECT COUNT(*) AS n FROM check_in');
    const direct = await mia.post('/key-results/kr_revenue_2/check-ins', { value: '55000', confidence: 'on_track', comment: 'Sneaky update' });
    assert.equal(direct.status, 403);
    assert.match(direct.text, /You can't check in "Grow self-serve MRR from \$40,000 to \$55,000"/);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM check_in'), before);
    assert.equal(db.prepare("SELECT current_x100 FROM key_result WHERE id = 'kr_revenue_2'").get().current_x100, 4700000);
    assert.equal((await client(base).post('/key-results/kr_revenue_2/check-ins', { value: '1', confidence: 'on_track', comment: 'abc' })).status, 403);
  });

  await t.test('Priya changes the conversion target from 12% to 11%: reason required, shown, 33%, Nora emailed', async () => {
    const page = await priya.get('/key-results/kr_revenue_1');
    assert.match(page.text, /Change start or target/);
    assert.match(page.html, /<label for="tc-reason">Reason for the change/);
    const noReason = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason: '' });
    assert.equal(noReason.status, 422);
    assert.match(noReason.text, /needs a reason \(5 to 300 characters\)/);
    const short = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason: 'meh' });
    assert.equal(short.status, 422);
    assert.match(short.text, /must be 5 to 300 characters/);
    assert.equal(db.prepare("SELECT target_x100 FROM key_result WHERE id = 'kr_revenue_1'").get().target_x100, 1200);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM target_change'), 0);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 0);

    const reason = 'price change made 12% unrealistic';
    const ok = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason });
    assert.equal(ok.status, 303);
    const after = await priya.get('/key-results/kr_revenue_1');
    assert.match(after.text, /Nora Quinn was emailed/);
    assert.match(byId(after.html, 'target-changes'), /Target changed from 12% to 11% on \w{3} \d+ by Priya Rao: price change made 12% unrealistic\./);
    assert.equal(byId(after.html, 'kr-progress').trim(), '33%');
    assert.match(byId(after.html, 'kr-pace'), /Ahead/);
    const home = await nora.get('/');
    assert.match(krRow(home.html, 'kr_revenue_1'), /Target changed from 12% to 11%.*33%/);
    // Objective: (33.3% + 46.7%) / 2 = 40%.
    assert.match(card(home.html, 'obj_revenue'), /40%/);

    const tc = db.prepare('SELECT * FROM target_change').all();
    assert.equal(tc.length, 1);
    assert.equal(tc[0].field, 'target');
    assert.equal(tc[0].old_x100, 1200);
    assert.equal(tc[0].new_x100, 1100);
    assert.equal(tc[0].by_id, 'person_priya');
    assert.equal(tc[0].reason, reason);

    const mails = db.prepare('SELECT * FROM notification').all();
    assert.equal(mails.length, 1, 'only Nora: the objective owner (no team lead for a company objective), not Priya herself');
    assert.equal(mails[0].to_email, 'nora@fernway.example');
    assert.equal(mails[0].kind, 'target_changed');
    assert.equal(mails[0].subject, 'Target changed: Increase trial-to-paid conversion from 8% to 12% (12% to 11%)');
    assert.equal(mails[0].status, 'logged');
    assert.match(mails[0].body, /price change made 12% unrealistic/);
    assert.ok(emailLog.some((l) => /nora@fernway\.example/.test(l)));
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM event WHERE type IN ('target_change.created', 'notification.queued', 'notification.logged')"), 3);
  });

  await t.test('the Outbox shows the email to admins only', async () => {
    const r = await nora.get('/outbox');
    assert.equal(r.status, 200);
    assert.match(r.text, /No email provider is configured/);
    assert.match(r.text, /nora@fernway\.example Target changed: Increase trial-to-paid conversion from 8% to 12% \(12% to 11%\)/);
    assert.match(r.text, /Logged \(not sent\)/);
    assert.match(r.text, /Show email/);
    assert.match(r.html, /href="\/outbox"/);
    const p = await priya.get('/outbox');
    assert.equal(p.status, 403);
    assert.match(p.text, /Only an admin can see the outbox/);
    assert.doesNotMatch((await priya.get('/')).html, /href="\/outbox"/);
  });

  await t.test('target changes are refused for people who may not make them, and in closed cycles', async () => {
    const m = await mia.post('/key-results/kr_revenue_1/target', { start: '8', target: '10', reason: 'I would like a lower target' });
    assert.equal(m.status, 403);
    assert.match(m.text, /permission to change the start or target/);
    assert.doesNotMatch((await mia.get('/key-results/kr_revenue_1')).text, /Change start or target/);
    const closed = await nora.post('/key-results/kr_checkout_2/target', { start: '0', target: '150', reason: 'Too late to change' });
    assert.equal(closed.status, 409);
    assert.match(closed.text, /Q3 2026 is closed\./);
    const same = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason: 'no actual change' });
    assert.equal(same.status, 422);
    assert.match(same.text, /Nothing changed/);
    const milestone = await nora.post('/key-results/kr_partners_2/target', { start: '0', target: '50', reason: 'half a page' });
    assert.equal(milestone.status, 422);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM target_change'), 1);
  });

  await t.test('the objective editor also needs a reason, records the change and emails the team lead', async () => {
    const editor = await nora.get('/objectives/obj_partners/edit');
    assert.match(editor.text, /Reason for changing the start or target/);
    const fields = { title: 'Sign 10 new partners', owner_id: 'person_mia', metric: 'number', unit: 'partners', direction: 'increase', start: '0', target: '12' };
    const refused = await nora.post('/key-results/kr_partners_1', fields);
    assert.equal(refused.status, 422);
    assert.match(refused.text, /needs a reason/);
    const ok = await nora.post('/key-results/kr_partners_1', { ...fields, reason: 'Two agencies asked to join early.' });
    assert.equal(ok.status, 303);
    const mail = db.prepare("SELECT * FROM notification WHERE to_email = 'ben@fernway.example'").all();
    assert.equal(mail.length, 1, 'Ben owns the objective and leads Sales: one email');
    assert.equal(mail[0].subject, 'Target changed: Sign 10 new partners (10 partners to 12 partners)');
    const page = await nora.get('/key-results/kr_partners_1');
    assert.match(byId(page.html, 'target-changes'), /Target changed from 10 partners to 12 partners on \w{3} \d+ by Nora Quinn: Two agencies asked to join early\./);
    // Title-only edits need no reason and record nothing.
    assert.equal((await nora.post('/key-results/kr_partners_1', { ...fields, title: 'Sign 12 new partners' })).status, 303);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM target_change'), 2);
    // Put it back for the next check (target 10 again, recorded as a change).
    assert.equal((await nora.post('/key-results/kr_partners_1', { ...fields, title: 'Sign 10 new partners', target: '10', reason: 'Back to the original plan.' })).status, 303);
  });

  await t.test('Ben marks the partner program page done: 100% and Done, Build a partner channel 65%', async () => {
    const form = await ben.get('/key-results/kr_partners_2/check-in');
    assert.match(form.text, /Is the milestone done\?/);
    assert.match(form.html, /value="done"/);
    const r = await ben.post('/key-results/kr_partners_2/check-ins', { done: 'done', confidence: 'on_track', comment: 'Page is live after legal sign-off.' });
    assert.equal(r.status, 303);
    const page = await ben.get('/key-results/kr_partners_2');
    assert.equal(byId(page.html, 'kr-progress').trim(), '100%');
    assert.match(byId(page.html, 'kr-pace'), /Done/);
    assert.equal(byId(page.html, 'objective-progress').trim(), '65%');
    const home = await ben.get('/');
    assert.match(krRow(home.html, 'kr_partners_2'), /100%.*Done/);
    assert.match(card(home.html, 'obj_partners'), /65%/);
    assert.doesNotMatch(krRow((await ben.get('/check-ins')).html, 'kr_partners_2'), /Not checked in for/);
  });

  await t.test('check-ins are refused in closed and planning cycles', async () => {
    const closed = await nora.post('/key-results/kr_checkout_2/check-ins', { value: '130', confidence: 'on_track', comment: 'Late number' });
    assert.equal(closed.status, 409);
    assert.match(closed.text, /Q3 2026 is closed\./);
    assert.equal((await nora.get('/key-results/kr_checkout_2/check-in')).status, 409);
    const q3 = await nora.get('/key-results/kr_checkout_2');
    assert.equal(q3.status, 200);
    assert.match(q3.text, /Q3 2026 is closed\./);
    assert.match(byId(q3.html, 'check-in-history'), /September closed at 120 signups/);
    db.prepare("INSERT INTO cycle (id, name, starts_on, ends_on, status) VALUES ('cycle_q1', 'Q1 2027', '2099-01-01', '2099-03-31', 'planning')").run();
    db.prepare("INSERT INTO objective (id, cycle_id, level, title, owner_id) VALUES ('obj_q1', 'cycle_q1', 'company', 'Future', 'person_nora')").run();
    db.prepare(`INSERT INTO key_result (id, objective_id, title, owner_id, metric, direction, start_x100, target_x100, current_x100, position)
      VALUES ('kr_q1', 'obj_q1', 'Future KR', 'person_nora', 'number', 'increase', 0, 100, 0, 1)`).run();
    const planning = await nora.post('/key-results/kr_q1/check-ins', { value: '1', confidence: 'on_track', comment: 'Too early' });
    assert.equal(planning.status, 409);
    assert.match(planning.text, /Q1 2027 is not active yet/);
    // In a planning cycle a target change needs no reason and writes no TargetChange.
    assert.equal((await nora.post('/key-results/kr_q1/target', { start: '0', target: '2' })).status, 303);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM target_change WHERE key_result_id = 'kr_q1'"), 0);
  });

  await t.test('check-ins and target changes are append-only', async () => {
    assert.throws(() => db.prepare('UPDATE target_change SET reason = ?').run('edited'), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM target_change').run(), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM check_in').run(), /append-only/);
  });

  await t.test('reset to seed data clears check-ins, target changes and the outbox', async () => {
    assert.equal((await nora.post('/dev/reset')).status, 303);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM target_change'), 0);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notification'), 0);
    assert.equal(db.prepare("SELECT current_x100 FROM key_result WHERE id = 'kr_revenue_2'").get().current_x100, 4050000);
    assert.match(krRow((await ben.get('/check-ins')).html, 'kr_partners_2'), /Not checked in for 9 days/);
  });
});

test('with an email provider, emails are sent; a failing provider never blocks the change', async (t) => {
  const sent = [];
  let fail = false;
  const { base, stop, app } = await start({
    sendEmail: async (msg) => { if (fail) throw new Error('SMTP timeout'); sent.push(msg); },
  });
  t.after(stop);
  const priya = client(base); await priya.signInAs('person_priya');
  const nora = client(base); await nora.signInAs('person_nora');

  const ok = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '11', reason: 'price change made 12% unrealistic' });
  assert.equal(ok.status, 303);
  await app.flushEmails();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'nora@fernway.example');
  assert.match(sent[0].subject, /^Target changed: /);
  assert.equal(app.db.prepare('SELECT status FROM notification').get().status, 'sent');

  fail = true;
  const again = await priya.post('/key-results/kr_revenue_1/target', { start: '8', target: '10.5', reason: 'second price change' });
  assert.equal(again.status, 303, 'the target change still succeeds');
  await app.flushEmails();
  assert.equal(app.db.prepare("SELECT target_x100 FROM key_result WHERE id = 'kr_revenue_1'").get().target_x100, 1050);
  const failed = app.db.prepare("SELECT * FROM notification WHERE status = 'failed'").get();
  assert.equal(failed.error, 'SMTP timeout');
  const outbox = await nora.get('/outbox');
  assert.match(outbox.text, /An email provider is configured/);
  assert.match(outbox.text, /Failed Error: SMTP timeout/);
  assert.match(outbox.text, /Sent/);
});
