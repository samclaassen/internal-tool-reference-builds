'use strict';
// End-to-end tests against a real server and a real SQLite file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

function text(html) {
  return html.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');
}

async function start(dev = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okr-test-'));
  const app = createApp({ dbPath: path.join(dir, 'okr.db'), dev, sessionSecret: 'test-secret' });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = () => new Promise((r) => app.server.close(() => { app.db.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); }));
  return { app, base, stop };
}

function client(base) {
  const jar = {};
  async function req(method, p, form) {
    const headers = { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (v === '' || /Max-Age=0/.test(c)) delete jar[k]; else jar[k] = v;
    }
    const html = await res.text();
    return { status: res.status, location: res.headers.get('location'), html, text: text(html) };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, form = {}) => req('POST', p, form),
    signInAs: (id) => req('POST', '/dev/sign-in-as', { person_id: id }),
  };
}

/** The text of one objective card on the home page. */
function card(pageHtml, objId) {
  const m = new RegExp(`<article class="card objective" aria-labelledby="obj-${objId}">([\\s\\S]*?)</article>`).exec(pageHtml);
  return m ? text(m[1]) : '';
}
function krRow(pageHtml, krId) {
  const m = new RegExp(`<tr data-kr="${krId}">([\\s\\S]*?)</tr>`).exec(pageHtml);
  return m ? text(m[1]) : '';
}

