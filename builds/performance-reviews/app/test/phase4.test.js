'use strict';
// Phase 4: the daily reminder job and the overdue list (R9), History (section 9,
// screen 5) and the CSV export (section 12).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, textOf, alertText } = require('../testkit/helpers');

const SECRET = 'test-cron-secret';
let srv;
test.beforeEach(async () => { srv = await startServer({ CRON_SECRET: SECRET }); });
test.afterEach(async () => { await srv.stop(); });

const JSON_H = { accept: 'application/json' };
const reminderMails = () => srv.app.db.prepare("SELECT * FROM notifications WHERE kind = 'reminder' ORDER BY rowid").all();
const recipients = (rows) => rows.map((n) => n.to_email.split('@')[0]).sort();
async function signedIn(first) { const c = srv.client(); await c.login(first); return c; }
async function setClock(to) {
  const r = await srv.client().post('/dev/clock', { to }, JSON_H);
  assert.equal(r.status, 200);
}
const SELF = {
  q_went_well: 'I took over the search indexing service and fixed the flaky deploys.',
  q_do_better: 'Write the plan down before starting larger pieces of work.',
  q_quality: '4', q_collaboration: '4', q_ownership: '4',
};
const MGR = {
  q_went_well: 'Leo stabilised the search indexing service and ended the weekly deploy failures.',
  q_do_better: 'Plan larger changes in writing first and ask for review earlier in the work.',
  q_quality: '4', q_collaboration: '3', q_ownership: '4', q_overall: '4',
};
const IVY_MGR = { ...MGR, q_went_well: 'Ivy shipped the billing export end to end and cut the job time sharply.', q_overall: '5' };
// Parse a CSV body (RFC 4180, CRLF) into rows of cells.
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r') { /* skip */ } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const HEADER = ['Employee', 'Team', 'Manager', 'Self status', 'Self submitted date', 'Peers approved', 'Peers submitted',
  'Manager status', 'Manager submitted date', 'Overall rating', 'Calibrated rating', 'Final rating', 'Released date', 'Acknowledged date'];

// ---------- Phase 4 acceptance checks ----------

