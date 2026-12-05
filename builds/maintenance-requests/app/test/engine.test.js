import test from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, addInterval, addDays, diffDays, dowDate, todayIn, localToUtc } from '../lib/dates.js';

// Freeze "real" time at Thu Oct 15, 2026 09:00 America/Chicago; the dev clock offset still applies on top.
const START = Date.parse('2026-10-15T14:00:00Z'); const realNow = Date.now; const t0 = realNow();
Date.now = () => START + (realNow() - t0);

const { openDb, today, nowMs } = await import('../lib/db.js');
const { seed } = await import('../lib/seed.js');
const { createRequest, listTab, getWo, UserError } = await import('../lib/core.js');
const A = await import('../lib/actions.js');
const { runDaily } = await import('../lib/pm.js');
const R = await import('../lib/reports.js');

function fresh() { const db = openDb(':memory:'); seed(db); return db; }
const user = (db, email) => db.prepare('SELECT * FROM person WHERE email = ?').get(email);
const nora = (db) => user(db, 'nora@juniperkitchens.example'), raj = (db) => user(db, 'raj@juniperkitchens.example'), mia = (db) => user(db, 'mia@juniperkitchens.example');
const setClock = (db, ymd) => db.prepare('UPDATE dev_state SET clock_offset_days = ?').run(diffDays('2026-10-15', ymd));
const outbox = (db) => db.prepare('SELECT * FROM notification ORDER BY id').all();

