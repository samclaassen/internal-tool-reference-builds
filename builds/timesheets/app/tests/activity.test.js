'use strict';
// Phase 4: the Activity log (section 9, screen 5; R14).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, alertText } = require('./helpers');
const { addDays, fmtDateShort } = require('../src/time');
const { logEvent } = require('../src/admin');

let t;
let monday;
let lastMonday;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.close(); });
test.beforeEach(async () => {
  const r = await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(r.status, 303);
  monday = t.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
  lastMonday = addDays(monday, -7);
});

const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** [type, description] for each row of the Activity log table, newest first. */
function rows(html) {
  return [...html.matchAll(/<tr data-event="[^"]+" data-type="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => {
    const what = /class="what">([\s\S]*?)<\/td>/.exec(m[2]);
    return [m[1], what ? unescape(what[1]) : ''];
  });
}

test('Activity log is for admins only', async () => {
  const maya = await t.login('person_maya');
  const r = await t.request('GET', '/activity', { cookie: maya });
  assert.equal(r.status, 403);
  assert.equal(alertText(r.text), 'Only admins can open this page.');
  const j = await t.request('GET', '/activity', { cookie: maya, headers: { accept: 'application/json' } });
  assert.equal(j.status, 403);
  const home = await t.request('GET', '/', { cookie: maya });
  assert.doesNotMatch(home.text, /href="\/activity"/);
  const dana = await t.login('person_dana');
  const ok = await t.request('GET', '/activity', { cookie: dana });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /<h1>Activity log<\/h1>/);
  assert.match(ok.text, /<a href="\/activity" aria-current="page">Activity log<\/a>/);
  // Seed history: submissions, approvals and the 80% budget warning.
  const r2 = rows(ok.text);
  assert.equal(r2.length, 8, "4 submissions, 3 approvals, 1 budget warning");
  assert.ok(r2.some(([type, what]) => type === 'budget_warning' && what === 'Acme Corp · Website redesign reached 80% of its budget (96.00 h of 120.00 h); the project owner was emailed.'));
  assert.match(ok.text, /Showing 1 to 8 of 8 events\./);
});

test('section 13: an approved week fixed after invoicing shows its whole history in the activity log', async () => {
  const dana = await t.login('person_dana');
  let version = t.db.prepare("SELECT version FROM week WHERE id = 'week_lee_p'").get().version;
  const w = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: dana, form: { version, reason: 'Client disputed Monday hours' } });
  assert.equal(w.status, 303);
  const lee = await t.login('person_lee');
  const e = await t.request('POST', '/entries/week_lee_p_e1', { cookie: lee, form: { hours: '6:30' } });
  assert.equal(e.status, 303);
  const s = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: lee, form: {} });
  assert.equal(s.status, 303);
  const maya = await t.login('person_maya');
  version = t.db.prepare("SELECT version FROM week WHERE id = 'week_lee_p'").get().version;
  assert.equal((await t.request('POST', '/weeks/week_lee_p/approve', { cookie: maya, form: { version } })).status, 303);

  // The week page links admins to its history.
  const week = await t.request('GET', `/people/person_lee/week/${lastMonday}`, { cookie: dana });
  assert.match(week.text, /href="\/activity\?week_id=week_lee_p">History of this timesheet in the Activity log/);
  const asMaya = await t.request('GET', `/people/person_lee/week/${lastMonday}`, { cookie: maya });
  assert.doesNotMatch(asMaya.text, /History of this timesheet/);

  const log = await t.request('GET', '/activity?week_id=week_lee_p', { cookie: dana });
  assert.equal(log.status, 200);
  assert.match(unescape(log.text), new RegExp(`Showing one timesheet: <strong>Lee Park, week of ${fmtDateShort(lastMonday)}</strong>`));
  const r = rows(log.text);
  assert.deepEqual(r.map(([type]) => type), ['approved', 'submitted', 'entry_edited', 'approval_withdrawn', 'approved', 'submitted']);
  const wk = `week of ${fmtDateShort(lastMonday)}`;
  assert.equal(r[0][1], `Maya Chen approved Lee Park's ${wk} (39.50 h, $5,325.00). Rates are fixed on its entries.`);
  assert.equal(r[1][1], `Lee Park submitted their ${wk} (39.50 h) to Maya Chen.`);
  assert.match(r[2][1], /^Lee Park edited an entry on Acme Corp · Website redesign: time 7\.00 h → 6\.50 h\.$/);
  assert.equal(r[3][1], `Dana Ruiz withdrew the approval of Lee Park's ${wk} (approved by Maya Chen): "Client disputed Monday hours".`);
});

