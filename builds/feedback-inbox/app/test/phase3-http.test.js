// Phase 3 acceptance checks (section 15), run in order on the same data from a fresh seed, through the real server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, browser, flash, unescape } from './http-helpers.js';

let app;
let b;
before(async () => {
  app = await start();
  b = browser(app.base);
  await b.signInAs('dana@northwind.example');
  await b.post('/dev/reset', { json: {} });
});
after(() => app.server.close());

const id = (table, name) => app.db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name)?.id;
const personId = (name) => id('person', name);

// Rows of the Themes table: [{ name, evidence, accounts, mrr, votes, status }].
function themeRows(html) {
  return html.split('<tr data-theme-row=').slice(1).map((chunk) => {
    const one = (re) => { const m = chunk.match(re); return m ? unescape(m[1].trim()) : null; };
    return {
      name: one(/data-theme-name>([^<]+)</),
      evidence: Number(one(/data-evidence>([^<]+)</)),
      accounts: Number(one(/data-accounts>([^<]+)</)),
      mrr: one(/data-theme-mrr>([^<]+)</),
      votes: Number(one(/data-votes>([^<]+)</)),
      status: one(/data-status="[^"]+">([^<]+)</),
    };
  });
}
// Theme names in each roadmap lane.
function lanes(html) {
  const out = {};
  for (const chunk of html.split('<section class="lane" data-lane="').slice(1)) {
    const lane = chunk.slice(0, chunk.indexOf('"'));
    const body = chunk.slice(0, chunk.indexOf('</section>'));
    out[lane] = [...body.matchAll(/data-roadmap-theme="([^"]+)"/g)].map((m) => unescape(m[1]));
    if (!out[lane].length) assert.match(body, /Nothing here yet\./);
  }
  return out;
}
const historyNotes = (html) => [...html.matchAll(/data-history-note>([^<]*)</g)].map((m) => unescape(m[1]));
const metric = (html, key) => unescape(html.match(new RegExp(`<div class="stat" data-${key}>([^<]+)<`))[1]);

test('1. Themes sorted by Evidence: Single sign-on (2), CSV export (1), Slack alerts (1); SSO is 1 account, $2,400, 2 votes', async () => {
  const page = await b.get('/themes?sort=evidence');
  assert.equal(page.status, 200);
  const rows = themeRows(page.text);
  assert.deepEqual(rows.map((r) => [r.name, r.evidence]), [['Single sign-on', 2], ['CSV export', 1], ['Slack alerts', 1]]);
  assert.deepEqual(rows[0], { name: 'Single sign-on', evidence: 2, accounts: 1, mrr: '$2,400', votes: 2, status: 'Planned' });
  assert.equal(rows[1].status, 'Shipped');
  assert.equal(rows[2].status, null, 'Slack alerts is not promoted');
  assert.match(page.text, /MRR counts each account once per theme\. Accounts can appear in several themes\./);
  assert.match(page.text, /New theme/);
  // Default sort is Evidence; MRR and Votes orders match section 6.
  assert.deepEqual(themeRows((await b.get('/themes')).text).map((r) => r.name), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.deepEqual(themeRows((await b.get('/themes?sort=mrr')).text).map((r) => r.name), ['Single sign-on', 'CSV export', 'Slack alerts']);
  assert.deepEqual(themeRows((await b.get('/themes?sort=votes')).text).map((r) => r.name), ['Single sign-on', 'CSV export', 'Slack alerts']);
  // The Theme screen shows the same metrics, the quotes with account and sender, and the votes.
  const sso = await b.get(`/themes/${id('theme', 'Single sign-on')}`);
  assert.equal(sso.status, 200);
  assert.deepEqual(['evidence', 'accounts', 'theme-mrr', 'votes'].map((k) => metric(sso.text, k)), ['2', '1', '$2,400', '2']);
  assert.match(sso.text, /We need SSO before we can roll this out to the whole company\./);
  assert.match(sso.text, /Tom Becker/);
  assert.match(sso.text, /data-vote="Harbor Studio"/);
  assert.deepEqual(historyNotes(sso.text), ['Promoted to the roadmap', 'Scheduled for this quarter']);
  // JSON is the same server computation.
  const json = (await b.get('/themes?sort=evidence', { accept: 'application/json' })).json();
  assert.deepEqual(json.themes.map((t) => [t.name, t.evidence, t.accounts, t.mrr_cents, t.votes])[0], ['Single sign-on', 2, 1, 240000, 2]);
});

test('2. Another vote for Harbor Studio on Single sign-on is refused; MRR stays $2,400', async () => {
  const sso = id('theme', 'Single sign-on');
  const page = await b.submit(`/themes/${sso}/votes`, { customer_id: id('customer', 'Harbor Studio'), back: `/themes/${sso}` });
  assert.deepEqual(flash(page.text), { type: 'err', message: 'Harbor Studio has already voted for Single sign-on.' });
  assert.equal(metric(page.text, 'theme-mrr'), '$2,400');
  assert.equal(metric(page.text, 'votes'), '2');
  const api = await b.post(`/themes/${sso}/votes`, { json: { customer_id: id('customer', 'Harbor Studio') } });
  assert.equal(api.status, 409);
  assert.equal(api.json().error, 'Harbor Studio has already voted for Single sign-on.');
});

test('3. Moving Tom Becker\'s call to Slack alerts: Slack alerts 2 pieces and $2,549; Single sign-on keeps $2,400', async () => {
  const tom = app.db.prepare("SELECT id, theme_id FROM feedback WHERE from_name = 'Tom Becker'").get();
  const sso = id('theme', 'Single sign-on');
  const page = await b.submit(`/feedback/${tom.id}/link`, {
    theme_id: id('theme', 'Slack alerts'), new_theme_name: '', expected_theme_id: tom.theme_id, back: `/themes/${sso}`,
  });
  assert.equal(flash(page.text).type, 'ok');
  assert.equal(metric(page.text, 'theme-mrr'), '$2,400');
  assert.equal(metric(page.text, 'evidence'), '1');
  const rows = themeRows((await b.get('/themes?sort=mrr')).text);
  const slack = rows.find((r) => r.name === 'Slack alerts');
  assert.deepEqual([slack.evidence, slack.accounts, slack.mrr], [2, 2, '$2,549']);
  assert.equal(rows[0].name, 'Slack alerts', 'now highest by MRR');
  assert.equal(rows.find((r) => r.name === 'Single sign-on').mrr, '$2,400');
});

test('4. Dana: promoting Slack alerts without an owner is refused; with Maya it lands in Under review and Maya is emailed', async () => {
  const slack = id('theme', 'Slack alerts');
  const refused = await b.submit(`/themes/${slack}/promote`, { owner_id: '', back: `/themes/${slack}` });
  assert.equal(flash(refused.text).type, 'err');
  assert.match(flash(refused.text).message, /Choose an owner/);
  assert.match(refused.text, /Promote to the roadmap/);
  const ok = await b.submit(`/themes/${slack}/promote`, { owner_id: personId('Maya Chen'), back: `/themes/${slack}` });
  assert.equal(flash(ok.text).type, 'ok');
  assert.match(ok.text, /data-owner>Maya Chen</);
  assert.deepEqual(historyNotes(ok.text), ['Promoted to the roadmap']);
  const road = await b.get('/roadmap');
  assert.equal(road.status, 200);
  assert.deepEqual(lanes(road.text), {
    under_review: ['Slack alerts'], planned: ['Single sign-on'], in_progress: [], shipped: ['CSV export'], not_planned: [],
  });
  const mail = app.db.prepare("SELECT * FROM notification WHERE subject = 'You own Slack alerts on the roadmap'").all();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'maya@northwind.example');
  assert.equal(mail[0].status, 'logged');
});

