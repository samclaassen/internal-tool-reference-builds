// Phase 2 acceptance checks (section 15), run in order on the same data from a fresh seed, through the real server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, browser, cards, flash } from './http-helpers.js';

let app;
let b;
before(async () => {
  app = await start({ inboundSecret: 'dev-inbound-secret' });
  b = browser(app.base);
  await b.signInAs('maya@northwind.example');
  await b.post('/dev/reset', { json: {} });
});
after(() => app.server.close());

const inbound = (body, secret = 'dev-inbound-secret') => fetch(`${app.base}/api/inbound`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body),
});
const themeId = (name) => app.db.prepare('SELECT id FROM theme WHERE name = ?').get(name)?.id;

test('1. The Inbox tab shows Harbor Studio ($490, Call, Rosa Diaz); the Linked tab shows four items', async () => {
  const page = await b.get('/');
  assert.equal(page.status, 200);
  const inbox = cards(page.text);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].customer, 'Harbor Studio');
  assert.equal(inbox[0].mrr, '$490');
  assert.equal(inbox[0].source, 'Call');
  assert.match(inbox[0].sender, /^Rosa Diaz/);
  assert.equal(inbox[0].quote, 'Can our clients see a progress link without logging in?');
  assert.match(page.text, /data-count="linked">4</);
  const linked = cards((await b.get('/?tab=linked')).text);
  assert.equal(linked.length, 4);
  assert.ok(linked.every((c) => c.theme));
});

test('2. Capturing a quote under 10 characters, or with a future received date, is refused and saves nothing', async () => {
  const acme = app.db.prepare("SELECT id FROM customer WHERE name = 'Acme Corp'").get().id;
  const before = app.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n;
  const form = await b.get('/feedback/new');
  assert.equal(form.status, 200);
  assert.match(form.text, /name="quote"/);
  const short = await b.post('/feedback', { form: { customer_id: acme, source: 'call', quote: 'Too short', received_at: '' } });
  assert.equal(short.status, 422);
  assert.match(short.text, /at least 10 characters/);
  assert.match(short.text, />Too short<\/textarea>/, 'the form keeps what was typed');
  const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const future = await b.post('/feedback', { form: { customer_id: acme, source: 'call', quote: 'A long enough quote here.', received_at: tomorrow } });
  assert.equal(future.status, 422);
  assert.match(future.text, /The received date can&#39;t be in the future\./);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, before);
  // A valid capture lands in the Inbox tab.
  const ok = await b.submit('/feedback', { customer_id: acme, source: 'chat', from_name: 'Priya Shah', quote: 'Could exports include archived projects too?', received_at: '' });
  assert.equal(flash(ok.text).type, 'ok');
  assert.ok(cards(ok.text).some((c) => c.quote === 'Could exports include archived projects too?' && c.source === 'Chat'));
});

test('3. Linking Harbor to a new theme "Client progress link" moves it to Linked; "single sign-on" is refused', async () => {
  const harbor = cards((await b.get('/?customer=' + app.db.prepare("SELECT id FROM customer WHERE name = 'Harbor Studio'").get().id)).text)[0];
  const dup = await b.submit(`/feedback/${harbor.id}/link`, { new_theme_name: 'single sign-on', theme_id: '', expected_theme_id: '', back: '/' });
  assert.deepEqual(flash(dup.text), { type: 'err', message: 'A theme called Single sign-on already exists.' });
  assert.equal(app.db.prepare('SELECT state FROM feedback WHERE id = ?').get(harbor.id).state, 'inbox');

  const ok = await b.submit(`/feedback/${harbor.id}/link`, { new_theme_name: 'Client progress link', theme_id: '', expected_theme_id: '', back: '/' });
  assert.equal(flash(ok.text).type, 'ok');
  assert.match(flash(ok.text).message, /Client progress link \(a new theme\)/);
  assert.ok(!cards(ok.text).some((c) => c.id === harbor.id), 'gone from the Inbox tab');
  const linked = cards((await b.get('/?tab=linked')).text).find((c) => c.id === harbor.id);
  assert.equal(linked.theme, 'Client progress link');
  assert.ok(themeId('Client progress link'));
});

test('4. A POST to /api/inbound with the wrong secret returns 401 and nothing appears', async () => {
  const before = (await b.get('/', { accept: 'application/json' })).json().counts;
  const r = await inbound({ external_id: 'zd-1001', from_email: 'lee@acme.example', text: 'Wrong secret attempt here.' }, 'nope');
  assert.equal(r.status, 401);
  assert.deepEqual((await b.get('/', { accept: 'application/json' })).json().counts, before);
});

test('5. lee@acme.example (zd-1001) lands in the Inbox tab for Acme Corp with source Email; a repeat creates nothing', async () => {
  const r = await inbound({ external_id: 'zd-1001', from_email: 'lee@acme.example', from_name: 'Lee Wong', subject: 'Okta', text: 'Any update on SSO with Okta?' });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  const card = cards((await b.get('/')).text).find((c) => c.id === id);
  assert.equal(card.customer, 'Acme Corp');
  assert.equal(card.source, 'Email');
  const count = app.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n;
  const again = await inbound({ external_id: 'zd-1001', from_email: 'lee@acme.example', text: 'Any update on SSO with Okta?' });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).id, id);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, count);
  assert.equal(cards((await b.get('/')).text).filter((c) => c.id === id).length, 1);
});

