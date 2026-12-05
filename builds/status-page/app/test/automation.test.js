// Phase 4: the automation webhook (R10) and the Automation screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc } from '../src/time.js';
import { handleReport, saveAutomationSettings, regenerateToken, lastReport, automationIncident, tokenMatches } from '../src/automation.js';
import { createIncident, deleteDraft, publishIncident, getDraftUpdate } from '../src/incidents.js';
import { automationEmail } from '../src/emails.js';
import { startTestServer, get, post, signInAs } from './helpers.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const MIN = 60000;
const nadia = { id: 'tm_nadia', role: 'admin', active: 1 };
const owen = { id: 'tm_owen', role: 'responder', active: 1 };

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY, baseUrl: 'http://status.test' });
  return db;
}
const token = (db, id = 'cmp_payments') => db.prepare('SELECT automation_token AS t FROM components WHERE id = ?').get(id).t;
const status = (db, id = 'cmp_payments') => db.prepare('SELECT status FROM components WHERE id = ?').get(id).status;
const counts = (db) => ({
  incidents: db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n,
  changes: db.prepare('SELECT COUNT(*) AS n FROM status_changes').get().n,
  events: db.prepare('SELECT COUNT(*) AS n FROM events').get().n,
  emails: db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n,
});
const report = (db, s, now, extra = {}) => handleReport(db, { componentId: 'cmp_payments', token: token(db), status: s, now, ...extra });
const teamAlerts = (db) => db.prepare("SELECT to_email, subject FROM notifications WHERE kind = 'automation_alert' ORDER BY rowid").all();

test('R10 auto-publish off: a problem creates one draft from the template, emails the team, and the public page does not change', () => {
  const db = seeded();
  const before = counts(db);
  const r = report(db, 'major_outage', SEED_DAY);
  assert.equal(r.action, 'draft_created');
  assert.equal(r.incident, 'INC-0015');
  const inc = db.prepare("SELECT * FROM incidents WHERE number = 'INC-0015'").get();
  assert.equal(inc.status, 'draft');
  assert.equal(inc.title, 'Payments unavailable');
  assert.equal(inc.created_by, 'automation');
  const draft = getDraftUpdate(db, inc.id);
  assert.match(draft.message, /Card payments can't be processed/);
  assert.deepEqual(draft.component_statuses, [{ component_id: 'cmp_payments', status: 'major_outage' }]);
  assert.equal(draft.published_at, null);
  // Public page unchanged: no status change, no StatusChange row.
  assert.equal(status(db), 'operational');
  assert.equal(counts(db).changes, before.changes);
  // Every active team member is emailed with the section 10 subject.
  const alerts = teamAlerts(db);
  assert.deepEqual(alerts.map((a) => a.to_email).sort(), ['ivy@larkspur.example', 'nadia@larkspur.example', 'owen@larkspur.example']);
  for (const a of alerts) assert.equal(a.subject, 'Monitor reports Payments: major outage (draft incident INC-0015)');
  // No subscriber is emailed for a draft.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind LIKE 'incident%'").get().n, 0);
  // R12: logged with the actor "automation".
  const ev = db.prepare("SELECT * FROM events WHERE type = 'automation.reported'").all();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor, 'automation');
  assert.equal(db.prepare("SELECT actor FROM events WHERE type = 'incident.created' ORDER BY rowid DESC").get().actor, 'automation');
});

test('R10: a wrong or missing token is refused (401) and changes nothing; an unknown component is 404', () => {
  const db = seeded();
  const before = counts(db);
  for (const t of ['wrong', '', undefined, token(db, 'cmp_api')]) {
    assert.throws(
      () => handleReport(db, { componentId: 'cmp_payments', token: t, status: 'major_outage', now: SEED_DAY }),
      (err) => err.httpStatus === 401,
    );
  }
  assert.throws(() => handleReport(db, { componentId: 'cmp_nope', token: 'x', status: 'major_outage', now: SEED_DAY }), (err) => err.kind === 'not_found');
  assert.deepEqual(counts(db), before);
  assert.equal(tokenMatches({ automation_token: 'abc' }, 'abc'), true);
  assert.equal(tokenMatches({ automation_token: 'abc' }, 'abcd'), false);
});

