'use strict';
// Phase 3 unit tests: R9 values, R10 burn and warnings.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createClock } = require('../src/clock');
const { resetToSeed } = require('../src/seed');
const P = require('../src/projects');

function seeded() {
  const db = openDb(':memory:');
  const clock = createClock(db, { dev: true });
  resetToSeed(db, clock);
  return { db, clock };
}

test('R9: value = minutes × rate ÷ 60, rounded half up to the cent', () => {
  assert.equal(P.entryValueCents(105, 15000), 26250); // 1 h 45 min at $150 = $262.50
  assert.equal(P.entryValueCents(15, 2), 1); // 0.5 cent rounds up
  assert.equal(P.entryValueCents(15, 1), 0); // 0.25 cent rounds down
  assert.equal(P.entryValueCents(45, 3333), 2500); // 2499.75 -> 2500
  assert.equal(P.entryValueCents(60, 0), 0);
  assert.equal(P.entryValueCents(60, null), null); // non-billable: no value
});

test('R10: burn is a whole percent rounded down; hours print without trailing zeros', () => {
  assert.equal(P.burnPercent(96 * 60, 120 * 60), 80);
  assert.equal(P.burnPercent(22.5 * 60, 60 * 60), 37);
  assert.equal(P.burnPercent(7199, 9000), 79);
  assert.equal(P.burnPercent(100, null), null);
  assert.equal(P.hoursNumber(96 * 60), '96');
  assert.equal(P.hoursNumber(22.5 * 60), '22.5');
  assert.equal(P.hoursNumber(465), '7.75');
});

test('seed numbers: section 6 worked examples', () => {
  const { db } = seeded();
  const s = Object.fromEntries(P.projectSummaries(db).map((x) => [x.project.id, x]));
  assert.equal(s.project_website.used_minutes, 96 * 60);
  assert.equal(s.project_website.burn, 80);
  assert.equal(s.project_website.draft_minutes, 6 * 60);
  assert.equal(s.project_website.value_cents, 1440000); // $14,400.00
  assert.equal(s.project_brand.used_minutes, 22.5 * 60);
  assert.equal(s.project_brand.burn, 37);
  assert.equal(s.project_brand.draft_minutes, 3 * 60);
  assert.equal(s.project_brand.value_cents, 315000); // $3,150.00
  assert.equal(s.project_admin.used_minutes, 39.5 * 60);
  assert.equal(s.project_admin.burn, null);
  assert.equal(s.project_admin.value_cents, 0);
  assert.equal(s.project_admin.totals.all.billable_minutes, 0);
  db.close();
});

test('R9: approved entries keep the rate fixed on them; other weeks use the current rate', () => {
  const { db } = seeded();
  db.prepare("UPDATE project SET rate_cents = 16000 WHERE id = 'project_website'").run();
  const rows = P.valuedEntries(db, { projectId: 'project_website' });
  for (const r of rows) assert.equal(r.effective_rate, r.status === 'approved' ? 15000 : 16000);
  const d = P.projectDetail(db, db.prepare("SELECT p.*, c.name AS client_name, o.name AS owner_name FROM project p LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id WHERE p.id = 'project_website'").get());
  const lee = d.byPerson.find((x) => x.person_id === 'person_lee');
  assert.equal(lee.totals.approved.value_cents, 74 * 15000);
  assert.equal(lee.totals.draft.value_cents, 6 * 16000);
  db.close();
});

test('R10: checkBudgets warns once per threshold and ignores projects without a budget', () => {
  const { db, clock } = seeded();
  assert.deepEqual(P.checkBudgets(db, clock, ['project_website', 'project_brand', 'project_admin']), []); // 80% already sent; Brand at 37%
  // Lower Brand refresh's budget so it is past 100%: both warnings, in order.
  db.prepare("UPDATE project SET budget_minutes = 1200 WHERE id = 'project_brand'").run();
  assert.deepEqual(P.checkBudgets(db, clock, ['project_brand']).map((w) => w.threshold), [80, 100]);
  assert.deepEqual(P.checkBudgets(db, clock, ['project_brand']), []);
  const mails = db.prepare("SELECT subject, to_email FROM notification WHERE kind = 'budget_warning' AND person_id = 'person_sam' ORDER BY rowid").all();
  assert.deepEqual(mails.map((m) => m.subject), [
    'Brand refresh has used 80% of its budget (22.5 of 20 h)',
    'Brand refresh has used 100% of its budget (22.5 of 20 h)',
  ]);
  const ev = db.prepare("SELECT * FROM event WHERE type = 'budget_warning' AND project_id = 'project_brand'").all();
  assert.equal(ev.length, 2);
  assert.equal(ev[0].actor_id, null, 'budget warnings are system events');
  db.close();
});
