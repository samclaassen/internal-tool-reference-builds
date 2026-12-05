// Phase 2: incident actions (section 7) with R4, R5, R6 and R12; Dashboard, editor and templates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc } from '../src/time.js';
import { componentTimeline, incidentsForBars, getComponent, listUpdates } from '../src/model.js';
import { componentHistory } from '../src/status.js';
import {
  createIncident,
  publishIncident,
  postUpdate,
  resolveIncident,
  deleteDraft,
  correctUpdate,
  saveDraft,
  getIncidentByNumber,
  RuleError,
} from '../src/incidents.js';
import { startTestServer, get, post, signInAs } from './helpers.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const MIN = 60000;
const owen = { id: 'tm_owen', role: 'responder', active: 1 };
const nadia = { id: 'tm_nadia', role: 'admin', active: 1 };

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY });
  return db;
}

const status = (db, id) => getComponent(db, id).status;

function apiTemplate() {
  return {
    title: 'Elevated API error rates',
    impact: 'minor',
    status: 'investigating',
    message: "We're investigating increased error rates on API requests and will post an update within 30 minutes.",
    notify: true,
    components: [{ component_id: 'cmp_api', status: 'partial_outage' }],
  };
}

function uptime(db, id, now) {
  const c = getComponent(db, id);
  return componentHistory({ componentId: id, createdAt: Date.parse(c.created_at), timeline: componentTimeline(db, id), incidents: incidentsForBars(db), now, tz: TZ }).uptime.text;
}

function expectRule(fn, kind, re) {
  assert.throws(fn, (err) => err instanceof RuleError && err.kind === kind && (!re || re.test(err.message)));
}

test('acceptance 1-2: INC-0015 from a template, identified at major outage, resolved; API uptime 99.94%', () => {
  const db = seeded();
  let now = SEED_DAY;
  const inc = createIncident(db, { member: owen, now, input: apiTemplate(), templateId: 'tpl_elevated_api_errors', publish: true });
  assert.equal(inc.number, 'INC-0015');
  assert.equal(inc.status, 'investigating');
  assert.equal(status(db, 'cmp_api'), 'partial_outage');
  now += 10 * MIN;
  postUpdate(db, inc.id, { member: owen, now, input: { status: 'identified', message: 'We found the cause and are fixing it now.', notify: true, components: [{ component_id: 'cmp_api', status: 'major_outage' }] } });
  assert.equal(status(db, 'cmp_api'), 'major_outage');
  now += 20 * MIN;
  resolveIncident(db, inc.id, { member: owen, now, message: 'This incident has been resolved.' });
  const after = getIncidentByNumber(db, 'INC-0015');
  assert.equal(after.status, 'resolved');
  assert.equal(Date.parse(after.resolved_at), now);
  assert.equal(status(db, 'cmp_api'), 'operational');
  // 42 (INC-0013) + 20 major + 10 partial counted as 5 = 67 minutes: 1 - 67/129,600 = 99.948...%
  assert.equal(uptime(db, 'cmp_api', now), '99.94%');
  const types = db.prepare("SELECT type, actor FROM events WHERE json_extract(data, '$.incident') = 'INC-0015' ORDER BY rowid").all();
  assert.deepEqual(types.map((e) => e.type), ['incident.created', 'incident.published', 'incident.updated', 'incident.resolved']);
  assert.ok(types.every((e) => e.actor === 'tm_owen'));
});

test('R4: statuses move forward only, steps can be skipped, resolved cannot be reopened', () => {
  const db = seeded();
  const inc = createIncident(db, { member: owen, now: SEED_DAY, input: { ...apiTemplate(), status: 'identified' }, publish: true });
  const upd = (s, now = SEED_DAY + MIN) => postUpdate(db, inc.id, { member: owen, now, input: { status: s, message: 'A status update for testing.', components: [] } });
  expectRule(() => upd('investigating'), 'forbidden', /forward only/);
  upd('identified'); // same status again is allowed
  upd('monitoring'); // skip nothing
  expectRule(() => upd('identified'), 'forbidden');
  upd('resolved');
  expectRule(() => upd('resolved'), 'forbidden', /can't be reopened/);
  expectRule(() => upd('monitoring'), 'forbidden');
  // Skipping straight to resolved from investigating also works.
  const two = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate(), publish: true });
  postUpdate(db, two.id, { member: owen, now: SEED_DAY + MIN, input: { status: 'resolved', message: 'This incident has been resolved.' } });
  assert.equal(getIncidentByNumber(db, two.number).status, 'resolved');
  // A draft can only be published as investigating, identified or monitoring.
  const draft = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate() });
  expectRule(() => publishIncident(db, draft.id, { member: owen, now: SEED_DAY, input: { ...apiTemplate(), status: 'resolved' } }), 'invalid');
});

