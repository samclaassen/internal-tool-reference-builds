'use strict';
// Phase 2 acceptance checks (section 16) and the rules behind them, over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client } = require('../testlib/helpers');

const E = (n) => `${n}@tidewater.example`;
const PD = 'product-daily';

let srv;
test.before(async () => { srv = await startApp(); });
test.after(async () => { await srv.close(); });
async function reset() {
  const r = await client(srv.base).post('/dev/reset', { form: {} });
  assert.equal(r.status, 303);
}
async function as(name) {
  const c = client(srv.base);
  const r = await c.signInAs(E(name));
  assert.equal(r.status, 303, `sign in as ${name}`);
  return c;
}
async function setClock(value) {
  const r = await client(srv.base).post('/dev/clock', { form: { value } });
  assert.equal(r.status, 303);
}
// The text content of the element with a data-testid (first match, tags stripped).
function byTestId(htmlText, id) {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`<(\\w+)[^>]*data-testid="${esc}"[^>]*>([\\s\\S]*?)</\\1>`).exec(htmlText);
  if (!m) return null;
  return m[2].replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
const db = () => srv.app.db;
const checkInId = (standupName, email, date) => db().prepare(`SELECT c.id FROM check_in c JOIN person p ON p.id = c.person_id
  JOIN standup s ON s.id = c.standup_id WHERE s.name = ? AND p.email = ? AND c.report_date = ?`).get(standupName, email, date).id;
const openBlockerId = (standupName, email) => db().prepare(`SELECT b.id FROM blocker b JOIN person p ON p.id = b.person_id
  JOIN standup s ON s.id = b.standup_id WHERE s.name = ? AND p.email = ? AND b.status = 'open'`).get(standupName, email).id;

const JO_ANSWERS = {
  q1: 'Finished the offline sync spike', q2: 'Start the sync conflict UI', blocker_action: 'still_blocked', q4: 'Heavy',
};

