import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF } from './helpers.js';
import { ValidationError, ForbiddenError, AppError } from '../src/errors.js';

let ctx;
beforeEach(() => { ctx = makeApp(); });
afterEach(() => ctx.cleanup());

function rejects(fn, Type, re) {
  try { fn(); } catch (err) {
    assert.ok(err instanceof Type, `expected ${Type.name}, got ${err.constructor.name}: ${err.message}`);
    if (re) assert.match(err.fields ? Object.values(err.fields).join(' ') : err.message, re);
    return err;
  }
  assert.fail('expected an error');
}

test('people: emails are stored lowercase and unique, company domain only', () => {
  const d = ctx.app.domain;
  const p = d.createPerson(ADMIN, { name: 'Lee Park', email: 'Lee@Brightside.Example', role: 'staff', default_location_id: 'loc_van1', active: '1' });
  assert.equal(p.email, 'lee@brightside.example');
  rejects(() => d.createPerson(ADMIN, { name: 'Other', email: 'LEE@brightside.example', role: 'staff' }), ValidationError, /already used by Lee Park/);
  rejects(() => d.createPerson(ADMIN, { name: 'Out', email: 'out@gmail.com', role: 'staff' }), ValidationError, /@brightside\.example/);
  rejects(() => d.createPerson(ADMIN, { name: 'Bad', email: 'bad@brightside.example', role: 'owner' }), ValidationError, /Admin or Staff/);
});

test('people: only admins manage people; there is always an active admin; you cannot deactivate yourself', () => {
  const d = ctx.app.domain;
  rejects(() => d.listPeople(STAFF), ForbiddenError);
  rejects(() => d.createPerson(STAFF, { name: 'X', email: 'x@brightside.example', role: 'admin' }), ForbiddenError);
  rejects(() => d.updatePerson(ADMIN, 'per_dana', { name: 'Dana Reyes', email: 'dana@brightside.example', role: 'admin', active: '0' }), ValidationError, /cannot deactivate yourself/);
  // Marco can be demoted while Dana remains an admin, but then Dana cannot be demoted.
  d.updatePerson(ADMIN, 'per_marco', { name: 'Marco Silva', email: 'marco@brightside.example', role: 'staff', active: '1' });
  const marco = { id: 'per_marco', role: 'admin' };
  rejects(() => d.updatePerson(marco, 'per_dana', { name: 'Dana Reyes', email: 'dana@brightside.example', role: 'staff', active: '1' }), ValidationError, /at least one active admin/);
});

test('people: deactivating someone ends their sessions', () => {
  const { domain, auth, db } = ctx.app;
  const s = auth.completeSignIn('tom@brightside.example');
  assert.ok(s.ok);
  domain.updatePerson(ADMIN, 'per_tom', { name: 'Tom Bell', email: 'tom@brightside.example', role: 'staff', default_location_id: 'loc_van2', active: '0' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session WHERE person_id = ?').get('per_tom').n, 0);
  assert.equal(auth.completeSignIn('tom@brightside.example').ok, false);
});

test('locations: names and codes are unique; codes are uppercased', () => {
  const d = ctx.app.domain;
  const loc = d.createLocation(ADMIN, { name: 'Van 3', code: 'van3' });
  assert.equal(loc.code, 'VAN3');
  rejects(() => d.createLocation(ADMIN, { name: 'van 3', code: 'V3' }), ValidationError, /already exists/);
  rejects(() => d.createLocation(ADMIN, { name: 'Shelf', code: 'VAN1' }), ValidationError, /already used by Van 1/);
  rejects(() => d.createLocation(ADMIN, { name: 'Shelf', code: 'has space' }), ValidationError, /Code must be/);
  rejects(() => d.createLocation(STAFF, { name: 'Shelf', code: 'SH1' }), ForbiddenError);
});

test('R8: a location can be deactivated only when empty', () => {
  const d = ctx.app.domain;
  const err = rejects(() => d.setLocationActive(ADMIN, 'loc_van2', false), AppError, /Van 2 can be deactivated only when empty/);
  assert.equal(err.status, 409);
  const loc = d.createLocation(ADMIN, { name: 'Shelf A', code: 'SHA' });
  assert.equal(d.setLocationActive(ADMIN, loc.id, false).active, 0);
  assert.equal(d.setLocationActive(ADMIN, loc.id, true).active, 1);
});

test('locations: the default location of an active person cannot be deactivated', () => {
  const d = ctx.app.domain;
  const loc = d.createLocation(ADMIN, { name: 'Van 3', code: 'VAN3' });
  d.createPerson(ADMIN, { name: 'Lee Park', email: 'lee@brightside.example', role: 'staff', default_location_id: loc.id, active: '1' });
  rejects(() => d.setLocationActive(ADMIN, loc.id, false), AppError, /default location for Lee Park/);
});

test('suppliers: validation and admin-only', () => {
  const d = ctx.app.domain;
  const s = d.createSupplier(ADMIN, { name: 'Shine Co', email: 'Hello@Shine.example', lead_time_days: '3' });
  assert.equal(s.email, 'hello@shine.example');
  assert.equal(s.lead_time_days, 3);
  rejects(() => d.createSupplier(ADMIN, { name: '', email: 'nope', lead_time_days: '-2' }), ValidationError);
  rejects(() => d.listSuppliers(STAFF), ForbiddenError);
  rejects(() => d.updateSupplier(STAFF, s.id, { name: 'X', email: 'x@x.example', lead_time_days: '1' }), ForbiddenError);
  assert.equal(d.updateSupplier(ADMIN, s.id, { name: 'Shine Co.', email: 'hello@shine.example', lead_time_days: '4' }).lead_time_days, 4);
});
