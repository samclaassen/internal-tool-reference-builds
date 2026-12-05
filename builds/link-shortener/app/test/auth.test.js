'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp } = require('./helpers');
const auth = require('../src/auth');

test('sign-in request: unknown, outside-domain and inactive emails see "Ask an admin to add you."', () => {
  const app = makeApp();
  assert.deepEqual(auth.requestSignIn(app, 'nobody@northwind.example'), { ok: false, message: 'Ask an admin to add you.' });
  assert.deepEqual(auth.requestSignIn(app, 'maya@gmail.com'), { ok: false, message: 'Ask an admin to add you.' });
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_sana'").run();
  assert.deepEqual(auth.requestSignIn(app, 'sana@northwind.example'), { ok: false, message: 'Ask an admin to add you.' });
  assert.equal(app.db.prepare('SELECT count(*) n FROM notifications').get().n, 0);
});

test('sign-in link: emailed to the outbox, works once, case-insensitive email', () => {
  const app = makeApp();
  const r = auth.requestSignIn(app, '  Chris@Northwind.Example ');
  assert.equal(r.ok, true);
  const n = app.db.prepare("SELECT * FROM notifications WHERE kind = 'sign_in'").get();
  assert.equal(n.to_email, 'chris@northwind.example');
  assert.equal(n.status, 'logged');
  assert.ok(n.body.includes(`/admin/sign-in/verify?token=${r.token}`));
  // Only the hash of the token is stored.
  assert.equal(app.db.prepare('SELECT count(*) n FROM sign_in_tokens WHERE token_hash = ?').get(r.token).n, 0);
  const first = auth.consumeToken(app, r.token);
  assert.equal(first.user.id, 'usr_chris');
  assert.ok(auth.consumeToken(app, r.token).error);
  assert.ok(auth.consumeToken(app, 'garbage').error);
});

test('sign-in link for a user deactivated after it was sent is refused', () => {
  const app = makeApp();
  const r = auth.requestSignIn(app, 'sana@northwind.example');
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_sana'").run();
  assert.equal(auth.consumeToken(app, r.token).error, 'Ask an admin to add you.');
});

test('sessions: create, load and destroy', () => {
  const app = makeApp();
  const raw = auth.createSession(app, 'usr_maya');
  const s = auth.loadSession(app, raw);
  assert.equal(s.user.id, 'usr_maya');
  assert.ok(s.session.csrf.length > 10);
  auth.destroySession(app, raw);
  assert.equal(auth.loadSession(app, raw), null);
});