test('Activity log: filters by event type, person, project and dates; bad filters are refused clearly', async () => {
  // Some activity: the job's reminders (system) and a project change.
  await t.request('POST', '/dev/clock', { json: { at: `${addDays(monday, 4)}T15:00` } });
  await t.request('POST', '/dev/run-job', { json: {} });
  const dana = await t.login('person_dana');
  await t.request('POST', '/admin/projects/project_brand', { cookie: dana, json: { rate: '145.00' } });

  const reminded = await t.request('GET', '/activity?type=reminded', { cookie: dana });
  const r = rows(reminded.text);
  assert.equal(r.length, 6);
  assert.ok(r.every(([type]) => type === 'reminded'));
  assert.ok(r.some(([, what]) => what === `Reminded Lee Park to submit the week of ${fmtDateShort(monday)} (weekly reminder; 6.00 h entered, below the 40.00 h capacity).`));
  assert.match(reminded.text, /<span class="muted">System<\/span>/);

  const leeOnly = rows((await t.request('GET', '/activity?person_id=person_lee', { cookie: dana })).text);
  // Lee: 2 seed submissions, 2 seed approvals of his weeks, 1 reminder.
  assert.equal(leeOnly.length, 5);
  const project = rows((await t.request('GET', '/activity?project_id=project_brand', { cookie: dana })).text);
  assert.deepEqual(project, [['project_changed', 'Dana Ruiz changed Bluebird · Brand refresh: rate $140.00/h → $145.00/h.']]);
  const friday = addDays(monday, 4);
  const dated = rows((await t.request('GET', `/activity?from=${friday}&to=${friday}`, { cookie: dana })).text);
  assert.equal(dated.length, 7, 'six reminders and the project change happened on Friday');
  const none = await t.request('GET', `/activity?from=${addDays(friday, 1)}`, { cookie: dana });
  assert.match(none.text, /No events match these filters\./);

  const badType = await t.request('GET', '/activity?type=deleted_everything', { cookie: dana });
  assert.equal(badType.status, 400);
  assert.equal(alertText(badType.text), 'Choose an event type from the list.');
  const badDate = await t.request('GET', '/activity?from=yesterday', { cookie: dana, headers: { accept: 'application/json' } });
  assert.equal(badDate.status, 400);
  assert.equal(badDate.json().error, 'Enter the start date as YYYY-MM-DD.');
  const badWeek = await t.request('GET', '/activity?week_id=week_nope', { cookie: dana });
  assert.equal(badWeek.status, 400);
});

test('Activity log: notes are shown as text, never HTML; JSON lists events with descriptions', async () => {
  const lee = await t.login('person_lee');
  const add = await t.request('POST', '/entries', { cookie: lee, form: { date: addDays(monday, 1), project_id: 'project_website', hours: '1:45', note: '<script>alert(1)</script>' } });
  assert.equal(add.status, 303);
  const dana = await t.login('person_dana');
  const page = await t.request('GET', '/activity?type=entry_added', { cookie: dana });
  assert.doesNotMatch(page.text, /<script>alert\(1\)<\/script>/);
  assert.match(page.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const j = await t.request('GET', '/activity?type=entry_added', { cookie: dana, headers: { accept: 'application/json' } });
  assert.equal(j.status, 200);
  const ev = j.json().events;
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor, 'Lee Park');
  assert.equal(ev[0].data.minutes, 105);
  assert.match(ev[0].description, /^Lee Park added 1\.75 h on Acme Corp · Website redesign for Tue /);
});

test('Activity log: 50 events per page, newest first, with Older and Newer links', async () => {
  const clock = t.app.clock;
  for (let i = 0; i < 60; i++) logEvent(t.db, clock, { projectId: 'project_admin', type: 'project_changed', data: { action: 'updated', changes: { name: [`n${i}`, `n${i + 1}`] } } });
  const dana = await t.login('person_dana');
  const p1 = await t.request('GET', '/activity', { cookie: dana });
  assert.equal(rows(p1.text).length, 50);
  assert.match(p1.text, /Showing 1 to 50 of 68 events\./);
  assert.match(p1.text, /href="\/activity\?page=2" rel="next">Older/);
  assert.equal(rows(p1.text)[0][1], 'System changed Internal · Admin and meetings: name "n59" → "n60".');
  const p2 = await t.request('GET', '/activity?page=2', { cookie: dana });
  assert.equal(rows(p2.text).length, 18);
  assert.match(p2.text, /href="\/activity" rel="prev">← Newer/);
  assert.equal((await t.request('GET', '/activity?page=0', { cookie: dana })).status, 400);
});

test('R14: events cannot be edited or deleted', () => {
  assert.throws(() => t.db.prepare('DELETE FROM event').run(), /append-only/);
  assert.throws(() => t.db.prepare("UPDATE event SET type = 'approved'").run(), /append-only/);
});
