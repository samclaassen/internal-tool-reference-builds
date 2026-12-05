'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, user } = require('./helpers');
const A = require('../src/admin');

const settingsInput = {
  short_domain: 'go.northwind.example', main_site_url: 'https://northwind.example', expired_fallback_url: 'https://northwind.example',
  allowed_destination_domains: '', time_zone: 'America/New_York',
};

test('admin-only services refuse members', () => {
  const app = makeApp();
  const chris = user(app, 'usr_chris');
  const is403 = (e) => e.status === 403;
  assert.throws(() => A.addUtmValue(app, chris, { kind: 'source', value: 'tiktok' }), is403);
  assert.throws(() => A.setUtmValueActive(app, chris, 'src_print', false), is403);
  assert.throws(() => A.savePreset(app, chris, null, { name: 'x', source: 'print', medium: 'qr' }), is403);
  assert.throws(() => A.deletePreset(app, chris, 'pre_print'), is403);
  assert.throws(() => A.addUser(app, chris, { name: 'X', email: 'x@northwind.example' }), is403);
  assert.throws(() => A.updateUser(app, chris, 'usr_sana', { name: 'S', email: 'sana@northwind.example', role: 'admin', active: '1' }), is403);
  assert.throws(() => A.updateSettings(app, chris, settingsInput), is403);
});

test('sources and mediums: add (normalized), duplicates and bad values refused, deactivate', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  assert.equal(A.addUtmValue(app, maya, { kind: 'source', value: ' Trade Show ' }).ok, true);
  assert.ok(app.db.prepare("SELECT 1 FROM utm_values WHERE kind = 'source' AND value = 'trade-show'").get());
  assert.equal(A.addUtmValue(app, maya, { kind: 'source', value: 'print' }).errors.value, 'print is already a source.');
  assert.equal(A.addUtmValue(app, maya, { kind: 'medium', value: 'e_mail!' }).errors.value, 'Use lowercase letters, digits and hyphens only.');
  assert.equal(A.addUtmValue(app, maya, { kind: 'medium', value: 'print' }).ok, true); // same value, other kind
  A.setUtmValueActive(app, maya, 'src_print', false);
  assert.equal(app.db.prepare("SELECT active FROM utm_values WHERE id = 'src_print'").get().active, 0);
  assert.ok(app.db.prepare("SELECT 1 FROM events WHERE type = 'utm_value_deactivated'").get());
});

test('presets: create, validate against active lists, edit, delete', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const bad = A.savePreset(app, maya, null, { name: 'Bad', source: 'fb', medium: 'email' });
  assert.match(bad.errors.source, /^fb isn't an allowed source/);
  const ok = A.savePreset(app, maya, null, { name: 'Podcast ad', source: 'podcast', medium: 'audio', content: 'Mid Roll' });
  assert.equal(ok.ok, true);
  assert.equal(app.db.prepare('SELECT content FROM presets WHERE id = ?').get(ok.id).content, 'mid-roll');
  assert.equal(A.savePreset(app, maya, ok.id, { name: 'Podcast ad 2', source: 'podcast', medium: 'audio' }).ok, true);
  assert.equal(A.deletePreset(app, maya, ok.id).ok, true);
  assert.equal(app.db.prepare('SELECT count(*) n FROM presets').get().n, 4);
});

test('users: added user gets the outbox email; company domain and uniqueness enforced', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const r = A.addUser(app, maya, { name: 'Dana Park', email: 'Dana@Northwind.example', role: 'member' });
  assert.equal(r.ok, true);
  assert.equal(user(app, r.id).email, 'dana@northwind.example');
  const n = app.db.prepare("SELECT * FROM notifications WHERE kind = 'user_added'").get();
  assert.equal(n.to_email, 'dana@northwind.example');
  assert.equal(n.subject, "You've been added to Northwind links");
  assert.equal(n.status, 'logged');
  assert.equal(A.addUser(app, maya, { name: 'X', email: 'x@gmail.com', role: 'member' }).errors.email, 'Use a company address ending in @northwind.example.');
  assert.equal(A.addUser(app, maya, { name: 'X', email: 'chris@northwind.example', role: 'member' }).errors.email, 'chris@northwind.example is already a user.');
});

test('users: keep at least one active admin; admins cannot lock themselves out', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const self = A.updateUser(app, maya, 'usr_maya', { name: 'Maya Lopez', email: 'maya@northwind.example', role: 'member', active: '1' });
  assert.match(self.errors.role, /your own admin access/);
  assert.equal(A.updateUser(app, maya, 'usr_chris', { name: 'Chris Doyle', email: 'chris@northwind.example', role: 'admin', active: '1' }).ok, true);
  const chris = user(app, 'usr_chris');
  assert.equal(A.updateUser(app, chris, 'usr_maya', { name: 'Maya Lopez', email: 'maya@northwind.example', role: 'member', active: '1' }).ok, true);
  const last = A.updateUser(app, user(app, 'usr_chris'), 'usr_chris', { name: 'Chris Doyle', email: 'chris@northwind.example', role: 'member', active: '1' });
  assert.ok(last.errors.role);
});

test('users: deactivating ends their sessions', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  app.db.prepare("INSERT INTO sessions (id_hash, user_id, csrf, created_at, expires_at) VALUES ('h', 'usr_sana', 'c', 'x', '9999')").run();
  A.updateUser(app, maya, 'usr_sana', { name: 'Sana Iqbal', email: 'sana@northwind.example', role: 'member' });
  assert.equal(user(app, 'usr_sana').active, 0);
  assert.equal(app.db.prepare("SELECT count(*) n FROM sessions WHERE user_id = 'usr_sana'").get().n, 0);
});

test('settings: validation and save', () => {
  const app = makeApp();
  const maya = user(app, 'usr_maya');
  const bad = A.updateSettings(app, maya, { ...settingsInput, short_domain: 'not a domain', main_site_url: 'javascript:x', time_zone: 'Nowhere/City' });
  assert.ok(bad.errors.short_domain && bad.errors.main_site_url && bad.errors.time_zone);
  const ok = A.updateSettings(app, maya, { ...settingsInput, allowed_destination_domains: 'northwind.example\nhttps://Docs.Partner.example/path, northwind.example' });
  assert.equal(ok.ok, true);
  const s = app.db.prepare('SELECT * FROM settings').get();
  assert.deepEqual(JSON.parse(s.allowed_destination_domains), ['northwind.example', 'docs.partner.example']);
  assert.equal(s.main_site_url, 'https://northwind.example');
});

test('campaigns: members can create; value unique and normalized; owner or admin archives', () => {
  const app = makeApp();
  const sana = user(app, 'usr_sana');
  const chris = user(app, 'usr_chris');
  const r = A.createCampaign(app, sana, { value: 'Webinar June 2026', name: 'Webinar June 2026' });
  assert.equal(r.ok, true);
  assert.equal(app.db.prepare('SELECT value, owner_id FROM campaigns WHERE id = ?').get(r.id).value, 'webinar-june-2026');
  assert.equal(A.createCampaign(app, chris, { value: 'spring-sale-2026', name: 'dup' }).errors.value, 'spring-sale-2026 is taken.');
  assert.throws(() => A.setCampaignArchived(app, chris, r.id, true), (e) => e.status === 403);
  assert.equal(A.setCampaignArchived(app, sana, r.id, true).ok, true);
  assert.equal(A.setCampaignArchived(app, user(app, 'usr_maya'), r.id, false).ok, true);
});
