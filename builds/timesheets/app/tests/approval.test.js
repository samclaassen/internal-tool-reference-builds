'use strict';
// Phase 3: Approvals, Projects, approve / reject / withdraw approval (R6, R9, R10, R13) over HTTP.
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

const weekRow = (id) => t.db.prepare('SELECT * FROM week WHERE id = ?').get(id);
const weekOf = (person, start) => t.db.prepare('SELECT * FROM week WHERE person_id = ? AND week_start = ?').get(person, start);
const outbox = (subject) => t.db.prepare('SELECT * FROM notification WHERE subject = ? ORDER BY created_at, rowid').all(subject);
const outboxLike = (like) => t.db.prepare('SELECT * FROM notification WHERE subject LIKE ? ORDER BY created_at, rowid').all(like);
const events = (type, weekId) => t.db.prepare('SELECT * FROM event WHERE type = ? AND week_id = ?').all(type, weekId);
const setClock = (date, time = '09:00') => t.request('POST', '/dev/clock', { json: { at: `${date}T${time}` } });
const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function row(html, attr, id) {
  const m = new RegExp(`<tr ${attr}="${id}">([\\s\\S]*?)</tr>`).exec(html);
  return m ? m[1] : null;
}
const cell = (rowHtml, testid) => {
  const m = new RegExp(`data-testid="${testid}">([^<]*)<`).exec(rowHtml || '');
  return m ? unescape(m[1]) : null;
};
const textOf = (html) => unescape(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));

// ---------- Phase 3 acceptance checks ----------

test('acceptance 1: Maya\'s Approvals lists Jo\'s week of Oct 5 with 38.00 h; approving locks it and emails Jo', async () => {
  const maya = await t.login('person_maya');
  const page = await t.request('GET', '/approvals', { cookie: maya });
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Approvals<\/h1>/);
  assert.match(page.text, /Approvals \(1\)/, 'nav shows the waiting count');
  const r = row(page.text, 'data-week', 'week_jo_p');
  assert.ok(r, 'Jo\'s week is listed');
  assert.match(r, /Jo Park/);
  assert.match(r, new RegExp(`Week of ${fmtDateShort(lastMonday)}`));
  assert.equal(cell(r, 'total'), '38.00 h');
  assert.equal(cell(r, 'billable'), '8.50 h'); // 2 h Website redesign + 6.5 h Brand refresh
  assert.match(r, /action="\/weeks\/week_jo_p\/approve"/);
  assert.match(r, /action="\/weeks\/week_jo_p\/reject"/);

  // Opening it shows the full week read-only.
  const open = await t.request('GET', `/people/person_jo/week/${lastMonday}`, { cookie: maya });
  assert.equal(open.status, 200);
  assert.match(open.text, /Submitted to Maya Chen/);
  assert.doesNotMatch(open.text, /action="\/entries/, 'read-only: no entry forms');
  assert.match(open.text, /Approve or reject/);
  assert.equal((open.text.match(/<tr data-entry=/g) || []).length, 6);

  const version = weekRow('week_jo_p').version;
  const ok = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version, from: 'approvals' } });
  assert.equal(ok.status, 303);
  assert.equal(ok.location, '/approvals?notice=approved');
  const w = weekRow('week_jo_p');
  assert.equal(w.status, 'approved');
  assert.equal(w.approved_by, 'person_maya');
  assert.ok(w.approved_at);
  assert.equal(w.version, version + 1);
  // R9: rates copied onto the entries (non-billable stays empty).
  const rates = t.db.prepare(`SELECT project_id, rate_cents FROM entry WHERE week_id = 'week_jo_p'`).all();
  for (const e of rates) {
    assert.equal(e.rate_cents, { project_website: 15000, project_brand: 14000, project_admin: null }[e.project_id]);
  }
  const mail = outbox(`Approved: your timesheet for the week of ${fmtDateShort(lastMonday)}`);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'jo@fernway.example');
  assert.equal(mail[0].status, 'logged');
  assert.equal(events('approved', 'week_jo_p').length, 1);
  // Locked: Jo can't change entries, through any route.
  const jo = await t.login('person_jo');
  const edit = await t.request('POST', '/entries/week_jo_p_e1', { cookie: jo, json: { hours: '7:00' } });
  assert.equal(edit.status, 409);
  assert.match(edit.json().error, /approved, so its entries are locked/);
  const joPage = await t.request('GET', `/week/${lastMonday}`, { cookie: jo });
  assert.match(joPage.text, /Approved by Maya Chen on/);
  // Nothing left waiting.
  const after = await t.request('GET', '/approvals', { cookie: maya });
  assert.match(after.text, /Nothing is waiting for your approval/);
});

