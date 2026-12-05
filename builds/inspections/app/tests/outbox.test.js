'use strict';
// Section 10: write to the outbox first, then send; with a provider, emails are
// sent or marked failed, and a failed email never blocks the change behind it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const { openDb } = require('../src/db');
const { Clock } = require('../src/clock');
const { createOutbox } = require('../src/outbox');

async function completeFridge(t, reading) {
  const sam = t.client(); await sam.login('sam@northline.example');
  let r = await sam.getJ('/');
  const due = r.json.inspections.find((i) => i.site_id === 's_harbor' && i.status === 'due');
  await sam.post(`/inspections/${due.number}/start`, {});
  for (const [qid, choice, value] of [['dl-lights', 'yes'], ['dl-fridge', 'answer', reading], ['dl-floor', 'yes'], ['dl-cash', 'yes']]) {
    await sam.postJ(`/inspections/${due.number}/answer`, { question_id: qid, choice, value: value || '' });
  }
  r = await sam.postJ(`/inspections/${due.number}/complete`, {});
  return r;
}

test('a failing provider marks the email failed and the action is still created', async () => {
  const sent = [];
  const t = await startApp({ emailProvider: { name: 'test', send: async (m) => { sent.push(m); throw new Error('SMTP down'); } } });
  try {
    const r = await completeFridge(t, '9');
    assert.equal(r.status, 200);
    assert.equal(r.json.actions.length, 1);
    await t.app.outbox.idle();
    const n = t.app.db.get('SELECT * FROM notification');
    assert.equal(n.status, 'failed');
    assert.equal(n.error, 'SMTP down');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'amy@northline.example');
    assert.equal(t.app.db.get("SELECT status FROM action WHERE number = 'A-0033'").status, 'open');
    assert.equal(t.app.db.get("SELECT status FROM inspection WHERE number = (SELECT i.number FROM inspection i JOIN action a ON a.inspection_id = i.id WHERE a.number = 'A-0033')").status, 'completed');
    const dana = t.client(); await dana.login('dana@northline.example');
    const page = await dana.get('/outbox');
    assert.match(page.text, /data-testid="outbox-status-N-0001">Failed</);
    assert.match(page.text, /data-testid="outbox-error-N-0001">SMTP down</);
    assert.match(page.text, /Emails are sent with test/);
  } finally { await t.stop(); }
});

test('a working provider marks emails sent; events record queue and send', async () => {
  const t = await startApp({ emailProvider: { name: 'test', send: async () => {} } });
  try {
    await completeFridge(t, '9');
    await t.app.outbox.idle();
    assert.equal(t.app.db.get('SELECT status FROM notification').status, 'sent');
    const types = t.app.db.all("SELECT type FROM event WHERE type LIKE 'notification.%' ORDER BY rowid").map((e) => e.type);
    assert.deepEqual(types, ['notification.queued', 'notification.sent']);
  } finally { await t.stop(); }
});

test('queueing never throws: an email with no recipient is skipped and recorded', () => {
  const db = openDb(':memory:');
  const clock = new Clock(db);
  const ob = createOutbox({ db, clock });
  assert.equal(ob.queue(null, { kind: 'action_created', to_email: '', subject: 's', body: 'b' }), null);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM notification').n, 0);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM event WHERE type = 'notification.not_queued'").n, 1);
  const id = ob.queue(null, { kind: 'action_created', to_email: 'amy@northline.example', subject: 's', body: 'b' });
  assert.equal(id, 'N-0001');
  assert.equal(db.get('SELECT status FROM notification').status, 'queued');
  // Left-over queued emails are delivered (logged with no provider) on start-up.
  assert.equal(ob.deliverQueued(), 1);
  assert.equal(db.get('SELECT status FROM notification').status, 'logged');
  db.close();
});
