// Phase 3: theme metrics and ranking (section 6), votes (R6), promotion (R7), status changes (R8),
// owner changes and their notifications (section 10). Service level, on a fresh seed per test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { rankThemes, validateStatusNote, NEEDS_EVIDENCE_TO_PROMOTE } from '../src/rules.js';

const names = (list) => list.map((t) => t.name);
const metrics = (t) => ({ evidence: t.evidence, accounts: t.accounts, mrr_cents: t.mrr_cents, votes: t.votes });
const themeByName = (svc, name) => svc.listThemesRanked().themes.find((t) => t.name === name);
const events = (db, type) => db.prepare('SELECT * FROM event WHERE type = ? ORDER BY created_at, rowid').all(type)
  .map((e) => ({ ...e, data: e.data ? JSON.parse(e.data) : null }));
const outbox = (db) => db.prepare("SELECT * FROM notification WHERE kind LIKE 'theme_%' ORDER BY created_at, rowid").all();
const count = (db, sql) => db.prepare(sql).get().n;

// ---------- rules ----------

test('rules: ranking sorts highest first and breaks ties by name A to Z (ignoring case)', () => {
  const rows = [
    { name: 'slack alerts', evidence: 1, mrr_cents: 100, votes: 0 },
    { name: 'CSV export', evidence: 1, mrr_cents: 500, votes: 0 },
    { name: 'Single sign-on', evidence: 2, mrr_cents: 50, votes: 2 },
  ];
  assert.deepEqual(names(rankThemes(rows, 'evidence')), ['Single sign-on', 'CSV export', 'slack alerts']);
  assert.deepEqual(names(rankThemes(rows, 'mrr')), ['CSV export', 'slack alerts', 'Single sign-on']);
  assert.deepEqual(names(rankThemes(rows, 'votes')), ['Single sign-on', 'CSV export', 'slack alerts']);
  assert.deepEqual(names(rankThemes(rows, 'nonsense')), names(rankThemes(rows, 'evidence')));
  assert.equal(rows[0].name, 'slack alerts', 'the input is not mutated');
});

test('rules: status notes are trimmed and must be 5 to 500 characters', () => {
  assert.equal(validateStatusNote('  Work started  '), 'Work started');
  assert.throws(() => validateStatusNote(''), /at least 5 characters/);
  assert.throws(() => validateStatusNote(' ok '), /at least 5 characters/);
  assert.throws(() => validateStatusNote('x'.repeat(501)), /at most 500/);
  assert.equal(validateStatusNote('x'.repeat(500)).length, 500);
});

// ---------- metrics and ranking (section 6 worked examples) ----------

test('metrics: the seed matches the section 6 table', () => {
  const { svc } = setup();
  assert.deepEqual(metrics(themeByName(svc, 'Single sign-on')), { evidence: 2, accounts: 1, mrr_cents: 240000, votes: 2 });
  assert.deepEqual(metrics(themeByName(svc, 'CSV export')), { evidence: 1, accounts: 1, mrr_cents: 89000, votes: 0 });
  assert.deepEqual(metrics(themeByName(svc, 'Slack alerts')), { evidence: 1, accounts: 1, mrr_cents: 14900, votes: 0 });
});

