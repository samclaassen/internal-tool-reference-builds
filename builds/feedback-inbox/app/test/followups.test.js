// Phase 4: follow-up list (R9), Send update and Mark contacted (R10, R11), Delete (R14), CSV export and the retry job
// (section 10). Service level, on a fresh seed per test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { loadSeed, SEED_TEMPLATE } from '../src/seed.js';
import { createServices } from '../src/services.js';
import { parseCsv, csvCell, centsToDecimal, toCsv, formatShortDate, validateContactNote, renderTemplate } from '../src/rules.js';

// Like helpers.setup(), with a switchable mailer so tests can make sends fail.
function setup({ realNow = Date.parse('2026-10-28T14:00:00Z') } = {}) {
  const db = openDb(':memory:');
  const clock = createClock(db, { realNow: () => realNow });
  const ids = loadSeed(db, clock);
  const mail = { fail: false, sent: [] };
  const mailer = (n) => {
    if (mail.fail) throw new Error('SMTP 451 temporary failure');
    mail.sent.push(n);
    return 'logged';
  };
  const svc = createServices(db, clock, { quiet: true, mailer });
  const person = (name) => svc.listPeople().find((p) => p.name === name);
  const customer = (name) => svc.getCustomerByName(name);
  return { db, clock, ids, svc, person, customer, mail };
}

const fus = (db, themeId) => db.prepare(`SELECT fu.*, c.name AS customer FROM follow_up fu JOIN customer c ON c.id = fu.customer_id
  WHERE fu.theme_id = ? ORDER BY fu.rowid`).all(themeId);
const pendingNames = (svc) => svc.listPendingFollowUps().map((f) => `${f.theme_name}: ${f.customer_name}`);
const followUpOf = (svc, themeName, customerName) => svc.listPendingFollowUps().find((f) => f.theme_name === themeName && f.customer_name === customerName);
const followUpMail = (db) => db.prepare("SELECT * FROM notification WHERE kind = 'follow_up' ORDER BY to_email").all();
const events = (db, type) => db.prepare('SELECT * FROM event WHERE type = ? ORDER BY created_at, rowid').all(type);
const ship = (svc, actor, themeId, note = 'Released to everyone') => svc.changeStatus(actor, themeId, { status: 'shipped', note });

// ---------- rules ----------