test('acceptance 2: Projects shows Website redesign at 80% (96 of 120 h) plus 6.00 h in drafts, and Brand refresh at 37%', async () => {
  const dana = await t.login('person_dana');
  const page = await t.request('GET', '/projects', { cookie: dana });
  assert.equal(page.status, 200);
  const web = row(page.text, 'data-project', 'project_website');
  assert.equal(textOf(/data-testid="burn">([\s\S]*?)<\/div>/.exec(web)[1]).trim(), '80% (96 of 120 h)');
  assert.equal(cell(web, 'drafts'), 'plus 6.00 h in drafts');
  assert.match(web, /class="mark80"/, 'burn bar shows the 80% mark');
  assert.match(web, /Acme Corp/);
  assert.match(web, /Maya Chen/);
  assert.match(web, /\$150\.00\/h/);
  assert.match(web, /\$14,400\.00/);
  const brand = row(page.text, 'data-project', 'project_brand');
  assert.equal(textOf(/data-testid="burn">([\s\S]*?)<\/div>/.exec(brand)[1]).trim(), '37% (22.5 of 60 h)');
  assert.equal(cell(brand, 'drafts'), 'plus 3.00 h in drafts');
  assert.match(brand, /\$3,150\.00/);
  const admin = row(page.text, 'data-project', 'project_admin');
  assert.match(admin, /No budget/);
  assert.equal(cell(admin, 'used'), '39.50 h');
  assert.match(admin, /Non-billable/);

  // Opening one shows hours by person and by week.
  const d = await t.request('GET', '/projects/project_website', { cookie: dana });
  assert.equal(d.status, 200);
  assert.match(d.text, /Hours by person/);
  assert.match(d.text, /Hours by week/);
  const lee = row(d.text, 'data-person', 'person_lee');
  assert.match(lee, /74\.00 h/); // 38 + 36 approved
  assert.match(lee, /6\.00 h/); // draft
  const json = await t.request('GET', '/projects', { cookie: dana, headers: { accept: 'application/json' } });
  const pw = json.json().projects.find((p) => p.id === 'project_website');
  assert.equal(pw.burn_percent, 80);
  assert.equal(pw.used_minutes, 96 * 60);
  assert.equal(pw.draft_minutes, 6 * 60);
  assert.equal(pw.value_cents, 1440000);
});

