// Section 11: POST /api/inbound, through the real HTTP server.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, browser } from './http-helpers.js';

const SECRET = 'test-inbound-secret';
let app;
before(async () => { app = await start({ inboundSecret: SECRET }); });
after(() => app.server.close());
beforeEach(async () => { await browser(app.base).post('/dev/reset', { json: {} }); });

const send = (body, { secret = SECRET, raw, headers = {} } = {}) => fetch(`${app.base}/api/inbound`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(secret === null ? {} : { authorization: `Bearer ${secret}` }), ...headers },
  body: raw ?? JSON.stringify(body),
});
const feedbackCount = () => app.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n;
const eventCount = () => app.db.prepare('SELECT COUNT(*) AS n FROM event').get().n;
const row = (id) => app.db.prepare(`SELECT f.*, c.name AS customer FROM feedback f LEFT JOIN customer c ON c.id = f.customer_id WHERE f.id = ?`).get(id);
const good = { external_id: 'zd-1001', from_email: 'lee@acme.example', from_name: 'Lee Wong', subject: 'SSO', text: 'When can we use SSO with Azure AD?' };

test('inbound: a wrong or missing secret returns 401 and saves nothing', async () => {
  const before = [feedbackCount(), eventCount()];
  for (const opts of [{ secret: 'wrong' }, { secret: null }, { secret: '' }, { secret: `${SECRET}x` }, { headers: { authorization: SECRET } }]) {
    const r = await send(good, opts);
    assert.equal(r.status, 401, JSON.stringify(opts));
    assert.equal(r.headers.get('www-authenticate'), 'Bearer');
    assert.match((await r.json()).error, /secret/);
  }
  // A bad secret is refused even when the body is not valid JSON (the secret is checked first).
  assert.equal((await send(null, { secret: 'wrong', raw: '{not json' })).status, 401);
  assert.deepEqual([feedbackCount(), eventCount()], before);
});

test('inbound: a domain match puts the quote in the Inbox tab for Acme Corp with source Email', async () => {
  const r = await send(good);
  assert.equal(r.status, 201);
  const { id, duplicate } = await r.json();
  assert.equal(duplicate, false);
  const f = row(id);
  assert.equal(f.customer, 'Acme Corp');
  assert.equal(f.source, 'email');
  assert.equal(f.state, 'inbox');
  assert.equal(f.quote, 'SSO\n\nWhen can we use SSO with Azure AD?');
  assert.equal(f.from_email, 'lee@acme.example');
  assert.equal(f.from_name, 'Lee Wong');
  assert.equal(f.external_id, 'zd-1001');
  assert.equal(f.captured_by, null);
  const ev = app.db.prepare("SELECT * FROM event WHERE feedback_id = ? AND type = 'inbound_received'").get(id);
  assert.equal(ev.actor_id, null);
});

test('inbound: a repeated external_id returns 200 with the existing id and saves nothing new', async () => {
  const first = await (await send(good)).json();
  const before = [feedbackCount(), eventCount()];
  const again = await send({ ...good, text: 'A different body on retry.' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { id: first.id, duplicate: true });
  assert.deepEqual([feedbackCount(), eventCount()], before);
  assert.equal(row(first.id).quote, 'SSO\n\nWhen can we use SSO with Azure AD?', 'the original words are kept (R1)');
});

test('inbound: no domain match lands in Needs customer (customer_id null)', async () => {
  const r = await send({ external_id: 'zd-2002', from_email: 'Nina@NewCo.example', text: 'We would love a Kanban view.', source: 'ticket' });
  assert.equal(r.status, 201);
  const f = row((await r.json()).id);
  assert.equal(f.customer_id, null);
  assert.equal(f.source, 'ticket');
  assert.equal(f.from_email, 'nina@newco.example');
  // A subdomain is a different domain: only exact domain matches count.
  const sub = row((await (await send({ external_id: 'zd-2003', from_email: 'it@eu.acme.example', text: 'Subdomain sender text.' })).json()).id);
  assert.equal(sub.customer_id, null);
});

test('inbound: an archived customer is not matched, so the item needs a customer', async () => {
  app.db.prepare("UPDATE customer SET archived = 1 WHERE name = 'Ridgeway'").run();
  const r = await send({ external_id: 'zd-3', from_email: 'ella@ridgeway.example', text: 'Archived account sends feedback.' });
  assert.equal(r.status, 201);
  assert.equal(row((await r.json()).id).customer_id, null);
});

test('inbound: validation errors return 422 (or 400) and save nothing', async () => {
  const before = feedbackCount();
  const cases = [
    [{ ...good, text: 'short' , subject: '' }, 422, /at least 10 characters/],
    [{ ...good, subject: 'Hi', text: 'there' }, 422, /at least 10/],
    [{ ...good, external_id: '' }, 422, /external_id is required/],
    [{ ...good, external_id: 'x'.repeat(201) }, 422, /at most 200/],
    [{ ...good, from_email: '' }, 422, /from_email is required/],
    [{ ...good, from_email: 'nope' }, 422, /not a valid email/],
    [{ ...good, text: '   ' }, 422, /text is required/],
    [{ ...good, source: 'call' }, 422, /email or ticket/],
    [{ ...good, received_at: '2099-01-01T00:00:00Z' }, 422, /future/],
    [{ ...good, received_at: 'yesterday' }, 422, /ISO timestamp/],
    [{ ...good, text: 42 }, 422, /must be a string/],
  ];
  for (const [body, status, re] of cases) {
    const r = await send(body);
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 80));
    assert.match((await r.json()).error, re);
  }
  const bad = await send(null, { raw: '{oops' });
  assert.equal(bad.status, 400);
  assert.equal((await send(null, { raw: '[1,2]' })).status, 400);
  assert.equal(feedbackCount(), before);
});

test('inbound: long text is cut to 3,000 characters; received_at in the past is kept; from_name is cut to 100', async () => {
  const r = await send({ external_id: 'long-1', from_email: 'kim@olsen.example', from_name: 'N'.repeat(150), subject: 'Long', text: 'z'.repeat(4000), received_at: '2026-01-02T03:04:05Z' });
  assert.equal(r.status, 201);
  const f = row((await r.json()).id);
  assert.equal(f.quote.length, 3000);
  assert.equal(f.received_at, '2026-01-02T03:04:05.000Z');
  assert.equal(f.from_name.length, 100);
  assert.equal(f.customer, 'Olsen & Co');
});
