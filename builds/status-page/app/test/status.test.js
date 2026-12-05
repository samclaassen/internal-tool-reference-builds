// R1 overall status, banner text, and R2 append-only status history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { overallStatus, bannerText, worstStatus } from '../src/status.js';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { setComponentStatus, componentTimeline } from '../src/model.js';

const comps = (...statuses) => statuses.map((status, i) => ({ id: String(i), status }));

test('overall status is the worst current component status, in the section 6 order', () => {
  assert.equal(overallStatus(comps('operational', 'operational')), 'operational');
  assert.equal(overallStatus(comps('operational', 'under_maintenance')), 'under_maintenance');
  assert.equal(overallStatus(comps('under_maintenance', 'degraded_performance')), 'degraded_performance');
  assert.equal(overallStatus(comps('degraded_performance', 'partial_outage', 'under_maintenance')), 'partial_outage');
  assert.equal(overallStatus(comps('partial_outage', 'major_outage', 'operational')), 'major_outage');
  assert.equal(overallStatus([]), 'operational');
});

test('banner texts', () => {
  assert.equal(bannerText('major_outage'), 'Major outage');
  assert.equal(bannerText('partial_outage'), 'Partial outage');
  assert.equal(bannerText('degraded_performance'), 'Degraded performance');
  assert.equal(bannerText('under_maintenance'), 'Under maintenance');
  assert.equal(bannerText('operational'), 'All systems operational');
});

test('worstStatus rejects unknown statuses', () => {
  assert.throws(() => worstStatus(['broken']));
});

test('every status change appends a StatusChange row; same status writes nothing', () => {
  const db = openDatabase(':memory:');
  seedDatabase(db);
  const before = componentTimeline(db, 'cmp_webhooks').length;
  assert.equal(setComponentStatus(db, { componentId: 'cmp_webhooks', status: 'partial_outage', at: Date.now(), actor: 'tm_owen' }), true);
  assert.equal(setComponentStatus(db, { componentId: 'cmp_webhooks', status: 'partial_outage', at: Date.now(), actor: 'tm_owen' }), false);
  const after = componentTimeline(db, 'cmp_webhooks');
  assert.equal(after.length, before + 1);
  assert.equal(after.at(-1).status, 'partial_outage');
  assert.equal(db.prepare("SELECT status FROM components WHERE id = 'cmp_webhooks'").get().status, 'partial_outage');
  db.close();
});

test('StatusChange and Event rows can never be edited or deleted', () => {
  const db = openDatabase(':memory:');
  seedDatabase(db);
  assert.throws(() => db.exec("UPDATE status_changes SET status = 'operational'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM status_changes'), /append-only/);
  assert.throws(() => db.exec("UPDATE events SET type = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM events'), /append-only/);
  db.close();
});