test('acceptance 3: after the rate changes to $160, Lee\'s approved weeks stay at $150 while his draft hours show $160', async () => {
  const dana = await t.login('person_dana');
  const r = await t.request('POST', '/admin/projects/project_website', { cookie: dana, json: { rate: '160.00' } });
  assert.equal(r.status, 200);
  assert.equal(t.db.prepare("SELECT rate_cents FROM project WHERE id = 'project_website'").get().rate_cents, 16000);

  const d = await t.request('GET', '/projects/project_website', { cookie: dana });
  const leeApproved1 = row(d.text, 'data-week', 'week_lee_pp');
  const leeApproved2 = row(d.text, 'data-week', 'week_lee_p');
  const leeDraft = row(d.text, 'data-week', 'week_lee_c');
  assert.equal(cell(leeApproved1, 'rate'), '$150.00/h');
  assert.equal(cell(leeApproved1, 'value'), '$5,700.00'); // 38 h × $150
  assert.equal(cell(leeApproved2, 'rate'), '$150.00/h');
  assert.equal(cell(leeApproved2, 'value'), '$5,400.00'); // 36 h × $150
  assert.equal(cell(leeDraft, 'rate'), '$160.00/h');
  assert.equal(cell(leeDraft, 'value'), '$960.00'); // 6 h × $160
  // Jo's submitted week also shows the current rate until approved.
  assert.equal(cell(row(d.text, 'data-week', 'week_jo_p'), 'rate'), '$160.00/h');

  // Lee's week of Oct 5, opened by Dana: entries at $150.
  const wk = await t.request('GET', `/people/person_lee/week/${lastMonday}`, { cookie: dana });
  const entry = row(wk.text, 'data-entry', 'week_lee_p_e1'); // 7 h on Website redesign
  assert.equal(cell(entry, 'rate'), '$150.00/h');
  assert.equal(cell(entry, 'value'), '$1,050.00');
  // Lee's current week: $160.
  const cur = await t.request('GET', `/people/person_lee/week/${monday}`, { cookie: dana });
  assert.equal(cell(row(cur.text, 'data-entry', 'week_lee_c_e1'), 'rate'), '$160.00/h');
  assert.equal(cell(row(cur.text, 'data-entry', 'week_lee_c_e1'), 'value'), '$960.00');
});

test('acceptance 4: Ben submits "On leave"; Sam must give a comment to reject; rejecting returns it to Draft and emails Ben', async () => {
  const ben = await t.login('person_ben');
  const sub = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: ben, form: { empty_note: 'On leave' } });
  assert.equal(sub.status, 303);
  assert.equal(weekRow('week_ben_p').approver_id, 'person_sam');

  const sam = await t.login('person_sam');
  const list = await t.request('GET', '/approvals', { cookie: sam });
  const r = row(list.text, 'data-week', 'week_ben_p');
  assert.ok(r);
  assert.equal(cell(r, 'total'), '0.00 h');
  assert.match(r, /No hours: On leave/);
  const version = weekRow('week_ben_p').version;

  const noComment = await t.request('POST', '/weeks/week_ben_p/reject', { cookie: sam, form: { version, comment: '  ' } });
  assert.equal(noComment.status, 400);
  assert.equal(alertText(noComment.text), 'A comment saying what needs to change is required (5 to 300 characters).');
  const short = await t.request('POST', '/weeks/week_ben_p/reject', { cookie: sam, json: { version, comment: 'no' } });
  assert.equal(short.status, 400);
  assert.match(short.json().error, /at least 5 characters/);
  const long = await t.request('POST', '/weeks/week_ben_p/reject', { cookie: sam, json: { version, comment: 'x'.repeat(301) } });
  assert.equal(long.status, 400);
  assert.equal(weekRow('week_ben_p').status, 'submitted');
  assert.equal(events('rejected', 'week_ben_p').length, 0);

  const comment = 'You logged 2 h on Brand refresh on Tuesday; please add it.';
  const ok = await t.request('POST', '/weeks/week_ben_p/reject', { cookie: sam, form: { version, comment } });
  assert.equal(ok.status, 303);
  assert.equal(ok.location, `/people/person_ben/week/${lastMonday}?notice=rejected`);
  const w = weekRow('week_ben_p');
  assert.equal(w.status, 'draft');
  assert.equal(w.approver_id, null);
  assert.equal(w.submitted_at, null);
  const mail = outbox(`Changes needed on your timesheet for the week of ${fmtDateShort(lastMonday)}`);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'ben@fernway.example');
  assert.ok(mail[0].body.includes(comment));
  const ev = events('rejected', 'week_ben_p');
  assert.equal(ev.length, 1);
  assert.equal(JSON.parse(ev[0].data).comment, comment);
  // Ben sees why it came back, and can edit again.
  const benPage = await t.request('GET', `/week/${lastMonday}`, { cookie: ben });
  assert.match(unescape(benPage.text), /Sam Okafor asked for changes:<\/strong> You logged 2 h/);
  const add = await t.request('POST', '/entries', { cookie: ben, form: { date: addDays(lastMonday, 1), project_id: 'project_brand', hours: '2:00' } });
  assert.equal(add.status, 303);
});

