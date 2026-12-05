'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp } = require('./helpers');
const { listLinks } = require('../src/links');
const { resetToSeed, interleave } = require('../src/seed');
const { DAY_MS, tzParts } = require('../src/time');

const count = (app, sql, ...p) => app.db.prepare(sql).get(...p).n;

test('seed: settings, users, lists, presets and campaigns from section 14', () => {
  const app = makeApp();
  const s = app.db.prepare('SELECT * FROM settings').get();
  assert.equal(s.short_domain, 'go.northwind.example');
  assert.equal(s.main_site_url, 'https://northwind.example');
  assert.equal(s.expired_fallback_url, 'https://northwind.example');
  assert.equal(s.time_zone, 'America/New_York');
  const users = app.db.prepare('SELECT name, email, role, active FROM users ORDER BY name').all().map((r) => ({ ...r }));
  assert.deepEqual(users, [
    { name: 'Chris Doyle', email: 'chris@northwind.example', role: 'member', active: 1 },
    { name: 'Maya Lopez', email: 'maya@northwind.example', role: 'admin', active: 1 },
    { name: 'Sana Iqbal', email: 'sana@northwind.example', role: 'member', active: 1 },
  ]);
  const vals = (k) => app.db.prepare('SELECT value FROM utm_values WHERE kind = ? ORDER BY value').all(k).map((r) => r.value);
  assert.deepEqual(vals('source'), ['facebook', 'google', 'linkedin', 'newsletter', 'partner', 'podcast', 'print']);
  assert.deepEqual(vals('medium').sort(), ['audio', 'cpc', 'email', 'paid-social', 'qr', 'referral', 'social']);
  assert.equal(count(app, 'SELECT count(*) n FROM presets'), 4);
  assert.deepEqual(app.db.prepare('SELECT value FROM campaigns ORDER BY value').all().map((r) => r.value), ['q4-launch', 'spring-sale-2026', 'webinar-may-2026']);
});

test('seed: five links with section 14 counts in the last 30 days', () => {
  const app = makeApp();
  const rows = Object.fromEntries(listLinks(app, {}).map((r) => [r.slug, r]));
  assert.deepEqual(Object.keys(rows).sort(), ['flyer', 'q4-podcast', 'spring', 'spring-li', 'webinar-may']);
  assert.equal(rows.spring.clicks_30d, 342);
  assert.equal(rows['spring-li'].clicks_30d, 128);
  assert.equal(rows.flyer.scans_30d, 57);
  assert.equal(rows.flyer.clicks_30d, 3);
  assert.equal(rows['q4-podcast'].clicks_30d, 19);
  assert.equal(rows['webinar-may'].clicks_30d, 0);
  assert.equal(rows['spring-li'].destination_url,
    'https://northwind.example/pricing?utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a');
  assert.equal(count(app, 'SELECT count(*) n FROM link_changes'), 0);
});

test('seed: /spring countries and previews; /webinar-may history is older than 30 days', () => {
  const app = makeApp();
  const countries = app.db.prepare("SELECT country, count(*) n FROM clicks WHERE link_id = 'lnk_spring' AND counted = 1 GROUP BY country ORDER BY n DESC").all();
  assert.deepEqual(countries.map((r) => [r.country, r.n]), [['US', 210], ['GB', 61], ['CA', 40], ['DE', 31]]);
  assert.equal(count(app, "SELECT count(*) n FROM clicks WHERE link_id = 'lnk_spring' AND kind = 'preview' AND counted = 0"), 25);
  const since = new Date(app.clock.now().getTime() - 30 * DAY_MS).toISOString();
  assert.equal(count(app, "SELECT count(*) n FROM clicks WHERE link_id = 'lnk_webinar_may' AND counted = 1"), 88);
  assert.equal(count(app, "SELECT count(*) n FROM clicks WHERE link_id = 'lnk_webinar_may' AND at > ?", since), 0);
});

test('seed: clicks are spread over the last 28 days and none are in the future', () => {
  const app = makeApp();
  const now = app.clock.now().getTime();
  const r = app.db.prepare("SELECT min(at) lo, max(at) hi FROM clicks WHERE link_id != 'lnk_webinar_may'").get();
  assert.ok(Date.parse(r.lo) > now - 28 * DAY_MS - 1000);
  assert.ok(Date.parse(r.hi) < now);
  // roughly even: every one of the 28 days has /spring clicks
  const days = new Set(app.db.prepare("SELECT at FROM clicks WHERE link_id = 'lnk_spring' AND kind = 'click'").all()
    .map((x) => Math.floor((now - Date.parse(x.at)) / DAY_MS)));
  assert.equal(days.size, 28);
});

test('seed: /q4-podcast expires in 3 days; /webinar-may expired 136 days ago (Jun 1 in the examples)', () => {
  const app = makeApp();
  const now = app.clock.now().getTime();
  const q4 = app.db.prepare("SELECT * FROM links WHERE slug = 'q4-podcast'").get();
  assert.ok(Math.abs(Date.parse(q4.expires_at) - (now + 3 * DAY_MS)) < 5000);
  const web = app.db.prepare("SELECT * FROM links WHERE slug = 'webinar-may'").get();
  assert.equal(web.status, 'expired');
  assert.ok(Math.abs(Date.parse(web.expires_at) - (now - 136 * DAY_MS)) < 5000);
});

test('reset to seed data restores the seed and sets the clock to 09:00 team time on the seed day', () => {
  const app = makeApp();
  app.db.prepare("UPDATE links SET title = 'changed' WHERE slug = 'spring'").run();
  app.clock.forward(10 * DAY_MS);
  const seedNow = resetToSeed(app, new Date('2026-10-15T20:00:00Z'));
  assert.equal(seedNow.toISOString(), '2026-10-15T13:00:00.000Z');
  assert.ok(Math.abs(app.clock.now().getTime() - seedNow.getTime()) < 2000);
  const p = tzParts(app.clock.now(), 'America/New_York');
  assert.deepEqual([p.month, p.day, p.hour], [10, 15, 9]);
  assert.equal(app.db.prepare("SELECT title FROM links WHERE slug = 'spring'").get().title, 'Spring sale pricing (newsletter)');
  const q4 = app.db.prepare("SELECT expires_at FROM links WHERE slug = 'q4-podcast'").get();
  assert.equal(q4.expires_at, '2026-10-18T13:00:00.000Z'); // "expires on Oct 18"
  const web = app.db.prepare("SELECT expires_at FROM links WHERE slug = 'webinar-may'").get();
  assert.ok(web.expires_at.startsWith('2026-06-01')); // "expired Jun 1"
  assert.equal(listLinks(app, {}).find((r) => r.slug === 'spring').clicks_30d, 342);
});

test('interleave spreads labels by weight', () => {
  const out = interleave({ a: 3, b: 1 });
  assert.equal(out.length, 4);
  assert.equal(out.filter((x) => x === 'a').length, 3);
});
