import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkGoogleClaims, emailInDomain, makeSessionValue, readSessionValue } from '../src/auth.js';
import { createClock } from '../src/clock.js';
import { zonedParts } from '../src/dates.js';

test('session cookie: signed, tamper-proof, expires', () => {
  const v = makeSessionValue('s3cret', 'dana@copperline.example', 1000);
  assert.equal(readSessionValue('s3cret', v, 2000).email, 'dana@copperline.example');
  assert.equal(readSessionValue('other', v, 2000), null);
  const forged = `${Buffer.from(JSON.stringify({ e: 'ana@copperline.example', iat: 1000 })).toString('base64url')}.${v.split('.')[1]}`;
  assert.equal(readSessionValue('s3cret', forged, 2000), null);
  assert.equal(readSessionValue('s3cret', v, 1000 + 31 * 86400000), null);
  assert.equal(readSessionValue('s3cret', 'garbage', 2000), null);
});

test('Google sign-in is limited to the company domain', () => {
  assert.equal(emailInDomain('dana@copperline.example', 'copperline.example'), true);
  assert.equal(emailInDomain('Dana@CopperLine.Example', 'copperline.example'), true);
  assert.equal(emailInDomain('dana@evil-copperline.example', 'copperline.example'), false);
  assert.equal(emailInDomain('dana@copperline.example.evil.com', 'copperline.example'), false);
  const cfg = { clientId: 'cid', domain: 'copperline.example' };
  const ok = { aud: 'cid', iss: 'https://accounts.google.com', exp: 2e9, email: 'dana@copperline.example', email_verified: true };
  assert.equal(checkGoogleClaims(cfg, ok, 1e12), 'dana@copperline.example');
  assert.throws(() => checkGoogleClaims(cfg, { ...ok, email: 'x@gmail.com' }, 1e12), /copperline\.example/);
  assert.throws(() => checkGoogleClaims(cfg, { ...ok, aud: 'other' }, 1e12));
  assert.throws(() => checkGoogleClaims(cfg, { ...ok, email_verified: false }, 1e12), /not verified/);
  assert.throws(() => checkGoogleClaims(cfg, { ...ok, exp: 1 }, 1e12), /expired/);
});

test('clock: moves by calendar days in the team zone (keeping wall time across DST), hours, set, reset', () => {
  const real = Date.parse('2026-10-31T13:00:00Z'); // 09:00 EDT, the day before DST ends
  const clock = createClock({ realNow: () => real });
  const tz = 'America/New_York';
  assert.equal(clock.today(tz), '2026-10-31');
  clock.moveDays(1, tz);
  let p = zonedParts(clock.now(), tz);
  assert.equal(p.date, '2026-11-01');
  assert.equal(p.hh, 9); // 25 hours later in real time, still 09:00 on the wall
  assert.equal(clock.isMoved(), true);
  clock.moveDays(-1, tz);
  assert.equal(clock.now().getTime(), real);
  clock.moveHours(-10);
  assert.equal(clock.today(tz), '2026-10-30');
  clock.setTo('2026-10-13', 7, 0, tz);
  p = zonedParts(clock.now(), tz);
  assert.deepEqual([p.date, p.hh, p.mm], ['2026-10-13', 7, 0]);
  clock.reset();
  assert.equal(clock.isMoved(), false);
  assert.equal(clock.now().getTime(), real);
});

test('clock cannot be moved outside development', () => {
  const clock = createClock({ allowMove: false });
  assert.throws(() => clock.moveHours(1), /development/);
});