test('R10: only the four non-maintenance statuses are accepted', () => {
  const db = seeded();
  const before = counts(db);
  for (const s of ['under_maintenance', 'down', '', undefined, 42]) {
    assert.throws(() => report(db, s, SEED_DAY), (err) => err.kind === 'invalid');
  }
  assert.deepEqual(counts(db), before);
});

test('R10: a status equal to the last one reported is ignored (no second draft, no email)', () => {
  const db = seeded();
  report(db, 'major_outage', SEED_DAY);
  const after = counts(db);
  const r = report(db, 'major_outage', SEED_DAY + MIN);
  assert.equal(r.ignored, true);
  assert.deepEqual(counts(db), after);
  // The first "operational" ever reported is also ignored (operational is the starting status).
  const db2 = seeded();
  const b2 = counts(db2);
  assert.equal(report(db2, 'operational', SEED_DAY).ignored, true);
  assert.deepEqual(counts(db2), b2);
});

test('R10 auto-publish off: a later "operational" emails the team about recovery and leaves the draft', () => {
  const db = seeded();
  report(db, 'major_outage', SEED_DAY);
  const r = report(db, 'operational', SEED_DAY + 5 * MIN);
  assert.equal(r.action, 'recovery_reported');
  assert.equal(r.incident, 'INC-0015');
  assert.equal(db.prepare("SELECT status FROM incidents WHERE number = 'INC-0015'").get().status, 'draft');
  assert.equal(status(db), 'operational');
  const rec = teamAlerts(db).slice(3);
  assert.equal(rec.length, 3);
  for (const a of rec) assert.equal(a.subject, 'Monitor reports Payments: operational (draft incident INC-0015)');
  assert.equal(lastReport(db, 'cmp_payments').status, 'operational');
  // The draft is still the automation incident, so a new problem updates it instead of creating another.
  const r2 = report(db, 'partial_outage', SEED_DAY + 10 * MIN);
  assert.equal(r2.action, 'draft_updated');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, 3);
  const inc = automationIncident(db, 'cmp_payments');
  assert.deepEqual(getDraftUpdate(db, inc.id).component_statuses, [{ component_id: 'cmp_payments', status: 'partial_outage' }]);
  assert.equal(status(db), 'operational');
});

test('R10 auto-publish off: once a person deletes the draft, the next different problem opens a new one', () => {
  const db = seeded();
  report(db, 'major_outage', SEED_DAY);
  deleteDraft(db, automationIncident(db, 'cmp_payments').id, { member: owen, now: SEED_DAY + MIN });
  assert.equal(automationIncident(db, 'cmp_payments'), null);
  assert.equal(report(db, 'major_outage', SEED_DAY + 2 * MIN).ignored, true, 'same as the last report');
  const r = report(db, 'partial_outage', SEED_DAY + 3 * MIN);
  assert.equal(r.action, 'draft_created');
  assert.equal(r.incident, 'INC-0016');
});

test('R10 auto-publish off: if a person published the draft, automation does not touch the public page', () => {
  const db = seeded();
  report(db, 'major_outage', SEED_DAY);
  const inc = automationIncident(db, 'cmp_payments');
  const d = getDraftUpdate(db, inc.id);
  publishIncident(db, inc.id, {
    member: owen,
    now: SEED_DAY + MIN,
    input: { title: inc.title, impact: inc.impact, status: 'investigating', message: d.message, notify: false, components: d.component_statuses },
  });
  assert.equal(status(db), 'major_outage');
  const changes = counts(db).changes;
  const r = report(db, 'operational', SEED_DAY + 2 * MIN);
  assert.equal(r.action, 'recovery_reported');
  assert.equal(db.prepare('SELECT status FROM incidents WHERE id = ?').get(inc.id).status, 'investigating');
  assert.equal(status(db), 'major_outage');
  assert.equal(counts(db).changes, changes);
  assert.equal(teamAlerts(db).at(-1).subject, 'Monitor reports Payments: operational (incident INC-0015)');
});