test('R4: each update needs a message of 10 to 2,000 characters', () => {
  const db = seeded();
  const inc = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate(), publish: true });
  const upd = (message) => postUpdate(db, inc.id, { member: owen, now: SEED_DAY + MIN, input: { status: 'identified', message, components: [] } });
  expectRule(() => upd('123456789'), 'invalid', /at least 10/);
  expectRule(() => upd('   short   '), 'invalid');
  expectRule(() => upd('x'.repeat(2001)), 'invalid', /at most 2,000/);
  assert.equal(listUpdates(db, inc.id).length, 1);
  upd('1234567890');
  upd('x'.repeat(2000));
  assert.equal(listUpdates(db, inc.id).length, 3);
  expectRule(() => createIncident(db, { member: owen, now: SEED_DAY, input: { ...apiTemplate(), message: 'too short' } }), 'invalid');
});

test('drafts are not public and change no component; only drafts can be deleted', () => {
  const db = seeded();
  const draft = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate() });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.number, 'INC-0015');
  assert.equal(status(db, 'cmp_api'), 'operational');
  assert.equal(listUpdates(db, draft.id).length, 0); // the draft update is unpublished
  saveDraft(db, draft.id, { member: owen, now: SEED_DAY, input: { ...apiTemplate(), title: 'Edited title' } });
  assert.equal(getIncidentByNumber(db, 'INC-0015').title, 'Edited title');
  deleteDraft(db, draft.id, { member: owen, now: SEED_DAY });
  assert.equal(getIncidentByNumber(db, 'INC-0015'), undefined);
  const published = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate(), publish: true });
  assert.equal(published.number, 'INC-0016'); // numbers are never reused
  expectRule(() => deleteDraft(db, published.id, { member: owen, now: SEED_DAY }), 'forbidden', /can't be deleted/);
  expectRule(() => saveDraft(db, published.id, { member: owen, now: SEED_DAY, input: apiTemplate() }), 'forbidden');
  assert.ok(getIncidentByNumber(db, 'INC-0016'));
  const ev = db.prepare("SELECT * FROM events WHERE type = 'incident.deleted'").get();
  assert.equal(ev.actor, 'tm_owen');
});

test('R6 and section 13: two open incidents on one component show the worse; resolving one leaves the other', () => {
  const db = seeded();
  const a = createIncident(db, { member: owen, now: SEED_DAY, input: apiTemplate(), publish: true });
  const b = createIncident(db, { member: owen, now: SEED_DAY + MIN, input: { ...apiTemplate(), title: 'API slow', components: [{ component_id: 'cmp_api', status: 'degraded_performance' }] }, publish: true });
  assert.equal(status(db, 'cmp_api'), 'partial_outage');
  postUpdate(db, b.id, { member: owen, now: SEED_DAY + 2 * MIN, input: { status: 'identified', message: 'It got worse for everyone.', components: [{ component_id: 'cmp_api', status: 'major_outage' }] } });
  assert.equal(status(db, 'cmp_api'), 'major_outage');
  resolveIncident(db, b.id, { member: owen, now: SEED_DAY + 3 * MIN, message: 'This incident has been resolved.' });
  assert.equal(status(db, 'cmp_api'), 'partial_outage');
  resolveIncident(db, a.id, { member: owen, now: SEED_DAY + 4 * MIN, message: 'This incident has been resolved.' });
  assert.equal(status(db, 'cmp_api'), 'operational');
  // Every change wrote a StatusChange row tagged with the incident and actor (R2).
  const rows = db.prepare("SELECT status, incident_id, actor FROM status_changes WHERE component_id = 'cmp_api' ORDER BY at DESC, rowid DESC LIMIT 4").all();
  assert.deepEqual(rows.map((r) => r.status), ['operational', 'partial_outage', 'major_outage', 'partial_outage']);
  assert.deepEqual(rows.map((r) => r.incident_id), [a.id, b.id, b.id, a.id]);
});

test('R5: an admin corrects an update; the original text stays in the activity log', () => {
  const db = seeded();
  const u = db.prepare("SELECT * FROM incident_updates WHERE incident_id = 'inc_0013' AND status = 'identified'").get();
  expectRule(() => correctUpdate(db, u.id, { member: owen, now: SEED_DAY, message: 'Owen tries a correction.' }), 'forbidden');
  correctUpdate(db, u.id, { member: nadia, now: SEED_DAY, message: 'A database connection limit was reached after a config change. We rolled it back.' });
  assert.match(db.prepare('SELECT message FROM incident_updates WHERE id = ?').get(u.id).message, /We rolled it back/);
  const ev = db.prepare("SELECT * FROM events WHERE type = 'incident.update_corrected'").get();
  assert.equal(ev.actor, 'tm_nadia');
  assert.equal(JSON.parse(ev.data).original, u.message);
  expectRule(() => correctUpdate(db, u.id, { member: nadia, now: SEED_DAY, message: 'short' }), 'invalid');
});