test('5. "Dark mode" with only a vote from Ridgeway cannot be promoted', async () => {
  const created = await b.post('/themes', { form: { name: 'Dark mode', description: '' } });
  assert.equal(created.status, 303);
  const dark = id('theme', 'Dark mode');
  assert.equal(created.location, `/themes/${dark}`);
  const voted = await b.submit(`/themes/${dark}/votes`, { customer_id: id('customer', 'Ridgeway'), back: `/themes/${dark}` });
  assert.equal(flash(voted.text).type, 'ok');
  assert.equal(metric(voted.text, 'votes'), '1');
  const refused = await b.submit(`/themes/${dark}/promote`, { owner_id: personId('Maya Chen'), back: `/themes/${dark}` });
  assert.deepEqual(flash(refused.text), { type: 'err', message: 'Link at least one piece of feedback before promoting this theme.' });
  assert.equal(app.db.prepare('SELECT status FROM theme WHERE id = ?').get(dark).status, null);
  // A duplicate name from the New theme button is refused (R5) and the page says why.
  const dup = await b.post('/themes', { form: { name: 'dark MODE ' } });
  assert.equal(dup.status, 409);
  assert.match(dup.text, /A theme called Dark mode already exists\./);
});

test('6. Jo cannot change Single sign-on\'s status; Sam needs a note; "Work started" moves it to In progress', async () => {
  const sso = id('theme', 'Single sign-on');
  await b.signInAs('jo@northwind.example');
  const jo = await b.get(`/themes/${sso}`);
  assert.doesNotMatch(jo.text, /data-action="change-status"/, 'Jo is not offered the form');
  assert.match(jo.text, /Only Sam Okafor \(the owner\) or an admin can change the status or owner\./);
  const joTry = await b.submit(`/themes/${sso}/status`, { status: 'in_progress', note: 'Work started', back: `/themes/${sso}` });
  assert.equal(flash(joTry.text).type, 'err');
  assert.match(flash(joTry.text).message, /Only Sam Okafor \(the owner\) or an admin/);
  const joApi = await b.post(`/themes/${sso}/status`, { json: { status: 'in_progress', note: 'Work started' } });
  assert.equal(joApi.status, 403);

  await b.signInAs('sam@northwind.example');
  const samPage = await b.get(`/themes/${sso}`);
  assert.match(samPage.text, /data-action="change-status"/);
  const noNote = await b.submit(`/themes/${sso}/status`, { status: 'in_progress', note: '', expected_status: 'planned', back: `/themes/${sso}` });
  assert.equal(flash(noNote.text).type, 'err');
  assert.match(flash(noNote.text).message, /note/);
  assert.equal(app.db.prepare('SELECT status FROM theme WHERE id = ?').get(sso).status, 'planned');

  const before = (await b.get('/roadmap')).text;
  assert.deepEqual(lanes(before).planned, ['Single sign-on']);
  const ok = await b.submit(`/themes/${sso}/status`, { status: 'in_progress', note: 'Work started', expected_status: 'planned', back: `/themes/${sso}` });
  assert.equal(flash(ok.text).type, 'ok');
  assert.deepEqual(historyNotes(ok.text), ['Promoted to the roadmap', 'Scheduled for this quarter', 'Work started']);
  const after = lanes((await b.get('/roadmap')).text);
  assert.deepEqual(after.planned, []);
  assert.deepEqual(after.in_progress, ['Single sign-on']);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM notification WHERE kind = 'theme_status'").get().n, 0, 'Sam is the owner: no email');
});

