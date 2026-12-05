'use strict';
// Server-side permission and validation tests against an in-process server on a temporary database.
// Listens on TEST_PORT (default 4103); stop the dev server first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-test-'));
process.env.SCHEDULER = 'off';
const { server, db, helpers } = require('../server');
const DB = require('../lib/db');
const PORT = Number(process.env.TEST_PORT || 4103);
const base = `http://localhost:${PORT}`;
const as = (id) => ({ Cookie: `uid=${id}` });
const req = (p, o = {}) => fetch(base + p, { redirect: 'manual', ...o });
const json = (id, body) => ({ method: 'POST', headers: { ...as(id), 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
const pdf = (n) => { const b = Buffer.alloc(n, 0x20); b.write('%PDF-1.4\n'); return b; };
const zendesk = { title: 'Zendesk subscription', counterparty_id: 'cp_zendesk', type: 'Software', owner_id: 'p_ben', start_date: '2025-12-16', end_date: '2026-12-15', auto_renew: true, renewal_term_months: 12, notice_days: 30, annual_value: 2280 };

test.before(() => new Promise((r) => server.listen(PORT, r)));
test.after(() => new Promise((r) => server.close(r)));
test.beforeEach(() => DB.seed(db, helpers.today())); // seed relative to the server's today

test('signed-out requests are redirected to sign-in', async () => {
  const r = await req('/contracts');
  assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/sign-in');
});
test('unknown email sees "Ask an admin to add you."', async () => {
  const r = await req('/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=stranger%40example.com' });
  assert.equal(r.status, 403); assert.match(await r.text(), /Ask an admin to add you\./);
});
test('deactivated person cannot use an old session', async () => {
  db.prepare("UPDATE person SET active = 0 WHERE id = 'p_ben'").run();
  assert.equal((await req('/contracts', { headers: as('p_ben') })).status, 303);
});
test('members do not see the confidential lease in the list', async () => {
  const t = await (await req('/contracts', { headers: as('p_omar') })).text();
  assert.ok(!t.includes('Warehouse lease'));
});
test('the owner and admins see the confidential lease', async () => {
  for (const id of ['p_grace']) assert.equal((await req('/contracts/C-006', { headers: as(id) })).status, 200);
  db.prepare("UPDATE contract SET owner_id = 'p_ben' WHERE number = 'C-006'").run();
  assert.equal((await req('/contracts/C-006', { headers: as('p_ben') })).status, 200);
});
test('direct request for a confidential contract is 404', async () => {
  assert.equal((await req('/contracts/C-006', { headers: as('p_omar') })).status, 404);
});
test('search hides confidential contracts', async () => {
  const t = await (await req('/contracts?q=lakeside', { headers: as('p_priya') })).text();
  assert.match(t, /No contracts match/);
});
test('search matches counterparty, type, number and tags', async () => {
  db.prepare("UPDATE contract SET tags = 'fleet' WHERE number = 'C-004'").run();
  for (const [q, n] of [['acme', 'C-001'], ['software', 'C-002'], ['C-003', 'C-003'], ['fleet', 'C-004']]) {
    const t = await (await req('/contracts?q=' + q, { headers: as('p_priya') })).text();
    assert.ok(t.includes(`contract-row-${n}`), q);
  }
});
test('members cannot edit contracts', async () => {
  assert.equal((await req('/contracts/C-002', json('p_omar', zendesk))).status, 403);
});
test('owners can edit their own contract', async () => {
  assert.equal((await req('/contracts/C-002', json('p_ben', { ...zendesk, title: 'Zendesk Suite' }))).status, 200);
  assert.equal(db.prepare("SELECT title FROM contract WHERE number='C-002'").get().title, 'Zendesk Suite');
});
test('owners cannot change owner or confidentiality', async () => {
  await req('/contracts/C-002', json('p_ben', { ...zendesk, owner_id: 'p_omar', confidential: true }));
  const c = db.prepare("SELECT owner_id, confidential FROM contract WHERE number='C-002'").get();
  assert.equal(c.owner_id, 'p_ben'); assert.equal(c.confidential, 0);
});
test('R1: auto-renew without a renewal term is refused', async () => {
  assert.equal((await req('/contracts/C-002', json('p_grace', { ...zendesk, renewal_term_months: '' }))).status, 422);
});
test('R1: end date must be after start date', async () => {
  assert.equal((await req('/contracts/C-002', json('p_grace', { ...zendesk, end_date: '2025-12-16' }))).status, 422);
});
test('R1: notice days 0 to 365 and renewal term 1 to 60', async () => {
  assert.equal((await req('/contracts/C-002', json('p_grace', { ...zendesk, notice_days: 366 }))).status, 422);
  assert.equal((await req('/contracts/C-002', json('p_grace', { ...zendesk, renewal_term_months: 61 }))).status, 422);
});
test('only admins create contracts; numbers continue the sequence', async () => {
  assert.equal((await req('/contracts', json('p_omar', zendesk))).status, 403);
  const r = await req('/contracts', json('p_grace', { ...zendesk, title: 'Insurance', type: 'Insurance' }));
  assert.equal(r.status, 201); assert.equal((await r.json()).number, 'C-007');
});
test('extending the end date writes an "extended" term', async () => {
  await req('/contracts/C-004', json('p_grace', { title: 'Van lease', counterparty_id: 'cp_fleetway', type: 'Lease', owner_id: 'p_priya', start_date: '2023-11-01', end_date: '2027-04-30', notice_days: 0, annual_value: 14400 }));
  assert.equal(db.prepare("SELECT how FROM term WHERE contract_id='ct_004' ORDER BY seq DESC").get().how, 'extended');
});
test('R6: oversize upload refused with 413', async () => {
  const r = await req('/contracts/C-002/documents?label=x&filename=a.pdf', { method: 'POST', headers: { ...as('p_ben'), 'Content-Type': 'application/pdf' }, body: pdf(26 * 1024 * 1024) });
  assert.equal(r.status, 413);
});
test('R6: non-PDF refused with 415', async () => {
  const r = await req('/contracts/C-002/documents?label=x&filename=a.docx', { method: 'POST', headers: { ...as('p_ben'), 'Content-Type': 'application/octet-stream' }, body: Buffer.from('PK') });
  assert.equal(r.status, 415);
});
test('R6: PDF accepted and downloadable only by people who can see the contract', async () => {
  const r = await req('/contracts/C-006/documents?label=Lease&filename=lease.pdf', { method: 'POST', headers: { ...as('p_grace'), 'Content-Type': 'application/pdf' }, body: pdf(1000) });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  assert.equal((await req('/documents/' + id, { headers: as('p_grace') })).status, 200);
  assert.equal((await req('/documents/' + id, { headers: as('p_omar') })).status, 404);
});
test('members cannot upload to contracts they do not own', async () => {
  const r = await req('/contracts/C-002/documents?label=x&filename=a.pdf', { method: 'POST', headers: { ...as('p_omar'), 'Content-Type': 'application/pdf' }, body: pdf(100) });
  assert.equal(r.status, 403);
});
test('R8: deactivating a person who owns active contracts is refused', async () => {
  assert.equal((await req('/people/p_priya/deactivate', { method: 'POST', headers: { ...as('p_grace'), Accept: 'application/json' } })).status, 409);
});
test('R8: after reassigning, deactivation works', async () => {
  await req('/people/p_priya/reassign', { method: 'POST', headers: { ...as('p_grace'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'to_id=p_ben' });
  assert.equal((await req('/people/p_priya/deactivate', { method: 'POST', headers: as('p_grace') })).status, 303);
  assert.equal(db.prepare("SELECT active FROM person WHERE id='p_priya'").get().active, 0);
});
test('people and settings are admin-only', async () => {
  assert.equal((await req('/people', { headers: as('p_omar') })).status, 403);
  assert.equal((await req('/settings', { headers: as('p_omar') })).status, 403);
  assert.equal((await req('/outbox', { headers: as('p_omar') })).status, 403);
});
test('decisions: members cannot decide on contracts they do not own', async () => {
  assert.equal((await req('/contracts/C-002/decision', json('p_omar', { decision: 'renew' }))).status, 403);
});
test('decisions: cancel needs notice date and note', async () => {
  assert.equal((await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', note: 'x' }))).status, 422);
  assert.equal((await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', notice_sent_on: helpers.today() }))).status, 422);
});
test('decisions: cancel sets ending and emails admins', async () => {
  const r = await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', notice_sent_on: helpers.today(), note: 'switching' }));
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT status FROM contract WHERE number='C-002'").get().status, 'ending');
  const subject = `Cancel recorded: Zendesk subscription (notice sent ${require('../lib/dates').fmtShort(helpers.today())})`;
  assert.ok(db.prepare("SELECT 1 FROM notification WHERE to_email='grace@harborlogistics.example' AND subject = ?").get(subject));
});
test('decisions: notice date in the future is refused', async () => {
  assert.equal((await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', notice_sent_on: '2030-01-01', note: 'x' }))).status, 422);
});
test('decisions: a recorded Cancel cannot be overwritten by the owner', async () => {
  await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', notice_sent_on: helpers.today(), note: 'x' }));
  assert.equal((await req('/contracts/C-002/decision', json('p_ben', { decision: 'renew' }))).status, 409);
});
test('undo: admin only, with a reason', async () => {
  await req('/contracts/C-002/decision', json('p_ben', { decision: 'cancel', notice_sent_on: helpers.today(), note: 'x' }));
  assert.equal((await req('/contracts/C-002/undo', json('p_ben', { reason: 'oops' }))).status, 403);
  assert.equal((await req('/contracts/C-002/undo', json('p_grace', {}))).status, 422);
  assert.equal((await req('/contracts/C-002/undo', json('p_grace', { reason: 'Sent by mistake' }))).status, 200);
  const c = db.prepare("SELECT status, decision FROM contract WHERE number='C-002'").get();
  assert.equal(c.status, 'active'); assert.equal(c.decision, 'none');
});
test('renegotiate needs a note', async () => {
  assert.equal((await req('/contracts/C-002/decision', json('p_ben', { decision: 'renegotiate' }))).status, 422);
});
test('export: members get only what they can see, admins get everything', async () => {
  const g = await (await req('/export.csv', { headers: as('p_grace') })).text();
  const o = await (await req('/export.csv', { headers: as('p_omar') })).text();
  assert.equal(g.trim().split('\r\n').length, 7);
  assert.equal(o.trim().split('\r\n').length, 6);
});
test('export quotes values with commas', async () => {
  db.prepare("UPDATE contract SET title = 'Van lease, 2 vans' WHERE number = 'C-004'").run();
  const g = await (await req('/export.csv', { headers: as('p_grace') })).text();
  assert.ok(g.includes('"Van lease, 2 vans"'));
});
test('calendar feed: unknown token is 404', async () => {
  assert.equal((await req('/calendar/nope.ics')).status, 404);
});
test('calendar feed respects confidentiality', async () => {
  const tok = (id) => db.prepare('SELECT calendar_token t FROM person WHERE id = ?').get(id).t;
  const p = await (await req(`/calendar/${tok('p_priya')}.ics`)).text();
  const g = await (await req(`/calendar/${tok('p_grace')}.ics`)).text();
  assert.ok(p.includes('Van lease') && !p.includes('Warehouse'));
  assert.ok(g.includes('Warehouse lease'));
});
test('dashboard hides confidential contracts from members', async () => {
  const t = await (await req('/', { headers: as('p_omar') })).text();
  assert.ok(!t.includes('Warehouse'));
  assert.ok(t.includes('Acme master services agreement'));
});