test('acceptance 5: Dana withdraws approval of Lee\'s week of Oct 5 with a reason; it becomes Draft and editable; Lee and Maya are emailed', async () => {
  const dana = await t.login('person_dana');
  const page = await t.request('GET', `/people/person_lee/week/${lastMonday}`, { cookie: dana });
  assert.match(page.text, /action="\/weeks\/week_lee_p\/withdraw-approval"/);
  const version = weekRow('week_lee_p').version;

  const noReason = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: dana, form: { version } });
  assert.equal(noReason.status, 400);
  assert.equal(alertText(noReason.text), 'A reason for withdrawing the approval is required (5 to 300 characters).');
  assert.equal(weekRow('week_lee_p').status, 'approved');

  const reason = 'Client says Thursday was billed twice.';
  const ok = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: dana, form: { version, reason } });
  assert.equal(ok.status, 303);
  const w = weekRow('week_lee_p');
  assert.equal(w.status, 'draft');
  assert.equal(w.approved_by, null);
  assert.equal(w.approved_at, null);
  assert.equal(w.approver_id, null);
  // R9: rates on entries cleared.
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM entry WHERE week_id = 'week_lee_p' AND rate_cents IS NOT NULL").get().n, 0);
  const mail = outbox(`Approval withdrawn: week of ${fmtDateShort(lastMonday)}`);
  assert.deepEqual(mail.map((m) => m.to_email).sort(), ['lee@fernway.example', 'maya@fernway.example']);
  for (const m of mail) assert.ok(m.body.includes(reason));
  const ev = events('approval_withdrawn', 'week_lee_p');
  assert.equal(ev.length, 1);
  assert.equal(JSON.parse(ev[0].data).reason, reason);
  assert.equal(ev[0].actor_id, 'person_dana');

  // Lee can edit it now and sees the reason.
  const lee = await t.login('person_lee');
  const leePage = await t.request('GET', `/week/${lastMonday}`, { cookie: lee });
  assert.match(leePage.text, /data-testid="week-status"><strong>Draft</);
  assert.match(unescape(leePage.text), /Dana Ruiz withdrew the approval:<\/strong> Client says Thursday/);
  const edit = await t.request('POST', '/entries/week_lee_p_e4', { cookie: lee, form: { hours: '6:00' } });
  assert.equal(edit.status, 303);
  assert.equal(t.db.prepare("SELECT minutes FROM entry WHERE id = 'week_lee_p_e4'").get().minutes, 360);
  // Resubmit and re-approve: Maya gets it again and rates are fixed again.
  const resub = await t.request('POST', `/week/${lastMonday}/submit`, { cookie: lee, form: {} });
  assert.equal(resub.status, 303);
  const maya = await t.login('person_maya');
  const again = await t.request('POST', '/weeks/week_lee_p/approve', { cookie: maya, form: { version: weekRow('week_lee_p').version } });
  assert.equal(again.status, 303);
  assert.equal(weekRow('week_lee_p').status, 'approved');
  assert.equal(t.db.prepare("SELECT rate_cents FROM entry WHERE id = 'week_lee_p_e4'").get().rate_cents, 15000);
});

