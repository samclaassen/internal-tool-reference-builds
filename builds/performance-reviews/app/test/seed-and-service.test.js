'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { freshApp } = require('../testkit/helpers');
const { fmtDateTime } = require('../lib/time');

const admin = { id: 'p_hannah', role: 'admin', active: 1 };

test('reset anchors the dev clock to Thu Oct 15 2026, 10:00 America/Chicago', () => {
  const app = freshApp();
  assert.equal(app.clock.today(), '2026-10-15');
  assert.match(fmtDateTime(app.clock.nowIso()), /^Thu Oct 15, 2026, 10:00 CDT$/);
  app.close();
});

test('seed: nine people, Hannah is the admin, Nate started Oct 1', () => {
  const app = freshApp();
  const people = app.svc.listPeople();
  assert.equal(people.length, 9);
  assert.deepEqual(people.filter((p) => p.role === 'admin').map((p) => p.name), ['Hannah Cole']);
  assert.equal(app.svc.getPersonByEmail('nate@pinecrest.example').start_date, '2026-10-01');
  assert.equal(app.svc.getPersonByEmail('dan@pinecrest.example').manager_id, null);
  assert.equal(app.svc.getPersonByEmail('ivy@pinecrest.example').manager_id, 'p_marcus');
  app.close();
});

test('seed: H2 2026 has seven reviews with the right states and dates', () => {
  const app = freshApp();
  const c = app.svc.getCycle('c_h2_2026');
  assert.equal(c.status, 'active');
  assert.deepEqual([c.start_date_cutoff, c.self_due, c.peer_due, c.manager_due, c.release_on], ['2026-09-30', '2026-10-22', '2026-10-29', '2026-11-05', '2026-11-12']);
  assert.equal(c.share_peer_feedback, 1);
  assert.equal(c.peer_min_for_sharing, 2);
  assert.match(fmtDateTime(c.launched_at), /^Mon Oct 12, 2026/);
  const reviews = app.svc.reviewsForCycle('c_h2_2026');
  assert.equal(reviews.length, 7);
  const byName = Object.fromEntries(reviews.map((r) => [r.employee_name, r]));
  assert.ok(!byName['Dan Price'] && !byName['Nate Bell']);
  assert.equal(byName['Ivy Tan'].self_status, 'submitted');
  assert.equal(byName['Kai Moore'].self_status, 'submitted');
  assert.equal(byName['Sofia Ruiz'].self_status, 'submitted');
  assert.equal(byName['Leo Grant'].self_status, 'draft');
  for (const n of ['Ella Ford', 'Marcus Webb', 'Hannah Cole']) assert.equal(byName[n].self_status, 'not_started');
  for (const r of reviews) assert.equal(r.manager_status, 'not_started');
  // Submitted self reviews have full answers; Leo's draft is partial.
  for (const id of ['r_h2_ivy', 'r_h2_kai', 'r_h2_sofia']) {
    const a = app.svc.answersFor(id, 'self');
    assert.equal(a.length, 5);
    for (const x of a) assert.ok((x.text && x.text.length >= 20) || (x.rating >= 1 && x.rating <= 5));
  }
  assert.ok(app.svc.answersFor('r_h2_leo', 'self').length >= 1);
  assert.ok(app.svc.answersFor('r_h2_leo', 'self').length < 5);
  app.close();
});

test('seed: peer requests and the H1 2026 history', () => {
  const app = freshApp();
  const ivyPeers = app.svc.peerRequestsForReview('r_h2_ivy');
  assert.deepEqual(ivyPeers.map((p) => [p.peer_name, p.status, p.decided_by]), [['Kai Moore', 'approved', 'p_marcus'], ['Leo Grant', 'approved', 'p_marcus']]);
  const kaiPeers = app.svc.peerRequestsForReview('r_h2_kai');
  assert.deepEqual(kaiPeers.map((p) => [p.peer_name, p.status]), [['Ella Ford', 'proposed'], ['Ivy Tan', 'proposed']]);
  const h1 = app.svc.getCycle('c_h1_2026');
  assert.equal(h1.status, 'closed');
  const r = app.svc.getReview('r_h1_ivy');
  assert.equal(r.overall_rating, 4);
  assert.equal(r.calibrated_rating, null);
  assert.ok(r.released_at && r.acknowledged_at);
  app.close();
});