test('check 1: Jo\'s Today card, the form, "Last time" and the R8 refusal', async () => {
  await reset();
  const jo = await as('jo');
  const today = await jo.page('/');
  assert.equal(today.status, 200);
  assert.equal(byTestId(today.text, 'today-heading-Product daily'), 'Product daily · Wed 14 Oct · due 12:00 (Europe/London)');
  assert.equal(byTestId(today.text, 'today-past-due-Product daily'), 'Past due: your update will be marked late.');
  const id = checkInId('Product daily', E('jo'), '2026-10-14');
  assert.match(today.text, new RegExp(`href="/checkins/${id}" data-testid="today-post-Product daily"`));

  const form = await jo.page(`/checkins/${id}`);
  assert.equal(form.status, 200);
  assert.equal(byTestId(form.text, 'checkin-question-text-2'), 'What will you do today?');
  assert.equal(byTestId(form.text, 'checkin-last-time-2'), 'Last time (Tue 13 Oct): Start the offline sync spike');
  assert.equal(byTestId(form.text, 'checkin-open-blocker'), 'Still blocked: Need staging database access from Ana (since Tue 13 Oct)');
  for (const a of ['still_blocked', 'unblocked', 'blocked_other']) assert.match(form.text, new RegExp(`data-testid="checkin-blocker-${a}"`));
  assert.doesNotMatch(form.text, /checkin-blocker-none|checkin-blocker-blocked"/);

  const r = await jo.post(`/checkins/${id}/submit`, { form: { ...JO_ANSWERS, q2: '   ' } });
  assert.equal(r.status, 400);
  assert.equal(byTestId(r.text, 'error-message'), 'Answer "What will you do today?" before submitting.');
  const json = await jo.post(`/checkins/${id}/submit`, { json: { ...JO_ANSWERS, q2: '' } });
  assert.equal(json.status, 400);
  assert.equal(json.data.error, 'Answer "What will you do today?" before submitting.');
  // Nothing saved.
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM answer WHERE check_in_id = ?').get(id).n, 0);
  assert.equal(db().prepare('SELECT status FROM check_in WHERE id = ?').get(id).status, 'open');
});

test('check 2: Jo submits late with "Still blocked"; Blockers shows last reported', async () => {
  await reset();
  const jo = await as('jo');
  const id = checkInId('Product daily', E('jo'), '2026-10-14');
  const blockerId = openBlockerId('Product daily', E('jo'));
  const r = await jo.post(`/checkins/${id}/submit`, { form: { ...JO_ANSWERS, blocker_id: blockerId } });
  assert.equal(r.status, 303);
  assert.equal(r.location, `/standups/${db().prepare("SELECT id FROM standup WHERE name = 'Product daily'").get().id}/feed?date=2026-10-14`);
  const feed = await jo.page(r.location);
  assert.equal(byTestId(feed.text, 'report-late-Jo Park'), 'Late');
  assert.equal(byTestId(feed.text, 'report-answer-text-Jo Park-3'), 'Still blocked: Need staging database access from Ana');
  const c = db().prepare('SELECT * FROM check_in WHERE id = ?').get(id);
  assert.equal(c.status, 'late');
  assert.equal(c.submitted_at, '2026-10-14T14:00:00Z');
  const blockers = await jo.page('/blockers');
  assert.equal(byTestId(blockers.text, 'blocker-line-Jo Park-Product daily'),
    'Jo Park · Product daily · Need staging database access from Ana · since Tue 13 Oct · last reported Wed 14 Oct');
  // Today now shows the posted card.
  const today = await jo.page('/');
  assert.equal(byTestId(today.text, 'today-posted-Product daily'), 'Posted 15:00 · Late');
  // R5: a second submit is refused.
  const again = await jo.post(`/checkins/${id}/submit`, { form: JO_ANSWERS });
  assert.equal(again.status, 409);
  assert.match(again.text, /You already submitted this check-in\. Use Edit to change it\./);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM answer WHERE check_in_id = ?').get(id).n, 4);
});

test('check 3: Sam can\'t answer Ben\'s check-in; Ben submits "I\'m blocked" on time', async () => {
  await reset();
  const sam = await as('sam');
  const id = checkInId('Product daily', E('ben'), '2026-10-14');
  const refused = await sam.post(`/checkins/${id}/submit`, { json: { q1: 'x', q2: 'y', blocker_action: 'none' } });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error, 'Only Ben Cho can answer this check-in.');
  const refusedForm = await sam.post(`/standups/${PD}/checkins/${E('ben')}/2026-10-14/submit`, { form: { q1: 'x', q2: 'y', blocker_action: 'none' } });
  assert.equal(refusedForm.status, 403);
  assert.equal(byTestId(refusedForm.text, 'error-message'), 'Only Ben Cho can answer this check-in.');
  const view = await sam.page(`/checkins/${id}`);
  assert.equal(view.status, 403);

  const ben = await as('ben');
  const form = await ben.page(`/checkins/${id}`);
  assert.match(form.text, /data-testid="checkin-blocker-none"/);
  assert.match(form.text, /data-testid="checkin-blocker-blocked"/);
  const r = await ben.post(`/checkins/${id}/submit`, {
    form: { q1: 'Fixed the cart totals', q2: 'Build the empty cart state', blocker_action: 'blocked', blocker_text: 'Need the empty cart design', q4: '' },
  });
  assert.equal(r.status, 303);
  const feed = await ben.page(r.location);
  assert.match(feed.text, /data-testid="report-Ben Cho"/);
  assert.equal(byTestId(feed.text, 'report-late-Ben Cho'), null);
  assert.equal(db().prepare('SELECT status FROM check_in WHERE id = ?').get(id).status, 'on_time');
  const today = await ben.page('/');
  assert.equal(byTestId(today.text, 'today-posted-Product daily'), 'Posted 10:00 · On time');
  // The optional workload question was saved as an empty answer and is skipped in the feed.
  const answers = db().prepare('SELECT * FROM answer WHERE check_in_id = ?').all(id);
  assert.equal(answers.length, 4);
  assert.equal(answers.find((a) => a.kind === 'choice').choice, null);
  assert.equal(byTestId(feed.text, 'report-answer-Ben Cho-4'), null);
  assert.equal(byTestId(feed.text, 'report-answer-text-Ben Cho-3'), 'Blocked: Need the empty cart design');
  const b = db().prepare("SELECT * FROM blocker WHERE status = 'open' AND text = 'Need the empty cart design'").get();
  assert.equal(b.opened_on, '2026-10-14'); assert.equal(b.last_reported_on, '2026-10-14'); assert.equal(b.opened_at, '2026-10-14T14:00:00Z');
});

async function joAndBenSubmit() {
  const jo = await as('jo');
  assert.equal((await jo.post(`/checkins/${checkInId('Product daily', E('jo'), '2026-10-14')}/submit`, { form: JO_ANSWERS })).status, 303);
  const ben = await as('ben');
  assert.equal((await ben.post(`/checkins/${checkInId('Product daily', E('ben'), '2026-10-14')}/submit`, {
    form: { q1: 'Fixed the cart totals', q2: 'Build the empty cart state', blocker_action: 'blocked', blocker_text: 'Need the empty cart design' },
  })).status, 303);
}