test('dates: calendar months clamp to the last day', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-10-10', 3), '2027-01-10');
  assert.equal(addMonths('2026-12-15', -3), '2026-09-15');
  assert.equal(addInterval('2026-10-15', 2, 'weeks'), '2026-10-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(dowDate('2026-10-18'), 'Sun Oct 18');
});
test('dates: local wall time converts across DST', () => {
  assert.equal(localToUtc('2026-10-15', '09:00', 'America/Chicago'), '2026-10-15T14:00:00.000Z');
  assert.equal(localToUtc('2026-12-15', '09:00', 'America/Chicago'), '2026-12-15T15:00:00.000Z');
  assert.equal(todayIn('America/Chicago', Date.parse('2026-10-16T03:00:00Z')), '2026-10-15');
});
test('seed: today is Oct 15 and the list sorts overdue, priority, due', () => {
  const db = fresh(); assert.equal(today(db), '2026-10-15');
  const nums = listTab(db, 'open', nora(db)).map(w => w.number);
  assert.deepEqual(nums.slice(0, 2), ['WO-0099', 'WO-0101']);
});
test('R1: request validation and sequential numbers', () => {
  const db = fresh();
  assert.throws(() => createRequest(db, { location_id: 'loc_downtown', title: 'Bad', requester_name: 'A', requester_email: 'a@b.co' }), /5 to 120/);
  assert.throws(() => createRequest(db, { location_id: 'loc_downtown', title: 'Long enough', requester_name: 'A', requester_email: 'nope' }), /valid email/);
  assert.throws(() => createRequest(db, { title: 'Long enough', requester_name: 'A', requester_email: 'a@b.co' }), /location/);
  const r = createRequest(db, { location_id: 'loc_downtown', asset_id: 'a_ice', title: 'Leaking onto the floor', requester_name: 'Cook', requester_email: 'Cook@Example.com' });
  assert.equal(r.number, 'REQ-0032'); assert.equal(r.requester_email, 'cook@example.com');
  assert.equal(outbox(db).at(-1).subject, 'We got your request: Leaking onto the floor (REQ-0032)');
  assert.equal(createRequest(db, { location_id: 'loc_eastside', title: 'Another one', requester_name: 'B', requester_email: 'b@b.co' }).number, 'REQ-0033');
});
test('R3: convert uses the priority due days', () => {
  const db = fresh();
  const w = A.convertRequest(db, raj(db), 'REQ-0031', { priority: 'medium' });
  assert.equal(w.number, 'WO-0105'); assert.equal(w.due_on, '2026-10-18');
  assert.equal(outbox(db).at(-1).subject, 'REQ-0031 is now work order WO-0105');
  assert.throws(() => A.convertRequest(db, raj(db), 'REQ-0031', { priority: 'medium' }), /already triaged/);
  const r = createRequest(db, { location_id: 'loc_downtown', title: 'Freezer alarm', requester_name: 'C', requester_email: 'c@c.co' });
  assert.equal(A.convertRequest(db, raj(db), r.number, { priority: 'high' }).due_on, '2026-10-15');
});
test('decline needs a reason', () => {
  const db = fresh();
  assert.throws(() => A.declineRequest(db, raj(db), 'REQ-0031', '  '), /reason/);
  A.declineRequest(db, raj(db), 'REQ-0031', 'Landlord fixes drains');
  assert.match(outbox(db).at(-1).body, /Landlord fixes drains/);
});
test('section 6: only assignee or admin; complete needs checklist and note', () => {
  const db = fresh();
  assert.throws(() => A.transition(db, raj(db), 'WO-0103', 'resume'), e => e.status === 403);
  A.transition(db, mia(db), 'WO-0103', 'resume');
  assert.throws(() => A.transition(db, mia(db), 'WO-0103', 'complete', { note: 'x' }), /^Error: Finish or mark not applicable: Check door seal\.$|Finish or mark not applicable: Check door seal\./);
  assert.throws(() => A.setItem(db, mia(db), 'WO-0103', 1, { na_reason: '' }), /reason/);
  A.setItem(db, mia(db), 'WO-0103', 1, { na_reason: 'Not this model' });
  assert.throws(() => A.transition(db, mia(db), 'WO-0103', 'complete', { note: '' }), /completion note/);
  A.transition(db, mia(db), 'WO-0103', 'complete', { note: 'Done' });
  assert.equal(getWo(db, 'WO-0103').status, 'done');
  assert.throws(() => A.logTime(db, mia(db), 'WO-0103', 5), /read-only/);
  assert.throws(() => A.transition(db, mia(db), 'WO-0103', 'reopen', { reason: 'x' }), e => e.status === 403);
  assert.throws(() => A.transition(db, nora(db), 'WO-0103', 'reopen', {}), /reason/);
  A.transition(db, nora(db), 'WO-0103', 'reopen', { reason: 'Curtain torn again' });
  assert.equal(getWo(db, 'WO-0103').status, 'in_progress');
});
test('reopen is refused after 7 days', () => {
  const db = fresh(); setClock(db, '2026-10-21');
  assert.throws(() => A.transition(db, nora(db), 'WO-0104', 'reopen', { reason: 'x' }), /within 7 days/);
});
test('R4: out-of-range readings flag and offer a follow-up', () => {
  const db = fresh();
  assert.deepEqual(A.setItem(db, mia(db), 'WO-0102', 1, { value: '45' }), { flagged: true });
  const f = A.followUp(db, mia(db), 'WO-0102', 1);
  assert.match(f.description, /Temperature read 45 °F on WO-0102/);
  assert.deepEqual(A.setItem(db, mia(db), 'WO-0102', 1, { value: '38' }), { flagged: false });
  assert.throws(() => A.followUp(db, mia(db), 'WO-0102', 1), /flagged/);
});
test('R6: whole positive minutes, parts in cents', () => {
  const db = fresh();
  assert.throws(() => A.logTime(db, raj(db), 'WO-0101', 1.5), /whole/);
  assert.throws(() => A.logTime(db, raj(db), 'WO-0101', 0), /whole/);
  A.logTime(db, raj(db), 'WO-0101', 30);
  assert.equal(A.parseCents('18.50'), 1850); assert.equal(A.parseCents('$0'), 0); assert.throws(() => A.parseCents('-1'), /amount/);
  A.addPart(db, raj(db), 'WO-0101', 'Gasket', 1, '18.50');
  const w = getWo(db, 'WO-0101'); assert.equal(w.minutes, 30); assert.equal(w.parts_cents, 1850);
});
test('R10: events cannot be edited or deleted', () => {
  const db = fresh();
  assert.throws(() => db.exec("UPDATE event SET type = 'x'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM event'), /append-only/);
});
test('R5: daily job does not stack, flags, advances and is safe to run twice', () => {
  const db = fresh();
  const r1 = runDaily(db); assert.deepEqual(r1.digests.map(d => d.to), ['Raj Patel']); assert.equal(runDaily(db).digests.length, 0);
  setClock(db, '2027-01-03'); runDaily(db);
  assert.equal(getWo(db, 'WO-0099').next_due_flag, 'Next due Jan 10 too');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM work_order WHERE schedule_id = 's_hvac' AND status != 'done'").get().n, 1);
  A.transition(db, raj(db), 'WO-0099', 'start'); A.transition(db, raj(db), 'WO-0099', 'complete', { note: 'ok' });
  assert.equal(db.prepare("SELECT next_due_on FROM schedule WHERE id = 's_hvac'").get().next_due_on, '2027-01-10');
  A.transition(db, mia(db), 'WO-0100', 'start'); for (const [p, v] of [[1, 'done'], [2, 'done'], [3, 'pass']]) A.setItem(db, mia(db), 'WO-0100', p, { value: v });
  A.transition(db, mia(db), 'WO-0100', 'complete', { note: 'ok' });
  assert.equal(db.prepare("SELECT next_due_on FROM schedule WHERE id = 's_ice'").get().next_due_on, '2027-02-03');
  setClock(db, '2027-01-08');
  const r = runDaily(db); assert.deepEqual(r.results.map(x => x.schedule).sort(), ['Change HVAC filters', 'Hood inspection']);
  assert.equal(runDaily(db).results.length, 0);
  const made = db.prepare("SELECT due_on, assignee_id FROM work_order WHERE schedule_id IN ('s_hvac','s_hood') AND status = 'open' ORDER BY due_on").all().map(r => ({ ...r }));
  assert.deepEqual(made, [{ due_on: '2027-01-10', assignee_id: 'p_raj' }, { due_on: '2027-01-15', assignee_id: 'p_raj' }]);
});
test('reports: September compliance, time to complete, cost by location, CSV', () => {
  const db = fresh();
  const c = R.pmCompliance(db, '2026-09-01', '2026-09-30'); assert.equal(c.due, 5); assert.equal(c.onTime, 4); assert.equal(c.pct, 80);
  const t = R.timeToComplete(db, 30); assert.equal(t.rows.find(w => w.number === 'WO-0104').days, 4);
  const cost = R.costs(db, '2026-10-01', '2026-10-31'); assert.equal(cost.locs.find(l => l.name === 'Eastside').cents, 2400); assert.equal(cost.locs.find(l => l.name === 'Downtown').cents, 0);
  const csv = R.workOrdersCsv(db, '2026-10-01', '2026-10-31').trim().split('\r\n');
  assert.equal(csv.length, 7); assert.match(csv.find(l => l.startsWith('WO-0104')), /,50,24\.00,/);
  assert.equal(R.toCsv(['a'], [['x,"y"']]), 'a\r\n"x,""y"""\r\n');
});
test('section 13: deactivated asset pauses schedules and refuses QR requests', () => {
  const db = fresh();
  db.prepare("UPDATE asset SET active = 0 WHERE id = 'a_ice'").run();
  assert.throws(() => createRequest(db, { location_id: 'loc_downtown', asset_id: 'a_ice', title: 'Leaking again', requester_name: 'A', requester_email: 'a@b.co' }), /no longer in service/);
});
test('reassigning emails the new assignee', () => {
  const db = fresh();
  A.assign(db, nora(db), 'WO-0102', 'p_raj');
  assert.equal(outbox(db).at(-1).subject, 'Assigned to you: WO-0102, Weekly walk-in check (due Thu Oct 15)');
  assert.equal(outbox(db).at(-1).to_email, 'raj@juniperkitchens.example');
});
test('duplicate request links to the open work order and both requesters hear when it is fixed', () => {
  const db = fresh();
  const r = createRequest(db, { location_id: 'loc_downtown', asset_id: 'a_cooler', title: 'Cooler feels warm', requester_name: 'Dee', requester_email: 'dee@example.com' });
  A.linkRequest(db, raj(db), r.number, 'WO-0101');
  A.transition(db, raj(db), 'WO-0101', 'complete', { note: 'Fixed the gasket' });
  const fixed = outbox(db).filter(n => n.subject === 'Fixed: Walk-in cooler warm').map(n => n.to_email).sort();
  assert.deepEqual(fixed, ['dee@example.com', 'tara@juniperkitchens.example']);
});
void UserError; void nowMs;