test('seed dates are relative to the anchor (SEED_NOW)', () => {
  const app = freshApp({ SEED_NOW: '2027-03-04T10:00' });
  assert.equal(app.clock.today(), '2027-03-04');
  const c = app.svc.getCycle('c_h2_2026');
  assert.equal(c.self_due, '2027-03-11');
  assert.equal(c.start_date_cutoff, '2027-02-17');
  assert.equal(app.svc.getPersonByEmail('nate@pinecrest.example').start_date, '2027-02-18');
  app.close();
});

test('R10: events are append-only', () => {
  const app = freshApp();
  assert.ok(app.db.prepare('SELECT COUNT(*) AS n FROM events').get().n > 0);
  assert.throws(() => app.db.prepare("UPDATE events SET type = 'x'").run(), /append-only/);
  assert.throws(() => app.db.prepare('DELETE FROM events').run(), /append-only/);
  app.close();
});

test('clock: set and advance', () => {
  const app = freshApp();
  app.clock.advanceDays(4);
  assert.equal(app.clock.today(), '2026-10-19');
  app.clock.setTo(new Date('2026-10-23T14:00:00Z'));
  assert.equal(app.clock.today(), '2026-10-23');
  app.close();
});

test('R1: only one cycle open at a time', () => {
  const app = freshApp();
  const c = app.svc.createCycle(admin, { name: 'H1 2027', template_id: 't_half_year', start_date_cutoff: '2026-10-10', self_due: '2026-10-20', peer_due: '2026-10-27', manager_due: '2026-11-03', release_on: '2026-11-10', share_peer_feedback: '1', peer_min_for_sharing: '2' });
  assert.throws(() => app.svc.launchCycle(admin, c.id), (e) => e.status === 409 && /H2 2026 is still open/.test(e.message));
  app.close();
});

