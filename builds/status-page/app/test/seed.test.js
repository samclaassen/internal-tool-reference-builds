// Section 14 seed data, loaded as if today were Thursday, October 15, 2026 (the blueprint's example day).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, getState } from '../src/db.js';
import { seedDatabase, resetToSeed } from '../src/seed.js';
import { zonedToUtc, toIso, dateKey } from '../src/time.js';
import { componentTimeline, incidentsForBars, listComponents, listUpdates, parseJson } from '../src/model.js';
import { componentHistory, overallStatus } from '../src/status.js';
import { getClockOffset, setClockOffset } from '../src/clock.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 12, 0, TZ);
const ct = (m, d, h, mi) => toIso(zonedToUtc(2026, m, d, h, mi, TZ));

function seeded(now = SEED_DAY) {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now });
  return db;
}

test('settings and team', () => {
  const db = seeded();
  const s = db.prepare('SELECT * FROM settings').get();
  assert.equal(s.page_name, 'Larkspur status');
  assert.equal(s.company_name, 'Larkspur');
  assert.equal(s.time_zone, 'America/Chicago');
  assert.equal(s.support_url, 'https://larkspur.example/support');
  const team = db.prepare('SELECT name, email, role, active FROM team_members ORDER BY name').all();
  assert.deepEqual(
    team.map((m) => [m.name, m.email, m.role, m.active]),
    [
      ['Ivy Chen', 'ivy@larkspur.example', 'responder', 1],
      ['Nadia Brooks', 'nadia@larkspur.example', 'admin', 1],
      ['Owen Price', 'owen@larkspur.example', 'responder', 1],
    ],
  );
});

test('components in two groups, all operational and created more than 90 days ago', () => {
  const db = seeded();
  const rows = db
    .prepare('SELECT c.*, g.name AS group_name FROM components c JOIN component_groups g ON g.id = c.group_id ORDER BY g.position, c.position')
    .all();
  assert.deepEqual(
    rows.map((r) => `${r.group_name}/${r.name}`),
    ['App/Dashboard', 'App/API', 'App/Webhooks', 'Delivery/Email delivery', 'Delivery/Payments'],
  );
  for (const r of rows) {
    assert.equal(r.status, 'operational');
    assert.ok(SEED_DAY - Date.parse(r.created_at) > 90 * 86400000);
    assert.equal(r.hidden, 0);
    assert.equal(r.auto_publish, 0);
    assert.match(r.automation_token, /^[0-9a-f]{48}$/);
  }
  assert.equal(rows.find((r) => r.name === 'Payments').description, 'Processed by Stripe');
  assert.equal(rows.find((r) => r.name === 'Payments').template_id, 'tpl_payments_unavailable');
});

test('templates with their component statuses', () => {
  const db = seeded();
  const t = Object.fromEntries(db.prepare('SELECT * FROM templates').all().map((r) => [r.name, r]));
  assert.deepEqual(parseJson(t['Elevated API errors'].components), [{ component_id: 'cmp_api', status: 'partial_outage' }]);
  assert.equal(
    t['Elevated API errors'].message,
    "We're investigating increased error rates on API requests and will post an update within 30 minutes.",
  );
  assert.deepEqual(parseJson(t['Email delays'].components), [{ component_id: 'cmp_email_delivery', status: 'degraded_performance' }]);
  assert.deepEqual(parseJson(t['Payments unavailable'].components), [{ component_id: 'cmp_payments', status: 'major_outage' }]);
});

test('INC-0013 and INC-0014 with dates relative to the seed day and every update', () => {
  const db = seeded();
  const inc13 = db.prepare("SELECT * FROM incidents WHERE number = 'INC-0013'").get();
  assert.equal(inc13.title, 'API errors for some requests');
  assert.equal(inc13.impact, 'major');
  assert.equal(inc13.status, 'resolved');
  assert.equal(inc13.started_at, ct(9, 18, 9, 0)); // 27 days before Oct 15
  assert.equal(inc13.resolved_at, ct(9, 18, 9, 42));
  const u13 = listUpdates(db, inc13.id).reverse();
  assert.deepEqual(
    u13.map((u) => [u.status, u.published_at]),
    [
      ['investigating', ct(9, 18, 9, 0)],
      ['identified', ct(9, 18, 9, 18)],
      ['monitoring', ct(9, 18, 9, 30)],
      ['resolved', ct(9, 18, 9, 42)],
    ],
  );
  assert.equal(u13[1].message, "A database connection limit was reached after a configuration change. We're rolling it back.");

  const inc14 = db.prepare("SELECT * FROM incidents WHERE number = 'INC-0014'").get();
  assert.equal(inc14.title, 'Invoice emails delayed');
  assert.equal(inc14.impact, 'minor');
  assert.equal(inc14.started_at, ct(10, 2, 13, 10)); // 13 days before Oct 15
  assert.equal(inc14.resolved_at, ct(10, 2, 16, 10));
  const u14 = listUpdates(db, inc14.id).reverse();
  assert.deepEqual(u14.map((u) => u.status), ['investigating', 'identified', 'monitoring', 'resolved']);
  assert.deepEqual(u14.map((u) => u.published_at), [ct(10, 2, 13, 10), ct(10, 2, 13, 40), ct(10, 2, 15, 20), ct(10, 2, 16, 10)]);
  assert.equal(getState(db, 'next_incident_number'), '15');
});

