'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const DB = require('../lib/db');
const JOB = require('../lib/job');
const CM = require('../lib/commitments');
const N = require('../lib/notify');

const S = { notice_reminder_days: [60, 30, 7], expiry_reminder_days: [90, 30], time_zone: 'America/Chicago' };
function fresh() { const db = DB.open(':memory:'); DB.seed(db, '2026-10-15'); return db; }
const run = (db, today) => JOB.runDaily(db, { today, nowIso: today + 'T13:00:00Z', settings: S });
const mails = (db) => db.prepare('SELECT to_email, subject, status FROM notification ORDER BY id').all().map((r) => ({ ...r }));
const contract = (db, n) => ({ ...db.prepare('SELECT * FROM contract WHERE number = ?').get(n) });
const set = (db, n, sql, ...a) => db.prepare(`UPDATE contract SET ${sql} WHERE number = ?`).run(...a, n);

test('seed: six contracts, four people, Grace is the only admin', () => {
  const db = fresh();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contract').get().n, 6);
  assert.deepEqual(db.prepare("SELECT name FROM person WHERE role='admin'").all().map((r) => r.name), ['Grace Kim']);
});
test('seed: sent reminders are recorded', () => {
  const db = fresh();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM reminder_sent').get().n, 5);
});
test('seed dates shift with today', () => {
  const db = DB.open(':memory:'); DB.seed(db, '2026-10-25');
  assert.equal(contract(db, 'C-004').end_date, '2026-11-10');
});
test('job on seed day sends nothing', () => { const db = fresh(); run(db, '2026-10-15'); assert.deepEqual(mails(db), []); });
test('Oct 16 sends Ben the 30-day Zendesk reminder only', () => {
  const db = fresh(); run(db, '2026-10-16');
  assert.deepEqual(mails(db), [{ to_email: 'ben@harborlogistics.example', subject: 'Notice deadline in 30 days: Zendesk subscription (Nov 15)', status: 'logged' }]);
});
test('running twice on the same day sends nothing more', () => {
  const db = fresh(); run(db, '2026-10-16'); run(db, '2026-10-16');
  assert.equal(mails(db).length, 1);
});
test('7-day notice reminder copies admins', () => {
  const db = fresh(); run(db, '2026-10-26');
  const m = mails(db).filter((x) => x.subject.includes('Acme'));
  assert.deepEqual(m.map((x) => x.to_email), ['omar@harborlogistics.example', 'grace@harborlogistics.example']);
  assert.equal(m[0].subject, 'Notice deadline in 7 days: Acme master services agreement (Nov 2)');
});
test('expiry reminder subject', () => {
  const db = fresh(); run(db, '2026-12-01');
  assert.ok(mails(db).some((x) => x.subject === 'Expires in 90 days: Bluebird NDA (Mar 1)' && x.to_email === 'omar@harborlogistics.example'));
});
test('catch-up sends only the nearest due reminder', () => {
  const db = fresh(); run(db, '2026-11-09');
  const z = mails(db).filter((x) => x.subject.includes('Zendesk'));
  assert.equal(z.length, 2); // Ben + Grace for the 7-day one
  assert.match(z[0].subject, /in 6 days/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM reminder_sent WHERE contract_id='ct_002'").get().n, 3);
});
test('no reminders after Renew or Cancel', () => {
  const db = fresh(); set(db, 'C-002', "decision = 'renew'"); run(db, '2026-10-16');
  assert.equal(mails(db).length, 0);
});
test('Renegotiate keeps reminders going', () => {
  const db = fresh(); set(db, 'C-002', "decision = 'renegotiate'"); run(db, '2026-10-16');
  assert.equal(mails(db).length, 1);
});
test('Nov 1 ends the Van lease', () => {
  const db = fresh(); run(db, '2026-11-01');
  assert.equal(contract(db, 'C-004').status, 'ended');
});
test('Oct 31 does not end the Van lease yet', () => {
  const db = fresh(); run(db, '2026-10-31');
  assert.equal(contract(db, 'C-004').status, 'active');
});
test('Dec 16 rolls Zendesk over to Dec 15, 2027 and emails Ben', () => {
  const db = fresh(); run(db, '2026-12-16');
  const z = contract(db, 'C-002');
  assert.equal(z.start_date, '2026-12-16'); assert.equal(z.end_date, '2027-12-15');
  assert.ok(mails(db).some((m) => m.to_email === 'ben@harborlogistics.example' && m.subject === 'Renewed: Zendesk subscription, now to Dec 15, 2027'));
  const terms = db.prepare("SELECT how, start_date, end_date FROM term WHERE contract_id='ct_002' ORDER BY seq").all().map((r) => ({ ...r }));
  assert.deepEqual(terms.at(-1), { how: 'auto_renewed', start_date: '2026-12-16', end_date: '2027-12-15' });
});
test('roll-over is idempotent', () => {
  const db = fresh(); run(db, '2026-12-16'); run(db, '2026-12-16');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM term WHERE contract_id='ct_002'").get().n, 2);
});
test('roll-over clears the decision', () => {
  const db = fresh(); set(db, 'C-002', "decision = 'renew', decision_note = 'ok'"); run(db, '2026-12-16');
  assert.equal(contract(db, 'C-002').decision, 'none');
});
test('Cancel ends the contract instead of renewing', () => {
  const db = fresh(); set(db, 'C-002', "decision = 'cancel', status = 'ending', notice_sent_on = '2026-11-10'"); run(db, '2026-12-16');
  const z = contract(db, 'C-002');
  assert.equal(z.status, 'ended'); assert.equal(z.end_date, '2026-12-15');
  assert.ok(!mails(db).some((m) => m.subject.startsWith('Renewed: Zendesk')));
});
test('past end date rolls over as many terms as needed', () => {
  const db = fresh(); set(db, 'C-002', "start_date = '2023-12-16', end_date = '2024-12-15'"); run(db, '2026-10-15');
  const z = contract(db, 'C-002');
  assert.equal(z.end_date, '2026-12-15');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM term WHERE contract_id='ct_002' AND how='auto_renewed'").get().n, 2);
});
test('roll-over of a month-end date clamps', () => {
  const db = fresh(); set(db, 'C-001', "renewal_term_months = 1"); run(db, '2027-02-01');
  assert.equal(contract(db, 'C-001').end_date, '2027-02-28');
});
test('evergreen contracts never end or roll over', () => {
  const db = fresh(); run(db, '2030-01-01');
  assert.equal(contract(db, 'C-005').status, 'active');
});
test('reminders go to the new owner after reassignment', () => {
  const db = fresh(); set(db, 'C-002', "owner_id = 'p_priya'"); run(db, '2026-10-16');
  assert.equal(mails(db)[0].to_email, 'priya@harborlogistics.example');
});
test('changed end date: sent reminders stay, new ones follow the new date', () => {
  const db = fresh(); run(db, '2026-10-16'); set(db, 'C-002', "end_date = '2027-01-15'"); run(db, '2026-11-16');
  const z = mails(db).filter((m) => m.subject.includes('Zendesk')).map((m) => m.subject);
  assert.deepEqual(z, ['Notice deadline in 30 days: Zendesk subscription (Nov 15)', 'Notice deadline in 30 days: Zendesk subscription (Dec 16)']);
});
test('job writes a job_run row and events', () => {
  const db = fresh(); run(db, '2026-11-01');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM job_run').get().n, 1);
  assert.ok(db.prepare("SELECT 1 FROM event WHERE type = 'contract.ended'").get());
});
test('events and terms are append-only', () => {
  const db = fresh();
  assert.throws(() => db.exec("UPDATE event SET type = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM event'), /append-only/);
  assert.throws(() => db.exec("UPDATE term SET how = 'extended'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM term'), /append-only/);
});
test('reminder_sent is unique', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO reminder_sent VALUES ('ct_002','notice',60,'2026-11-15','2026-09-16')").run());
});

test('outbox: logged without a provider', () => {
  const db = fresh(); N.email(db, 'x', 'k', ['a@x.example'], 's', 'b');
  assert.equal(mails(db)[0].status, 'logged');
});
test('outbox: a failing provider records failed and does not throw', () => {
  const db = fresh();
  const id = N.queue(db, 'x', 'k', 'a@x.example', 's', 'b');
  assert.equal(N.deliver(db, id, 'fail'), 'failed');
  assert.match(db.prepare('SELECT error FROM notification WHERE id = ?').get(id).error, /refused/);
});
test('outbox: duplicate recipients get one email', () => {
  const db = fresh(); N.email(db, 'x', 'k', ['A@x.example', 'a@x.example'], 's', 'b');
  assert.equal(mails(db).length, 1);
});

const c = (o) => ({ status: 'active', decision: 'none', annual_value_cents: 36500000, start_date: '2026-01-01', end_date: '2026-12-31', auto_renew: 1, renewal_term_months: 12, ...o });
test('window is 12 months from today', () => assert.deepEqual(CM.windowOf('2026-10-15'), { start: '2026-10-15', end: '2027-10-14', days: 365 }));
test('commitment counts the share of the window the current term covers', () => {
  assert.equal(CM.contractCommitment(c({ end_date: '2026-10-24' }), '2026-10-15').cents, 1000000);
});
test('commitment: Acme without a decision is 109/365 of $120,000', () => {
  assert.equal(CM.contractCommitment(c({ annual_value_cents: 12000000, start_date: '2026-02-01', end_date: '2027-01-31' }), '2026-10-15').cents, 3583562);
});
test('commitment: Acme with Renew counts the full 12 months', () => {
  assert.equal(CM.contractCommitment(c({ annual_value_cents: 12000000, start_date: '2026-02-01', end_date: '2027-01-31', decision: 'renew' }), '2026-10-15').cents, 12000000);
});
test('commitment: evergreen counts the whole window', () => {
  assert.equal(CM.contractCommitment(c({ end_date: null, auto_renew: 0 }), '2026-10-15').cents, 36500000);
});
test('commitment: ended contracts and zero values count nothing', () => {
  assert.equal(CM.contractCommitment(c({ status: 'ended' }), '2026-10-15').cents, 0);
  assert.equal(CM.contractCommitment(c({ annual_value_cents: 0 }), '2026-10-15').cents, 0);
});
test('commitment: a cancelled contract counts its current term only', () => {
  const v = CM.contractCommitment(c({ status: 'ending', decision: 'cancel', end_date: '2026-10-24' }), '2026-10-15').cents;
  assert.equal(v, 1000000);
});
test('committed value by type for the seed', () => {
  const db = fresh();
  const rows = db.prepare('SELECT * FROM contract').all().map((r) => ({ ...r }));
  const r = CM.committedByType(rows, '2026-10-15');
  assert.deepEqual(Object.fromEntries(r.byType), { Lease: 9667068, 'Customer agreement': 3583562, Services: 960000, Software: 38729 });
});