test('acceptance 1: on Mon Oct 19 at 09:00 the job sends one self-review reminder each to Leo, Ella, Marcus and Hannah; a second run sends nothing more', async () => {
  await setClock('2026-10-19T09:00');
  const hannah = await signedIn('hannah');
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.equal(dash.status, 200);
  assert.equal((dash.text.match(/>Run reminder job now<\/button>/g) || []).length, 1, 'exactly one run button on the dashboard');
  assert.match(dash.text, /<form method="post" action="\/reminders\/run">/);

  const first = await hannah.post('/reminders/run', {}, { referer: `${srv.base}/cycles/c_h2_2026` });
  assert.equal(first.status, 303);
  assert.match(first.location, /^\/cycles\/c_h2_2026\?notice=.*#reminders$/);
  const mails = reminderMails();
  assert.deepEqual(recipients(mails), ['ella', 'hannah', 'leo', 'marcus']);
  for (const m of mails) {
    assert.equal(m.subject, 'Your self review is due in 3 days');
    assert.equal(m.status, 'logged');
    assert.match(m.body, /Thu Oct 22/);
  }
  const after = await hannah.get(first.location);
  assert.ok(textOf(after.text).includes('Reminder job ran for Mon Oct 19: 4 reminder emails sent (Ella Ford, Hannah Cole, Leo Grant, Marcus Webb).'));
  assert.match(after.text, /data-testid="reminder-last-run">Last run .*4 reminder emails sent/);

  const second = await hannah.post('/reminders/run', {}, JSON_H);
  assert.equal(second.status, 200);
  const j = JSON.parse(second.text);
  assert.equal(j.sent, 0);
  assert.equal(j.already_sent, 4);
  assert.equal(reminderMails().length, 4);
  // The cron endpoint and the dev button are the same job: still nothing more.
  const cron = await srv.client().post('/cron/reminders', {}, { 'x-cron-secret': SECRET });
  assert.equal(cron.status, 200);
  assert.equal(JSON.parse(cron.text).sent, 0);
  const dev = await srv.client().post('/dev/reminders', {}, JSON_H);
  assert.equal(JSON.parse(dev.text).sent, 0);
  assert.equal(reminderMails().length, 4);
});

test('acceptance 2: on Oct 23 Hannah\'s overdue list shows four self reviews: Leo, Ella, Marcus and Hannah', async () => {
  await setClock('2026-10-23T09:00');
  const hannah = await signedIn('hannah');
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.match(dash.text, /data-testid="overdue-count">4</);
  const rows = dash.text.match(/<tr data-testid="overdue-row"[^>]*>[\s\S]*?<\/tr>/g) || [];
  assert.equal(rows.length, 4);
  for (const r of rows) assert.match(r, /data-step="self"/);
  const who = rows.map((r) => textOf(/data-testid="overdue-who">([\s\S]*?)<\/td>/.exec(r)[1]).trim()).sort();
  assert.deepEqual(who, ['Ella Ford', 'Hannah Cole', 'Leo Grant', 'Marcus Webb']);
  const j = JSON.parse((await hannah.get('/cycles/c_h2_2026/overdue', JSON_H)).text);
  assert.deepEqual(j.overdue.map((o) => o.person).sort(), ['Ella Ford', 'Hannah Cole', 'Leo Grant', 'Marcus Webb']);
  assert.ok(j.overdue.every((o) => o.step === 'self' && o.due === '2026-10-22' && o.days_overdue === 1));
  const page = await hannah.get('/cycles/c_h2_2026/overdue');
  assert.equal(page.status, 200);
  assert.equal((page.text.match(/data-testid="overdue-row"/g) || []).length, 4);
});

test('acceptance 3: Ivy\'s history shows H1 2026 (4, acknowledged) and H2 2026 in progress; Ivy herself sees H1 but nothing from H2 beyond her self review', async () => {
  const hannah = await signedIn('hannah');
  const people = await hannah.get('/people');
  assert.match(people.text, /<a href="\/people\/p_ivy\/history">History of Ivy Tan<\/a>/);
  const h = await hannah.get('/people/p_ivy/history');
  assert.equal(h.status, 200);
  assert.match(h.text, /data-testid="history-row-r_h1_ivy"/);
  assert.match(h.text, /data-testid="history-row-r_h2_ivy"/);
  assert.match(h.text, /data-testid="history-final-r_h1_ivy">4, Exceeds expectations</);
  assert.match(h.text, /data-testid="history-status-r_h1_ivy">Released, acknowledged</);
  assert.match(h.text, /data-testid="history-ack-r_h1_ivy">Acknowledged /);
  assert.match(h.text, /data-testid="history-status-r_h2_ivy">In progress</);
  assert.ok(h.text.indexOf('history-row-r_h2_ivy') < h.text.indexOf('history-row-r_h1_ivy'), 'newest cycle first');

  // Make H2 carry a manager review and rating, so leaking it would show.
  await setClock('2026-10-23T09:00');
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.post('/reviews/r_h2_ivy/manager', { ...IVY_MGR, action: 'submit' })).status, 303);

  const ivy = await signedIn('ivy');
  for (const path of ['/history', '/people/p_ivy/history']) {
    const own = await ivy.get(path);
    assert.equal(own.status, 200, path);
    assert.ok(textOf(own.text).includes('My review history'));
    assert.match(own.text, /data-testid="history-row-r_h1_ivy"/);
    assert.match(own.text, /data-testid="history-final-r_h1_ivy">4, Exceeds expectations</);
    assert.match(own.text, /data-testid="history-ack-r_h1_ivy">Acknowledged /);
    assert.doesNotMatch(own.text, /history-row-r_h2_ivy/);
    assert.match(own.text, /data-testid="history-in-progress-r_h2_ivy"/);
    assert.doesNotMatch(own.text, /Far exceeds expectations/);
    assert.ok(!own.text.includes(IVY_MGR.q_went_well));
  }
  const j = JSON.parse((await ivy.get('/history', JSON_H)).text);
  assert.equal(j.mode, 'own');
  assert.deepEqual(j.reviews.map((r) => [r.id, r.final_rating]), [['r_h1_ivy', 4]]);
  assert.deepEqual(Object.keys(j.in_progress[0]).sort(), ['cycle_id', 'cycle_name', 'id', 'release_on', 'self_due', 'self_status', 'self_submitted_at']);
  // The H1 released review itself opens for Ivy; H2 shows her self review but nothing of Marcus's.
  const h1 = await ivy.get('/reviews/r_h1_ivy');
  assert.equal(h1.status, 200);
  assert.match(h1.text, /data-testid="final-rating"><strong>4, Exceeds expectations/);
  const h2 = JSON.parse((await ivy.get('/reviews/r_h2_ivy', JSON_H)).text);
  assert.ok(h2.self.length > 0);
  assert.equal(h2.manager_review, null);
  assert.equal(h2.final_rating, null);
});