test('check 4: Blockers page counts and order respect R2', async () => {
  await reset();
  await joAndBenSubmit();
  const ben = await as('ben');
  const page = await ben.page('/blockers');
  assert.equal(byTestId(page.text, 'blockers-count'), '3 open blockers');
  assert.equal(byTestId(page.text, 'nav-blockers-count'), '3');
  const order = [...page.text.matchAll(/data-testid="blocker-row-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['Jo Park-Product daily', 'Sam Okafor-Product daily', 'Ben Cho-Product daily']);
  assert.equal(byTestId(page.text, 'blocker-line-Sam Okafor-Product daily'), 'Sam Okafor · Product daily · Waiting on Apple review for the 4.2 build · since Wed 14 Oct');
  assert.equal(byTestId(page.text, 'blocker-line-Ben Cho-Product daily'), 'Ben Cho · Product daily · Need the empty cart design · since Wed 14 Oct');
  assert.doesNotMatch(page.text, /Leadership weekly|hiring plan/);
  const api = await ben.get('/api/blockers');
  assert.equal(api.data.open_count, 3);
  assert.ok(api.data.resolved.every((b) => b.standup_name === 'Product daily'));

  const dana = await as('dana');
  const dp = await dana.page('/blockers');
  assert.equal(byTestId(dp.text, 'blockers-count'), '4 open blockers');
  const dOrder = [...dp.text.matchAll(/data-testid="blocker-row-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(dOrder, ['Dana Ruiz-Leadership weekly', 'Jo Park-Product daily', 'Sam Okafor-Product daily', 'Ben Cho-Product daily']);
  // Ana is an admin: sees members-only blockers too.
  const ana = await as('ana');
  assert.equal((await ana.get('/api/blockers')).data.open_count, 4);
});

test('check 5: Lee\'s Today shows the next check-in line and no form', async () => {
  await reset();
  const lee = await as('lee');
  const today = await lee.page('/');
  assert.equal(byTestId(today.text, 'today-next-Product daily'), 'Your next Product daily check-in opens Wed 14 Oct at 09:30 (America/Los_Angeles).');
  assert.doesNotMatch(today.text, /today-post-|checkin-form/);
});

test('check 6: Ana\'s feed for Wed 14 Oct reads "5 of 6 reported"', async () => {
  await reset();
  await joAndBenSubmit();
  const ana = await as('ana');
  const feed = await ana.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.equal(byTestId(feed.text, 'feed-header'), '5 of 6 reported');
  assert.equal(byTestId(feed.text, 'feed-date'), 'Wed 14 Oct');
  const reported = [...feed.text.matchAll(/data-testid="report-([A-Z][a-z]+ [A-Z][a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(reported, ['Priya Nair', 'Maya Chen', 'Sam Okafor', 'Ben Cho', 'Jo Park']);
  const times = Object.fromEntries(reported.map((n) => [n, byTestId(feed.text, `report-time-${n}`)]));
  assert.deepEqual(times, { 'Priya Nair': '01:10', 'Maya Chen': '05:05', 'Sam Okafor': '09:50', 'Ben Cho': '10:00', 'Jo Park': '10:00' });
  assert.equal(byTestId(feed.text, 'report-late-Jo Park'), 'Late');
  for (const n of ['Priya Nair', 'Maya Chen', 'Sam Okafor', 'Ben Cho']) assert.equal(byTestId(feed.text, `report-late-${n}`), null);
  assert.equal(byTestId(feed.text, 'feed-waiting-Lee Park'), 'Lee Park');
  assert.equal(byTestId(feed.text, 'feed-waiting-count'), '1');
  assert.equal(byTestId(feed.text, 'feed-away-Tom Bennett'), 'Tom Bennett');
  assert.equal(byTestId(feed.text, 'feed-missed-count'), '0');
  // Default date is today in the standup's zone, and the JSON feed agrees.
  const api = await ana.get(`/api/standups/${PD}/feed`);
  assert.equal(api.data.date, '2026-10-14');
  assert.equal(api.data.header, '5 of 6 reported');
  assert.deepEqual(api.data.waiting.map((e) => e.name), ['Lee Park']);
  assert.deepEqual(api.data.away.map((e) => e.name), ['Tom Bennett']);
});

test('feed: before anyone else submits it reads "3 of 6 reported" with three waiting', async () => {
  await reset();
  const ana = await as('ana');
  const api = await ana.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.equal(api.data.header, '3 of 6 reported');
  assert.deepEqual(api.data.reports.map((r) => r.name), ['Priya Nair', 'Maya Chen', 'Sam Okafor']);
  assert.deepEqual(api.data.waiting.map((e) => e.name), ['Ben Cho', 'Jo Park', 'Lee Park']);
  // Tue 13 Oct: Tom away, everyone else reported; previous and next work.
  const tue = await ana.get(`/api/standups/${PD}/feed?date=2026-10-13`);
  assert.equal(tue.data.header, '6 of 6 reported');
  assert.equal(tue.data.next, '2026-10-14');
  assert.equal(tue.data.prev, '2026-10-12');
  const fri = await ana.get(`/api/standups/${PD}/feed?date=2026-10-09`);
  assert.equal(fri.data.header, '5 of 7 reported');
  assert.deepEqual(fri.data.missed.map((e) => e.name), ['Ben Cho', 'Jo Park']);
  assert.equal(fri.data.next, '2026-10-12'); // skips the weekend
  assert.equal((await ana.get(`/api/standups/${PD}/feed?date=nope`)).status, 400);
});

test('check 7: Maya edits her report; "edited", still On time, blocker read-only', async () => {
  await reset();
  const maya = await as('maya');
  const id = checkInId('Product daily', E('maya'), '2026-10-14');
  const form = await maya.page(`/checkins/${id}`);
  assert.match(form.text, /data-testid="checkin-save"/);
  assert.equal(byTestId(form.text, 'checkin-blocker-readonly'), 'No blockers');
  assert.doesNotMatch(form.text, /name="blocker_action"/);
  assert.match(form.text, /data-testid="checkin-answer-2"[^>]*>Review the settings redesign with Sam</);
  // A direct edit may send only the changed field; blocker fields are ignored.
  const r = await maya.post(`/checkins/${id}/edit`, { form: { q2: 'Review the settings redesign with Sam and Jo', blocker_action: 'blocked', blocker_text: 'x' } });
  assert.equal(r.status, 303);
  const ana = await as('ana');
  const feed = await ana.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.equal(byTestId(feed.text, 'report-answer-text-Maya Chen-2'), 'Review the settings redesign with Sam and Jo');
  assert.equal(byTestId(feed.text, 'report-answer-text-Maya Chen-1'), 'Finished the onboarding screens');
  assert.equal(byTestId(feed.text, 'report-answer-text-Maya Chen-3'), 'No blockers');
  assert.equal(byTestId(feed.text, 'report-edited-Maya Chen'), 'edited');
  assert.equal(byTestId(feed.text, 'report-late-Maya Chen'), null);
  const c = db().prepare('SELECT * FROM check_in WHERE id = ?').get(id);
  assert.equal(c.status, 'on_time'); assert.equal(c.edited_at, '2026-10-14T14:00:00Z'); assert.equal(c.submitted_at, '2026-10-14T09:05:00Z');
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM blocker WHERE status = 'open'").get().n, 3);
  const edit = await maya.page(`/checkins/${id}`);
  assert.equal(byTestId(edit.text, 'checkin-status'), 'On time');
  // Edit refuses an empty required answer and saves nothing.
  const bad = await maya.post(`/checkins/${id}/edit`, { json: { q1: '' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Answer "What did you get done since your last update?" before submitting.');
});

test('check 8: Sam resolves Jo\'s blocker with a note; Ben is refused', async () => {
  await reset();
  const sam = await as('sam');
  const jo = openBlockerId('Product daily', E('jo'));
  const page = await sam.page('/blockers');
  assert.match(page.text, /data-testid="blocker-resolve-Jo Park-Product daily"/);
  const r = await sam.post(`/blockers/${jo}/resolve`, { form: { note: 'Ana granted access', back: '/blockers' } });
  assert.equal(r.status, 303);
  const after = await sam.page('/blockers');
  assert.doesNotMatch(after.text, /blocker-row-Jo Park/);
  assert.equal(byTestId(after.text, 'blockers-count'), '2 open blockers'); // Sam's own and Dana's (he is in Leadership weekly)
  const resolved = await sam.page('/blockers?tab=resolved');
  assert.equal(byTestId(resolved.text, 'resolved-line-Jo Park-Product daily-2026-10-13'), 'Resolved by Sam Okafor on Wed 14 Oct: Ana granted access');
  const rows = [...resolved.text.matchAll(/data-testid="resolved-blocker-([^"]+)" data-id/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['Jo Park-Product daily-2026-10-13', 'Priya Nair-Product daily-2026-10-12', 'Ben Cho-Product daily-2026-10-08']);
  assert.equal(byTestId(resolved.text, 'resolved-line-Priya Nair-Product daily-2026-10-12'), 'Resolved by Sam Okafor on Tue 13 Oct: Raised the plan limit');
  assert.equal(byTestId(resolved.text, 'resolved-line-Ben Cho-Product daily-2026-10-08'), 'Resolved by Ben Cho on Mon 12 Oct');

  const ben = await as('ben');
  const samBlocker = openBlockerId('Product daily', E('sam'));
  const refused = await ben.post(`/blockers/${samBlocker}/resolve`, { json: { note: 'x' } });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error, 'Only Sam Okafor, a manager of Product daily or an admin can resolve this blocker.');
  const benPage = await ben.page('/blockers');
  assert.doesNotMatch(benPage.text, /blocker-resolve-Sam Okafor/);
  // R10: resolving it a second time.
  const twice = await sam.post(`/blockers/${jo}/resolve`, { json: {} });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.error, 'This blocker was already resolved by Sam Okafor. Reload to see the change.');
});

test('check 9: after closes_at Maya\'s edit is refused with the R9 message', async () => {
  await reset();
  await setClock('2026-10-15T00:30');
  const maya = await as('maya');
  const id = checkInId('Product daily', E('maya'), '2026-10-14');
  const r = await maya.post(`/checkins/${id}/edit`, { form: { q2: 'Too late' } });
  assert.equal(r.status, 409);
  assert.equal(byTestId(r.text, 'error-message'), 'This check-in closed at 00:00 on Thu 15 Oct (Europe/London). Reports can\'t be changed after that.');
  const page = await maya.page(`/checkins/${id}`);
  assert.equal(byTestId(page.text, 'checkin-message'), 'This check-in closed at 00:00 on Thu 15 Oct (Europe/London). Reports can\'t be changed after that.');
  assert.equal(db().prepare('SELECT edited_at FROM check_in WHERE id = ?').get(id).edited_at, null);
});

test('R6/R7: a closed open check-in is missed on screens and refused; away has no form', async () => {
  await reset();
  await setClock('2026-10-15T00:30');
  const jo = await as('jo');
  const id = checkInId('Product daily', E('jo'), '2026-10-14');
  const r = await jo.post(`/checkins/${id}/submit`, { json: JO_ANSWERS });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'This check-in closed at 00:00 on Thu 15 Oct (Europe/London). Missed check-ins can\'t be filled in later.');
  // The stored status is not changed by reading or refusing (R18): the job does that.
  assert.equal(db().prepare('SELECT status FROM check_in WHERE id = ?').get(id).status, 'open');
  const today = await jo.page('/');
  assert.doesNotMatch(today.text, /today-post-/);
  assert.equal(byTestId(today.text, 'today-next-Product daily'), 'Your next Product daily check-in opens Thu 15 Oct at 09:30 (Europe/London).');
  const ana = await as('ana');
  const feed = await ana.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.deepEqual(feed.data.missed.map((e) => e.name), ['Jo Park']);
  assert.deepEqual(feed.data.waiting.map((e) => e.name), ['Ben Cho', 'Lee Park']);
  assert.equal(feed.data.header, '3 of 6 reported');

  const tom = await as('tom');
  const awayId = checkInId('Product daily', E('tom'), '2026-10-14');
  const page = await tom.page(`/checkins/${awayId}`);
  assert.equal(byTestId(page.text, 'checkin-message'), 'You\'re out of office on Wed 14 Oct, so there\'s nothing to answer.');
  const sub = await tom.post(`/checkins/${awayId}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'none' } });
  assert.equal(sub.status, 409);
  assert.equal(sub.data.error, 'You\'re out of office on Wed 14 Oct, so there\'s nothing to answer.');
});

test('Today: out-of-office line, Away until, posted cards and "not in any standup"', async () => {
  await reset();
  const tom = await as('tom');
  const t = await tom.page('/');
  assert.equal(byTestId(t.text, 'today-ooo'), 'You\'re out of office until Fri 16 Oct.');
  assert.equal(byTestId(t.text, 'today-next-Product daily'), 'Your next Product daily check-in opens Mon 19 Oct at 09:30 (Europe/London).');
  assert.equal(byTestId(t.text, 'today-away-until-Product daily'), 'Away until Fri 16 Oct');
  const maya = await as('maya');
  const m = await maya.page('/');
  assert.equal(byTestId(m.text, 'today-posted-Product daily'), 'Posted 10:05 · On time');
  assert.match(m.text, /data-testid="today-edit-Product daily"/);
  assert.equal(byTestId(m.text, 'today-next-Leadership weekly'), 'Your next Leadership weekly check-in opens Mon 19 Oct at 08:00 (America/New_York).');
  const ana = await as('ana');
  assert.equal(byTestId((await ana.page('/')).text, 'today-empty'), 'You\'re not in any standup yet.');
  const api = await (await as('jo')).get('/api/today');
  assert.equal(api.data.cards[0].kind, 'open');
  assert.equal(api.data.cards[0].past_due, true);
});

test('R8: blocker option and description are required; nothing is saved on refusal', async () => {
  await reset();
  const ben = await as('ben');
  const id = checkInId('Product daily', E('ben'), '2026-10-14');
  let r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b' } });
  assert.equal(r.data.error, 'Answer "Anything blocking you?" before submitting.');
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: '', q2: '', blocker_action: 'none' } });
  assert.equal(r.data.error, 'Answer "What did you get done since your last update?" before submitting.');
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked', blocker_text: '  ' } });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'Describe the blocker in 1 to 500 characters.');
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked', blocker_text: 'x'.repeat(501) } });
  assert.equal(r.data.error, 'Describe the blocker in 1 to 500 characters.');
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'none', q4: 'Enormous' } });
  assert.equal(r.status, 400);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM answer WHERE check_in_id = ?').get(id).n, 0);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM blocker WHERE status = 'open'").get().n, 3);
  // Line breaks are kept as plain text.
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: '  line one\r\nline two  ', q2: 'b', blocker_action: 'none' } });
  assert.equal(r.status, 200);
  const a = db().prepare('SELECT a.text FROM answer a JOIN question q ON q.id = a.question_id WHERE a.check_in_id = ? AND q.position = 1').get(id);
  assert.equal(a.text, 'line one\nline two');
});

test('section 8: Unblocked and Blocked by something else in one transaction', async () => {
  await reset();
  // Jo: "Blocked by something else".
  const jo = await as('jo');
  const joCheckIn = checkInId('Product daily', E('jo'), '2026-10-14');
  const old = openBlockerId('Product daily', E('jo'));
  let r = await jo.post(`/checkins/${joCheckIn}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked_other' } });
  assert.equal(r.data.error, 'Describe the blocker in 1 to 500 characters.');
  r = await jo.post(`/checkins/${joCheckIn}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'blocked_other', blocker_text: 'Waiting on design review', blocker_id: old } });
  assert.equal(r.status, 200);
  const oldRow = db().prepare('SELECT * FROM blocker WHERE id = ?').get(old);
  assert.equal(oldRow.status, 'resolved'); assert.equal(oldRow.resolved_check_in_id, joCheckIn);
  assert.equal(oldRow.resolved_at, '2026-10-14T14:00:00Z');
  assert.equal(db().prepare('SELECT p.name FROM person p WHERE id = ?').get(oldRow.resolved_by).name, 'Jo Park');
  const newRow = db().prepare("SELECT * FROM blocker WHERE person_id = ? AND status = 'open'").get(oldRow.person_id);
  assert.equal(newRow.text, 'Waiting on design review'); assert.equal(newRow.opened_check_in_id, joCheckIn);
  const ans = db().prepare("SELECT * FROM answer WHERE check_in_id = ? AND kind = 'blocker'").get(joCheckIn);
  assert.equal(ans.text, 'Unblocked: Need staging database access from Ana. Blocked: Waiting on design review');
  assert.equal(ans.blocker_action, 'blocked_other'); assert.equal(ans.blocker_text, 'Waiting on design review');

  // R10: Sam resolves Jo's blocker after her form was loaded; posting
  // "Still blocked", "Unblocked" or "Blocked by something else" is refused.
  await reset();
  const jo2 = await as('jo');
  const stale = openBlockerId('Product daily', E('jo'));
  const sam = await as('sam');
  assert.equal((await sam.post(`/blockers/${stale}/resolve`, { json: { note: '' } })).status, 200);
  const before = db().prepare('SELECT COUNT(*) AS n FROM answer').get().n;
  for (const action of ['still_blocked', 'unblocked', 'blocked_other']) {
    r = await jo2.post(`/checkins/${checkInId('Product daily', E('jo'), '2026-10-14')}/submit`, {
      json: { q1: 'a', q2: 'b', blocker_action: action, blocker_text: 'new', blocker_id: stale },
    });
    assert.equal(r.status, 409, action);
    assert.equal(r.data.error, 'This blocker was already resolved by Sam Okafor. Reload to see the change.');
  }
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM answer').get().n, before);
  assert.equal(db().prepare('SELECT status FROM check_in WHERE id = ?').get(checkInId('Product daily', E('jo'), '2026-10-14')).status, 'open');
  // The reloaded form offers No blockers / I'm blocked, and "Unblocked" by the person resolves it themselves.
  const form = await jo2.page(`/checkins/${checkInId('Product daily', E('jo'), '2026-10-14')}`);
  assert.match(form.text, /checkin-blocker-none/);
  r = await jo2.post(`/checkins/${checkInId('Product daily', E('jo'), '2026-10-14')}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'none' } });
  assert.equal(r.status, 200);
});

test('R11: the blocked person and admins can resolve; members-only blockers are Not found for others', async () => {
  await reset();
  const sam = await as('sam');
  const own = openBlockerId('Product daily', E('sam'));
  assert.equal((await sam.post(`/blockers/${own}/resolve`, { json: {} })).status, 200);
  const dana = openBlockerId('Leadership weekly', E('dana'));
  const ben = await as('ben');
  const nf = await ben.post(`/blockers/${dana}/resolve`, { json: {} });
  assert.equal(nf.status, 404);
  assert.equal(nf.data.error, 'Not found');
  // Sam is a member of Leadership weekly but not its manager.
  const samLw = await sam.post(`/blockers/${dana}/resolve`, { json: {} });
  assert.equal(samLw.status, 403);
  assert.equal(samLw.data.error, 'Only Dana Ruiz, a manager of Leadership weekly or an admin can resolve this blocker.');
  const ana = await as('ana');
  const long = await ana.post(`/blockers/${dana}/resolve`, { json: { note: 'x'.repeat(301) } });
  assert.equal(long.status, 400);
  const ok = await ana.post(`/blockers/${dana}/resolve`, { form: { note: 'Approved', back: '/standups/leadership-weekly/feed' } });
  assert.equal(ok.status, 303);
  assert.equal(ok.location, '/standups/leadership-weekly/feed');
  const row = db().prepare('SELECT * FROM blocker WHERE id = ?').get(dana);
  assert.equal(row.resolution_note, 'Approved'); assert.equal(row.resolved_check_in_id, null);
});

test('R2: members-only feed, check-ins and blockers are Not found for non-members', async () => {
  await reset();
  const ben = await as('ben');
  assert.equal((await ben.page('/standups/leadership-weekly/feed')).status, 404);
  assert.equal((await ben.get('/api/standups/leadership-weekly/feed')).status, 404);
  const lwCheckIn = checkInId('Leadership weekly', E('dana'), '2026-10-12');
  assert.equal((await ben.page(`/checkins/${lwCheckIn}`)).status, 404);
  assert.equal((await ben.post(`/checkins/${lwCheckIn}/edit`, { json: { q1: 'x' } })).status, 404);
  const maya = await as('maya');
  const feed = await maya.get('/api/standups/leadership-weekly/feed?date=2026-10-12');
  assert.equal(feed.status, 200);
  assert.equal(feed.data.header, '2 of 3 reported');
  assert.deepEqual(feed.data.missed.map((e) => e.name), ['Maya Chen']);
  assert.equal(feed.data.open_blockers.length, 1);
});

test('day status: removed members keep their report; members added after the prompt are not listed', async () => {
  await reset();
  const sam = await as('sam');
  assert.equal((await sam.post(`/standups/${PD}/members/${E('maya')}/remove`, { json: {} })).status, 200);
  const ana = await as('ana');
  assert.equal((await ana.post(`/standups/${PD}/members`, { json: { person: E('ana'), reports: true } })).status, 200);
  const feed = await ana.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.ok(feed.data.reports.some((r) => r.name === 'Maya Chen'));
  assert.ok(![...feed.data.waiting, ...feed.data.missed, ...feed.data.away].some((e) => e.name === 'Ana Lima'));
  assert.equal(feed.data.header, '3 of 6 reported');
  const today = await ana.page('/');
  assert.equal(byTestId(today.text, 'today-next-Product daily'), 'Your next Product daily check-in opens Thu 15 Oct at 09:30 (America/New_York).');
});

test('R5: a double click submits once; the second is refused', async () => {
  await reset();
  const ben = await as('ben');
  const id = checkInId('Product daily', E('ben'), '2026-10-14');
  const body = { json: { q1: 'a', q2: 'b', blocker_action: 'blocked', blocker_text: 'Need the empty cart design' } };
  const [a, b] = await Promise.all([ben.post(`/checkins/${id}/submit`, body), ben.post(`/checkins/${id}/submit`, body)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal([a, b].find((r) => r.status === 409).data.error, 'You already submitted this check-in. Use Edit to change it.');
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM answer WHERE check_in_id = ?').get(id).n, 4);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM blocker WHERE text = 'Need the empty cart design'").get().n, 1);
});

test('questions added while a check-in is open appear on its form; archived ones disappear', async () => {
  await reset();
  const sam = await as('sam');
  const q4 = db().prepare("SELECT q.id FROM question q JOIN standup s ON s.id = q.standup_id WHERE s.name = 'Product daily' AND q.position = 4").get().id;
  assert.equal((await sam.post(`/standups/${PD}/questions/${q4}/archive`, { json: {} })).status, 200);
  assert.equal((await sam.post(`/standups/${PD}/questions`, { json: { text: 'Any wins?', kind: 'text', required: true } })).status, 200);
  const ben = await as('ben');
  const id = checkInId('Product daily', E('ben'), '2026-10-14');
  const form = await ben.page(`/checkins/${id}`);
  assert.equal(byTestId(form.text, 'checkin-question-text-4'), 'Any wins?');
  assert.doesNotMatch(form.text, /How&#39;s your workload/);
  let r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'none' } });
  assert.equal(r.data.error, 'Answer "Any wins?" before submitting.');
  r = await ben.post(`/checkins/${id}/submit`, { json: { q1: 'a', q2: 'b', blocker_action: 'none', q4: 'Shipped it' } });
  assert.equal(r.status, 200);
  const qs = db().prepare('SELECT question_text FROM answer WHERE check_in_id = ? ORDER BY question_text').all(id).map((a) => a.question_text);
  assert.deepEqual(qs, ['Any wins?', 'Anything blocking you?', 'What did you get done since your last update?', 'What will you do today?']);
  // Earlier answers to the archived question stay in the feed.
  const feed = await ben.get(`/api/standups/${PD}/feed?date=2026-10-14`);
  assert.equal(feed.data.reports.find((x) => x.name === 'Sam Okafor').answers.find((a) => a.question === "How's your workload?").answer, 'Heavy');
});

test('R18: opening Phase 2 pages and read APIs writes nothing', async () => {
  await reset();
  await setClock('2026-10-15T01:00');
  const d = db();
  const tables = ['person', 'standup', 'question', 'member', 'check_in', 'answer', 'blocker', 'out_of_office', 'notification', 'summary_run'];
  const snapshot = () => JSON.stringify(tables.map((t) => d.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  const before = snapshot();
  for (const who of ['jo', 'ana', 'tom', 'maya']) {
    const c = await as(who);
    for (const url of ['/', '/today', '/api/today', '/blockers', '/blockers?tab=resolved', '/api/blockers',
      `/standups/${PD}/feed`, `/standups/${PD}/feed?date=2026-10-14`, `/api/standups/${PD}/feed?date=2026-10-13`,
      `/checkins/${checkInId('Product daily', E(who === 'ana' ? 'jo' : who), '2026-10-14')}`,
      `/api/checkins/${checkInId('Product daily', E(who === 'ana' ? 'jo' : who), '2026-10-14')}`]) {
      await c.page(url);
    }
  }
  assert.equal(snapshot(), before);
});

test('typed text is shown as text in the feed, the form and the Blockers page', async () => {
  await reset();
  const ben = await as('ben');
  const id = checkInId('Product daily', E('ben'), '2026-10-14');
  const r = await ben.post(`/checkins/${id}/submit`, { json: { q1: '<b>bold</b>', q2: 'b', blocker_action: 'blocked', blocker_text: '<script>x()</script>' } });
  assert.equal(r.status, 200);
  for (const url of [`/standups/${PD}/feed?date=2026-10-14`, '/blockers', `/checkins/${id}`]) {
    const p = await ben.page(url);
    assert.doesNotMatch(p.text, /<script>x\(\)|<b>bold/);
  }
  const feed = await ben.page(`/standups/${PD}/feed?date=2026-10-14`);
  assert.match(feed.text, /&lt;b&gt;bold&lt;\/b&gt;/);
});
