'use strict';
// Phase 2: My week, entries, submit and withdraw, Admin: Outbox (HTTP).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, alertText } = require('./helpers');
const { addDays, fmtDateShort } = require('../src/time');

let t;
let monday; // current week (seed: clock is Tuesday 09:00)
let lastMonday;
test.before(async () => { t = await startApp(); });
test.after(async () => { await t.close(); });
test.beforeEach(async () => {
  const r = await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(r.status, 303);
  monday = t.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start;
  lastMonday = addDays(monday, -7);
});

const count = (sql, ...args) => t.db.prepare(sql).get(...args).n;
const entriesOf = (weekId) => t.db.prepare('SELECT * FROM entry WHERE week_id = ? ORDER BY date, rowid').all(weekId);
const weekRow = (id) => t.db.prepare('SELECT * FROM week WHERE id = ?').get(id);
const setClock = (date, time = '09:00') => t.request('POST', '/dev/clock', { json: { at: `${date}T${time}` } });
const outbox = (subjectLike) => t.db.prepare('SELECT * FROM notification WHERE subject LIKE ? ORDER BY created_at').all(subjectLike);
const events = (type, weekId) => t.db.prepare('SELECT * FROM event WHERE type = ? AND week_id = ?').all(type, weekId);
const bannerText = (html) => {
  const m = /data-testid="week-status"><strong>([^<]*)<\/strong>/.exec(html);
  return m ? m[1] : null;
};
/** Cell text in the My week grid: row for a project, column index 0 = Monday. */
function gridCell(html, projectLabel, dayIndex) {
  const row = new RegExp(`<tr><th scope="row">${projectLabel}[^<]*(?:<span[^>]*>[^<]*</span>)?</th>([\\s\\S]*?)</tr>`).exec(html);
  if (!row) return null;
  const cells = [...row[1].matchAll(/<td class="num">(?:<a [^>]*>)?(?:<strong>)?([^<]*)/g)].map((m) => m[1]);
  return cells[dayIndex];
}

// ---------- Phase 2 acceptance checks ----------

test('acceptance 1: Lee\'s My week shows 6.00 h on Website redesign on Monday and the status Draft', async () => {
  const lee = await t.login('person_lee');
  const r = await t.request('GET', '/', { cookie: lee });
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>My week/);
  assert.equal(bannerText(r.text), 'Draft');
  assert.equal(gridCell(r.text, 'Acme Corp · Website redesign', 0), '6.00 h');
  assert.equal(gridCell(r.text, 'Acme Corp · Website redesign', 1), '');
  assert.match(r.text, /data-testid="week-total">6.00 h</);
  // Monday to Sunday columns, arrows to the previous and next week.
  assert.match(r.text, /Mon \d+<\/a><\/th>[\s\S]*Sun \d+<\/a><\/th>/);
  assert.match(r.text, new RegExp(`href="/week/${lastMonday}" rel="prev"`));
  assert.match(r.text, new RegExp(`href="/week/${addDays(monday, 7)}" rel="next"`));
  // Same page at /week/<monday>; any date redirects to its Monday.
  const same = await t.request('GET', `/week/${monday}`, { cookie: lee });
  assert.equal(bannerText(same.text), 'Draft');
  const redir = await t.request('GET', `/week/${addDays(monday, 3)}`, { cookie: lee });
  assert.equal(redir.status, 303);
  assert.equal(redir.location, `/week/${monday}`);
});