test('R1: launch creates reviews by the cutoff rule, fixes the manager, emails each employee', () => {
  const app = freshApp();
  app.db.prepare("UPDATE cycles SET status = 'closed', closed_at = ? WHERE id = 'c_h2_2026'").run(app.clock.nowIso());
  const before = app.db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n;
  const c = app.svc.createCycle(admin, { name: 'Q4 2026', template_id: 't_half_year', start_date_cutoff: '2026-10-01', self_due: '2026-10-22', peer_due: '2026-10-29', manager_due: '2026-11-05', release_on: '2026-11-12', share_peer_feedback: '1', peer_min_for_sharing: '2' });
  const { reviewIds } = app.svc.launchCycle(admin, c.id);
  assert.equal(reviewIds.length, 8); // cutoff Oct 1 includes Nate; Dan has no manager
  const names = app.svc.reviewsForCycle(c.id).map((r) => r.employee_name);
  assert.ok(names.includes('Nate Bell') && !names.includes('Dan Price'));
  const mails = app.db.prepare('SELECT * FROM notifications ORDER BY rowid').all().slice(before);
  assert.equal(mails.length, 8);
  assert.ok(mails.every((m) => m.status === 'logged' && m.kind === 'cycle_launched'));
  assert.ok(mails.some((m) => m.to_email === 'leo@pinecrest.example' && m.subject === 'Q4 2026 review: your self review is due Thu Oct 22'));
  // The manager on a review is fixed at launch.
  app.svc.updatePerson(admin, 'p_ivy', { ...app.svc.getPerson('p_ivy'), manager_id: 'p_sofia', active: '1' });
  const ivyReview = app.svc.reviewForEmployee(c.id, 'p_ivy');
  assert.equal(ivyReview.manager_id, 'p_marcus');
  assert.equal(app.svc.getCycle(c.id).status, 'active');
  assert.ok(app.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'cycle.launched' AND data LIKE ?").get(`%${c.id}%`).n === 1);
  app.close();
});

test('R1: launch refuses dates out of order and an already launched cycle', () => {
  const app = freshApp();
  app.db.prepare("UPDATE cycles SET status = 'closed' WHERE id = 'c_h2_2026'").run();
  const c = app.svc.createCycle(admin, { name: 'Bad', template_id: 't_half_year', start_date_cutoff: '2026-10-01', self_due: '2026-10-29', peer_due: '2026-10-22', manager_due: '2026-11-05', release_on: '2026-11-05', peer_min_for_sharing: '2' });
  assert.throws(() => app.svc.launchCycle(admin, c.id), (e) => e.status === 422 && e.errors.length === 2);
  assert.equal(app.svc.getCycle(c.id).status, 'draft');
  assert.equal(app.svc.reviewsForCycle(c.id).length, 0);
  assert.throws(() => app.svc.launchCycle(admin, 'c_h1_2026'), (e) => e.status === 409);
  app.close();
});

test('self review: save draft, submit, then read-only (R3) with events', () => {
  const app = freshApp();
  const leo = app.svc.getPerson('p_leo');
  const full = { went_well: 'I took over the search indexing service.', do_better: 'Write tests earlier in each project.', quality: '4', collaboration: '3', ownership: '4' };
  assert.throws(() => app.svc.saveSelf(leo, 'r_h2_leo', { ...full, do_better: '' }, { submit: true }), (e) => e.status === 422);
  assert.equal(app.svc.getReview('r_h2_leo').self_status, 'draft');
  app.svc.saveSelf(leo, 'r_h2_leo', { ...full, do_better: 'short' }, { submit: false });
  assert.equal(app.svc.getReview('r_h2_leo').self_status, 'draft');
  const r = app.svc.saveSelf(leo, 'r_h2_leo', full, { submit: true });
  assert.equal(r.self_status, 'submitted');
  assert.equal(require('../lib/time').localDate(new Date(r.self_submitted_at)), '2026-10-15'); // dev clock, not wall clock
  assert.throws(() => app.svc.saveSelf(leo, 'r_h2_leo', full, { submit: false }), (e) => e.status === 403);
  const types = app.db.prepare("SELECT type FROM events WHERE data LIKE '%r_h2_leo%' ORDER BY rowid").all().map((e) => e.type);
  assert.ok(types.includes('self_review.draft_saved') && types.includes('self_review.submitted'));
  app.close();
});

test('self review: nobody but the employee can write it', () => {
  const app = freshApp();
  for (const id of ['p_marcus', 'p_hannah', 'p_kai']) {
    assert.throws(() => app.svc.saveSelf(app.svc.getPerson(id), 'r_h2_leo', { went_well: 'x'.repeat(30) }, { submit: false }), (e) => e.status === 403);
  }
  app.close();
});

test('people: validation of email, domain, duplicates, manager loops and the last admin', () => {
  const app = freshApp();
  const base = { name: 'Rae Long', email: 'rae@pinecrest.example', title: 'Engineer', team: 'Engineering', role: 'member', manager_id: 'p_marcus', start_date: '2026-10-14', active: '1' };
  const p = app.svc.createPerson(admin, { ...base, email: 'RAE@Pinecrest.example' });
  assert.equal(p.email, 'rae@pinecrest.example');
  assert.throws(() => app.svc.createPerson(admin, base), (e) => e.status === 422 && /already belongs/.test(e.message));
  assert.throws(() => app.svc.createPerson(admin, { ...base, email: 'rae@gmail.com' }), (e) => e.status === 422);
  assert.throws(() => app.svc.updatePerson(admin, 'p_marcus', { ...app.svc.getPerson('p_marcus'), manager_id: 'p_ivy', active: '1' }), (e) => e.status === 422 && /reports to this person/.test(e.message));
  assert.throws(() => app.svc.updatePerson(admin, 'p_hannah', { ...app.svc.getPerson('p_hannah'), role: 'member', active: '1' }), (e) => /active admin/.test(e.message));
  app.close();
});

test('templates: in-use templates are read-only; new ones can be created', () => {
  const app = freshApp();
  const t = app.svc.getTemplate('t_half_year');
  assert.equal(app.svc.templateInUse(t.id), true);
  assert.throws(() => app.svc.updateTemplate(admin, t.id, 'x', t.questions), (e) => e.status === 409);
  const copy = app.svc.duplicateTemplate(admin, t.id);
  assert.equal(copy.questions.length, t.questions.length);
  const upd = app.svc.updateTemplate(admin, copy.id, 'Annual review', copy.questions.filter((q) => q.id !== 'ownership'));
  assert.equal(upd.name, 'Annual review');
  assert.equal(upd.questions.length, t.questions.length - 1);
  app.close();
});

test('sign-in check: active people in the company domain only', () => {
  const app = freshApp();
  assert.equal(app.svc.signInCheck('Leo@Pinecrest.example').ok, true);
  assert.equal(app.svc.signInCheck('zed@pinecrest.example').message, 'Ask people operations to add you.');
  assert.equal(app.svc.signInCheck('leo@gmail.com').message, 'Ask people operations to add you.');
  app.db.prepare("UPDATE persons SET active = 0 WHERE id = 'p_leo'").run();
  assert.equal(app.svc.signInCheck('leo@pinecrest.example').ok, false);
  app.close();
});