test('StatusChange rows for both incidents', () => {
  const db = seeded();
  const rows = db.prepare('SELECT component_id, status, at, incident_id FROM status_changes WHERE incident_id IS NOT NULL ORDER BY at').all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { component_id: 'cmp_api', status: 'major_outage', at: ct(9, 18, 9, 0), incident_id: 'inc_0013' },
      { component_id: 'cmp_api', status: 'operational', at: ct(9, 18, 9, 42), incident_id: 'inc_0013' },
      { component_id: 'cmp_email_delivery', status: 'partial_outage', at: ct(10, 2, 13, 10), incident_id: 'inc_0014' },
      { component_id: 'cmp_email_delivery', status: 'operational', at: ct(10, 2, 16, 10), incident_id: 'inc_0014' },
    ],
  );
});

test('uptime matches the worked examples and the banner reads all systems operational', () => {
  const db = seeded();
  const incidents = incidentsForBars(db);
  const comps = listComponents(db, { includeHidden: false });
  const uptime = {};
  const bars = {};
  for (const c of comps) {
    const h = componentHistory({
      componentId: c.id,
      createdAt: Date.parse(c.created_at),
      timeline: componentTimeline(db, c.id),
      incidents,
      now: SEED_DAY,
      tz: TZ,
    });
    uptime[c.name] = h.uptime.text;
    bars[c.name] = h.bars;
    assert.equal(h.uptime.totalMs, 129600 * 60000);
  }
  assert.deepEqual(uptime, { Dashboard: '100.00%', API: '99.96%', Webhooks: '100.00%', 'Email delivery': '99.93%', Payments: '100.00%' });
  const sep18 = bars.API.find((b) => b.date === '2026-09-18');
  assert.equal(sep18.status, 'major_outage');
  assert.deepEqual(sep18.incidents.map((i) => i.number), ['INC-0013']);
  const oct2 = bars['Email delivery'].find((b) => b.date === '2026-10-02');
  assert.equal(oct2.status, 'partial_outage');
  assert.deepEqual(oct2.incidents.map((i) => i.number), ['INC-0014']);
  assert.equal(overallStatus(comps), 'operational');
});

test('M-0003 Database upgrade is scheduled 3 days after the seed day, 02:00 to 03:00, and its email already went out', () => {
  const db = seeded();
  const m = db.prepare("SELECT * FROM maintenances WHERE number = 'M-0003'").get();
  assert.equal(m.title, 'Database upgrade');
  assert.equal(m.status, 'scheduled');
  assert.equal(m.notify, 1);
  assert.equal(m.starts_at, ct(10, 18, 2, 0));
  assert.equal(m.ends_at, ct(10, 18, 3, 0));
  assert.deepEqual(parseJson(m.components), ['cmp_dashboard', 'cmp_api']);
  const mail = db.prepare("SELECT * FROM notifications WHERE kind = 'maintenance_scheduled' ORDER BY to_email").all();
  assert.deepEqual(mail.map((n) => n.to_email), ['ana@studio.example', 'lee@agency.example', 'sam@clientco.example']);
  for (const n of mail) {
    assert.equal(n.subject, '[Larkspur status] Scheduled maintenance: Database upgrade, Sun Oct 18, 02:00 to 03:00 CDT');
    assert.equal(n.status, 'logged');
  }
});

test('subscribers: four confirmed, max pending', () => {
  const db = seeded();
  const subs = Object.fromEntries(db.prepare('SELECT * FROM subscribers').all().map((s) => [s.email, s]));
  assert.equal(Object.keys(subs).length, 5);
  assert.equal(subs['sam@clientco.example'].all_components, 1);
  assert.equal(subs['ana@studio.example'].all_components, 1);
  assert.equal(subs['lee@agency.example'].all_components, 0);
  assert.deepEqual(parseJson(subs['lee@agency.example'].component_ids), ['cmp_api', 'cmp_webhooks']);
  assert.deepEqual(parseJson(subs['jo@freelance.example'].component_ids), ['cmp_email_delivery']);
  for (const e of ['sam@clientco.example', 'lee@agency.example', 'ana@studio.example', 'jo@freelance.example']) {
    assert.ok(subs[e].confirmed_at, `${e} confirmed`);
  }
  assert.equal(subs['max@pending.example'].confirmed_at, null);
  assert.ok(subs['max@pending.example'].confirm_token);
  assert.equal(subs['max@pending.example'].all_components, 1);
});

test('seed dates follow whatever today is', () => {
  const day = zonedToUtc(2027, 3, 4, 10, 0, TZ);
  const db = seeded(day);
  const inc13 = db.prepare("SELECT started_at FROM incidents WHERE number = 'INC-0013'").get();
  assert.equal(dateKey(Date.parse(inc13.started_at), TZ), '2027-02-05');
  const m = db.prepare("SELECT starts_at FROM maintenances WHERE number = 'M-0003'").get();
  assert.equal(m.starts_at, toIso(zonedToUtc(2027, 3, 7, 2, 0, TZ)));
});

test('reset reloads the seed and sets the clock back to real time', () => {
  const db = seeded();
  setClockOffset(db, 5 * 86400000);
  db.prepare("UPDATE components SET name = 'Renamed' WHERE id = 'cmp_api'").run();
  db.prepare("INSERT INTO incidents (id, number, title, status, impact) VALUES ('x', 'INC-0099', 'Extra', 'draft', 'minor')").run();
  resetToSeed(db);
  assert.equal(getClockOffset(db), 0);
  assert.equal(db.prepare("SELECT name FROM components WHERE id = 'cmp_api'").get().name, 'API');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 3);
});