test('acceptance 2: adding 1:45 works; 1:40 is refused; a day over 24 hours is refused', async () => {
  const lee = await t.login('person_lee');
  const tuesday = addDays(monday, 1);
  const ok = await t.request('POST', '/entries', { cookie: lee, form: { date: tuesday, project_id: 'project_website', hours: '1:45', note: 'Checkout flow' } });
  assert.equal(ok.status, 303);
  assert.equal(ok.location, `/week/${monday}?day=${tuesday}&notice=entry_added#day`);
  const added = entriesOf('week_lee_c').find((e) => e.date === tuesday);
  assert.equal(added.minutes, 105);
  assert.equal(added.note, 'Checkout flow');
  assert.equal(added.rate_cents, null);
  const page = await t.request('GET', '/', { cookie: lee });
  assert.equal(gridCell(page.text, 'Acme Corp · Website redesign', 1), '1.75 h');
  assert.match(page.text, /data-testid="week-total">7.75 h</);

  const bad = await t.request('POST', '/entries', { cookie: lee, form: { date: tuesday, project_id: 'project_website', hours: '1:40' } });
  assert.equal(bad.status, 400);
  assert.equal(alertText(bad.text), "1:40 isn't a 15-minute step. Use 0:15 steps, like 1:30 or 1:45.");
  assert.match(bad.text, /name="hours" id="add-hours" value="1:40"/, 'the form keeps what was typed');
  const badJson = await t.request('POST', '/entries', { cookie: lee, json: { date: tuesday, project_id: 'project_website', minutes: 100 } });
  assert.equal(badJson.status, 400);
  assert.match(badJson.json().error, /15-minute step/);

  // Monday already has 6 h; 18:15 more would make 24:15.
  const over = await t.request('POST', '/entries', { cookie: lee, form: { date: monday, project_id: 'project_admin', hours: '18:15' } });
  assert.equal(over.status, 400);
  assert.match(alertText(over.text), /^A day can't have more than 24 hours\. Mon .* already has 6\.00 h, so you can add at most 18:00 more\.$/);
  assert.equal(entriesOf('week_lee_c').length, 2);
  // Exactly 24 h is allowed; then nothing more fits.
  assert.equal((await t.request('POST', '/entries', { cookie: lee, form: { date: monday, project_id: 'project_admin', hours: '18' } })).status, 303);
  const full = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_admin', hours: '0:15' } });
  assert.equal(full.status, 400);
  assert.match(full.json().error, /no more time fits/);
});

test('acceptance 3: Lee cannot add time to Brand refresh; a direct request is refused', async () => {
  const lee = await t.login('person_lee');
  const page = await t.request('GET', '/', { cookie: lee });
  assert.doesNotMatch(page.text, /value="project_brand"/);
  assert.match(page.text, /<option value="project_website">Acme Corp · Website redesign<\/option>/);
  const form = await t.request('POST', '/entries', { cookie: lee, form: { date: monday, project_id: 'project_brand', hours: '1:00' } });
  assert.equal(form.status, 403);
  assert.equal(alertText(form.text), "You aren't assigned to Bluebird · Brand refresh, so you can't log time to it.");
  const api = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_brand', minutes: 60 } });
  assert.equal(api.status, 403);
  assert.equal(api.json().error, "You aren't assigned to Bluebird · Brand refresh, so you can't log time to it.");
  // Nor by switching an existing entry to it.
  const id = entriesOf('week_lee_c')[0].id;
  const edit = await t.request('POST', `/entries/${id}`, { cookie: lee, json: { project_id: 'project_brand' } });
  assert.equal(edit.status, 403);
  assert.equal(count("SELECT count(*) AS n FROM entry WHERE person_id = 'person_lee' AND project_id = 'project_brand'"), 0);
});

test('acceptance 4: submitting before Friday is refused; on Friday Lee submits to Maya Chen and Maya is emailed', async () => {
  const lee = await t.login('person_lee');
  const early = await t.request('POST', `/week/${monday}/submit`, { cookie: lee, form: {} });
  assert.equal(early.status, 409);
  assert.equal(alertText(early.text), `You can submit this week from Friday, ${fmtDateShort(addDays(monday, 4))}.`);
  assert.equal(weekRow('week_lee_c').status, 'draft');
  assert.equal(outbox('Timesheet to approve%').length, 0);

  assert.equal((await setClock(addDays(monday, 4))).status, 200);
  const r = await t.request('POST', `/week/${monday}/submit`, { cookie: lee, form: {} });
  assert.equal(r.status, 303);
  const page = await t.request('GET', r.location, { cookie: lee });
  assert.equal(bannerText(page.text), 'Submitted to Maya Chen');
  assert.match(page.text, /Timesheet submitted\./);
  const w = weekRow('week_lee_c');
  assert.equal(w.status, 'submitted');
  assert.equal(w.approver_id, 'person_maya');
  assert.ok(w.submitted_at);
  assert.equal(w.version, 2); // seeded draft at version 1; submitting bumps it
  const mails = outbox('Timesheet to approve%');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, `Timesheet to approve: Lee Park, week of ${fmtDateShort(monday)} (6.00 h)`);
  assert.equal(mails[0].to_email, 'maya@fernway.example');
  assert.equal(mails[0].person_id, 'person_maya');
  assert.equal(mails[0].kind, 'submitted');
  assert.equal(mails[0].status, 'logged');
  assert.match(mails[0].body, /Acme Corp · Website redesign: 6\.00 h/);
  assert.equal(events('submitted', 'week_lee_c').length, 1);
  // Admin: Outbox shows it.
  const dana = await t.login('person_dana');
  const box = await t.request('GET', '/admin/outbox', { cookie: dana });
  assert.match(box.text, /Timesheet to approve: Lee Park/);
  assert.match(box.text, /maya@fernway\.example/);
});