test('Phase 1 acceptance checks (development mode)', async (t) => {
  const { base, stop, app } = await start(true);
  t.after(stop);
  const mia = client(base), nora = client(base), anon = client(base);

  await t.test('signed-out visitors are sent to sign in, and unknown emails are refused', async () => {
    const r = await anon.get('/');
    assert.equal(r.status, 303);
    assert.equal(r.location, '/signin');
    const s = await anon.post('/signin', { email: 'stranger@example.com' });
    assert.equal(s.status, 403);
    assert.match(s.text, /Ask an admin to add you\./);
    const ok = await anon.post('/signin', { email: 'Mia@Fernway.example' });
    assert.equal(ok.status, 303);
    assert.match((await anon.get('/')).text, /Signed in as Mia Chen/);
  });

  await t.test('OKRs page shows Day 15 of 92 and company objectives at 14% and 35%', async () => {
    await nora.signInAs('person_nora');
    const r = await nora.get('/');
    assert.equal(r.status, 200);
    assert.match(r.text, /Day 15 of 92/);
    const grow = card(r.html, 'obj_revenue');
    assert.match(grow, /Grow revenue from self-serve customers/);
    assert.match(grow, /14%/);
    assert.match(grow, /Increase trial-to-paid conversion/);
    assert.match(grow, /Grow self-serve MRR/);
    const keep = card(r.html, 'obj_retention');
    assert.match(keep, /35%/);
    assert.match(keep, /Reduce monthly logo churn/);
    assert.match(keep, /Raise NPS/);
  });

  await t.test('team objectives show progress and the company objective they support', async () => {
    const r = await nora.get('/');
    const partners = card(r.html, 'obj_partners');
    assert.match(partners, /Build a partner channel/);
    assert.match(partners, /15%/);
    assert.match(partners, /Supports: Grow revenue from self-serve customers/);
    const trial = card(r.html, 'obj_trial');
    assert.match(trial, /70%/);
    assert.match(trial, /Supports: Grow revenue from self-serve customers/);
    const faster = card(r.html, 'obj_support');
    assert.match(faster, /69%/);
    assert.match(faster, /Supports: Keep customers longer/);
  });

  await t.test('key results show progress, pace, confidence, owner and last check-in', async () => {
    const r = await nora.get('/');
    const response = krRow(r.html, 'kr_support_1');
    assert.match(response, /38%/);
    assert.match(response, /Ahead/);
    const mrr = krRow(r.html, 'kr_revenue_2');
    assert.match(mrr, /3%/);
    assert.match(mrr, /Behind/);
    assert.match(mrr, /At risk/);
    assert.match(mrr, /Ben Ortiz/);
    assert.match(mrr, /2 days ago/);
    const articles = krRow(r.html, 'kr_support_2');
    assert.match(articles, /100%/);
    assert.match(articles, /Done/);
    assert.match(articles, /8 days ago/);
    const page = krRow(r.html, 'kr_partners_2');
    assert.match(page, /0%/);
    assert.match(page, /No pace/);
    assert.doesNotMatch(page, /Ahead|Behind|On pace|Done/);
    assert.match(page, /9 days ago/);
  });

  await t.test('signed in as Mia there is no edit control and direct edits are refused', async () => {
    await mia.signInAs('person_mia');
    const home = await mia.get('/');
    assert.doesNotMatch(home.html, /Edit objective/);
    assert.doesNotMatch(home.html, /New company objective/);
    assert.equal((await mia.get('/objectives/obj_revenue/edit')).status, 403);
    assert.equal((await mia.get('/objectives/obj_trial/edit')).status, 403);
    const direct = await mia.post('/objectives/obj_revenue', { title: 'Hacked', owner_id: 'person_nora' });
    assert.equal(direct.status, 403);
    assert.match(direct.text, /permission/);
    assert.equal((await mia.post('/objectives/obj_trial', { title: 'Hacked', owner_id: 'person_priya' })).status, 403);
    assert.equal((await mia.post('/objectives/obj_trial/key-results', { title: 'x', owner_id: 'person_mia', metric: 'number', direction: 'increase', start: '0', target: '1' })).status, 403);
    assert.equal((await mia.post('/key-results/kr_trial_1', { title: 'x' })).status, 403);
    assert.equal((await mia.post('/key-results/kr_trial_1/delete')).status, 403);
    assert.equal((await mia.post('/objectives/obj_trial/delete')).status, 403);
    assert.equal((await mia.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'company', title: 'Mine', owner_id: 'person_mia' })).status, 403);
    assert.equal((await mia.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'team', team_id: 'team_sales', title: 'Mine', owner_id: 'person_mia' })).status, 403);
    assert.equal((await mia.get('/people')).status, 403);
    assert.equal((await mia.post('/people', { name: 'X', email: 'x@fernway.example', role: 'admin' })).status, 403);
    assert.equal((await mia.post('/settings', { company_name: 'Hacked' })).status, 403);
    assert.equal((await mia.post('/teams', { name: 'Hackers' })).status, 403);
    const home2 = await mia.get('/');
    assert.match(home2.text, /Grow revenue from self-serve customers/);
    assert.doesNotMatch(home2.text, /Hacked/);
  });

  await t.test('direct POSTs without a session are refused with 403', async () => {
    const r = await client(base).post('/objectives/obj_revenue', { title: 'x' });
    assert.equal(r.status, 403);
    assert.match(r.text, /Sign in first/);
  });

  await t.test('signed in as Nora, editing works', async () => {
    const editor = await nora.get('/objectives/obj_revenue/edit');
    assert.equal(editor.status, 200);
    assert.match(editor.text, /Edit objective/);
    const r = await nora.post('/objectives/obj_revenue', { title: 'Grow self-serve revenue', description: 'Main bet', owner_id: 'person_nora' });
    assert.equal(r.status, 303);
    const home = await nora.get('/');
    assert.match(card(home.html, 'obj_revenue'), /Grow self-serve revenue/);
    assert.match(card(home.html, 'obj_partners'), /Supports: Grow self-serve revenue/);
    await nora.post('/objectives/obj_revenue', { title: 'Grow revenue from self-serve customers', owner_id: 'person_nora' });
  });

  await t.test('team leads edit their own team objectives only; objective owners edit theirs', async () => {
    const ben = client(base); await ben.signInAs('person_ben');
    const home = await ben.get('/');
    assert.match(card(home.html, 'obj_partners'), /Edit objective/);
    assert.doesNotMatch(card(home.html, 'obj_trial'), /Edit objective/);
    assert.equal((await ben.post('/objectives/obj_partners', { title: 'Build a partner channel', owner_id: 'person_mia' })).status, 303);
    assert.equal((await ben.post('/objectives/obj_partners', { title: 'Build a partner channel', owner_id: 'person_ben' })).status, 303);
    assert.equal((await ben.post('/objectives/obj_trial', { title: 'x', owner_id: 'person_priya' })).status, 403);
    // Leo owns no objective; make him owner of a new Product objective via Priya (the lead).
    const priya = client(base); await priya.signInAs('person_priya');
    const created = await priya.post('/objectives', {
      cycle_id: 'cycle_q4_2026', level: 'team', team_id: 'team_product', title: 'Fewer bugs', owner_id: 'person_leo', aligned_to_id: 'obj_retention',
      kr_title: 'Close 30 bugs', kr_owner_id: 'person_leo', kr_metric: 'number', kr_unit: 'bugs', kr_direction: 'increase', kr_start: '0', kr_target: '30',
    });
    assert.equal(created.status, 303);
    const objId = created.location.split('/')[2];
    const leo = client(base); await leo.signInAs('person_leo');
    assert.equal((await leo.post(`/objectives/${objId}`, { title: 'Fewer bugs in billing' })).status, 303);
    assert.equal((await leo.post(`/objectives/${objId}`, { title: 'Fewer bugs', owner_id: 'person_mia' })).status, 403, 'owners cannot give away the objective');
    assert.equal((await leo.post(`/objectives/${objId}/delete`)).status, 403);
    assert.equal((await priya.post(`/objectives/${objId}/delete`)).status, 303);
  });

  await t.test('a sixth key result is refused', async () => {
    for (let i = 3; i <= 5; i++) {
      const r = await nora.post('/objectives/obj_partners/key-results', { title: `Extra ${i}`, owner_id: 'person_mia', metric: 'number', unit: 'calls', direction: 'increase', start: '0', target: '5' });
      assert.equal(r.status, 303, `key result ${i}`);
    }
    const sixth = await nora.post('/objectives/obj_partners/key-results', { title: 'Extra 6', owner_id: 'person_mia', metric: 'number', direction: 'increase', start: '0', target: '5' });
    assert.equal(sixth.status, 422);
    assert.match(sixth.text, /at most 5 key results/);
    const home = await nora.get('/');
    assert.doesNotMatch(home.text, /Extra 6/);
    // Objective progress is still the plain average: (30% + 0% + 0 + 0 + 0) / 5 = 6%.
    assert.match(card(home.html, 'obj_partners'), /6%/);
  });

  await t.test('target equal to start and lower-is-better with a higher target are refused', async () => {
    const eq = await nora.post('/objectives/obj_trial/key-results', { title: 'Same', owner_id: 'person_leo', metric: 'number', direction: 'increase', start: '5', target: '5' });
    assert.equal(eq.status, 422);
    assert.match(eq.text, /The target must be different from the start\./);
    const dec = await nora.post('/objectives/obj_trial/key-results', { title: 'Lower', owner_id: 'person_leo', metric: 'number', unit: 'hours', direction: 'decrease', start: '2', target: '6' });
    assert.equal(dec.status, 422);
    assert.match(dec.text, /For lower is better, the target must be below the start\./);
    const pct = await nora.post('/objectives/obj_trial/key-results', { title: 'Pct', owner_id: 'person_leo', metric: 'percent', direction: 'increase', start: '50', target: '150' });
    assert.equal(pct.status, 422);
    assert.match(pct.text, /between 0 and 100/);
  });

  await t.test('R1: an objective keeps at least one key result; at most 5 objectives per team', async () => {
    const created = await nora.post('/objectives', {
      cycle_id: 'cycle_q4_2026', level: 'company', title: 'Single', owner_id: 'person_nora',
      kr_title: 'Only one', kr_owner_id: 'person_nora', kr_metric: 'milestone',
    });
    assert.equal(created.status, 303);
    const objId = created.location.split('/')[2];
    const krId = app.db.prepare('SELECT id FROM key_result WHERE objective_id = ?').get(objId).id;
    const del = await nora.post(`/key-results/${krId}/delete`);
    assert.equal(del.status, 409);
    assert.match(del.text, /at least 1 key result/);
    assert.equal((await nora.post(`/objectives/${objId}/delete`)).status, 303);

    for (let i = 2; i <= 5; i++) {
      const r = await nora.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'team', team_id: 'team_support', title: `Support ${i}`, owner_id: 'person_sam',
        kr_title: 'K', kr_owner_id: 'person_sam', kr_metric: 'number', kr_direction: 'increase', kr_start: '0', kr_target: '1' });
      assert.equal(r.status, 303);
    }
    const sixth = await nora.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'team', team_id: 'team_support', title: 'Support 6', owner_id: 'person_sam',
      kr_title: 'K', kr_owner_id: 'person_sam', kr_metric: 'number', kr_direction: 'increase', kr_start: '0', kr_target: '1' });
    assert.equal(sixth.status, 422);
    assert.match(sixth.text, /Support already has 5 objectives/);
    const noKr = await nora.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'team', team_id: 'team_sales', title: 'No KR', owner_id: 'person_ben' });
    assert.equal(noKr.status, 422);
    assert.match(noKr.text, /Key result title is required/);
  });

  await t.test('R6: deleting a company objective with aligned team objectives is refused', async () => {
    const r = await nora.post('/objectives/obj_retention/delete');
    assert.equal(r.status, 409);
    assert.match(r.text, /can't be delet/);
    assert.match(r.text, /Answer customers faster/);
    assert.match((await nora.get('/')).text, /Keep customers longer/);
    const bad = await nora.post('/objectives/obj_support', { title: 'Answer customers faster', owner_id: 'person_sam', aligned_to_id: 'obj_checkout' });
    assert.equal(bad.status, 422);
    assert.match(bad.text, /same cycle/);
  });

  await t.test('in an active cycle, start or target changes without a reason are refused; metric is locked after check-ins', async () => {
    const r = await nora.post('/key-results/kr_revenue_1', { title: 'Increase trial-to-paid conversion from 8% to 12%', owner_id: 'person_priya', metric: 'percent', direction: 'increase', start: '8', target: '11' });
    assert.equal(r.status, 422);
    assert.match(r.text, /needs a reason/);
    const m = await nora.post('/key-results/kr_revenue_1', { title: 'x', owner_id: 'person_priya', metric: 'number', direction: 'increase', start: '8', target: '12' });
    assert.match(m.text, /metric can't be changed after check-ins exist/);
    const ok = await nora.post('/key-results/kr_revenue_1', { title: 'Raise trial-to-paid conversion to 12%', owner_id: 'person_ben', metric: 'percent', direction: 'increase', start: '8', target: '12' });
    assert.equal(ok.status, 303);
    assert.match(krRow((await nora.get('/')).html, 'kr_revenue_1'), /Raise trial-to-paid conversion to 12%.*25%.*Ben Ortiz/);
  });

  await t.test('closed cycles are read-only and show final scores', async () => {
    const q3 = await nora.get('/?cycle=cycle_q3_2026');
    assert.match(card(q3.html, 'obj_checkout'), /Launch self-serve checkout/);
    assert.match(card(q3.html, 'obj_checkout'), /Final score: 0\.8/);
    assert.doesNotMatch(q3.html, /Edit objective/);
    const r = await nora.post('/objectives/obj_checkout', { title: 'x', owner_id: 'person_nora' });
    assert.equal(r.status, 409);
    assert.match(r.text, /Q3 2026 is closed\./);
  });

  await t.test('people and teams: add, validate, deactivate; deactivated people are locked out', async () => {
    const add = await nora.post('/people', { name: 'Ana Diaz', email: 'ANA@fernway.example', role: 'member', team_id: 'team_sales' });
    assert.equal(add.status, 303);
    const page = await nora.get('/people');
    assert.match(page.text, /Ana Diaz/);
    assert.match(page.text, /ana@fernway\.example/);
    const dup = await nora.post('/people', { name: 'Ana Two', email: 'ana@fernway.example', role: 'member' });
    assert.equal(dup.status, 422);
    const ana = client(base);
    assert.equal((await ana.post('/signin', { email: 'ana@fernway.example' })).status, 303);
    const anaId = app.db.prepare("SELECT id FROM person WHERE email = 'ana@fernway.example'").get().id;
    assert.equal((await nora.post(`/people/${anaId}/deactivate`)).status, 303);
    const locked = await ana.get('/');
    assert.equal(locked.status, 303);
    assert.match((await ana.get('/signin')).text, /Ask an admin to add you\./);
    assert.match((await client(base).post('/signin', { email: 'ana@fernway.example' })).text, /Ask an admin to add you\./);
    const self = await nora.post('/people/person_nora/deactivate');
    assert.equal(self.status, 409);
    const demote = await nora.post('/people/person_nora', { name: 'Nora Quinn', email: 'nora@fernway.example', role: 'member' });
    assert.equal(demote.status, 422);
    assert.match(demote.text, /at least one active admin/);
    assert.equal((await nora.post('/teams', { name: 'Marketing', lead_id: 'person_mia' })).status, 303);
    assert.equal((await nora.post('/teams', { name: 'marketing' })).status, 422);
    const mktId = app.db.prepare("SELECT id FROM team WHERE name = 'Marketing'").get().id;
    // Mia now leads Marketing and may create its objectives.
    const created = await mia.post('/objectives', { cycle_id: 'cycle_q4_2026', level: 'team', team_id: mktId, title: 'Launch the brand', owner_id: 'person_mia',
      kr_title: 'Publish the new site', kr_owner_id: 'person_mia', kr_metric: 'milestone' });
    assert.equal(created.status, 303);
    assert.equal((await nora.post('/teams/team_sales/delete')).status, 409);
  });

  await t.test('settings: admins save, invalid time zones are refused', async () => {
    const bad = await nora.post('/settings', { company_name: 'Fernway', time_zone: 'Mars/Base', reminder_day: 'Monday', reminder_time: '09:00', summary_day: 'Friday', summary_time: '16:00' });
    assert.equal(bad.status, 422);
    const ok = await nora.post('/settings', { company_name: 'Fernway Inc', time_zone: 'America/New_York', reminder_day: 'Tuesday', reminder_time: '08:30', summary_day: 'Friday', summary_time: '16:00' });
    assert.equal(ok.status, 303);
    const page = await nora.get('/settings');
    assert.match(page.html, /value="Fernway Inc"/);
    assert.match(page.html, /<option value="Tuesday" selected>/);
  });

  await t.test('every change wrote an event; check-ins and events are append-only', async () => {
    const n = app.db.prepare("SELECT COUNT(*) AS n FROM event WHERE type LIKE 'objective.%' OR type LIKE 'key_result.%'").get().n;
    assert.ok(n > 10);
    assert.throws(() => app.db.prepare('UPDATE check_in SET comment = ?').run('changed'), /append-only/);
    assert.throws(() => app.db.prepare('DELETE FROM event').run(), /append-only/);
  });

  await t.test('development clock moves forward, can be set, and pace follows it', async () => {
    const fwd = await nora.post('/dev/clock/forward', { days: '10', hours: '0' });
    assert.equal(fwd.status, 303);
    const home = await nora.get('/');
    assert.match(home.text, /Day 25 of 92/);
    // elapsed 25/92 = 27.2%: NPS at 50% is still Ahead, conversion at 25% is On pace.
    assert.match(krRow(home.html, 'kr_retention_2'), /Ahead/);
    const q4 = app.db.prepare("SELECT * FROM cycle WHERE id = 'cycle_q4_2026'").get();
    const after = require('../src/time').addDays(q4.ends_on, 3);
    await nora.post('/dev/clock/set', { datetime: `${after}T09:00` });
    assert.match((await nora.get('/')).text, /Ended: day 92 of 92/);
  });

  await t.test('reset to seed data restores the seed and the real clock', async () => {
    const r = await nora.post('/dev/reset');
    assert.equal(r.status, 303);
    const home = await nora.get('/');
    assert.match(home.text, /Day 15 of 92/);
    assert.doesNotMatch(home.text, /Extra 3|Launch the brand/);
    assert.match(card(home.html, 'obj_partners'), /15%/);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM person').get().n, 6);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM key_result').get().n, 12);
    assert.equal(app.db.prepare("SELECT company_name FROM settings").get().company_name, 'Fernway');
  });

  await t.test('development tools are visible in development', async () => {
    const home = await nora.get('/');
    assert.match(home.text, /Sign in as/);
    assert.match(home.text, /Move clock forward/);
    assert.match(home.text, /Reset to seed data/);
  });
});

test('production mode hides development tools and refuses their endpoints', async (t) => {
  const { base, stop } = await start(false);
  t.after(stop);
  const c = client(base);
  const signin = await c.get('/signin');
  assert.doesNotMatch(signin.text, /Development tools|Reset to seed data|Move clock forward/);
  assert.equal((await c.post('/dev/sign-in-as', { person_id: 'person_nora' })).status, 404);
  assert.equal((await c.post('/dev/reset')).status, 404);
  assert.equal((await c.post('/dev/clock/forward', { days: '3' })).status, 404);
  assert.equal((await c.post('/signin', { email: 'nora@fernway.example' })).status, 303);
  const home = await c.get('/');
  assert.match(home.text, /Day 15 of 92/);
  assert.doesNotMatch(home.text, /Development tools|Reset to seed data|Move clock forward/);
});