test('HTTP acceptance 1-2 and 4: Owen publishes INC-0015 from the template, moves the clock, resolves; delete is refused', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const o = await signInAs(app.base, 'tm_owen');
  // The template picker fills in the editor.
  const editor = await (await get(app.base, '/admin/incidents/new?template=tpl_elevated_api_errors', o)).text();
  assert.match(editor, /value="Elevated API error rates"/);
  assert.match(editor, /<select id="comp-cmp_api" name="comp_cmp_api">[\s\S]*?<option value="partial_outage" selected>/);
  assert.match(editor, /class="email-subject">\[Larkspur status\] Investigating: Elevated API error rates</);
  let res = await post(app.base, '/admin/incidents', {
    template_id: 'tpl_elevated_api_errors',
    title: 'Elevated API error rates',
    impact: 'minor',
    status: 'investigating',
    message: "We're investigating increased error rates on API requests and will post an update within 30 minutes.",
    comp_cmp_api: 'partial_outage',
    notify: '1',
    intent: 'publish',
  }, o);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/admin/incidents/INC-0015');
  let page = await (await get(app.base, '/')).text();
  assert.match(page, /<h1>Partial outage<\/h1>/);
  assert.match(page, /data-component="API" data-status="partial_outage"/);
  assert.match(page, /data-number="INC-0015"/);

  await post(app.base, '/dev/clock/advance', { minutes: '10', return_to: '/' });
  res = await post(app.base, '/admin/incidents/INC-0015/updates', {
    title: 'Elevated API error rates', impact: 'major', status: 'identified', message: 'A bad deploy is causing errors. We are rolling it back.', comp_cmp_api: 'major_outage', notify: '1',
  }, o);
  assert.equal(res.status, 303);
  page = await (await get(app.base, '/')).text();
  assert.match(page, /<h1>Major outage<\/h1>/);

  await post(app.base, '/dev/clock/advance', { minutes: '10', return_to: '/' });
  await post(app.base, '/dev/clock/advance', { minutes: '10', return_to: '/' });
  res = await post(app.base, '/admin/incidents/INC-0015/resolve', { message: 'This incident has been resolved.', notify: '1' }, o);
  assert.equal(res.status, 303);
  page = await (await get(app.base, '/')).text();
  assert.match(page, /<h1>All systems operational<\/h1>/);
  assert.match(page, /data-component="API" data-status="operational"/);
  const apiBlock = page.slice(page.indexOf('data-component="API"'), page.indexOf('data-component="Webhooks"'));
  const up = apiBlock.match(/data-uptime="([^"]+)"/)[1];
  // 99.94% on the blueprint's example day; a 90-day window that crosses a DST change has 60 more minutes,
  // which still rounds down to 99.94%.
  assert.equal(up, '99.94%');

  // Acceptance 4: no Delete on a published incident, and a direct request is refused.
  const edit = await (await get(app.base, '/admin/incidents/INC-0015', o)).text();
  assert.doesNotMatch(edit, /\/delete"/);
  res = await post(app.base, '/admin/incidents/INC-0015/delete', {}, o);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /<main>[\s\S]*class="alert"[\s\S]*published incidents can&#39;t be deleted/);
  assert.ok(app.db.prepare("SELECT 1 FROM incidents WHERE number = 'INC-0015'").get());
  // Reopening or going backwards is refused too.
  assert.equal((await post(app.base, '/admin/incidents/INC-0015/updates', { status: 'monitoring', message: 'Trying to reopen it.' }, o)).status, 403);

  const log = await (await get(app.base, '/admin/activity', o)).text();
  for (const re of [/Owen Price<\/td><td><span class="event-text">Resolved INC-0015/, /Owen Price<\/td><td><span class="event-text">Posted an update \(identified\) to INC-0015/, /Owen Price<\/td><td><span class="event-text">Published INC-0015/, /Created draft INC-0015/]) {
    assert.match(log, re);
  }
});