test('R10 auto-publish on: a problem sets the status and publishes; "operational" resolves it (R6)', () => {
  const db = seeded();
  assert.equal(saveAutomationSettings(db, 'cmp_payments', { member: nadia, now: SEED_DAY, autoPublish: true, templateId: 'tpl_payments_unavailable' }), true);
  const r = report(db, 'major_outage', SEED_DAY + MIN);
  assert.equal(r.action, 'published');
  assert.equal(r.incident, 'INC-0015');
  const inc = db.prepare("SELECT * FROM incidents WHERE number = 'INC-0015'").get();
  assert.equal(inc.status, 'investigating');
  assert.equal(inc.impact, 'major');
  assert.equal(status(db), 'major_outage');
  const sc = db.prepare("SELECT * FROM status_changes WHERE component_id = 'cmp_payments' ORDER BY rowid DESC").get();
  assert.equal(sc.status, 'major_outage');
  assert.equal(sc.actor, 'automation');
  assert.equal(sc.incident_id, inc.id);
  // Subscribers of Payments (sam and ana follow all components) are emailed (R9), and the team too.
  const subs = db.prepare("SELECT to_email FROM notifications WHERE kind = 'incident_update' ORDER BY to_email").all().map((x) => x.to_email);
  assert.deepEqual(subs, ['ana@studio.example', 'sam@clientco.example']);
  assert.equal(teamAlerts(db).at(-1).subject, 'Monitor reports Payments: major outage (incident INC-0015)');

  // A different problem posts an update on the same incident.
  const u = report(db, 'partial_outage', SEED_DAY + 5 * MIN);
  assert.equal(u.action, 'updated');
  assert.equal(status(db), 'partial_outage');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, 3);

  const done = report(db, 'operational', SEED_DAY + 20 * MIN);
  assert.equal(done.action, 'resolved');
  const after = db.prepare("SELECT * FROM incidents WHERE number = 'INC-0015'").get();
  assert.equal(after.status, 'resolved');
  assert.ok(after.resolved_at);
  assert.equal(status(db), 'operational');
  assert.equal(teamAlerts(db).at(-1).subject, 'Monitor reports Payments: operational (incident INC-0015 resolved)');
  assert.equal(automationIncident(db, 'cmp_payments'), null);
});

test('R10 auto-publish on: resolving leaves the worse status of another open incident (R6)', () => {
  const db = seeded();
  saveAutomationSettings(db, 'cmp_payments', { member: nadia, now: SEED_DAY, autoPublish: true, templateId: 'tpl_payments_unavailable' });
  createIncident(db, {
    member: owen,
    now: SEED_DAY,
    publish: true,
    input: { title: 'Slow payments', impact: 'minor', status: 'identified', message: 'Payments are slower than usual.', notify: false, components: [{ component_id: 'cmp_payments', status: 'degraded_performance' }] },
  });
  report(db, 'major_outage', SEED_DAY + MIN);
  assert.equal(status(db), 'major_outage');
  report(db, 'operational', SEED_DAY + 2 * MIN);
  assert.equal(status(db), 'degraded_performance');
});

test('R10 auto-publish on with a draft left from auto-publish off publishes that draft', () => {
  const db = seeded();
  report(db, 'major_outage', SEED_DAY);
  saveAutomationSettings(db, 'cmp_payments', { member: nadia, now: SEED_DAY, autoPublish: true, templateId: 'tpl_payments_unavailable' });
  const r = report(db, 'partial_outage', SEED_DAY + MIN);
  assert.equal(r.action, 'published');
  assert.equal(r.incident, 'INC-0015');
  assert.equal(status(db), 'partial_outage');
});