test('acceptance 4: the H2 2026 export has seven rows with each step\'s status and date; final rating only where the manager section is submitted', async () => {
  // Leo submits, Marcus submits Leo's manager review (4), Hannah calibrates to 3.
  await setClock('2026-10-23T09:00');
  const leo = await signedIn('leo');
  assert.equal((await leo.post('/reviews/r_h2_leo/self', { ...SELF, action: 'submit' })).status, 303);
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' })).status, 303);
  const hannah = await signedIn('hannah');
  assert.equal((await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: 'In line with the engineering bar this half.' })).status, 303);

  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.match(dash.text, /<a href="\/cycles\/c_h2_2026\/export.csv" download data-testid="export-csv">Export CSV<\/a>/);
  const res = await fetch(`${srv.base}/cycles/c_h2_2026/export.csv`, { headers: { cookie: hannah.cookieHeader() } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="h2-2026-reviews.csv"');
  const rows = parseCsv(await res.text());
  assert.deepEqual(rows[0], HEADER);
  const data = rows.slice(1);
  assert.equal(data.length, 7);
  const by = Object.fromEntries(data.map((r) => [r[0], Object.fromEntries(HEADER.map((h, i) => [h, r[i]]))]));
  assert.deepEqual(Object.keys(by).sort(), ['Ella Ford', 'Hannah Cole', 'Ivy Tan', 'Kai Moore', 'Leo Grant', 'Marcus Webb', 'Sofia Ruiz']);
  assert.deepEqual(by['Leo Grant'], {
    Employee: 'Leo Grant', Team: 'Engineering', Manager: 'Marcus Webb', 'Self status': 'submitted', 'Self submitted date': '2026-10-23',
    'Peers approved': '0', 'Peers submitted': '0', 'Manager status': 'submitted', 'Manager submitted date': '2026-10-23',
    'Overall rating': '4', 'Calibrated rating': '3', 'Final rating': '3', 'Released date': '', 'Acknowledged date': '',
  });
  assert.equal(by['Ivy Tan']['Self status'], 'submitted');
  assert.equal(by['Ivy Tan']['Self submitted date'], '2026-10-13');
  assert.equal(by['Ivy Tan']['Peers approved'], '2');
  assert.equal(by['Ivy Tan']['Manager status'], 'not_started');
  assert.equal(by['Ella Ford']['Self status'], 'not_started');
  assert.equal(by['Ella Ford']['Self submitted date'], '');
  for (const [name, r] of Object.entries(by)) {
    if (name === 'Leo Grant') continue;
    assert.equal(r['Final rating'], '', `${name} has no final rating`);
    assert.equal(r['Overall rating'], '');
  }
});

// ---------- R9: reminder job details ----------

test('R9: no reminders on days that are neither 3 days before nor on a due date', async () => {
  for (const day of ['2026-10-15', '2026-10-20', '2026-10-21', '2026-10-23', '2026-10-30']) {
    await setClock(`${day}T09:00`);
    const r = JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text);
    assert.equal(r.sent, 0, day);
    assert.deepEqual(r.steps, [], day);
  }
  assert.equal(reminderMails().length, 0);
});