test('6. nina@newco.example lands in Needs customer, and linking it is refused with the R3 message', async () => {
  const r = await inbound({ external_id: 'nc-1', from_email: 'nina@newco.example', text: 'Please add a calendar view for projects.' });
  const { id } = await r.json();
  const page = await b.get('/?tab=needs_customer');
  const card = cards(page.text).find((c) => c.id === id);
  assert.equal(card.customer, 'Needs customer');
  assert.match(page.text, /data-action="assign"/, 'Assign customer is offered on Needs customer');
  const refused = await b.submit(`/feedback/${id}/link`, { theme_id: themeId('CSV export'), new_theme_name: '', expected_theme_id: '', back: '/?tab=needs_customer' });
  assert.deepEqual(flash(refused.text), { type: 'err', message: 'Assign a customer before linking this to a theme.' });
  assert.ok(cards(refused.text).some((c) => c.id === id), 'still in Needs customer');
  // Assigning a customer moves it to the Inbox tab, where it can be linked.
  const harbor = app.db.prepare("SELECT id FROM customer WHERE name = 'Harbor Studio'").get().id;
  const assigned = await b.submit(`/feedback/${id}/assign`, { customer_id: harbor, back: '/?tab=needs_customer' });
  assert.equal(flash(assigned.text).type, 'ok');
  assert.ok(cards((await b.get('/')).text).some((c) => c.id === id && c.customer === 'Harbor Studio'));
});

test('7. Dismissing Olsen\'s quote requires a reason; Restore returns it to the Inbox tab with no theme', async () => {
  const olsen = cards((await b.get('/?tab=linked&q=Olsen')).text)[0];
  assert.equal(olsen.customer, 'Olsen & Co');
  const noReason = await b.submit(`/feedback/${olsen.id}/dismiss`, { reason: '', back: '/?tab=linked' });
  assert.equal(flash(noReason.text).type, 'err');
  assert.match(flash(noReason.text).message, /reason/);
  assert.equal(app.db.prepare('SELECT state FROM feedback WHERE id = ?').get(olsen.id).state, 'linked');
  const dismissed = await b.submit(`/feedback/${olsen.id}/dismiss`, { reason: 'Customer churned, request withdrawn', back: '/?tab=linked' });
  assert.equal(flash(dismissed.text).type, 'ok');
  const dpage = await b.get('/?tab=dismissed');
  assert.ok(cards(dpage.text).some((c) => c.id === olsen.id));
  assert.match(dpage.text, /Customer churned, request withdrawn/);
  assert.match(dpage.text, /data-action="restore"/);
  const restored = await b.submit(`/feedback/${olsen.id}/restore`, { back: '/?tab=dismissed' });
  assert.equal(flash(restored.text).type, 'ok');
  const inboxCard = cards((await b.get('/')).text).find((c) => c.id === olsen.id);
  assert.ok(inboxCard);
  assert.equal(inboxCard.theme, null);
  assert.equal(app.db.prepare('SELECT theme_id FROM feedback WHERE id = ?').get(olsen.id).theme_id, null);
});