test('acceptance 5: while submitted Lee cannot add, edit or delete; withdrawing returns it to Draft and emails Maya', async () => {
  const lee = await t.login('person_lee');
  await setClock(addDays(monday, 4));
  assert.equal((await t.request('POST', `/week/${monday}/submit`, { cookie: lee, form: {} })).status, 303);
  const entry = entriesOf('week_lee_c')[0];
  const page = await t.request('GET', '/', { cookie: lee });
  assert.doesNotMatch(page.text, /action="\/entries/, 'no entry forms while submitted');
  assert.match(page.text, /action="\/week\/[\d-]+\/withdraw"/);

  const locked = 'This timesheet is submitted, so its entries are locked. Withdraw it to make changes.';
  const edit = await t.request('POST', `/entries/${entry.id}`, { cookie: lee, form: { hours: '7:00' } });
  assert.equal(edit.status, 409);
  assert.equal(alertText(edit.text), locked);
  const del = await t.request('POST', `/entries/${entry.id}/delete`, { cookie: lee, json: {} });
  assert.equal(del.status, 409);
  assert.equal(del.json().error, locked);
  const add = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_admin', hours: '1' } });
  assert.equal(add.status, 409);
  assert.equal(add.json().error, locked);
  assert.deepEqual(entriesOf('week_lee_c'), [entry]);

  const w = await t.request('POST', `/week/${monday}/withdraw`, { cookie: lee, form: {} });
  assert.equal(w.status, 303);
  const after = await t.request('GET', w.location, { cookie: lee });
  assert.equal(bannerText(after.text), 'Draft');
  assert.equal(weekRow('week_lee_c').status, 'draft');
  assert.equal(weekRow('week_lee_c').approver_id, null);
  const mails = outbox('Withdrawn:%');
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, `Withdrawn: Lee Park's timesheet for the week of ${fmtDateShort(monday)}`);
  assert.equal(mails[0].to_email, 'maya@fernway.example');
  assert.equal(mails[0].status, 'logged');
  assert.equal(events('withdrawn', 'week_lee_c').length, 1);
  // Editable again.
  const ok = await t.request('POST', `/entries/${entry.id}`, { cookie: lee, form: { hours: '7:00', note: 'QA pass on templates' } });
  assert.equal(ok.status, 303);
  assert.equal(entriesOf('week_lee_c')[0].minutes, 420);
});

test('acceptance 6: Ben\'s empty last week needs the note "On leave", then it submits to Sam Okafor', async () => {
  const ben = await t.login('person_ben');
  const page = await t.request('GET', `/week/${lastMonday}`, { cookie: ben });
  assert.equal(bannerText(page.text), 'Draft');
  assert.match(page.text, /name="empty_note"/);
  const refused = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: ben, form: { empty_note: '' } });
  assert.equal(refused.status, 400);
  assert.equal(alertText(refused.text), 'This week has no hours. Add your time, or write a note of 5 to 200 characters (for example "On leave") to submit it without hours.');
  const short = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: ben, json: { empty_note: 'Off' } });
  assert.equal(short.status, 400);
  assert.equal(weekRow('week_ben_p').status, 'draft');

  const r = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: ben, form: { empty_note: '  On leave ' } });
  assert.equal(r.status, 303);
  const after = await t.request('GET', `/week/${lastMonday}`, { cookie: ben });
  assert.equal(bannerText(after.text), 'Submitted to Sam Okafor');
  assert.match(after.text, /<em>On leave<\/em>/);
  const w = weekRow('week_ben_p');
  assert.deepEqual([w.status, w.approver_id, w.empty_note], ['submitted', 'person_sam', 'On leave']);
  const mail = outbox('Timesheet to approve: Ben Cho%')[0];
  assert.equal(mail.subject, `Timesheet to approve: Ben Cho, week of ${fmtDateShort(lastMonday)} (0.00 h)`);
  assert.equal(mail.to_email, 'sam@fernway.example');
  assert.match(mail.body, /On leave/);
});