test('ranking: by Evidence, MRR and Votes as in section 6', () => {
  const { svc } = setup();
  assert.deepEqual(names(svc.listThemesRanked({ sort: 'evidence' }).themes), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.deepEqual(names(svc.listThemesRanked({ sort: 'mrr' }).themes), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.deepEqual(names(svc.listThemesRanked({ sort: 'votes' }).themes), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.equal(svc.listThemesRanked({ sort: 'bogus' }).sort, 'evidence');
});

test('metrics: Harbor Studio\'s vote counts as a vote but adds no MRR', () => {
  const { svc } = setup();
  const sso = themeByName(svc, 'Single sign-on');
  assert.equal(sso.votes, 2);
  assert.equal(sso.mrr_cents, 240000, 'Harbor ($490) voted but has no evidence');
  assert.equal(sso.accounts, 1);
});

test('metrics: moving Acme\'s call to Slack alerts gives $2,549 there and keeps $2,400 on Single sign-on', () => {
  const { svc, ids, person } = setup();
  const maya = person('Maya Chen');
  svc.linkFeedback(maya, ids.feedback.F2, { theme_id: ids.theme.slack });
  assert.deepEqual(metrics(themeByName(svc, 'Single sign-on')), { evidence: 1, accounts: 1, mrr_cents: 240000, votes: 2 });
  assert.deepEqual(metrics(themeByName(svc, 'Slack alerts')), { evidence: 2, accounts: 2, mrr_cents: 254900, votes: 0 });
  // Ranking by MRR now puts Slack alerts first; Single sign-on and CSV export follow.
  assert.deepEqual(names(svc.listThemesRanked({ sort: 'mrr' }).themes), ['Slack alerts', 'Single sign-on', 'CSV export']);
});

test('metrics: the same account quoted twice counts its MRR once; an MRR change applies everywhere at once', () => {
  const { svc, ids, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const acme = customer('Acme Corp');
  const extra = svc.captureFeedback(dana, { customer_id: acme.id, source: 'email', from_name: 'Priya Shah', from_email: 'priya@acme.example', quote: 'Following up again about SSO for our team.', received_at: '' });
  svc.linkFeedback(dana, extra.id, { theme_id: ids.theme.sso });
  assert.deepEqual(metrics(themeByName(svc, 'Single sign-on')), { evidence: 3, accounts: 1, mrr_cents: 240000, votes: 2 });
  svc.updateCustomer(dana, acme.id, { mrr: '3000' });
  assert.equal(themeByName(svc, 'Single sign-on').mrr_cents, 300000);
});

test('metrics: an archived account\'s evidence still counts in Evidence and MRR', () => {
  const { svc, person, customer } = setup();
  svc.setCustomerArchived(person('Dana Ruiz'), customer('Ridgeway').id, true);
  assert.deepEqual(metrics(themeByName(svc, 'CSV export')), { evidence: 1, accounts: 1, mrr_cents: 89000, votes: 0 });
});

test('metrics: dismissed and unlinked feedback is not evidence', () => {
  const { svc, ids, person } = setup();
  const jo = person('Jo Park');
  svc.dismissFeedback(jo, ids.feedback.F4, { reason: 'Duplicate of a call note' });
  assert.deepEqual(metrics(themeByName(svc, 'Slack alerts')), { evidence: 0, accounts: 0, mrr_cents: 0, votes: 0 });
  svc.unlinkFeedback(jo, ids.feedback.F3);
  assert.equal(themeByName(svc, 'CSV export').evidence, 0);
});

test('theme detail: quotes with account and sender, votes, accounts and history', () => {
  const { svc, ids } = setup();
  const d = svc.getThemeDetail(ids.theme.sso);
  assert.equal(d.theme.name, 'Single sign-on');
  assert.deepEqual(d.evidence.map((f) => f.from_name).sort(), ['Priya Shah', 'Tom Becker']);
  assert.ok(d.evidence.every((f) => f.customer_name === 'Acme Corp'));
  assert.deepEqual(d.votes.map((v) => v.customer_name), ['Acme Corp', 'Harbor Studio']);
  assert.deepEqual(d.accounts.map((a) => [a.name, a.quotes]), [['Acme Corp', 2]]);
  assert.deepEqual(d.history.map((s) => [s.from_status, s.to_status, s.note]), [
    [null, 'under_review', 'Promoted to the roadmap'], ['under_review', 'planned', 'Scheduled for this quarter'],
  ]);
  assert.throws(() => svc.getThemeDetail('thm_nope'), (e) => e.status === 404);
});

test('roadmap: promoted themes in five lanes; Slack alerts is not on it', () => {
  const { svc } = setup();
  const lanes = svc.roadmap();
  assert.deepEqual(lanes.map((l) => l.label), ['Under review', 'Planned', 'In progress', 'Shipped', 'Not planned']);
  const byLane = Object.fromEntries(lanes.map((l) => [l.status, names(l.themes)]));
  assert.deepEqual(byLane, { under_review: [], planned: ['Single sign-on'], in_progress: [], shipped: ['CSV export'], not_planned: [] });
  assert.equal(lanes[1].themes[0].owner_name, 'Sam Okafor');
});

// ---------- votes (R6) ----------

test('R6: a second vote from the same account is refused with the spec message, and nothing changes', () => {
  const { svc, db, ids, person, customer } = setup();
  const before = count(db, 'SELECT COUNT(*) AS n FROM vote');
  assert.throws(() => svc.recordVote(person('Ben Cho'), ids.theme.sso, customer('Harbor Studio').id),
    (e) => e.status === 409 && e.message === 'Harbor Studio has already voted for Single sign-on.');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM vote'), before);
  assert.equal(themeByName(svc, 'Single sign-on').mrr_cents, 240000);
});

test('R6: recording and removing a vote writes vote_added and vote_removed', () => {
  const { svc, db, ids, person, customer } = setup();
  const ben = person('Ben Cho');
  const ridgeway = customer('Ridgeway');
  const r = svc.recordVote(ben, ids.theme.slack, ridgeway.id);
  assert.equal(r.theme.votes, 1);
  assert.equal(r.theme.mrr_cents, 14900, 'a vote adds no MRR');
  assert.equal(r.theme.evidence, 1, 'a vote adds no evidence');
  const added = events(db, 'vote_added').at(-1);
  assert.equal(added.theme_id, ids.theme.slack);
  assert.equal(added.data.customer_id, ridgeway.id);
  assert.equal(added.actor_id, ben.id);
  const removed = svc.removeVote(ben, ids.theme.slack, ridgeway.id);
  assert.equal(removed.theme.votes, 0);
  assert.equal(events(db, 'vote_removed').length, 1);
  assert.throws(() => svc.removeVote(ben, ids.theme.slack, ridgeway.id), (e) => e.status === 409 && /has not voted/.test(e.message));
  // After removal the account can vote again.
  svc.recordVote(ben, ids.theme.slack, ridgeway.id);
  assert.equal(themeByName(svc, 'Slack alerts').votes, 1);
});

test('R6: archived customers cannot vote; unknown customers and themes are refused', () => {
  const { svc, ids, person, customer } = setup();
  const dana = person('Dana Ruiz');
  svc.setCustomerArchived(dana, customer('Olsen & Co').id, true);
  assert.throws(() => svc.recordVote(dana, ids.theme.sso, customer('Olsen & Co').id), /Olsen & Co is archived and can't vote/);
  assert.throws(() => svc.recordVote(dana, ids.theme.sso, ''), (e) => e.status === 422);
  assert.throws(() => svc.recordVote(dana, ids.theme.sso, 'cus_nope'), (e) => e.status === 422);
  assert.throws(() => svc.recordVote(dana, 'thm_nope', customer('Ridgeway').id), (e) => e.status === 404);
});

// ---------- promotion (R7) ----------

test('R7: promoting needs an active owner; with Maya it goes to Under review and emails her', () => {
  const { svc, db, ids, person } = setup();
  const dana = person('Dana Ruiz');
  const maya = person('Maya Chen');
  assert.throws(() => svc.promoteTheme(dana, ids.theme.slack, {}), (e) => e.status === 422 && /Choose an owner/.test(e.message));
  assert.throws(() => svc.promoteTheme(dana, ids.theme.slack, { owner_id: 'per_nope' }), (e) => e.status === 422);
  assert.equal(svc.themeWithMetrics(ids.theme.slack).promoted_at, null, 'nothing saved');

  const r = svc.promoteTheme(dana, ids.theme.slack, { owner_id: maya.id });
  assert.equal(r.theme.status, 'under_review');
  assert.equal(r.theme.owner_id, maya.id);
  assert.ok(r.theme.promoted_at);
  const history = svc.getThemeDetail(ids.theme.slack).history;
  assert.deepEqual(history.map((s) => [s.from_status, s.to_status, s.note, s.actor_id]), [[null, 'under_review', 'Promoted to the roadmap', dana.id]]);
  const ev = events(db, 'promoted').at(-1);
  assert.equal(ev.theme_id, ids.theme.slack);
  assert.equal(ev.data.owner_id, maya.id);
  const mail = outbox(db);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'maya@northwind.example');
  assert.equal(mail[0].person_id, maya.id);
  assert.equal(mail[0].subject, 'You own Slack alerts on the roadmap');
  assert.equal(mail[0].status, 'logged');
  assert.equal(svc.roadmap().find((l) => l.status === 'under_review').themes[0].name, 'Slack alerts');
});

test('R7: promoting yourself as owner sends no email; an inactive owner is refused', () => {
  const { svc, db, ids, person } = setup();
  const dana = person('Dana Ruiz');
  const jo = person('Jo Park');
  svc.updatePerson(dana, person('Ben Cho').id, { active: false });
  assert.throws(() => svc.promoteTheme(jo, ids.theme.slack, { owner_id: person('Ben Cho').id }), /not active/);
  svc.promoteTheme(jo, ids.theme.slack, { owner_id: jo.id });
  assert.equal(outbox(db).length, 0);
});

test('R7: a theme with only votes cannot be promoted ("Dark mode")', () => {
  const { svc, db, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const dark = svc.createTheme(dana, { name: 'Dark mode' });
  svc.recordVote(dana, dark.id, customer('Ridgeway').id);
  assert.throws(() => svc.promoteTheme(dana, dark.id, { owner_id: person('Maya Chen').id }),
    (e) => e.status === 422 && e.message === NEEDS_EVIDENCE_TO_PROMOTE);
  assert.equal(svc.themeWithMetrics(dark.id).status, null);
  assert.equal(count(db, `SELECT COUNT(*) AS n FROM status_change WHERE theme_id = '${dark.id}'`), 0);
  assert.equal(events(db, 'promoted').filter((e) => e.theme_id === dark.id).length, 0);
});

test('R7: dismissing Olsen\'s quote leaves Slack alerts with no evidence, so it cannot be promoted', () => {
  const { svc, ids, person } = setup();
  const jo = person('Jo Park');
  svc.dismissFeedback(jo, ids.feedback.F4, { reason: 'Asked twice already' });
  assert.throws(() => svc.promoteTheme(jo, ids.theme.slack, { owner_id: jo.id }), (e) => e.message === NEEDS_EVIDENCE_TO_PROMOTE);
});

test('R7: an already promoted theme cannot be promoted again', () => {
  const { svc, ids, person } = setup();
  assert.throws(() => svc.promoteTheme(person('Jo Park'), ids.theme.sso, { owner_id: person('Jo Park').id }),
    (e) => e.status === 409 && /already on the roadmap \(Planned\)/.test(e.message));
});

// ---------- status changes (R8) ----------

test('R8: only the owner or an admin can change status; a member is refused', () => {
  const { svc, db, ids, person } = setup();
  const before = count(db, 'SELECT COUNT(*) AS n FROM status_change');
  assert.throws(() => svc.changeStatus(person('Jo Park'), ids.theme.sso, { status: 'in_progress', note: 'Work started' }),
    (e) => e.status === 403 && e.message === 'Only Sam Okafor (the owner) or an admin can change the status of Single sign-on.');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM status_change'), before);
  assert.equal(svc.themeWithMetrics(ids.theme.sso).status, 'planned');
});

test('R8: a note is required, the status must change, and it must be one of the five', () => {
  const { svc, ids, person } = setup();
  const sam = person('Sam Okafor');
  assert.throws(() => svc.changeStatus(sam, ids.theme.sso, { status: 'in_progress', note: '' }), (e) => e.status === 422 && /note/.test(e.message));
  assert.throws(() => svc.changeStatus(sam, ids.theme.sso, { status: 'in_progress', note: 'abc' }), (e) => e.status === 422);
  assert.throws(() => svc.changeStatus(sam, ids.theme.sso, { status: 'planned', note: 'Still planned' }),
    (e) => e.status === 409 && e.message === 'Single sign-on is already Planned.');
  assert.throws(() => svc.changeStatus(sam, ids.theme.sso, { status: 'done', note: 'Finished it' }), (e) => e.status === 422);
  assert.equal(svc.themeWithMetrics(ids.theme.sso).status, 'planned');
});

test('R8: the owner moves Single sign-on to In progress; history keeps both earlier entries; no email to self', () => {
  const { svc, db, ids, person } = setup();
  const sam = person('Sam Okafor');
  const r = svc.changeStatus(sam, ids.theme.sso, { status: 'in_progress', note: 'Work started', expected_status: 'planned' });
  assert.equal(r.theme.status, 'in_progress');
  const history = svc.getThemeDetail(ids.theme.sso).history;
  assert.deepEqual(history.map((s) => s.note), ['Promoted to the roadmap', 'Scheduled for this quarter', 'Work started']);
  assert.deepEqual([history[2].from_status, history[2].to_status, history[2].actor_id], ['planned', 'in_progress', sam.id]);
  const ev = events(db, 'status_changed').at(-1);
  assert.deepEqual([ev.data.from, ev.data.to, ev.data.note], ['planned', 'in_progress', 'Work started']);
  assert.equal(outbox(db).length, 0, 'the owner made the change, so nobody is emailed');
  assert.deepEqual(names(svc.roadmap().find((l) => l.status === 'in_progress').themes), ['Single sign-on']);
});

test('R8: an admin changing status emails the owner "{theme} is now {status}" with the note', () => {
  const { svc, db, ids, person } = setup();
  const dana = person('Dana Ruiz');
  svc.changeStatus(person('Sam Okafor'), ids.theme.sso, { status: 'in_progress', note: 'Work started' });
  svc.changeStatus(dana, ids.theme.sso, { status: 'planned', note: 'Paused for the release freeze' });
  const mail = outbox(db);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'sam@northwind.example');
  assert.equal(mail[0].subject, 'Single sign-on is now Planned');
  assert.match(mail[0].body, /Paused for the release freeze/);
  assert.match(mail[0].body, /Dana Ruiz moved Single sign-on/);
});

test('R8: any status can move to any other, including Shipped back to In progress; unpromoted themes have no status', () => {
  const { svc, ids, person } = setup();
  const maya = person('Maya Chen');
  svc.changeStatus(maya, ids.theme.csv, { status: 'in_progress', note: 'Found a bug after release' });
  svc.changeStatus(maya, ids.theme.csv, { status: 'not_planned', note: 'Reversed the decision' });
  svc.changeStatus(maya, ids.theme.csv, { status: 'under_review', note: 'Looking at it again' });
  assert.equal(svc.themeWithMetrics(ids.theme.csv).status, 'under_review');
  assert.equal(svc.getThemeDetail(ids.theme.csv).history.length, 6);
  assert.throws(() => svc.changeStatus(person('Dana Ruiz'), ids.theme.slack, { status: 'planned', note: 'Should not work' }),
    (e) => e.status === 409 && /not on the roadmap/.test(e.message));
});

test('R8: a stale form (status changed since the page loaded) is refused', () => {
  const { svc, ids, person } = setup();
  svc.changeStatus(person('Sam Okafor'), ids.theme.sso, { status: 'in_progress', note: 'Work started' });
  assert.throws(() => svc.changeStatus(person('Dana Ruiz'), ids.theme.sso, { status: 'shipped', note: 'Released today', expected_status: 'planned' }),
    (e) => e.status === 409 && /was moved to In progress by Sam Okafor/.test(e.message));
});

test('R8: status history is append-only in the database', () => {
  const { db } = setup();
  assert.throws(() => db.exec("UPDATE status_change SET note = 'edited note'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM status_change'), /append-only/);
});

// ---------- owner changes ----------

test('owner change: owner or admin only; new owner must be active and different; new owner is emailed', () => {
  const { svc, db, ids, person } = setup();
  const sam = person('Sam Okafor');
  const maya = person('Maya Chen');
  const jo = person('Jo Park');
  const dana = person('Dana Ruiz');
  assert.throws(() => svc.changeOwner(jo, ids.theme.sso, { owner_id: jo.id }), (e) => e.status === 403);
  assert.throws(() => svc.changeOwner(sam, ids.theme.sso, { owner_id: sam.id }), (e) => e.status === 409 && /already owns/.test(e.message));
  assert.throws(() => svc.changeOwner(sam, ids.theme.sso, {}), (e) => e.status === 422);
  svc.updatePerson(dana, person('Ben Cho').id, { active: false });
  assert.throws(() => svc.changeOwner(sam, ids.theme.sso, { owner_id: person('Ben Cho').id }), /not active/);
  assert.throws(() => svc.changeOwner(dana, ids.theme.slack, { owner_id: maya.id }), /not on the roadmap/);

  const r = svc.changeOwner(sam, ids.theme.sso, { owner_id: maya.id });
  assert.equal(r.theme.owner_id, maya.id);
  const ev = events(db, 'owner_changed').at(-1);
  assert.deepEqual([ev.data.from_owner_id, ev.data.owner_id, ev.actor_id], [sam.id, maya.id, sam.id]);
  let mail = outbox(db);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].to_email, mail[0].subject], ['maya@northwind.example', 'You own Single sign-on on the roadmap']);
  // Sam is no longer the owner, so he can no longer change the status; Maya can.
  assert.throws(() => svc.changeStatus(sam, ids.theme.sso, { status: 'in_progress', note: 'Work started' }), (e) => e.status === 403);
  svc.changeStatus(maya, ids.theme.sso, { status: 'in_progress', note: 'Work started' });
  // An admin making themself owner gets no email.
  svc.changeOwner(dana, ids.theme.sso, { owner_id: dana.id });
  mail = outbox(db);
  assert.equal(mail.length, 1);
});

// ---------- R13 and R15 ----------

test('R13: signed-out and inactive actors are refused for every theme action', () => {
  const { svc, ids, person, customer } = setup();
  const dana = person('Dana Ruiz');
  const inactive = svc.updatePerson(dana, person('Jo Park').id, { active: false });
  for (const actor of [null, inactive]) {
    assert.throws(() => svc.recordVote(actor, ids.theme.slack, customer('Ridgeway').id), (e) => e.status === 401 || e.status === 403);
    assert.throws(() => svc.removeVote(actor, ids.theme.sso, customer('Acme Corp').id), (e) => e.status === 401 || e.status === 403);
    assert.throws(() => svc.promoteTheme(actor, ids.theme.slack, { owner_id: dana.id }), (e) => e.status === 401 || e.status === 403);
    assert.throws(() => svc.changeStatus(actor, ids.theme.sso, { status: 'shipped', note: 'Released it' }), (e) => e.status === 401 || e.status === 403);
    assert.throws(() => svc.changeOwner(actor, ids.theme.sso, { owner_id: dana.id }), (e) => e.status === 401 || e.status === 403);
    assert.throws(() => svc.createTheme(actor, { name: 'Offline mode' }), (e) => e.status === 401 || e.status === 403);
  }
});

test('R15: refused theme actions write no events', () => {
  const { svc, db, ids, person, customer } = setup();
  const before = count(db, 'SELECT COUNT(*) AS n FROM event');
  const jo = person('Jo Park');
  const attempts = [
    () => svc.recordVote(jo, ids.theme.sso, customer('Harbor Studio').id),
    () => svc.promoteTheme(jo, ids.theme.slack, {}),
    () => svc.changeStatus(jo, ids.theme.sso, { status: 'shipped', note: 'Released it' }),
    () => svc.changeOwner(jo, ids.theme.sso, { owner_id: jo.id }),
  ];
  for (const a of attempts) assert.throws(a);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM event'), before);
});

test('createTheme: R5 applies to the New theme button; descriptions are limited to 1,000 characters', () => {
  const { svc, person } = setup();
  const jo = person('Jo Park');
  assert.throws(() => svc.createTheme(jo, { name: '  csv EXPORT ' }), (e) => e.message === 'A theme called CSV export already exists.');
  assert.throws(() => svc.createTheme(jo, { name: 'Offline mode', description: 'x'.repeat(1001) }), /1,000/);
  const t = svc.createTheme(jo, { name: ' Offline mode ', description: 'Work without a connection.' });
  assert.equal(t.name, 'Offline mode');
  assert.deepEqual(metrics(themeByName(svc, 'Offline mode')), { evidence: 0, accounts: 0, mrr_cents: 0, votes: 0 });
});