test('HTTP: drafts stay private, can be deleted, and invalid input keeps the typed text', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const o = await signInAs(app.base, 'tm_owen');
  let res = await post(app.base, '/admin/incidents', { title: 'Webhooks delayed', impact: 'minor', status: 'investigating', message: 'too short', comp_cmp_webhooks: 'degraded_performance', intent: 'draft' }, o);
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/admin\/incidents\/new\?prefill=1&title=Webhooks\+delayed/);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, 2);
  res = await post(app.base, '/admin/incidents', { title: 'Webhooks delayed', impact: 'minor', status: 'investigating', message: 'Webhook deliveries are delayed.', comp_cmp_webhooks: 'degraded_performance', intent: 'draft' }, o);
  assert.equal(res.headers.get('location'), '/admin/incidents/INC-0015');
  assert.equal((await get(app.base, '/incidents/INC-0015')).status, 404);
  const home = await (await get(app.base, '/')).text();
  assert.doesNotMatch(home, /Webhooks delayed/);
  assert.match(home, /data-component="Webhooks" data-status="operational"/);
  const dash = await (await get(app.base, '/admin', o)).text();
  assert.match(dash, /Drafts \(not public\)[\s\S]*INC-0015/);
  res = await post(app.base, '/admin/incidents/INC-0015/delete', {}, o);
  assert.equal(res.status, 303);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE number = 'INC-0015'").get().n, 0);
  // Signed-out requests never reach the actions.
  res = await post(app.base, '/admin/incidents', { title: 'x', message: 'Signed out attempt.', intent: 'publish' });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/sign-in/);
});

test('HTTP: dashboard status menu, templates (admins only) and corrections (admins only)', async (t) => {
  const app = await startTestServer();
  t.after(app.close);
  const o = await signInAs(app.base, 'tm_owen');
  const n = await signInAs(app.base, 'tm_nadia');
  const dash = await (await get(app.base, '/admin', o)).text();
  assert.match(dash, /<h1>Dashboard<\/h1>/);
  assert.match(dash, /href="\/admin\/incidents\/new">New incident</);
  assert.match(dash, /action="\/admin\/components\/cmp_webhooks\/status"/);
  assert.match(dash, /Upcoming maintenance[\s\S]*M-0003/);
  let res = await post(app.base, '/admin/components/cmp_webhooks/status', { status: 'degraded_performance' }, o);
  assert.equal(res.status, 303);
  assert.equal(app.db.prepare("SELECT status FROM components WHERE id = 'cmp_webhooks'").get().status, 'degraded_performance');
  const ev = app.db.prepare("SELECT * FROM events WHERE type = 'component.status_changed'").get();
  assert.equal(ev.actor, 'tm_owen');
  assert.equal(app.db.prepare("SELECT actor FROM status_changes WHERE component_id = 'cmp_webhooks' ORDER BY rowid DESC").get().actor, 'tm_owen');

  // Templates: responders can't manage them.
  assert.doesNotMatch(dash, /href="\/admin\/templates"/);
  assert.equal((await get(app.base, '/admin/templates', o)).status, 403);
  assert.equal((await post(app.base, '/admin/templates', { name: 'X', title: 'X', message: 'A template message.' }, o)).status, 403);
  assert.equal((await post(app.base, '/admin/templates/tpl_email_delays/delete', {}, o)).status, 403);
  res = await post(app.base, '/admin/templates', { name: 'Webhooks delayed', title: 'Webhook deliveries delayed', message: 'Webhook deliveries are delayed. We are on it.', comp_cmp_webhooks: 'degraded_performance' }, n);
  assert.equal(res.status, 303);
  const tpl = app.db.prepare("SELECT * FROM templates WHERE name = 'Webhooks delayed'").get();
  assert.deepEqual(JSON.parse(tpl.components), [{ component_id: 'cmp_webhooks', status: 'degraded_performance' }]);
  const picker = await (await get(app.base, `/admin/incidents/new?template=${tpl.id}`, o)).text();
  assert.match(picker, /value="Webhook deliveries delayed"/);

  // Corrections: admins only, original kept in the log.
  const u = app.db.prepare("SELECT id, message FROM incident_updates WHERE incident_id = 'inc_0013' AND status = 'monitoring'").get();
  assert.equal((await post(app.base, `/admin/updates/${u.id}/correct`, { message: 'Responder correction attempt.' }, o)).status, 403);
  const ownEditor = await (await get(app.base, '/admin/incidents/INC-0013', o)).text();
  assert.doesNotMatch(ownEditor, /\/correct"/);
  const adminEditor = await (await get(app.base, '/admin/incidents/INC-0013', n)).text();
  assert.match(adminEditor, new RegExp(`/admin/updates/${u.id}/correct`));
  res = await post(app.base, `/admin/updates/${u.id}/correct`, { message: 'The change is rolled back and error rates are normal again. We are monitoring.' }, n);
  assert.equal(res.status, 303);
  const pub = await (await get(app.base, '/incidents/INC-0013')).text();
  assert.match(pub, /error rates are normal again/);
  const log = await (await get(app.base, '/admin/activity', n)).text();
  assert.match(log, /Nadia Brooks<\/td><td><span class="event-text">Corrected the text/);
  assert.ok(log.includes('Original: &quot;' + u.message.replace(/'/g, '&#39;')));
});