// ---------- more rules ----------

test('R1: no future dates; minutes 15 to 1,440 in 15-minute steps; decimal hours accepted', async () => {
  const lee = await t.login('person_lee');
  const tuesday = addDays(monday, 1);
  const future = await t.request('POST', '/entries', { cookie: lee, json: { date: addDays(monday, 2), project_id: 'project_admin', hours: '1' } });
  assert.equal(future.status, 400);
  assert.match(future.json().error, /^You can't log time for a future date \(Wed /);
  for (const [hours, msg] of [['0', /at least 0:15/], ['0:10', /at least 0:15/], ['2:20', /2:20 isn't a 15-minute step/], ['24:15', /at most 24:00/], ['1.7', /1:42 isn't a 15-minute step/], ['1.33', /whole number of minutes/],
    ['abc', /isn't a time/], ['1:75', /isn't a valid time/], ['', /Enter the time/]]) {
    const r = await t.request('POST', '/entries', { cookie: lee, json: { date: tuesday, project_id: 'project_admin', hours } });
    assert.equal(r.status, 400, hours);
    assert.match(r.json().error, msg, hours);
  }
  const dec = await t.request('POST', '/entries', { cookie: lee, json: { date: tuesday, project_id: 'project_admin', hours: '1.75' } });
  assert.equal(dec.status, 200);
  assert.equal(dec.json().entry.minutes, 105);
  // The page only offers today and earlier days.
  const page = await t.request('GET', '/', { cookie: lee });
  assert.doesNotMatch(page.text, new RegExp(`<option value="${addDays(monday, 2)}"`));
  // A future week has no add form.
  const next = await t.request('GET', `/week/${addDays(monday, 7)}`, { cookie: lee });
  assert.match(next.text, /You can't log time for future dates\./);
});

test('R1: the 25-hour day across two entries (section 13) and edits count toward the day total', async () => {
  const jo = await t.login('person_jo');
  const tuesday = addDays(monday, 1);
  const first = await t.request('POST', '/entries', { cookie: jo, json: { date: tuesday, project_id: 'project_website', hours: '13:00' } });
  assert.equal(first.status, 200);
  const second = await t.request('POST', '/entries', { cookie: jo, json: { date: tuesday, project_id: 'project_brand', hours: '12:00' } });
  assert.equal(second.status, 400);
  assert.match(second.json().error, /can't have more than 24 hours/);
  const ok = await t.request('POST', '/entries', { cookie: jo, json: { date: tuesday, project_id: 'project_brand', hours: '11:00' } });
  assert.equal(ok.status, 200);
  const grow = await t.request('POST', `/entries/${first.json().entry.id}`, { cookie: jo, json: { hours: '13:15' } });
  assert.equal(grow.status, 400);
  assert.match(grow.json().error, /already has 11\.00 h/);
});

test('R4: an entry stays in its week; editing its date to another week is refused', async () => {
  const lee = await t.login('person_lee');
  const id = entriesOf('week_lee_c')[0].id;
  const r = await t.request('POST', `/entries/${id}`, { cookie: lee, json: { date: addDays(monday, -1) } });
  assert.equal(r.status, 400);
  assert.match(r.json().error, /To move time to another week, delete it here and add it in that week\./);
  const inside = await t.request('POST', `/entries/${id}`, { cookie: lee, json: { date: addDays(monday, 1) } });
  assert.equal(inside.status, 200);
  assert.equal(entriesOf('week_lee_c')[0].date, addDays(monday, 1));
  // Adding to a past week creates (or uses) that week's own row.
  const past = await t.request('POST', '/entries', { cookie: lee, json: { date: addDays(monday, -14 - 7), project_id: 'project_admin', hours: '1' } });
  assert.equal(past.status, 200);
  const week = weekRow(past.json().week.id);
  assert.equal(week.week_start, addDays(monday, -21));
  assert.equal(week.status, 'draft');
});

test('R3: approved weeks are locked for everyone, including admins', async () => {
  const lee = await t.login('person_lee');
  const approvedEntry = entriesOf('week_lee_p')[0];
  const r = await t.request('POST', `/entries/${approvedEntry.id}`, { cookie: lee, json: { hours: '1' } });
  assert.equal(r.status, 409);
  assert.match(r.json().error, /approved, so its entries are locked/);
  const add = await t.request('POST', '/entries', { cookie: lee, json: { date: lastMonday, project_id: 'project_admin', hours: '1' } });
  assert.equal(add.status, 409);
  const dana = await t.login('person_dana');
  const byAdmin = await t.request('POST', `/entries/${approvedEntry.id}/delete`, { cookie: dana, json: {} });
  assert.equal(byAdmin.status, 403);
  assert.equal(count("SELECT count(*) AS n FROM entry WHERE week_id = 'week_lee_p'"), 9);
  // The approved banner.
  const page = await t.request('GET', `/week/${lastMonday}`, { cookie: lee });
  assert.match(bannerText(page.text), /^Approved by Maya Chen on [A-Z][a-z]{2} \d+$/);
  assert.doesNotMatch(page.text, /action="\/week\/[\d-]+\/(submit|withdraw)"/);
});

test('R5: archived projects accept no new entries and are hidden from pickers; existing entries stay editable', async () => {
  const dana = await t.login('person_dana');
  assert.equal((await t.request('POST', '/admin/projects/project_website', { cookie: dana, form: { archived: '1' } })).status, 303);
  const lee = await t.login('person_lee');
  const page = await t.request('GET', '/', { cookie: lee });
  assert.doesNotMatch(page.text, /<option value="project_website">Acme Corp · Website redesign<\/option>/);
  const r = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_website', hours: '1' } });
  assert.equal(r.status, 400);
  assert.equal(r.json().error, 'Acme Corp · Website redesign is archived and accepts no new time.');
  // Hours remain visible and the existing entry's hours can still be corrected.
  assert.equal(gridCell(page.text, 'Acme Corp · Website redesign', 0), '6.00 h');
  const id = entriesOf('week_lee_c')[0].id;
  assert.equal((await t.request('POST', `/entries/${id}`, { cookie: lee, json: { hours: '5' } })).status, 200);
  // Archiving the client has the same effect.
  await t.request('POST', '/admin/clients/client_bluebird', { cookie: await t.login('person_dana'), form: { archived: '1' } });
  const jo = await t.login('person_jo');
  const b = await t.request('POST', '/entries', { cookie: jo, json: { date: monday, project_id: 'project_brand', hours: '1' } });
  assert.equal(b.status, 400);
  assert.equal(b.json().error, 'Bluebird is archived, so Brand refresh accepts no new time.');
});

test('R2: removing an assignment blocks new time but keeps existing entries', async () => {
  const dana = await t.login('person_dana');
  await t.request('POST', '/admin/projects/project_website/assignments/person_lee/delete', { cookie: dana, form: {} });
  const lee = await t.login('person_lee');
  assert.equal(entriesOf('week_lee_c').length, 1);
  const r = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_website', hours: '1' } });
  assert.equal(r.status, 403);
  const page = await t.request('GET', '/', { cookie: lee });
  assert.equal(gridCell(page.text, 'Acme Corp · Website redesign', 0), '6.00 h');
});

test('R6: approver is the manager, else the first active admin by name; nobody approves their own week', async () => {
  // Dana has no manager and is the only admin: refused.
  const dana = await t.login('person_dana');
  const r = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: dana, form: { empty_note: 'On leave' } });
  assert.equal(r.status, 409);
  assert.equal(alertText(r.text), 'No one can approve your timesheet. Ask an admin to set your manager.');
  assert.equal(count("SELECT count(*) AS n FROM week WHERE person_id = 'person_dana' AND status = 'submitted'"), 0);
  // Maya's week goes to Dana.
  const maya = await t.login('person_maya');
  await t.request('POST', '/entries', { cookie: maya, json: { date: lastMonday, project_id: 'project_website', hours: '4' } });
  const m = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: maya, json: {} });
  assert.equal(m.status, 200);
  assert.equal(m.json().approver.name, 'Dana Ruiz');
  assert.equal(outbox('Timesheet to approve: Maya Chen%')[0].to_email, 'dana@fernway.example');
  // An inactive manager falls back to the first active admin by name who is not the person (Ben Cho before Dana Ruiz).
  await t.request('POST', '/admin/people/person_ben', { cookie: dana, form: { is_admin: '1' } });
  t.db.prepare("UPDATE person SET active = 0 WHERE id = 'person_maya'").run();
  const lee = await t.login('person_lee');
  const l = await t.request('POST', `/week/${addDays(monday, -21)}/submit`, { cookie: lee, json: { empty_note: 'On leave' } });
  assert.equal(l.status, 200);
  assert.equal(l.json().approver.name, 'Ben Cho');
});