test('R10: a component without a template gets a generic incident; hidden components are paused', () => {
  const db = seeded();
  const tok = token(db, 'cmp_webhooks');
  const r = handleReport(db, { componentId: 'cmp_webhooks', token: tok, status: 'degraded_performance', now: SEED_DAY });
  assert.equal(r.action, 'draft_created');
  const inc = db.prepare('SELECT * FROM incidents WHERE number = ?').get(r.incident);
  assert.equal(inc.title, 'Webhooks: degraded performance');
  assert.equal(inc.impact, 'minor');
  db.prepare("UPDATE components SET hidden = 1 WHERE id = 'cmp_dashboard'").run();
  assert.throws(
    () => handleReport(db, { componentId: 'cmp_dashboard', token: token(db, 'cmp_dashboard'), status: 'major_outage', now: SEED_DAY }),
    (err) => err.httpStatus === 409,
  );
});

test('regenerating a token makes the old one stop working, and the token is never logged', () => {
  const db = seeded();
  const old = token(db);
  regenerateToken(db, 'cmp_payments', { member: nadia, now: SEED_DAY });
  assert.notEqual(token(db), old);
  assert.throws(() => handleReport(db, { componentId: 'cmp_payments', token: old, status: 'major_outage', now: SEED_DAY }), (err) => err.httpStatus === 401);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'automation.token_regenerated'").get();
  assert.ok(!ev.data.includes(old) && !ev.data.includes(token(db)));
});

test('monitor report emails name the component, status and incident', () => {
  const s = { page_name: 'Larkspur status' };
  assert.equal(automationEmail({ settings: s, componentName: 'Payments', status: 'major_outage', number: 'INC-0015' }).subject, 'Monitor reports Payments: major outage (draft incident INC-0015)');
  assert.equal(automationEmail({ settings: s, componentName: 'Payments', status: 'operational', number: 'INC-0015', recovery: true }).subject, 'Monitor reports Payments: operational (draft incident INC-0015)');
  assert.equal(automationEmail({ settings: s, componentName: 'API', status: 'operational', kind: 'none' }).subject, 'Monitor reports API: operational (no open incident)');
});