test('R9: on the due date, a second "due today" reminder goes to whoever is still pending', async () => {
  await setClock('2026-10-19T09:00');
  await srv.client().post('/dev/reminders', {}, JSON_H);
  await setClock('2026-10-21T12:00');
  const leo = await signedIn('leo');
  assert.equal((await leo.post('/reviews/r_h2_leo/self', { ...SELF, action: 'submit' })).status, 303);
  await setClock('2026-10-22T09:00');
  const r = JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text);
  assert.equal(r.sent, 3);
  const today = reminderMails().filter((m) => m.subject === 'Your self review is due today');
  assert.deepEqual(recipients(today), ['ella', 'hannah', 'marcus']);
  assert.equal(JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text).sent, 0);
});

test('R9: peer step: approved peers get one email listing every request; managers are reminded of undecided proposals', async () => {
  // Leo is also asked by Kai, so Leo has two peer requests (Ivy's and Kai's).
  const kai = await signedIn('kai');
  assert.equal((await kai.post('/reviews/r_h2_kai/peers', { peer_1: 'p_leo' })).status, 303);
  const sofia = await signedIn('sofia');
  const pr = srv.app.db.prepare("SELECT id FROM peer_requests WHERE review_id = 'r_h2_kai' AND peer_id = 'p_leo'").get();
  assert.equal((await sofia.post(`/peer-requests/${pr.id}/approve`, {})).status, 303);

  await setClock('2026-10-26T09:00');
  const r = JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text);
  assert.deepEqual(r.steps.map((s) => [s.step, s.reminder]), [['peer', 'due_in_3']]);
  const mails = reminderMails();
  assert.deepEqual(recipients(mails), ['kai', 'leo', 'sofia']);
  const leoMail = mails.find((m) => m.to_email.startsWith('leo@'));
  assert.equal(leoMail.subject, 'Your peer feedback is due in 3 days');
  assert.match(leoMail.body, /Peer feedback for Ivy Tan/);
  assert.match(leoMail.body, /Peer feedback for Kai Moore/);
  const sofiaMail = mails.find((m) => m.to_email.startsWith('sofia@'));
  assert.equal(sofiaMail.subject, 'Peer approvals are due in 3 days');
  assert.match(sofiaMail.body, /Approve or decline Ivy Tan as a peer for Kai Moore/);
  assert.match(sofiaMail.body, /Approve or decline Ella Ford as a peer for Kai Moore/);
  // A peer who submitted gets nothing on the day.
  await setClock('2026-10-27T09:00');
  const kaiPeer = await signedIn('kai');
  assert.equal((await kaiPeer.post('/reviews/r_h2_ivy/peer', {
    q_peer_keep: 'Keep writing clear migration plans before big changes.',
    q_peer_differently: 'Share early drafts with design a little sooner.', action: 'submit',
  })).status, 303);
  await setClock('2026-10-29T09:00');
  JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text);
  const today = reminderMails().filter((m) => /due today/.test(m.subject));
  assert.deepEqual(recipients(today), ['leo', 'sofia']);
});