test('section 7: future weeks cannot be submitted; double submit and withdrawing a draft are refused', async () => {
  const lee = await t.login('person_lee');
  const next = await t.request('POST', `/week/${addDays(monday, 7)}/submit`, { cookie: lee, json: { empty_note: 'On leave' } });
  assert.equal(next.status, 409);
  assert.equal(next.json().error, "This week hasn't started yet. Weeks in the future can't be submitted.");
  const notMonday = await t.request('POST', `/week/${addDays(monday, 1)}/submit`, { cookie: lee, json: {} });
  assert.equal(notMonday.status, 400);
  const draft = await t.request('POST', `/week/${monday}/withdraw`, { cookie: lee, json: {} });
  assert.equal(draft.status, 409);
  assert.match(draft.json().error, /nothing to withdraw/);
  const approved = await t.request('POST', `/week/${lastMonday}/withdraw`, { cookie: lee, json: {} });
  assert.equal(approved.status, 409);
  assert.match(approved.json().error, /already approved/);
  const again = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: lee, json: {} });
  assert.equal(again.status, 409);
  // Sunday after the week ended is fine: Jo withdraws and resubmits last week.
  const jo = await t.login('person_jo');
  assert.equal((await t.request('POST', `/week/${lastMonday}/withdraw`, { cookie: jo, json: {} })).status, 200);
  assert.equal(outbox("Withdrawn: Jo Park's timesheet%")[0].to_email, 'maya@fernway.example');
  const re = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: jo, json: {} });
  assert.equal(re.status, 200);
  assert.equal(outbox('Timesheet to approve: Jo Park%')[0].subject, `Timesheet to approve: Jo Park, week of ${fmtDateShort(lastMonday)} (38.00 h)`);
});

