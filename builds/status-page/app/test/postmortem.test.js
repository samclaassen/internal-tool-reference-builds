// Phase 4: postmortems on resolved incidents, shown on the incident page and in /history.atom.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { zonedToUtc } from '../src/time.js';
import { createIncident, savePostmortem, postmortemAt, POSTMORTEM_MAX } from '../src/incidents.js';
import { startTestServer, get, post, signInAs } from './helpers.js';

const TZ = 'America/Chicago';
const SEED_DAY = zonedToUtc(2026, 10, 15, 10, 0, TZ);
const owen = { id: 'tm_owen', role: 'responder', active: 1 };

function seeded() {
  const db = openDatabase(':memory:');
  seedDatabase(db, { now: SEED_DAY, baseUrl: 'http://status.test' });
  return db;
}

const PM = '## What happened\n\nA configuration change lowered the **database connection limit**.\n\n- Detected at 09:00\n- Rolled back at 09:30\n\n## What we changed\n\nConnection limits are now checked before deploys.';

test('postmortems: added to resolved incidents only, edits and removal keep the old text in the activity log', () => {
  const db = seeded();
  const r = savePostmortem(db, 'inc_0013', { member: owen, now: SEED_DAY, text: PM });
  assert.equal(r.change, 'added');
  assert.equal(db.prepare("SELECT postmortem FROM incidents WHERE id = 'inc_0013'").get().postmortem, PM);
  assert.equal(postmortemAt(db, 'INC-0013'), SEED_DAY);
  assert.equal(savePostmortem(db, 'inc_0013', { member: owen, now: SEED_DAY + 1000, text: PM }).change, null, 'no change, no event');
  assert.equal(savePostmortem(db, 'inc_0013', { member: owen, now: SEED_DAY + 60000, text: PM + '\n\nMore.' }).change, 'edited');
  assert.equal(postmortemAt(db, 'INC-0013'), SEED_DAY + 60000);
  assert.equal(savePostmortem(db, 'inc_0013', { member: owen, now: SEED_DAY + 120000, text: '   ' }).change, 'removed');
  assert.equal(db.prepare("SELECT postmortem FROM incidents WHERE id = 'inc_0013'").get().postmortem, null);
  const ev = db.prepare("SELECT type, actor, data FROM events WHERE type LIKE 'incident.postmortem_%' ORDER BY rowid").all();
  assert.deepEqual(ev.map((e) => e.type), ['incident.postmortem_added', 'incident.postmortem_edited', 'incident.postmortem_removed']);
  assert.ok(ev.every((e) => e.actor === 'tm_owen'));
  assert.equal(JSON.parse(ev[2].data).previous, PM + '\n\nMore.');

  // Open incidents and drafts can't have a postmortem yet.
  const open = createIncident(db, {
    member: owen,
    now: SEED_DAY,
    publish: true,
    input: { title: 'Open one', impact: 'minor', status: 'investigating', message: 'Investigating a problem.', notify: false, components: [{ component_id: 'cmp_api', status: 'partial_outage' }] },
  });
  assert.throws(() => savePostmortem(db, open.id, { member: owen, now: SEED_DAY, text: PM }), (e) => e.kind === 'forbidden');
  assert.throws(() => savePostmortem(db, 'inc_0013', { member: owen, now: SEED_DAY, text: 'x'.repeat(POSTMORTEM_MAX + 1) }), (e) => e.kind === 'invalid');
});

test('Phase 4 acceptance check 4: a postmortem added to INC-0013 appears below the updates and in /history.atom', async (t) => {
  const app = await startTestServer();
  t.after(() => app.close());
  const owenC = await signInAs(app.base, 'tm_owen');

  // A responder adds it from the incident editor.
  const editor = await (await get(app.base, '/admin/incidents/INC-0013', owenC)).text();
  assert.match(editor, /<form method="post" action="\/admin\/incidents\/INC-0013\/postmortem">/);
  const feedBefore = await (await get(app.base, '/history.atom')).text();
  const res = await post(app.base, '/admin/incidents/INC-0013/postmortem', { postmortem: PM }, owenC);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/admin/incidents/INC-0013#postmortem');

  const page = await (await get(app.base, '/incidents/INC-0013')).text();
  const lastUpdate = page.lastIndexOf('class="update"');
  const pm = page.indexOf('id="postmortem"');
  assert.ok(lastUpdate > 0 && pm > lastUpdate, 'the postmortem comes after every update');
  assert.match(page, /<h2 id="postmortem-h"[^>]*>Postmortem<\/h2>/);
  assert.match(page, /A configuration change lowered the <strong>database connection limit<\/strong>\./);
  assert.match(page, /<ul><li>Detected at 09:00<\/li><li>Rolled back at 09:30<\/li><\/ul>/);
  assert.match(page, /Posted <time[^>]*>[^<]+<\/time> by Larkspur/);
  const publicPart = page.replace(/<section id="dev-tools"[\s\S]*?<\/section>/, '');
  assert.ok(!publicPart.includes('Owen'), 'no team member names');

  const feed = await (await get(app.base, '/history.atom')).text();
  const entry = feed.slice(feed.indexOf('<id>' + app.base + '/incidents/INC-0013</id>'));
  const entryXml = entry.slice(0, entry.indexOf('</entry>'));
  assert.match(entryXml, /&lt;h2&gt;Postmortem&lt;\/h2&gt;/);
  assert.match(entryXml, /database connection limit/);
  assert.match(entryXml, /<summary>[^<]*Postmortem available\.<\/summary>/);
  // Its <updated> time moves to when the postmortem was posted.
  const updatedOf = (xml) => xml.slice(xml.indexOf('<id>' + app.base + '/incidents/INC-0013</id>')).match(/<updated>([^<]+)<\/updated>/)[1];
  assert.ok(Date.parse(updatedOf(feed)) > Date.parse(updatedOf(feedBefore)));

  // History links to it.
  const history = await (await get(app.base, '/history')).text();
  assert.match(history, /href="\/incidents\/INC-0013#postmortem" class="postmortem-link"/);

  // Markdown is rendered safely.
  await post(app.base, '/admin/incidents/INC-0013/postmortem', { postmortem: '<script>alert(1)</script> [x](javascript:alert(1))' }, owenC);
  const page2 = await (await get(app.base, '/incidents/INC-0013')).text();
  assert.ok(!page2.includes('<script>alert(1)'));
  assert.ok(!page2.includes('href="javascript:'));

  // An open incident refuses a postmortem (403); the activity log has the change.
  const pub = await post(
    app.base,
    '/admin/incidents',
    { intent: 'publish', title: 'Open incident', impact: 'minor', status: 'investigating', message: 'We are investigating errors on API requests.', comp_cmp_api: 'partial_outage' },
    owenC,
  );
  const number = pub.headers.get('location').split('/').pop();
  assert.equal((await post(app.base, `/admin/incidents/${number}/postmortem`, { postmortem: PM }, owenC)).status, 403);
  const log = await (await get(app.base, '/admin/activity', owenC)).text();
  assert.match(log, /Added a postmortem to INC-0013/);
  // Signed-out requests can't add one.
  const out = await post(app.base, '/admin/incidents/INC-0013/postmortem', { postmortem: 'Nope nope nope' });
  assert.equal(out.status, 303);
  assert.match(out.headers.get('location'), /^\/sign-in/);
});