test('rules: short dates, contact notes, decimal money and CSV cells', () => {
  assert.equal(formatShortDate('2026-10-14T15:00:00Z', 'America/New_York'), 'Oct 14');
  assert.equal(formatShortDate('2026-10-15T02:00:00Z', 'America/New_York'), 'Oct 14', 'the team time zone decides the day');
  assert.equal(validateContactNote('  Call  '), 'Call');
  assert.throws(() => validateContactNote(' a '), /note of how you contacted them/);
  assert.throws(() => validateContactNote('x'.repeat(301)), /at most 300/);
  assert.equal(centsToDecimal(240000), '2400.00');
  assert.equal(centsToDecimal(7550), '75.50');
  assert.equal(centsToDecimal(5), '0.05');
  assert.equal(csvCell('Olsen & Co'), 'Olsen & Co');
  assert.equal(csvCell('Smith, Jones'), '"Smith, Jones"');
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`, 'formula-looking text is neutralised');
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell(2), '2');
  assert.equal(csvCell(null), '');
  assert.deepEqual(parseCsv(toCsv(['a', 'b'], [['x, y', 'line\nbreak']])), [['a', 'b'], ['x, y', 'line\nbreak']]);
});

// ---------- the seeded list and Send update (R10, R11) ----------

test('seed: Follow-ups lists Ridgeway as pending for CSV export, with Ella as the contact', () => {
  const { svc } = setup();
  const list = svc.listPendingFollowUps();
  assert.deepEqual(list.map((f) => [f.theme_name, f.customer_name, f.status]), [['CSV export', 'Ridgeway', 'pending']]);
  assert.deepEqual(list[0].contacts, [{ email: 'ella@ridgeway.example', name: 'Ella Brooks' }]);
  assert.equal(list[0].can_email, true);
  assert.equal(svc.countPendingFollowUps(), 1);
});

test('R10: Maya sends the update to Ridgeway: one email to ella@ridgeway.example from the template; Emailed by Maya Chen', () => {
  const { svc, db, person } = setup();
  const maya = person('Maya Chen');
  const fu = followUpOf(svc, 'CSV export', 'Ridgeway');
  const r = svc.sendUpdate(maya, fu.id);
  assert.deepEqual(r.sent_to, ['ella@ridgeway.example']);
  const mail = followUpMail(db);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'ella@ridgeway.example');
  assert.equal(mail[0].subject, 'CSV export is here');
  assert.equal(mail[0].person_id, null, 'customer contacts are not people');
  assert.equal(mail[0].status, 'logged');
  assert.equal(mail[0].body, renderTemplate(SEED_TEMPLATE, { contact_first_name: 'Ella', theme_name: 'CSV export', company_name: 'Northwind' }));
  assert.equal(mail[0].body, "Hi Ella, you asked us about CSV export. It's now live. Thanks for telling us, it helped us decide. The Northwind team");
  const after = svc.getFollowUp(fu.id);
  assert.deepEqual([after.status, after.done_by_name, !!after.done_at], ['emailed', 'Maya Chen', true]);
  assert.deepEqual(pendingNames(svc), [], 'no longer pending');
  assert.deepEqual(svc.listDoneOnCurrentShipments().map((f) => [f.customer_name, f.status, f.done_by_name]), [['Ridgeway', 'emailed', 'Maya Chen']]);
  const ev = events(db, 'follow_up_emailed');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor_id, maya.id);
  assert.deepEqual(JSON.parse(ev[0].data), { follow_up_id: fu.id, customer_id: fu.customer_id, emails: 1 });
  assert.doesNotMatch(ev[0].data, /@/, 'the event keeps no address');
});

test('R10: each follow-up is done once; sending again or marking contacted is refused, saying when and by whom', () => {
  const { svc, db, person } = setup();
  const maya = person('Maya Chen');
  const fu = followUpOf(svc, 'CSV export', 'Ridgeway');
  svc.sendUpdate(maya, fu.id);
  const before = db.prepare('SELECT COUNT(*) AS n FROM notification').get().n;
  assert.throws(() => svc.sendUpdate(maya, fu.id), (e) => e.status === 409 && e.message === 'Ridgeway was already emailed on Oct 28 by Maya Chen.');
  assert.throws(() => svc.sendUpdate(person('Dana Ruiz'), fu.id), /Ridgeway was already emailed on Oct 28 by Maya Chen\./);
  assert.throws(() => svc.markContacted(maya, fu.id, { note: 'Called Ella' }), /Ridgeway was already emailed on Oct 28 by Maya Chen\./);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notification').get().n, before, 'nothing queued');
  assert.equal(events(db, 'follow_up_emailed').length, 1);
  assert.equal(events(db, 'follow_up_contacted').length, 0);
});

test('R10 / section 4: only the theme owner or an admin works the list', () => {
  const { svc, db, person } = setup();
  const fu = followUpOf(svc, 'CSV export', 'Ridgeway');
  for (const name of ['Jo Park', 'Sam Okafor']) {
    assert.throws(() => svc.sendUpdate(person(name), fu.id), (e) => e.status === 403 && /Only Maya Chen \(the owner\) or an admin can work the follow-up list for CSV export\./.test(e.message));
    assert.throws(() => svc.markContacted(person(name), fu.id, { note: 'Called them' }), (e) => e.status === 403);
  }
  assert.throws(() => svc.sendUpdate(null, fu.id), (e) => e.status === 401);
  assert.equal(svc.getFollowUp(fu.id).status, 'pending');
  assert.equal(followUpMail(db).length, 0);
  // An admin may work any theme's list.
  svc.markContacted(person('Dana Ruiz'), fu.id, { note: 'Told Ella on the renewal call' });
  const done = svc.getFollowUp(fu.id);
  assert.deepEqual([done.status, done.done_by_name, done.note], ['contacted', 'Dana Ruiz', 'Told Ella on the renewal call']);
  assert.throws(() => svc.markContacted(person('Dana Ruiz'), fu.id, { note: 'Again' }), /Ridgeway was already marked contacted on Oct 28 by Dana Ruiz\./);
  assert.throws(() => svc.sendUpdate(person('Maya Chen'), 'fu_nope'), (e) => e.status === 404);
});

// ---------- R9: the list when a theme enters Shipped ----------

test('R9: Sam ships Single sign-on: pending for Acme Corp and Harbor Studio; Acme emails Priya and Tom; Harbor only Mark contacted', () => {
  const { svc, db, ids, person } = setup();
  const sam = person('Sam Okafor');
  const r = ship(svc, sam, ids.theme.sso, 'Live for every plan');
  assert.equal(r.follow_ups_created, 2);
  assert.deepEqual(fus(db, ids.theme.sso).map((f) => [f.customer, f.status, f.shipped_change_id === r.status_change_id]),
    [['Acme Corp', 'pending', true], ['Harbor Studio', 'pending', true]]);
  // Oldest shipment first: CSV export (T-1) before Single sign-on (now).
  assert.deepEqual(pendingNames(svc), ['CSV export: Ridgeway', 'Single sign-on: Acme Corp', 'Single sign-on: Harbor Studio']);
  const ev = events(db, 'status_changed').at(-1);
  assert.equal(JSON.parse(ev.data).follow_ups_created, 2);

  const acme = followUpOf(svc, 'Single sign-on', 'Acme Corp');
  const harbor = followUpOf(svc, 'Single sign-on', 'Harbor Studio');
  assert.deepEqual(acme.contacts.map((c) => c.email), ['priya@acme.example', 'tom@acme.example']);
  assert.equal(harbor.can_email, false, 'Harbor only voted: no contact address');
  assert.equal(harbor.voted, true);

  svc.sendUpdate(sam, acme.id);
  const mail = followUpMail(db);
  assert.deepEqual(mail.map((m) => [m.to_email, m.subject]), [['priya@acme.example', 'Single sign-on is here'], ['tom@acme.example', 'Single sign-on is here']]);
  assert.match(mail[0].body, /^Hi Priya, you asked us about Single sign-on\./);
  assert.match(mail[1].body, /^Hi Tom, you asked us about Single sign-on\./);

  assert.throws(() => svc.sendUpdate(sam, harbor.id), (e) => e.status === 409 && /Harbor Studio has no contact address on Single sign-on \(it only voted\)\. Mark it contacted instead/.test(e.message));
  assert.throws(() => svc.markContacted(sam, harbor.id, { note: '' }), (e) => e.status === 422);
  svc.markContacted(sam, harbor.id, { note: 'Told Rosa on the weekly call' });
  assert.equal(svc.getFollowUp(harbor.id).status, 'contacted');
  const contacted = events(db, 'follow_up_contacted');
  assert.equal(contacted.length, 1);
  assert.deepEqual(JSON.parse(contacted[0].data), { follow_up_id: harbor.id, customer_id: harbor.customer_id, note: 'Told Rosa on the weekly call' });
});

test('R11: follow-up emails contain only the template: no other customers, quotes, MRR, votes, notes or history', () => {
  const { svc, db, ids, person } = setup();
  const sam = person('Sam Okafor');
  ship(svc, sam, ids.theme.sso, 'Secret internal shipping note');
  svc.sendUpdate(sam, followUpOf(svc, 'Single sign-on', 'Acme Corp').id);
  for (const m of followUpMail(db)) {
    const text = `${m.subject}\n${m.body}`;
    for (const forbidden of ['Harbor', 'Ridgeway', 'Olsen', 'Acme', 'SSO', 'Okta', '$', '2,400', '2400', 'vote', 'Secret internal', 'Scheduled for this quarter', 'Promoted', 'Planned', 'Sam']) {
      assert.ok(!text.includes(forbidden), `email to ${m.to_email} must not contain "${forbidden}"`);
    }
    assert.equal(m.body.split('\n').length, 1, 'only the rendered one-line template');
  }
});

test('R9: leaving Shipped cancels pending follow-ups (done ones stay); shipping again starts a new pending list', () => {
  const { svc, db, ids, person } = setup();
  const sam = person('Sam Okafor');
  const first = ship(svc, sam, ids.theme.sso);
  svc.sendUpdate(sam, followUpOf(svc, 'Single sign-on', 'Acme Corp').id);
  const harborFirst = followUpOf(svc, 'Single sign-on', 'Harbor Studio');
  const back = svc.changeStatus(sam, ids.theme.sso, { status: 'in_progress', note: 'Rolled back a bug' });
  assert.equal(back.follow_ups_cancelled, 1);
  assert.deepEqual(fus(db, ids.theme.sso).map((f) => [f.customer, f.status]), [['Acme Corp', 'emailed'], ['Harbor Studio', 'cancelled']]);
  assert.deepEqual(pendingNames(svc), ['CSV export: Ridgeway']);
  assert.throws(() => svc.markContacted(sam, harborFirst.id, { note: 'Called Rosa' }), /This follow-up for Harbor Studio was cancelled when Single sign-on left Shipped\./);
  const detail = svc.followUpsForTheme(ids.theme.sso);
  assert.equal(detail.current, null);
  assert.equal(detail.earlier.length, 1);

  const second = ship(svc, sam, ids.theme.sso, 'Fixed and live again');
  assert.equal(second.follow_ups_created, 2);
  const rows = fus(db, ids.theme.sso);
  assert.deepEqual(rows.filter((f) => f.shipped_change_id === second.status_change_id).map((f) => [f.customer, f.status]),
    [['Acme Corp', 'pending'], ['Harbor Studio', 'pending']]);
  assert.deepEqual(rows.filter((f) => f.shipped_change_id === first.status_change_id).map((f) => [f.customer, f.status]),
    [['Acme Corp', 'emailed'], ['Harbor Studio', 'cancelled']], 'the first list stays as history');
  const view = svc.followUpsForTheme(ids.theme.sso);
  assert.equal(view.current.shipped_change_id, second.status_change_id);
  assert.equal(view.current.items.length, 2);
  assert.equal(view.earlier.length, 1);
  // The seeded CSV export shipment: moving it to Not planned cancels Ridgeway.
  svc.changeStatus(person('Maya Chen'), ids.theme.csv, { status: 'not_planned', note: 'Pulled the feature' });
  assert.deepEqual(fus(db, ids.theme.csv).map((f) => f.status), ['cancelled']);
});

test('R9: while Shipped, an account that gains evidence or a vote joins the same list, once; archived accounts never do', () => {
  const { svc, db, ids, person, customer } = setup();
  const maya = person('Maya Chen');
  const jo = person('Jo Park');
  const shippedChange = fus(db, ids.theme.csv)[0].shipped_change_id;
  // Harbor's quote (F5) linked to the shipped CSV export theme: Harbor joins the list (section 12).
  const linked = svc.linkFeedback(jo, ids.feedback.F5, { theme_id: ids.theme.csv });
  assert.equal(linked.addedToFollowUps, true);
  // Olsen votes for CSV export: Olsen joins too.
  assert.equal(svc.recordVote(jo, ids.theme.csv, customer('Olsen & Co').id).added_to_follow_ups, true);
  assert.deepEqual(fus(db, ids.theme.csv).map((f) => [f.customer, f.status, f.shipped_change_id === shippedChange]),
    [['Ridgeway', 'pending', true], ['Harbor Studio', 'pending', true], ['Olsen & Co', 'pending', true]]);
  // Ridgeway is already on the list (and then emailed): more evidence never adds a second follow-up.
  svc.sendUpdate(maya, followUpOf(svc, 'CSV export', 'Ridgeway').id);
  const extra = svc.captureFeedback(jo, { customer_id: customer('Ridgeway').id, source: 'call', from_name: 'Ana Ruiz', from_email: 'ana@ridgeway.example', quote: 'Also need the export in Excel format please.' });
  assert.equal(svc.linkFeedback(jo, extra.id, { theme_id: ids.theme.csv }).addedToFollowUps, false);
  assert.equal(fus(db, ids.theme.csv).length, 3);
  // An archived account gaining evidence on a shipped theme is not added.
  const acme = customer('Acme Corp');
  svc.setCustomerArchived(person('Dana Ruiz'), acme.id, true);
  assert.equal(svc.linkFeedback(jo, ids.feedback.F1, { theme_id: ids.theme.csv }).addedToFollowUps, false);
  assert.equal(fus(db, ids.theme.csv).length, 3);
  // A theme that is not Shipped gets no follow-ups from new evidence or votes.
  svc.recordVote(jo, ids.theme.slack, customer('Ridgeway').id);
  assert.equal(fus(db, ids.theme.slack).length, 0);
});

test('R9 / section 12: an account archived before shipping is not added to the new list', () => {
  const { svc, db, ids, person, customer } = setup();
  svc.setCustomerArchived(person('Dana Ruiz'), customer('Harbor Studio').id, true);
  assert.equal(ship(svc, person('Sam Okafor'), ids.theme.sso).follow_ups_created, 1);
  assert.deepEqual(fus(db, ids.theme.sso).map((f) => f.customer), ['Acme Corp']);
});

// ---------- the retry job (section 10) ----------

test('section 10: a failed send never blocks the action; the job retries it, and a later success clears the error', () => {
  const { svc, db, person, mail } = setup();
  mail.fail = true;
  const fu = followUpOf(svc, 'CSV export', 'Ridgeway');
  svc.sendUpdate(person('Maya Chen'), fu.id);
  assert.equal(svc.getFollowUp(fu.id).status, 'emailed', 'the action still succeeds');
  const n = followUpMail(db)[0];
  assert.deepEqual([n.status, n.error], ['failed', 'SMTP 451 temporary failure']);

  const stillFailing = svc.runRetryJob();
  assert.deepEqual([stillFailing.found, stillFailing.retried, stillFailing.failed, stillFailing.gave_up], [1, 1, 0 + 1, 0]);
  mail.fail = false;
  const ok = svc.runRetryJob();
  assert.deepEqual([ok.found, ok.retried, ok.logged, ok.failed], [1, 1, 1, 0]);
  const after = db.prepare('SELECT * FROM notification WHERE id = ?').get(n.id);
  assert.deepEqual([after.status, after.error], ['logged', null]);
  assert.equal(svc.runRetryJob().found, 0, 'nothing left to retry');
  assert.equal(mail.sent.length, 1, 'delivered exactly once');
});

test('section 10: a failed notification is retried at most 5 times, then left as failed', () => {
  const { svc, db, mail } = setup();
  mail.fail = true;
  const id = svc.queueNotification({ kind: 'test', to_email: 'x@example.com', subject: 'Hello', body: 'Body' });
  for (let i = 1; i <= 5; i++) {
    const r = svc.runRetryJob();
    assert.deepEqual([r.retried, r.failed, r.gave_up], [1, 1, 0], `run ${i}`);
  }
  const sixth = svc.runRetryJob();
  assert.deepEqual([sixth.found, sixth.retried, sixth.gave_up], [1, 0, 1]);
  mail.fail = false;
  svc.runRetryJob();
  assert.equal(db.prepare('SELECT status FROM notification WHERE id = ?').get(id).status, 'failed', 'no sixth retry');
  assert.equal(db.prepare('SELECT retries FROM notification_attempt WHERE notification_id = ?').get(id).retries, 5);
  assert.equal(svc.getNotification(svc.listPeople().find((p) => p.is_admin), id).retries, 5);
});

test('section 10: logged and sent notifications are never retried; a stale pending one is picked up', () => {
  const { svc, db, clock } = setup();
  svc.queueNotification({ kind: 'test', to_email: 'a@example.com', subject: 'A', body: 'A' });
  db.prepare(`INSERT INTO notification (id, kind, to_email, subject, body, status, created_at) VALUES ('ntf_stuck', 'test', 'b@example.com', 'B', 'B', 'pending', ?)`)
    .run(clock.nowIso());
  assert.equal(svc.runRetryJob().found, 0, 'a fresh pending notification may still be sending');
  clock.advance(20 * 60_000);
  const r = svc.runRetryJob();
  assert.deepEqual([r.found, r.retried, r.logged], [1, 1, 1]);
  assert.equal(db.prepare("SELECT status FROM notification WHERE id = 'ntf_stuck'").get().status, 'logged');
});

// ---------- Delete (R14) ----------

test('R14: an admin deletes Rosa Diaz\'s quote; the event keeps only the id, the account and the theme', () => {
  const { svc, db, ids, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const r = svc.deleteFeedback(dana, ids.feedback.F5);
  assert.equal(r.id, ids.feedback.F5);
  assert.equal(svc.getFeedback(ids.feedback.F5), null);
  assert.equal(svc.listFeedback({ tab: 'inbox' }).counts.inbox, 0);
  const ev = events(db, 'feedback_deleted');
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].actor_id, ev[0].feedback_id, ev[0].theme_id], [dana.id, ids.feedback.F5, null]);
  assert.deepEqual(JSON.parse(ev[0].data), { customer_id: customer('Harbor Studio').id, theme_id: null });
  const all = JSON.stringify(svc.listActivity({}).events);
  assert.doesNotMatch(all, /progress link without logging in/, 'the quote is gone from the activity log');
  assert.doesNotMatch(all, /rosa@harbor\.example|Rosa Diaz/, 'so is the sender');
  assert.throws(() => svc.deleteFeedback(dana, ids.feedback.F5), (e) => e.status === 404);
});

test('R14: members cannot delete; deleting linked evidence updates metrics and removes the address from future follow-up emails', () => {
  const { svc, db, ids, person } = setup();
  assert.throws(() => svc.deleteFeedback(person('Jo Park'), ids.feedback.F2), (e) => e.status === 403 && e.message === 'Only admins can delete feedback.');
  assert.throws(() => svc.deleteFeedback(null, ids.feedback.F2), (e) => e.status === 401);
  assert.ok(svc.getFeedback(ids.feedback.F2));
  assert.equal(events(db, 'feedback_deleted').length, 0);

  const sam = person('Sam Okafor');
  ship(svc, sam, ids.theme.sso);
  svc.deleteFeedback(person('Dana Ruiz'), ids.feedback.F2); // Tom Becker's call
  const ev = events(db, 'feedback_deleted')[0];
  assert.equal(ev.theme_id, ids.theme.sso);
  assert.doesNotMatch(ev.data, /@|Okta|Tom/);
  const sso = svc.themeWithMetrics(ids.theme.sso);
  assert.deepEqual([sso.evidence, sso.accounts, sso.mrr_cents], [1, 1, 240000]);
  const acme = followUpOf(svc, 'Single sign-on', 'Acme Corp');
  assert.deepEqual(acme.contacts.map((c) => c.email), ['priya@acme.example']);
  svc.sendUpdate(sam, acme.id);
  assert.deepEqual(followUpMail(db).map((m) => m.to_email), ['priya@acme.example']);
});

// ---------- CSV export ----------

test('export: themes CSV has name, status, owner, evidence, accounts, MRR and votes; Single sign-on is 2, 1, 2400.00, 2', () => {
  const { svc, person } = setup();
  const rows = parseCsv(svc.exportThemesCsv(person('Jo Park')));
  assert.deepEqual(rows, [
    ['name', 'status', 'owner', 'evidence', 'accounts', 'mrr', 'votes'],
    ['Single sign-on', 'Planned', 'Sam Okafor', '2', '1', '2400.00', '2'],
    ['CSV export', 'Shipped', 'Maya Chen', '1', '1', '890.00', '0'],
    ['Slack alerts', '', '', '1', '1', '149.00', '0'],
  ]);
  assert.deepEqual(parseCsv(svc.exportThemesCsv(person('Jo Park'), { sort: 'mrr' })).slice(1).map((r) => r[0]), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.throws(() => svc.exportThemesCsv(null), (e) => e.status === 401);
});

test('export: feedback CSV has customer, source, received date, theme and state, and never an email address', () => {
  const { svc, ids, person } = setup();
  svc.receiveInbound({ external_id: 'zd-9', from_email: 'nina@newco.example', from_name: 'Nina', text: 'Please add dark mode to the app.' });
  svc.dismissFeedback(person('Jo Park'), ids.feedback.F4, { reason: 'Duplicate of another request' });
  const csv = svc.exportFeedbackCsv(person('Jo Park'));
  assert.doesNotMatch(csv, /@/, 'no email addresses anywhere');
  assert.doesNotMatch(csv, /Priya|Rosa|SSO/, 'no sender names or quotes either');
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], ['customer', 'source', 'received_date', 'theme', 'state']);
  assert.equal(rows.length, 7);
  const byCustomer = (name, source) => rows.find((r) => r[0] === name && r[1] === source);
  assert.deepEqual(byCustomer('Acme Corp', 'Ticket'), ['Acme Corp', 'Ticket', '2026-10-19', 'Single sign-on', 'Linked']);
  assert.deepEqual(byCustomer('Harbor Studio', 'Call'), ['Harbor Studio', 'Call', '2026-10-27', '', 'Inbox']);
  assert.deepEqual(byCustomer('Olsen & Co', 'In-app'), ['Olsen & Co', 'In-app', '2026-10-22', '', 'Dismissed']);
  assert.deepEqual(rows[1], ['', 'Email', '2026-10-28', '', 'Inbox'], 'newest first; Needs customer has a blank customer');
  assert.throws(() => svc.exportFeedbackCsv(null), (e) => e.status === 401);
});