test('R7: who can see whose week', async () => {
  const path = `/people/person_lee/week/${monday}`;
  // Jo (peer) gets Not found; also for Lee's entries.
  const jo = await t.login('person_jo');
  assert.equal((await t.request('GET', path, { cookie: jo })).status, 404);
  const leeEntry = entriesOf('week_lee_c')[0].id;
  const joEdit = await t.request('POST', `/entries/${leeEntry}`, { cookie: jo, json: { hours: '1' } });
  assert.equal(joEdit.status, 404);
  assert.equal(joEdit.json().error, 'Not found');
  // Maya (manager) sees it read-only and cannot change it.
  const maya = await t.login('person_maya');
  const mv = await t.request('GET', path, { cookie: maya });
  assert.equal(mv.status, 200);
  assert.match(mv.text, /Lee Park&#39;s week/);
  assert.equal(gridCell(mv.text, 'Acme Corp · Website redesign', 0), '6.00 h');
  assert.doesNotMatch(mv.text, /action="\/entries/);
  assert.doesNotMatch(mv.text, /\/submit"/);
  const mEdit = await t.request('POST', `/entries/${leeEntry}`, { cookie: maya, json: { hours: '1' } });
  assert.equal(mEdit.status, 403);
  assert.equal(mEdit.json().error, 'Only Lee Park can change their own entries.');
  const home = await t.request('GET', '/', { cookie: maya });
  assert.match(home.text, /Your team/);
  assert.match(home.text, new RegExp(`href="/people/person_lee/week/${monday}"`));
  // Dana (admin) sees everyone.
  const dana = await t.login('person_dana');
  assert.equal((await t.request('GET', `/people/person_ben/week/${lastMonday}`, { cookie: dana })).status, 200);
  // Sam owns Brand refresh: sees only Brand refresh entries on Jo's week, and not Lee's week at all.
  const sam = await t.login('person_sam');
  const sj = await t.request('GET', `/people/person_jo/week/${lastMonday}`, { cookie: sam });
  assert.equal(sj.status, 200);
  assert.equal(gridCell(sj.text, 'Bluebird · Brand refresh', 4), '6.50 h');
  assert.doesNotMatch(sj.text, /Admin and meetings/);
  assert.equal((await t.request('GET', path, { cookie: sam })).status, 404);
  assert.equal((await t.request('GET', '/people/nobody/week/2026-01-05', { cookie: sam })).status, 404);
});

test('R8: notes are trimmed, limited to 300 characters and rendered as text', async () => {
  const lee = await t.login('person_lee');
  const r = await t.request('POST', '/entries', { cookie: lee, form: { date: monday, project_id: 'project_admin', hours: '0:30', note: '  <script>alert(1)</script>  ' } });
  assert.equal(r.status, 303);
  const e = entriesOf('week_lee_c').find((x) => x.project_id === 'project_admin');
  assert.equal(e.note, '<script>alert(1)</script>');
  const page = await t.request('GET', `/week/${monday}?day=${monday}`, { cookie: lee });
  assert.match(page.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(page.text, /<script>alert\(1\)/);
  const long = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_admin', hours: '1', note: 'x'.repeat(301) } });
  assert.equal(long.status, 400);
  assert.match(long.json().error, /at most 300 characters/);
  // Clearing a note stores NULL.
  assert.equal((await t.request('POST', `/entries/${e.id}`, { cookie: lee, form: { note: '   ' } })).status, 303);
  assert.equal(entriesOf('week_lee_c').find((x) => x.id === e.id).note, null);
});

test('R14: every successful action writes its event; failed actions write none', async () => {
  const before = count('SELECT count(*) AS n FROM event');
  const lee = await t.login('person_lee');
  const add = await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_admin', hours: '1', note: 'Standup' } });
  const id = add.json().entry.id;
  await t.request('POST', `/entries/${id}`, { cookie: lee, json: { hours: '1:30' } });
  await t.request('POST', `/entries/${id}`, { cookie: lee, json: { hours: '1:30' } }); // no change, no event
  await t.request('POST', `/entries/${id}/delete`, { cookie: lee, json: {} });
  await t.request('POST', '/entries', { cookie: lee, json: { date: monday, project_id: 'project_brand', hours: '1' } }); // refused
  await t.request('POST', `/week/${monday}/submit`, { cookie: lee, json: {} }); // refused (before Friday)
  await setClock(addDays(monday, 4));
  await t.request('POST', `/week/${monday}/submit`, { cookie: lee, json: {} });
  await t.request('POST', `/week/${monday}/withdraw`, { cookie: lee, json: {} });
  const rows = t.db.prepare('SELECT * FROM event ORDER BY rowid').all().slice(before);
  assert.deepEqual(rows.map((e) => e.type), ['entry_added', 'entry_edited', 'entry_deleted', 'submitted', 'withdrawn']);
  assert.ok(rows.every((e) => e.actor_id === 'person_lee' && e.week_id === 'week_lee_c'));
  assert.deepEqual(JSON.parse(rows[1].data).changes, { minutes: [60, 90] });
  assert.equal(rows[0].project_id, 'project_admin');
  assert.equal(JSON.parse(rows[3].data).approver_id, 'person_maya');
  assert.throws(() => t.db.prepare('DELETE FROM event').run(), /append-only/);
});

test('phone layout: day tabs with day totals and one day at a time with a quick "+ add time" form', async () => {
  const lee = await t.login('person_lee');
  const r = await t.request('GET', `/week/${monday}?day=${monday}`, { cookie: lee });
  assert.match(r.text, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(r.text, /<nav class="day-tabs" aria-label="Days">/);
  assert.match(r.text, new RegExp(`<a href="/week/${monday}\\?day=${monday}#day" aria-current="date"><span>Mon \\d+</span><small>6.00 h</small>`));
  assert.match(r.text, /@media \(max-width:640px\)\{\s*\.week-grid\{display:none\}/);
  const day = r.text.slice(r.text.indexOf('<section class="card day"'));
  assert.match(day, /<h2>Monday, /);
  assert.match(day, /<h3>\+ add time<\/h3>/);
  assert.match(day, /name="project_id"/);
  assert.match(day, /list="quarter-hours"/);
  assert.match(day, /name="note"/);
  assert.match(day, /value="6:00"/, 'Monday\'s entry is listed for editing');
  assert.match(r.text, /<datalist id="quarter-hours"><option value="0:15"><option value="0:30">/);
  // Another day shows only that day's entries.
  const tue = await t.request('GET', `/week/${monday}?day=${addDays(monday, 1)}`, { cookie: lee });
  assert.match(tue.text.slice(tue.text.indexOf('<section class="card day"')), /No time on this day\./);
});

test('JSON: My week can be read as JSON', async () => {
  const lee = await t.login('person_lee');
  const r = await t.request('GET', `/week/${monday}`, { cookie: lee, headers: { accept: 'application/json' } });
  const data = r.json();
  assert.equal(data.week.status, 'draft');
  assert.equal(data.total_minutes, 360);
  assert.deepEqual(data.entries.map((e) => [e.project, e.minutes]), [['Acme Corp · Website redesign', 360]]);
});

// ---------- Admin: Outbox ----------

test('Admin: Outbox lists every email for admins only, with a detail page and a status filter', async () => {
  const jo = await t.login('person_jo');
  assert.equal((await t.request('GET', '/admin/outbox', { cookie: jo })).status, 403);
  assert.equal(alertText((await t.request('GET', '/admin/outbox/notification_seed_budget80', { cookie: jo })).text), 'Only admins can open this page.');
  await t.request('POST', `/week/${lastMonday}/withdraw`, { cookie: jo, json: {} });

  const dana = await t.login('person_dana');
  const list = await t.request('GET', '/admin/outbox', { cookie: dana });
  assert.equal(list.status, 200);
  assert.match(list.text, /<h1>Admin: Outbox<\/h1>/);
  assert.match(list.text, /No email provider is configured, so emails are logged/);
  assert.match(list.text, /Website redesign has used 80% of its budget \(96 of 120 h\)/);
  assert.match(list.text, /Withdrawn: Jo Park&#39;s timesheet/);
  assert.ok(list.text.indexOf('Withdrawn: Jo Park') < list.text.indexOf('Website redesign has used'), 'newest first');
  assert.match(list.text, /href="\/admin\/outbox"[^>]*>Outbox</);
  const item = await t.request('GET', '/admin/outbox/notification_seed_budget80', { cookie: dana });
  assert.match(item.text, /<pre class="email-body">Hi Maya,/);
  assert.equal((await t.request('GET', '/admin/outbox/nope', { cookie: dana })).status, 404);
  const failed = await t.request('GET', '/admin/outbox?status=failed', { cookie: dana });
  assert.match(failed.text, /No emails with status failed\./);
  const api = await t.request('GET', '/admin/outbox?status=logged', { cookie: dana, headers: { accept: 'application/json' } });
  assert.equal(api.json().notifications.length, 2);
});

test('reset to seed data removes Phase 2 changes', async () => {
  const lee = await t.login('person_lee');
  await t.request('POST', '/entries', { cookie: lee, json: { date: addDays(monday, -28), project_id: 'project_admin', hours: '1' } });
  await setClock(addDays(monday, 4));
  await t.request('POST', `/week/${monday}/submit`, { cookie: lee, json: {} });
  await t.request('POST', '/dev/reset', { form: {} });
  assert.equal(count('SELECT count(*) AS n FROM week'), 7);
  assert.equal(count('SELECT count(*) AS n FROM entry'), 9 + 7 + 9 + 6 + 1 + 1);
  assert.equal(count('SELECT count(*) AS n FROM notification'), 1);
  assert.equal(weekRow('week_lee_c').status, 'draft');
});

// ---------- email delivery ----------

test('a failing email provider never blocks the action; a working one marks emails sent', async () => {
  for (const [send, status] of [[async () => { throw new Error('SMTP down'); }, 'failed'], [async () => {}, 'sent']]) {
    const p = await startApp({ sendEmail: send });
    try {
      await p.request('POST', '/dev/reset', { form: {} });
      const jo = await p.login('person_jo');
      const lm = addDays(p.db.prepare("SELECT week_start FROM week WHERE id = 'week_lee_c'").get().week_start, -7);
      const r = await p.request('POST', `/week/${lm}/withdraw`, { cookie: jo, json: {} });
      assert.equal(r.status, 200);
      assert.equal(p.db.prepare("SELECT status FROM week WHERE id = 'week_jo_p'").get().status, 'draft');
      const n = p.db.prepare("SELECT * FROM notification WHERE kind = 'withdrawn'").get();
      assert.equal(n.status, status);
      if (status === 'failed') { assert.equal(n.error, 'SMTP down'); assert.equal(n.sent_at, null); } else { assert.ok(n.sent_at); }
      const box = await p.request('GET', '/admin/outbox', { cookie: await p.login('person_dana') });
      assert.match(box.text, /An email provider is configured\./);
    } finally { await p.close(); }
  }
});