test('8. On the Linked tab, Ticket + "SSO" shows only Priya Shah\'s quote', async () => {
  const page = await b.get('/?tab=linked&source=ticket&q=SSO');
  const list = cards(page.text);
  assert.equal(list.length, 1);
  assert.match(list[0].sender, /^Priya Shah/);
  assert.match(page.text, /data-count="linked">1</);
});

test('Activity screen: newest first, filterable by theme', async () => {
  const page = await b.get('/activity');
  assert.equal(page.status, 200);
  const types = [...page.text.matchAll(/data-event="([a-z_]+)"/g)].map((m) => m[1]);
  assert.equal(types[0], 'restored', 'the last action above is first');
  assert.ok(types.includes('inbound_received'));
  assert.match(page.text, /Inbound/);
  const sso = await b.get(`/activity?theme=${themeId('Single sign-on')}`);
  const ssoTypes = [...sso.text.matchAll(/data-event="([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(ssoTypes.length > 0);
  assert.ok(!ssoTypes.includes('restored') && !ssoTypes.includes('inbound_received'));
  assert.match(sso.text, /moved Single sign-on from Under review to Planned/);
  const json = (await b.get('/activity', { accept: 'application/json' })).json();
  assert.equal(json.events[0].type, 'restored');
});

test('A stale form is refused: the second person to link gets "Already linked to … by …"', async () => {
  const jo = browser(app.base);
  await jo.signInAs('jo@northwind.example');
  const target = cards((await b.get('/')).text)[0];
  // Both have the inbox open; Jo links first, then Maya submits her stale form.
  await jo.submit(`/feedback/${target.id}/link`, { theme_id: themeId('CSV export'), new_theme_name: '', expected_theme_id: '', back: '/' });
  const late = await b.submit(`/feedback/${target.id}/link`, { theme_id: themeId('Slack alerts'), new_theme_name: '', expected_theme_id: '', back: '/' });
  assert.deepEqual(flash(late.text), { type: 'err', message: 'Already linked to CSV export by Jo Park.' });
});

test('Quotes are rendered as text; pages work at phone width; signed-out actions are refused', async () => {
  await inbound({ external_id: 'xss-1', from_email: 'x@acme.example', from_name: '<b>Evil</b>', text: '<script>alert("hi")</script> please' });
  const page = await b.get('/');
  assert.ok(!page.text.includes('<script>alert("hi")</script>'));
  assert.ok(page.text.includes('&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt; please'));
  assert.ok(!page.text.includes('<b>Evil</b>'));
  assert.match(page.text, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(page.text, /@media \(max-width:640px\)/);
  const anon = browser(app.base);
  const r = await anon.post(`/feedback/${cards(page.text)[0].id}/dismiss`, { form: { reason: 'Signed out attempt' } });
  assert.equal(r.status, 401);
  assert.equal((await anon.post('/feedback', { json: { quote: 'Signed out capture attempt' } })).status, 401);
  assert.equal((await anon.get('/activity')).status, 303);
});

test('JSON API: actions return status codes and errors from the same server checks', async () => {
  const harbor = app.db.prepare("SELECT id FROM customer WHERE name = 'Harbor Studio'").get().id;
  const created = await b.post('/feedback', { json: { customer_id: harbor, source: 'other', quote: 'JSON capture of a request.' } });
  assert.equal(created.status, 201);
  const id = created.json().feedback.id;
  const refused = await b.post(`/feedback/${id}/link`, { json: { new_theme_name: 'CSV EXPORT' } });
  assert.equal(refused.status, 409);
  assert.equal(refused.json().error, 'A theme called CSV export already exists.');
  const linked = await b.post(`/feedback/${id}/link`, { json: { theme_id: themeId('CSV export') } });
  assert.equal(linked.status, 200);
  assert.equal(linked.json().feedback.state, 'linked');
  // R1: there is no route that edits a quote.
  const edit = await b.post(`/feedback/${id}`, { json: { quote: 'Rewritten words of the customer' } });
  assert.ok([404, 405].includes(edit.status));
  assert.equal(app.db.prepare('SELECT quote FROM feedback WHERE id = ?').get(id).quote, 'JSON capture of a request.');
});