// ---------- Over HTTP: the Phase 4 acceptance checks 1 to 3 and the Automation screen ----------
async function automationPost(app, id, tok, body, headers = {}) {
  const res = await fetch(`${app.base}/api/automation/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(tok === null ? {} : { 'x-status-token': tok }), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function screenValues(app, cookie, id) {
  const html = await (await get(app.base, '/admin/automation', cookie)).text();
  const section = html.slice(html.indexOf(`id="automation-${id}"`));
  const url = section.match(/<code class="automation-url">([^<]+)<\/code>/)[1];
  const tok = section.match(/<code class="automation-token">([^<]+)<\/code>/)[1];
  return { html, url, tok };
}

test('Phase 4 acceptance checks 1 and 2 over HTTP (auto-publish off)', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const nadiaC = await signInAs(app.base, 'tm_nadia');
  await post(app.base, '/dev/reset', { return_to: '/' }, nadiaC);

  // The Automation screen shows each component's full URL and token to admins.
  const { html, url, tok } = await screenValues(app, nadiaC, 'cmp_payments');
  assert.equal(url, `${app.base}/api/automation/cmp_payments`);
  assert.equal(tok, token(app.db));
  for (const id of ['cmp_dashboard', 'cmp_api', 'cmp_webhooks', 'cmp_email_delivery', 'cmp_payments']) {
    assert.ok(html.includes(`${app.base}/api/automation/${id}`));
    assert.ok(html.includes(token(app.db, id)));
  }
  const publicBefore = await (await get(app.base, '/')).text();
  const jsonBefore = await (await get(app.base, '/api/v1/status.json')).text();

  // 1. POST with its token and {"status": "major_outage"} creates draft INC-0015 and emails the team.
  const r1 = await fetch(url, { method: 'POST', headers: { 'X-Status-Token': tok, 'Content-Type': 'application/json' }, body: '{"status": "major_outage"}' });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.incident, 'INC-0015');
  assert.equal(j1.incident_status, 'draft');
  const inc = app.db.prepare("SELECT * FROM incidents WHERE number = 'INC-0015'").get();
  assert.equal(inc.status, 'draft');
  assert.equal(inc.title, 'Payments unavailable');
  const alerts = teamAlerts(app.db);
  assert.deepEqual(alerts.map((a) => a.to_email).sort(), ['ivy@larkspur.example', 'nadia@larkspur.example', 'owen@larkspur.example']);
  assert.ok(alerts.every((a) => a.subject === 'Monitor reports Payments: major outage (draft incident INC-0015)'));
  // The outbox shows them; the public page and JSON API do not change.
  const ob = await (await get(app.base, '/admin/outbox?kind=automation_alert', nadiaC)).text();
  assert.equal((ob.match(/Monitor reports Payments: major outage \(draft incident INC-0015\)/g) || []).length >= 3, true);
  const strip = (s) => s.replace(/<section id="dev-tools"[\s\S]*<\/section>/, '').replace(/<time[^>]*>[^<]*<\/time>/g, '').replace(/"updated_at": "[^"]+"/, '');
  assert.equal(strip(await (await get(app.base, '/')).text()), strip(publicBefore));
  assert.equal(strip(await (await get(app.base, '/api/v1/status.json')).text()), strip(jsonBefore));
  assert.equal((await get(app.base, '/incidents/INC-0015')).status, 404);
  // The draft is on the Dashboard, marked as coming from automation.
  const dash = await (await get(app.base, '/admin', nadiaC)).text();
  assert.match(dash, /INC-0015 · Payments unavailable<\/a> <span class="pill">Draft<\/span> <span class="pill">From automation<\/span>/);

  // 2. A wrong token returns 401 and changes nothing; repeating the valid request makes no second draft.
  const before = counts(app.db);
  const bad = await automationPost(app, 'cmp_payments', 'wrong-token', { status: 'major_outage' });
  assert.equal(bad.status, 401);
  const none = await automationPost(app, 'cmp_payments', null, { status: 'major_outage' });
  assert.equal(none.status, 401);
  assert.deepEqual(counts(app.db), before);
  const again = await automationPost(app, 'cmp_payments', tok, { status: 'major_outage' });
  assert.equal(again.status, 200);
  assert.equal(again.json.ignored, true);
  assert.deepEqual(counts(app.db), before);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE status = 'draft'").get().n, 1);

  // Bad bodies get 400; a cross-origin Origin header does not block the webhook.
  assert.equal((await automationPost(app, 'cmp_payments', tok, 'not json')).status, 400);
  assert.equal((await automationPost(app, 'cmp_payments', tok, { status: 'under_maintenance' })).status, 400);
  assert.equal((await automationPost(app, 'cmp_nope', tok, { status: 'major_outage' })).status, 404);
  const cross = await automationPost(app, 'cmp_payments', tok, { status: 'operational' }, { origin: 'https://monitor.example' });
  assert.equal(cross.status, 200);
  assert.equal(cross.json.action, 'recovery_reported');
  assert.equal(app.db.prepare("SELECT status FROM incidents WHERE number = 'INC-0015'").get().status, 'draft');
});

test('Phase 4 acceptance check 3 over HTTP (auto-publish on)', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const nadiaC = await signInAs(app.base, 'tm_nadia');
  await post(app.base, '/dev/reset', { return_to: '/' }, nadiaC);

  const res = await post(app.base, '/admin/automation/cmp_payments', { template_id: 'tpl_payments_unavailable', auto_publish: '1' }, nadiaC);
  assert.equal(res.status, 303);
  const { html, url, tok } = await screenValues(app, nadiaC, 'cmp_payments');
  assert.match(html, /id="automation-cmp_payments" data-component-id="cmp_payments" data-auto-publish="on"/);

  const r1 = await fetch(url, { method: 'POST', headers: { 'X-Status-Token': tok, 'Content-Type': 'application/json' }, body: '{"status": "major_outage"}' });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).action, 'published');
  const page = await (await get(app.base, '/')).text();
  assert.match(page, /id="overall-status" data-status="major_outage"/);
  assert.match(page, /INC-0015/);
  const api = await (await get(app.base, '/api/v1/status.json')).json();
  assert.equal(api.components.find((c) => c.name === 'Payments').status, 'major_outage');
  assert.equal(api.open_incidents[0].number, 'INC-0015');
  assert.equal((await get(app.base, '/incidents/INC-0015')).status, 200);

  const r2 = await automationPost(app, 'cmp_payments', tok, { status: 'operational' });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.action, 'resolved');
  const api2 = await (await get(app.base, '/api/v1/status.json')).json();
  assert.equal(api2.components.find((c) => c.name === 'Payments').status, 'operational');
  assert.equal(api2.overall_status, 'operational');
  assert.equal(api2.open_incidents.length, 0);
  const incPage = await (await get(app.base, '/incidents/INC-0015')).text();
  assert.match(incPage, /data-status="resolved"/);
  // The public page never shows "automation" as an author; updates are signed with the company name.
  assert.ok(!incPage.replace(/<section id="dev-tools"[\s\S]*?<\/section>/, '').includes('automation'));
  // Activity log lists the automation actions.
  const log = await (await get(app.base, '/admin/activity?actor=automation', nadiaC)).text();
  assert.match(log, /Monitor reported Payments: major outage \(was operational\); published INC-0015/);
  assert.match(log, /Monitor reported Payments: operational \(was major outage\); resolved INC-0015/);
});

test('Automation screen is for admins only, and tokens never appear in public data', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const owenC = await signInAs(app.base, 'tm_owen');
  const nadiaC = await signInAs(app.base, 'tm_nadia');
  assert.equal((await get(app.base, '/admin/automation', owenC)).status, 403);
  assert.equal((await post(app.base, '/admin/automation/cmp_payments', { auto_publish: '1' }, owenC)).status, 403);
  assert.equal((await post(app.base, '/admin/automation/cmp_payments/token', {}, owenC)).status, 403);
  assert.equal(app.db.prepare("SELECT auto_publish FROM components WHERE id = 'cmp_payments'").get().auto_publish, 0);
  assert.equal((await get(app.base, '/admin/automation')).status, 303, 'signed out: sign in first');
  const owenDash = await (await get(app.base, '/admin', owenC)).text();
  assert.ok(!owenDash.includes('href="/admin/automation"'));
  const nadiaDash = await (await get(app.base, '/admin', nadiaC)).text();
  assert.ok(nadiaDash.includes('href="/admin/automation"'));

  const old = token(app.db);
  const regen = await post(app.base, '/admin/automation/cmp_payments/token', {}, nadiaC);
  assert.equal(regen.status, 303);
  assert.notEqual(token(app.db), old);
  assert.equal((await automationPost(app, 'cmp_payments', old, { status: 'major_outage' })).status, 401);

  const tokens = app.db.prepare('SELECT automation_token AS t FROM components').all().map((r) => r.t);
  for (const p of ['/', '/history', '/history.atom', '/api/v1/status.json', '/incidents/INC-0013']) {
    const body = await (await get(app.base, p)).text();
    for (const tk of tokens) assert.ok(!body.includes(tk), `${p} must not include a token`);
  }
  // GET on the webhook is not allowed.
  assert.equal((await get(app.base, '/api/automation/cmp_payments')).status, 405);
});