test('R9: manager step: each manager gets one email listing all their reports\' pending reviews', async () => {
  await setClock('2026-11-02T09:00');
  const r = JSON.parse((await srv.client().post('/dev/reminders', {}, JSON_H)).text);
  assert.deepEqual(r.steps.map((s) => s.step), ['manager']);
  const mails = reminderMails();
  assert.deepEqual(recipients(mails), ['dan', 'marcus', 'sofia']);
  const by = Object.fromEntries(mails.map((m) => [m.to_email.split('@')[0], m]));
  assert.equal(by.marcus.subject, 'Your 2 manager reviews are due in 3 days');
  assert.match(by.marcus.body, /Ivy Tan's manager review/);
  assert.match(by.marcus.body, /Leo Grant's manager review/);
  assert.equal(by.dan.subject, 'Your 3 manager reviews are due in 3 days');
});

test('R9 + section 13: a deactivated employee is excluded from reminders but stays on the admin\'s overdue list', async () => {
  const hannahP = srv.app.svc.getPerson('p_hannah');
  const ella = srv.app.svc.getPerson('p_ella');
  srv.app.svc.updatePerson(hannahP, 'p_ella', { ...ella, active: '0' });
  await setClock('2026-10-19T09:00');
  await srv.client().post('/dev/reminders', {}, JSON_H);
  assert.deepEqual(recipients(reminderMails()), ['hannah', 'leo', 'marcus']);
  await setClock('2026-11-02T09:00');
  await srv.client().post('/dev/reminders', {}, JSON_H);
  const sofiaMail = reminderMails().find((m) => m.to_email.startsWith('sofia@'));
  assert.equal(sofiaMail.subject, 'Your manager review of Kai Moore is due in 3 days');
  assert.doesNotMatch(sofiaMail.body, /Ella/);
  const hannah = await signedIn('hannah');
  const j = JSON.parse((await hannah.get('/cycles/c_h2_2026/overdue', JSON_H)).text);
  assert.ok(j.overdue.some((o) => o.person === 'Ella Ford' && o.step === 'self'));
  assert.match((await hannah.get('/cycles/c_h2_2026')).text, /inactive, no reminders/);
});

test('R9: the job writes events, never re-sends after a restart of the day, and the outbox shows the emails', async () => {
  await setClock('2026-10-19T09:00');
  const hannah = await signedIn('hannah');
  const outbox = await hannah.get('/outbox');
  assert.equal((outbox.text.match(/>Run reminder job now<\/button>/g) || []).length, 1);
  const res = await hannah.post('/reminders/run', {}, { referer: `${srv.base}/outbox` });
  assert.equal(res.status, 303);
  assert.match(res.location, /^\/outbox\?notice=/);
  const page = await hannah.get(res.location);
  assert.ok(textOf(page.text).includes('Your self review is due in 3 days'));
  assert.ok(textOf(page.text).includes('Reminder job ran for Mon Oct 19'));
  // Later the same day (another run, e.g. by the cron) still sends nothing more.
  await setClock('2026-10-19T17:00');
  await hannah.post('/reminders/run', {}, JSON_H);
  const ev = (t) => srv.app.db.prepare('SELECT * FROM events WHERE type = ?').all(t);
  assert.equal(ev('reminder.sent').length, 4);
  assert.equal(ev('reminder_job.ran').length, 2);
  assert.equal(srv.app.db.prepare('SELECT COUNT(*) AS n FROM reminders_sent').get().n, 4);
});

test('R9: only admins can run the job from the UI; non-admins are refused with 403', async () => {
  const marcus = await signedIn('marcus');
  const r = await marcus.post('/reminders/run', {});
  assert.equal(r.status, 403);
  assert.match(alertText(r.text), /Only people operations/);
  assert.equal(reminderMails().length, 0);
  assert.equal((await marcus.get('/cycles/c_h2_2026/overdue')).status, 403);
  assert.equal((await marcus.get('/cycles/c_h2_2026/export.csv')).status, 403);
});

test('cron endpoint: refused without or with a wrong X-Cron-Secret; runs with the right one (header or Bearer)', async () => {
  await setClock('2026-10-19T09:00');
  const c = srv.client();
  const none = await c.post('/cron/reminders', {});
  assert.equal(none.status, 403);
  assert.match(alertText(none.text), /X-Cron-Secret/);
  const wrong = await c.post('/cron/reminders', {}, { 'x-cron-secret': 'nope', ...JSON_H });
  assert.equal(wrong.status, 403);
  assert.equal(JSON.parse(wrong.text).ok, false);
  assert.equal(reminderMails().length, 0);
  const ok = await c.get('/cron/reminders', { authorization: `Bearer ${SECRET}` });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).sent, 4);
  const again = await c.post('/cron/reminders', {}, { 'x-cron-secret': SECRET });
  assert.equal(JSON.parse(again.text).sent, 0);
  const ran = srv.app.db.prepare("SELECT * FROM events WHERE type = 'reminder_job.ran' ORDER BY rowid").all();
  assert.equal(JSON.parse(ran[0].data).source, 'cron');
});

test('cron endpoint is turned off (403) when CRON_SECRET is not set', async () => {
  const other = await startServer();
  try {
    const r = await other.client().post('/cron/reminders', {}, { 'x-cron-secret': '' });
    assert.equal(r.status, 403);
    assert.match(alertText(r.text), /CRON_SECRET is not set/);
  } finally { await other.stop(); }
});