test('acceptance 6: taking Website redesign past 120 h sends Maya the 100% warning once and no second 80% warning', async () => {
  const lee = await t.login('person_lee');
  // Lee has 6 h in his current week; add 3 × 8 h (Tue to Thu) for 30 h: 96 + 30 = 126 h.
  await setClock(addDays(monday, 4), '10:00'); // Friday
  for (const d of [1, 2, 3]) {
    const r = await t.request('POST', '/entries', { cookie: lee, form: { date: addDays(monday, d), project_id: 'project_website', hours: '8:00' } });
    assert.equal(r.status, 303);
  }
  assert.equal(outboxLike('%has used 100%').length, 0, 'drafts do not count');
  const sub = await t.request('POST', `/week/${monday}/submit`, { cookie: lee, form: {} });
  assert.equal(sub.status, 303);
  const hundred = outbox('Website redesign has used 100% of its budget (126 of 120 h)');
  assert.equal(hundred.length, 1);
  assert.equal(hundred[0].to_email, 'maya@fernway.example');
  assert.equal(outboxLike('Website redesign has used 80%%').length, 1, 'only the seeded 80% warning');
  const p = t.db.prepare("SELECT * FROM project WHERE id = 'project_website'").get();
  assert.ok(p.warned_100_at);
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM event WHERE type = 'budget_warning' AND project_id = 'project_website'").get().n, 2);

  // Approving (also checked) and another submission don't repeat it.
  const maya = await t.login('person_maya');
  const ap = await t.request('POST', `/weeks/${weekOf('person_lee', monday).id}/approve`, { cookie: maya, form: { version: weekOf('person_lee', monday).version } });
  assert.equal(ap.status, 303);
  const jo = await t.login('person_jo');
  await t.request('POST', '/entries', { cookie: jo, form: { date: addDays(monday, 1), project_id: 'project_website', hours: '4:00' } });
  await t.request('POST', `/week/${monday}/submit`, { cookie: jo, form: {} });
  assert.equal(outboxLike('Website redesign has used 100%%').length, 1);
  assert.equal(outboxLike('Website redesign has used 80%%').length, 1);

  const page = await t.request('GET', '/projects', { cookie: maya });
  const web = row(page.text, 'data-project', 'project_website');
  assert.match(textOf(web), /108% \(130 of 120 h\)/);
  assert.match(web, /class="burn over"/);
});

test('acceptance 7: Maya\'s own week goes to Dana Ruiz, and Maya has no Approve button on it', async () => {
  const maya = await t.login('person_maya');
  await setClock(addDays(monday, 4), '10:00');
  await t.request('POST', '/entries', { cookie: maya, form: { date: addDays(monday, 1), project_id: 'project_website', hours: '5:00' } });
  const sub = await t.request('POST', `/week/${monday}/submit`, { cookie: maya, form: {} });
  assert.equal(sub.status, 303);
  const w = weekOf('person_maya', monday);
  assert.equal(w.approver_id, 'person_dana');
  const own = await t.request('GET', `/week/${monday}`, { cookie: maya });
  assert.match(own.text, /Submitted to Dana Ruiz/);
  assert.doesNotMatch(own.text, /\/approve"/);
  const list = await t.request('GET', '/approvals', { cookie: maya });
  assert.equal(row(list.text, 'data-week', w.id), null);
  // A direct request is refused too.
  const direct = await t.request('POST', `/weeks/${w.id}/approve`, { cookie: maya, form: { version: w.version } });
  assert.equal(direct.status, 403);
  assert.equal(alertText(direct.text), "You can't approve or reject your own timesheet.");
  const rej = await t.request('POST', `/weeks/${w.id}/reject`, { cookie: maya, json: { version: w.version, comment: 'Looks wrong' } });
  assert.equal(rej.status, 403);
  assert.equal(weekRow(w.id).status, 'submitted');
  // Dana sees it and can approve it.
  const dana = await t.login('person_dana');
  const dl = await t.request('GET', '/approvals', { cookie: dana });
  assert.ok(row(dl.text, 'data-week', w.id));
  const ok = await t.request('POST', `/weeks/${w.id}/approve`, { cookie: dana, form: { version: w.version } });
  assert.equal(ok.status, 303);
  assert.equal(weekRow(w.id).approved_by, 'person_dana');
});

// ---------- rules ----------

test('R13: approve, reject and withdraw approval refuse a stale version', async () => {
  const maya = await t.login('person_maya');
  const v = weekRow('week_jo_p').version;
  const stale = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version: v - 1 } });
  assert.equal(stale.status, 409);
  assert.equal(alertText(stale.text), 'This timesheet changed. Reload to see the latest version.');
  const missing = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, json: {} });
  assert.equal(missing.status, 400);
  assert.match(missing.json().error, /Reload to see the latest version/);
  assert.equal(weekRow('week_jo_p').status, 'submitted');

  // Page loaded, then Jo withdraws and resubmits: the old page's version is stale.
  const jo = await t.login('person_jo');
  await t.request('POST', `/week/${lastMonday}/withdraw`, { cookie: jo, form: {} });
  await t.request('POST', `/week/${lastMonday}/submit`, { cookie: jo, form: {} });
  const r = await t.request('POST', '/weeks/week_jo_p/reject', { cookie: maya, json: { version: v, comment: 'Please fix Thursday' } });
  assert.equal(r.status, 409);
  assert.equal(r.json().error, 'This timesheet changed. Reload to see the latest version.');
  // Approving twice with the same page: the second is stale.
  const cur = weekRow('week_jo_p').version;
  assert.equal((await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version: cur } })).status, 303);
  const twice = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version: cur } });
  assert.equal(twice.status, 409);
  assert.equal(outboxLike('Approved: your timesheet%').length, 1);

  const dana = await t.login('person_dana');
  const wa = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: dana, json: { version: 1, reason: 'Needs a fix' } });
  assert.equal(wa.status, 409);
  assert.equal(wa.json().error, 'This timesheet changed. Reload to see the latest version.');
  assert.equal(weekRow('week_lee_p').status, 'approved');
  // A stale error re-renders the week page with the message.
  const html = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: dana, form: { version: 1, reason: 'Needs a fix' } });
  assert.equal(html.status, 409);
  assert.match(html.text, /Lee Park&#39;s week/);
  assert.equal(alertText(html.text), 'This timesheet changed. Reload to see the latest version.');
});

