'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');
const repo = require('../src/repo');
const { localDateStr, zonedToUtc, addDays } = require('../src/clock');

let t;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.stop(); });

test('seed: company, people, sites', () => {
  const { db } = t.app;
  const s = repo.getSettings(db);
  assert.equal(s.company_name, 'Northline Retail');
  assert.equal(s.time_zone, 'America/New_York');
  assert.equal(s.action_due_days_high, 1);
  assert.equal(s.action_due_days_normal, 7);
  const people = repo.people(db);
  assert.deepEqual(people.map((p) => `${p.name}|${p.email}|${p.role}`).sort(), [
    'Amy Chen|amy@northline.example|manager', 'Dana Ruiz|dana@northline.example|admin',
    'Luis Ortega|luis@northline.example|manager', 'Sam Patel|sam@northline.example|inspector',
  ]);
  assert.deepEqual(repo.person(db, 'p_sam').site_ids, ['s_riverside', 's_harbor']);
  assert.deepEqual(repo.sites(db).map((x) => x.name), ['Harbor', 'Hilltop', 'Riverside']);
});

test('seed: templates and versions', () => {
  const { db } = t.app;
  assert.equal(repo.publishedVersion(db, 't_audit').version, 3);
  assert.equal(repo.publishedVersion(db, 't_daily').version, 1);
  const audit = repo.publishedVersion(db, 't_audit');
  const qs = audit.sections.flatMap((s) => s.questions);
  assert.equal(qs.filter((q) => ['yes_no', 'rating', 'number'].includes(q.kind)).length, 20);
  assert.equal(qs.filter((q) => q.kind === 'signature').length, 1);
  const fire = qs.find((q) => q.text === 'Fire exit clear');
  assert.ok(fire.high_priority && fire.photo_required_on_fail);
  const daily = repo.publishedVersion(db, 't_daily').sections[0].questions;
  assert.deepEqual(daily.map((q) => q.text), ['Lights and signage on', 'Fridge temperature', 'Floor clear and dry', 'Cash float counted']);
  assert.equal(daily[1].min, 0);
  assert.equal(daily[1].max, 5);
});

test('seed: history matches the worked examples (today = Thu Oct 15, 2026)', () => {
  const { db, clock } = t.app;
  assert.equal(localDateStr(clock.now(), 'America/New_York'), '2026-10-15');
  const i42 = repo.inspectionByNumber(db, 'I-0042');
  assert.equal(i42.site_id, 's_riverside');
  assert.equal(i42.inspector_id, 'p_luis');
  assert.equal(i42.score_percent, 89);
  assert.equal(localDateStr(new Date(i42.completed_at), 'America/New_York'), '2026-10-06');
  const oct = db.all("SELECT site_id, score_percent FROM inspection WHERE template_id = 't_audit' ORDER BY site_id");
  assert.deepEqual(oct.map((r) => `${r.site_id}:${r.score_percent}`), ['s_harbor:95', 's_hilltop:100', 's_riverside:89']);
  const a31 = db.get("SELECT * FROM action WHERE number = 'A-0031'");
  assert.equal(a31.priority, 'high');
  assert.equal(a31.due_on, '2026-10-07');
  assert.equal(a31.status, 'done');
  assert.equal(localDateStr(new Date(a31.done_at), 'America/New_York'), '2026-10-07');
  const a32 = db.get("SELECT * FROM action WHERE number = 'A-0032'");
  assert.equal(a32.priority, 'normal');
  assert.equal(a32.due_on, '2026-10-13');
  assert.equal(a32.status, 'open');
  // Harbor's Oct 14 checklist is missed; every other daily checklist before today is completed.
  const dailies = db.all("SELECT site_id, due_at, status FROM inspection WHERE template_id = 't_daily'");
  const before = dailies.filter((d) => localDateStr(new Date(d.due_at), 'America/New_York') < '2026-10-15');
  const missed = before.filter((d) => d.status === 'missed');
  assert.equal(missed.length, 1);
  assert.equal(missed[0].site_id, 's_harbor');
  assert.equal(localDateStr(new Date(missed[0].due_at), 'America/New_York'), '2026-10-14');
  assert.ok(before.filter((d) => d.status !== 'missed').every((d) => d.status === 'completed'));
  // Today's daily checklists are due at 09:00.
  const today = dailies.filter((d) => localDateStr(new Date(d.due_at), 'America/New_York') === '2026-10-15');
  assert.equal(today.length, 3);
  assert.ok(today.every((d) => d.status === 'due' && d.due_at === zonedToUtc(2026, 10, 15, 9, 0, 'America/New_York').toISOString()));
});

test('seed: dates move with the clock ("relative to today")', () => {
  const { db, clock, resetToSeed } = t.app;
  clock.setTo(zonedToUtc(2027, 3, 2, 8, 0, 'America/New_York'));
  resetToSeed();
  const i42 = repo.inspectionByNumber(db, 'I-0042');
  assert.equal(localDateStr(new Date(i42.completed_at), 'America/New_York'), addDays('2027-03-02', -9));
  assert.equal(i42.score_percent, 89);
  clock.setTo(zonedToUtc(2026, 10, 15, 10, 0, 'America/New_York'));
  resetToSeed();
});

test('R10: events are append-only', () => {
  const { db } = t.app;
  assert.ok(db.get('SELECT COUNT(*) AS n FROM event').n >= 1);
  assert.throws(() => db.run("UPDATE event SET type = 'x'"), /append-only/);
  assert.throws(() => db.run('DELETE FROM event'), /append-only/);
});

test('photos for the seed are stored privately on disk', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const i42 = repo.inspectionByNumber(t.app.db, 'I-0042');
  assert.ok(fs.existsSync(path.join(t.app.photoDir, i42.id, 'ph_seed_fire_exit')));
});