test('dev tools: "Run reminder job now" is in the dev panel on pages without the admin button; /dev/reminders is 404 in production', async () => {
  const ivy = await signedIn('ivy');
  const home = await ivy.get('/');
  assert.match(home.text, /<form method="post" action="\/dev\/reminders" class="inline">\s*<button type="submit">Run reminder job now<\/button>/);
  const hannah = await signedIn('hannah');
  const dash = await hannah.get('/cycles/c_h2_2026');
  assert.doesNotMatch(dash.text, /action="\/dev\/reminders"/);
  const prod = await startServer({ NODE_ENV: 'production', BOOTSTRAP_ADMIN_EMAIL: 'admin@pinecrest.example' });
  try {
    assert.equal((await prod.client().post('/dev/reminders', {})).status, 404);
  } finally { await prod.stop(); }
});

// ---------- R9: overdue list details ----------

test('overdue list: nothing on the due date itself; from the day after, every pending step with who owes it', async () => {
  const hannah = await signedIn('hannah');
  await setClock('2026-10-22T23:58');
  let dash = await hannah.get('/cycles/c_h2_2026');
  assert.match(dash.text, /data-testid="overdue-count">0</);
  assert.match(dash.text, /data-testid="overdue-empty">Nothing is overdue.</);

  await setClock('2026-10-30T09:00');
  let j = JSON.parse((await hannah.get('/cycles/c_h2_2026/overdue', JSON_H)).text);
  const peer = j.overdue.filter((o) => o.step === 'peer');
  assert.deepEqual(peer.filter((o) => o.kind === 'peer_feedback').map((o) => `${o.person}>${o.employee}`).sort(), ['Kai Moore>Ivy Tan', 'Leo Grant>Ivy Tan']);
  assert.deepEqual(peer.filter((o) => o.kind === 'peer_approval').map((o) => `${o.person}:${o.peer}>${o.employee}`).sort(), ['Sofia Ruiz:Ella Ford>Kai Moore', 'Sofia Ruiz:Ivy Tan>Kai Moore']);
  assert.equal(j.overdue.filter((o) => o.step === 'self').length, 4);
  assert.equal(j.overdue.filter((o) => o.step === 'manager').length, 0);

  // Leo submits late; he drops off the self list.
  const leo = await signedIn('leo');
  assert.equal((await leo.post('/reviews/r_h2_leo/self', { ...SELF, action: 'submit' })).status, 303);
  await setClock('2026-11-06T09:00');
  j = JSON.parse((await hannah.get('/cycles/c_h2_2026/overdue', JSON_H)).text);
  assert.deepEqual(j.overdue.filter((o) => o.step === 'self').map((o) => o.person).sort(), ['Ella Ford', 'Hannah Cole', 'Marcus Webb']);
  assert.equal(j.overdue.filter((o) => o.step === 'manager').length, 7);
  dash = await hannah.get('/cycles/c_h2_2026');
  assert.match(dash.text, /data-step="manager"/);
});