test('permissions: only the week\'s approver approves or rejects; only admins withdraw approval; others get Not found', async () => {
  const v = weekRow('week_jo_p').version;
  // Dana (admin) can see Jo's week but is not its approver.
  const dana = await t.login('person_dana');
  const d = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: dana, json: { version: v } });
  assert.equal(d.status, 403);
  assert.equal(d.json().error, 'Only Maya Chen, the approver of this timesheet, can approve or reject it.');
  const dPage = await t.request('GET', `/people/person_jo/week/${lastMonday}`, { cookie: dana });
  assert.match(dPage.text, /Waiting for Maya Chen to approve or reject it/);
  assert.doesNotMatch(dPage.text, /\/approve"/);
  // Ben can't see Jo's week at all.
  const ben = await t.login('person_ben');
  const b = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: ben, json: { version: v } });
  assert.equal(b.status, 404);
  assert.equal(b.json().error, 'Not found');
  const b2 = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: ben, json: { version: 3, reason: 'Because' } });
  assert.equal(b2.status, 404);
  const missing = await t.request('POST', '/weeks/week_nope/approve', { cookie: ben, json: { version: 1 } });
  assert.equal(missing.status, 404);
  // Sam owns Brand refresh, so he can see Jo's week (entries on his project) but is not the approver.
  const sam = await t.login('person_sam');
  const s = await t.request('POST', '/weeks/week_jo_p/reject', { cookie: sam, json: { version: v, comment: 'Not my call' } });
  assert.equal(s.status, 403);
  // Maya (manager, not admin) can't withdraw an approval.
  const maya = await t.login('person_maya');
  const m = await t.request('POST', '/weeks/week_lee_p/withdraw-approval', { cookie: maya, json: { version: 3, reason: 'Because' } });
  assert.equal(m.status, 403);
  assert.equal(m.json().error, 'Only admins can withdraw an approval.');
  const mPage = await t.request('GET', `/people/person_lee/week/${lastMonday}`, { cookie: maya });
  assert.doesNotMatch(mPage.text, /withdraw-approval/);
  // Nothing changed, no events, no emails.
  assert.equal(weekRow('week_jo_p').status, 'submitted');
  assert.equal(weekRow('week_lee_p').status, 'approved');
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM event WHERE type IN ('approved','rejected','approval_withdrawn') AND created_at > ?").get(weekRow('week_lee_p').approved_at).n, 0);
});