test('7. Dana moving Single sign-on to Planned emails Sam "Single sign-on is now Planned"', async () => {
  const sso = id('theme', 'Single sign-on');
  await b.signInAs('dana@northwind.example');
  const ok = await b.submit(`/themes/${sso}/status`, { status: 'planned', note: 'Waiting for the Okta contract', expected_status: 'in_progress', back: `/themes/${sso}` });
  assert.equal(flash(ok.text).type, 'ok');
  const mail = app.db.prepare("SELECT * FROM notification WHERE kind = 'theme_status'").all();
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to_email, 'sam@northwind.example');
  assert.equal(mail[0].subject, 'Single sign-on is now Planned');
  assert.match(mail[0].body, /Waiting for the Okta contract/);
  // Asking for the same status again is refused with R8's message.
  const again = await b.submit(`/themes/${sso}/status`, { status: 'planned', note: 'Still waiting', back: `/themes/${sso}` });
  assert.deepEqual(flash(again.text), { type: 'err', message: 'Single sign-on is already Planned.' });
});

test('owner change through the Theme screen emails the new owner; Activity shows the theme events', async () => {
  const sso = id('theme', 'Single sign-on');
  const ok = await b.submit(`/themes/${sso}/owner`, { owner_id: personId('Jo Park'), back: `/themes/${sso}` });
  assert.equal(flash(ok.text).message, 'Jo Park now owns Single sign-on.');
  assert.match(ok.text, /data-owner>Jo Park</);
  const mail = app.db.prepare("SELECT * FROM notification WHERE subject = 'You own Single sign-on on the roadmap'").all();
  assert.deepEqual(mail.map((m) => m.to_email), ['jo@northwind.example']);
  const activity = await b.get(`/activity?theme=${sso}`);
  assert.match(activity.text, /made Jo Park the owner of Single sign-on/);
  assert.match(activity.text, /moved Single sign-on from In progress to Planned/);
});

test('removing a vote through the Theme screen', async () => {
  const dark = id('theme', 'Dark mode');
  const page = await b.submit(`/themes/${dark}/votes/${id('customer', 'Ridgeway')}/remove`, { back: `/themes/${dark}` });
  assert.equal(flash(page.text).message, "Removed Ridgeway's vote for Dark mode.");
  assert.equal(metric(page.text, 'votes'), '0');
});

test('screens: phone viewport, nav links, roadmap empty lanes, escaping, 404 and signed-out refusals', async () => {
  await b.post('/dev/reset', { json: {} });
  const road = await b.get('/roadmap');
  assert.match(road.text, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(road.text, /@media \(max-width:900px\)\{\.lanes\{grid-template-columns:1fr\}\}/, 'lanes stack on a phone');
  assert.equal((road.text.match(/Nothing here yet\./g) || []).length, 3);
  assert.match(road.text, /href="\/themes"[^>]*>Themes</);
  assert.match(road.text, /href="\/roadmap"[^>]*>Roadmap</);

  const evil = await b.post('/themes', { form: { name: '<script>x</script>', description: '<b>bold</b>' } });
  assert.equal(evil.status, 303);
  const shown = await b.get(evil.location);
  assert.doesNotMatch(shown.text, /<script>x<\/script>/);
  assert.match(shown.text, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(shown.text, /&lt;b&gt;bold&lt;\/b&gt;/);

  assert.equal((await b.get('/themes/thm_missing')).status, 404);
  const anon = browser(app.base);
  assert.equal((await anon.get('/themes')).status, 303);
  assert.equal((await anon.get('/roadmap')).status, 303);
  const anonVote = await anon.post(`/themes/${id('theme', 'Slack alerts')}/votes`, { form: { customer_id: id('customer', 'Ridgeway') } });
  assert.equal(anonVote.status, 401);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM vote').get().n, 2);
});