test('overdue list: released reviews are never overdue', async () => {
  await setClock('2026-10-23T09:00');
  const leo = await signedIn('leo');
  await leo.post('/reviews/r_h2_leo/self', { ...SELF, action: 'submit' });
  const marcus = await signedIn('marcus');
  assert.equal((await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' })).status, 303);
  await setClock('2026-11-12T10:00');
  const hannah = await signedIn('hannah');
  assert.equal((await hannah.post('/reviews/r_h2_leo/release', {})).status, 303);
  const j = JSON.parse((await hannah.get('/cycles/c_h2_2026/overdue', JSON_H)).text);
  assert.ok(!j.overdue.some((o) => o.review_id === 'r_h2_leo'));
  assert.ok(j.overdue.some((o) => o.review_id === 'r_h2_ivy' && o.step === 'manager'));
});

// ---------- History details ----------

test('history: who may see whose history (R2)', async () => {
  const kai = await signedIn('kai');
  const refused = await kai.get('/people/p_ivy/history');
  assert.equal(refused.status, 403);
  assert.match(alertText(refused.text), /You can't see Ivy Tan's review history/);
  assert.equal((await kai.get('/people/p_ivy/history', JSON_H)).status, 403);
  const sofia = await signedIn('sofia');
  assert.equal((await sofia.get('/people/p_ivy/history')).status, 403);
  // Ivy's manager on both reviews sees both, with ratings.
  const marcus = await signedIn('marcus');
  const m = await marcus.get('/people/p_ivy/history');
  assert.equal(m.status, 200);
  assert.match(m.text, /history-row-r_h1_ivy/);
  assert.match(m.text, /history-row-r_h2_ivy/);
  assert.match(m.text, /data-testid="history-final-r_h1_ivy">4, Exceeds expectations</);
  // Dan (skip-level) sees nothing of Ivy's reviews.
  const dan = await signedIn('dan');
  assert.equal((await dan.get('/people/p_ivy/history')).status, 403);
  // Unknown person: 404.
  const hannah = await signedIn('hannah');
  assert.equal((await hannah.get('/people/p_nobody/history')).status, 404);
  // Nav link.
  assert.match((await hannah.get('/')).text, /<a href="\/history">History<\/a>/);
});

test('history: an employee with nothing released sees an empty history plus a pointer to the open review', async () => {
  const leo = await signedIn('leo');
  const h = await leo.get('/history');
  assert.equal(h.status, 200);
  assert.match(h.text, /data-testid="history-empty">No released reviews yet./);
  assert.match(h.text, /data-testid="history-in-progress-r_h2_leo"/);
  assert.ok(textOf(h.text).includes('your self review is draft, due Thu Oct 22'));
});

test('history: an admin viewing her own history gets the employee view (no own ratings)', async () => {
  const hannah = await signedIn('hannah');
  const h = await hannah.get('/people/p_hannah/history');
  assert.equal(h.status, 200);
  assert.ok(textOf(h.text).includes('My review history'));
  assert.doesNotMatch(h.text, /history-row-r_h2_hannah/);
  assert.match(h.text, /history-in-progress-r_h2_hannah/);
});

test('history: after release and acknowledgement the employee sees the final (calibrated) rating, never the overall before calibration', async () => {
  await setClock('2026-10-23T09:00');
  const leo = await signedIn('leo');
  await leo.post('/reviews/r_h2_leo/self', { ...SELF, action: 'submit' });
  const marcus = await signedIn('marcus');
  await marcus.post('/reviews/r_h2_leo/manager', { ...MGR, action: 'submit' });
  const hannah = await signedIn('hannah');
  await hannah.post('/reviews/r_h2_leo/calibrate', { calibrated_rating: '3', reason: 'In line with the engineering bar this half.' });
  await setClock('2026-11-12T10:00');
  await hannah.post('/reviews/r_h2_leo/release', {});
  const l2 = await signedIn('leo');
  let h = await l2.get('/history');
  assert.match(h.text, /data-testid="history-final-r_h2_leo">3, Meets expectations</);
  assert.match(h.text, /data-testid="history-ack-r_h2_leo">Not yet/);
  assert.doesNotMatch(h.text, /Exceeds expectations/);
  const j = JSON.parse((await l2.get('/history', JSON_H)).text);
  assert.deepEqual(Object.keys(j.reviews[0]).sort(), ['acknowledged_at', 'acknowledgement_comment', 'cycle_id', 'cycle_name', 'final_rating', 'id', 'released_at']);
  await l2.post('/reviews/r_h2_leo/acknowledge', { comment: 'Thanks.' });
  h = await l2.get('/history');
  assert.match(h.text, /data-testid="history-ack-r_h2_leo">Acknowledged /);
  // Admin view shows the calibration.
  const a = await hannah.get('/people/p_leo/history');
  assert.match(a.text, /data-testid="history-status-r_h2_leo">Released, acknowledged</);
  assert.ok(textOf(a.text).includes('4, Exceeds expectations'));
  assert.match(a.text, /data-testid="history-final-r_h2_leo">3, Meets expectations</);
});

// ---------- CSV export details ----------

test('export: H1 2026 has Ivy\'s released and acknowledged row; the exporter\'s own row hides the ratings she may not see', async () => {
  const hannah = await signedIn('hannah');
  const h1 = await hannah.get('/cycles/c_h1_2026/export.csv');
  assert.equal(h1.status, 200);
  const rows = parseCsv(h1.text);
  assert.deepEqual(rows[0], HEADER);
  assert.equal(rows.length, 2);
  const ivy = Object.fromEntries(HEADER.map((h, i) => [h, rows[1][i]]));
  assert.equal(ivy['Final rating'], '4');
  assert.equal(ivy['Overall rating'], '4');
  assert.match(ivy['Released date'], /^\d{4}-\d{2}-\d{2}$/);
  assert.match(ivy['Acknowledged date'], /^\d{4}-\d{2}-\d{2}$/);

  // Hannah's own H2 row: Dan submits her manager review; her export shows the step status but no rating.
  await setClock('2026-10-23T09:00');
  const dan = await signedIn('dan');
  assert.equal((await dan.post('/reviews/r_h2_hannah/manager', { ...MGR, q_went_well: 'Hannah rebuilt the review process and ran it smoothly.', action: 'submit' })).status, 303);
  const h2 = parseCsv((await hannah.get('/cycles/c_h2_2026/export.csv')).text);
  const own = Object.fromEntries(HEADER.map((h, i) => [h, h2.find((r) => r[0] === 'Hannah Cole')[i]]));
  assert.equal(own['Manager status'], 'submitted');
  assert.equal(own['Overall rating'], '');
  assert.equal(own['Final rating'], '');
  assert.equal(srv.app.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'cycle.exported'").get().n, 2);
  assert.equal((await hannah.get('/cycles/nope/export.csv')).status, 404);
});

test('export: CSV cells are quoted and formula-like text is neutralised', () => {
  const { csvCell, toCsv } = require('../lib/reminders');
  assert.equal(csvCell('Ford, Ella'), '"Ford, Ella"');
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell(4), '4');
  assert.equal(csvCell(null), '');
  assert.equal(toCsv(['a', 'b'], [[1, 'x']]), 'a,b\r\n1,x\r\n');
});

// ---------- pure rules ----------

test('reminderPlan: three days before and on each due date only, active cycles only', () => {
  const { reminderPlan } = require('../lib/reminders');
  const c = { status: 'active', self_due: '2026-10-22', peer_due: '2026-10-29', manager_due: '2026-11-05' };
  assert.deepEqual(reminderPlan(c, '2026-10-19'), [{ step: 'self', when: 'due_in_3', due: '2026-10-22' }]);
  assert.deepEqual(reminderPlan(c, '2026-10-22'), [{ step: 'self', when: 'due_today', due: '2026-10-22' }]);
  assert.deepEqual(reminderPlan(c, '2026-10-26'), [{ step: 'peer', when: 'due_in_3', due: '2026-10-29' }]);
  assert.deepEqual(reminderPlan(c, '2026-11-05'), [{ step: 'manager', when: 'due_today', due: '2026-11-05' }]);
  assert.deepEqual(reminderPlan(c, '2026-10-20'), []);
  assert.deepEqual(reminderPlan({ ...c, status: 'closed' }, '2026-10-19'), []);
  // Two steps on the same day when due dates are three days apart.
  assert.deepEqual(reminderPlan({ ...c, peer_due: '2026-10-25' }, '2026-10-22').map((p) => p.step), ['self', 'peer']);
});

test('pendingItems: released reviews and submitted sections have nothing pending', () => {
  const { pendingItems } = require('../lib/reminders');
  const peopleById = { e: { active: 1 }, m: { active: 1 }, p: { active: 0 } };
  const reviews = [
    { id: 'r1', employee_id: 'e', manager_id: 'm', self_status: 'submitted', manager_status: 'draft', released_at: null },
    { id: 'r2', employee_id: 'e', manager_id: 'm', self_status: 'draft', manager_status: 'submitted', released_at: '2026-11-12T15:00:00Z' },
  ];
  const requests = [{ id: 'q1', review_id: 'r1', peer_id: 'p', status: 'approved' }, { id: 'q2', review_id: 'r1', peer_id: 'e', status: 'submitted' }];
  const items = pendingItems({ reviews, requests, peopleById });
  assert.deepEqual(items.map((i) => i.key).sort(), ['manager-r1', 'peer-q1']);
  assert.equal(items.find((i) => i.key === 'peer-q1').owner_active, false);
});