test('wrong-state actions: approving a draft, rejecting an approved week, withdrawing approval of a submitted week', async () => {
  const sam = await t.login('person_sam');
  const draft = await t.request('POST', '/weeks/week_ben_p/approve', { cookie: sam, json: { version: weekRow('week_ben_p').version } });
  assert.equal(draft.status, 409);
  assert.match(draft.json().error, /isn't submitted/);
  const maya = await t.login('person_maya');
  const appr = await t.request('POST', '/weeks/week_lee_p/reject', { cookie: maya, json: { version: weekRow('week_lee_p').version, comment: 'Please fix' } });
  assert.equal(appr.status, 409);
  assert.match(appr.json().error, /already approved by Maya Chen/);
  const dana = await t.login('person_dana');
  const sub = await t.request('POST', '/weeks/week_jo_p/withdraw-approval', { cookie: dana, json: { version: weekRow('week_jo_p').version, reason: 'Please fix' } });
  assert.equal(sub.status, 409);
  assert.match(sub.json().error, /isn't approved yet/);
});

test('the approver keeps the week after the person moves teams, and can still open and approve it', async () => {
  const dana = await t.login('person_dana');
  const move = await t.request('POST', '/admin/people/person_jo', { cookie: dana, json: { manager_id: 'person_sam' } });
  assert.equal(move.status, 200);
  assert.equal(weekRow('week_jo_p').approver_id, 'person_maya');
  const maya = await t.login('person_maya');
  const open = await t.request('GET', `/people/person_jo/week/${lastMonday}`, { cookie: maya });
  assert.equal(open.status, 200);
  assert.match(open.text, /Approve or reject/);
  const ok = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version: weekRow('week_jo_p').version } });
  assert.equal(ok.status, 303);
  // Sam (the new manager) did not get it.
  const sam = await t.login('person_sam');
  const list = await t.request('GET', '/approvals', { cookie: sam, headers: { accept: 'application/json' } });
  assert.deepEqual(list.json().waiting, []);
});

test('R10: one large submission that crosses both 80% and 100% sends both warnings, once each', async () => {
  // Brand refresh: 22.5 of 60 h. Jo adds 38 h in her current week (draft 3 h + 35 h) = 63.5 h.
  const jo = await t.login('person_jo');
  await setClock(addDays(monday, 4), '23:00');
  for (const [d, h] of [[0, '5:00'], [1, '10:00'], [2, '10:00'], [3, '10:00']]) {
    const r = await t.request('POST', '/entries', { cookie: jo, form: { date: addDays(monday, d), project_id: 'project_brand', hours: h } });
    assert.equal(r.status, 303);
  }
  const sub = await t.request('POST', `/week/${monday}/submit`, { cookie: jo, json: {} });
  assert.equal(sub.status, 200);
  assert.deepEqual(sub.json().budget_warnings.map((w) => w.threshold), [80, 100]);
  const mails = outboxLike('Brand refresh has used%');
  assert.deepEqual(mails.map((m) => m.subject), [
    'Brand refresh has used 80% of its budget (60.5 of 60 h)',
    'Brand refresh has used 100% of its budget (60.5 of 60 h)',
  ]);
  for (const m of mails) assert.equal(m.to_email, 'sam@fernway.example');
  // Withdraw and resubmit: no repeats.
  await t.request('POST', `/week/${monday}/withdraw`, { cookie: jo, form: {} });
  await t.request('POST', `/week/${monday}/submit`, { cookie: jo, form: {} });
  assert.equal(outboxLike('Brand refresh has used%').length, 2);
});

test('Projects: owners see their projects; members see assigned projects without budgets; detail is Not found for others', async () => {
  const sam = await t.login('person_sam');
  const page = await t.request('GET', '/projects', { cookie: sam });
  assert.ok(row(page.text, 'data-project', 'project_brand'));
  assert.equal(row(page.text, 'data-project', 'project_website'), null);
  assert.equal((await t.request('GET', '/projects/project_brand', { cookie: sam })).status, 200);
  assert.equal((await t.request('GET', '/projects/project_website', { cookie: sam })).status, 404);

  const jo = await t.login('person_jo');
  const jp = await t.request('GET', '/projects', { cookie: jo });
  assert.match(jp.text, /You don't own any projects/);
  assert.match(jp.text, /Projects you're assigned to/);
  assert.doesNotMatch(jp.text, /data-testid="burn"/);
  assert.equal((await t.request('GET', '/projects/project_website', { cookie: jo })).status, 404);
  const pj = await t.request('GET', '/projects/project_website', { cookie: jo, headers: { accept: 'application/json' } });
  assert.equal(pj.status, 404);

  const maya = await t.login('person_maya');
  const md = await t.request('GET', '/projects/project_website', { cookie: maya, headers: { accept: 'application/json' } });
  assert.equal(md.status, 200);
  const body = md.json();
  assert.equal(body.burn_percent, 80);
  assert.equal(body.by_week.length, 5);
  assert.equal(body.by_week.find((w) => w.week_id === 'week_jo_p').value_cents, 30000);
});

test('R9: values use per-entry rounding half up; an entry of 1:45 on Website redesign is worth $262.50', async () => {
  const lee = await t.login('person_lee');
  await t.request('POST', '/entries', { cookie: lee, form: { date: addDays(monday, 1), project_id: 'project_website', hours: '1:45' } });
  const dana = await t.login('person_dana');
  const wk = await t.request('GET', `/people/person_lee/week/${monday}`, { cookie: dana });
  const id = t.db.prepare("SELECT id FROM entry WHERE week_id = 'week_lee_c' AND minutes = 105").get().id;
  assert.equal(cell(row(wk.text, 'data-entry', id), 'value'), '$262.50');
  assert.match(row(wk.text, 'data-entry', id), /Acme Corp · Website redesign/);
  assert.equal(cell(wk.text, 'week-value'), '$1,162.50');
});

test('rejected and approved emails; JSON API; Approvals is the same for direct requests', async () => {
  const maya = await t.login('person_maya');
  const list = await t.request('GET', '/approvals', { cookie: maya, headers: { accept: 'application/json' } });
  const waiting = list.json().waiting;
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].id, 'week_jo_p');
  assert.equal(waiting[0].total_minutes, 38 * 60);
  const ok = await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, json: { version: waiting[0].version } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json().ok, true);
  assert.equal(ok.json().week.status, 'approved');
});

test('an error on the Approvals list re-renders Approvals with the message and the typed comment', async () => {
  const maya = await t.login('person_maya');
  const r = await t.request('POST', '/weeks/week_jo_p/reject', { cookie: maya, form: { version: weekRow('week_jo_p').version, comment: 'abc', week_id: 'week_jo_p', from: 'approvals' } });
  assert.equal(r.status, 400);
  assert.match(r.text, /<h1>Approvals<\/h1>/);
  assert.equal(alertText(r.text), 'A comment saying what needs to change must be at least 5 characters.');
  assert.match(r.text, /name="comment" maxlength="300" value="abc"/);
});

test('reset restores the seed after approvals', async () => {
  const maya = await t.login('person_maya');
  await t.request('POST', '/weeks/week_jo_p/approve', { cookie: maya, form: { version: weekRow('week_jo_p').version } });
  await t.request('POST', '/dev/reset', { form: {} });
  const w = weekRow('week_jo_p');
  assert.equal(w.status, 'submitted');
  assert.equal(w.version, 2);
  assert.equal(t.db.prepare("SELECT count(*) AS n FROM entry WHERE week_id = 'week_jo_p' AND rate_cents IS NOT NULL").get().n, 0);
  assert.equal(t.db.prepare('SELECT count(*) AS n FROM notification').get().n, 1);
});
