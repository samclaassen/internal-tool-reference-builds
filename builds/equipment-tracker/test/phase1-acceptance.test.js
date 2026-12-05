'use strict';
// The Phase 1 acceptance checks, run over HTTP against a real server and a temporary database file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

let app;
let base;
let dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-test-'));
  app = createApp({ dbPath: path.join(dir, 'app.db'), dev: true });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
});

test.after(() => {
  app.server.close();
  app.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function post(p, fields, cookie) {
  return fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie: cookie || '', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
}
async function get(p, cookie) {
  return fetch(base + p, { redirect: 'manual', headers: { cookie: cookie || '' } });
}
async function signInAs(personId) {
  const r = await post('/dev/sign-in-as', { person_id: personId, back: '/' });
  return r.headers.get('set-cookie').split(';')[0];
}
const testid = (htmlText, id) => {
  const m = new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(htmlText);
  return m ? m[1].trim() : null;
};
const addForm = (over = {}) => ({ type_id: 'type-laptop', make: 'Apple', model: 'MacBook Air 15', serial_number: '', purchase_date: '', cost: '', supplier: '', warranty_end: '', location: '', notes: '', ...over });

test('reset to seed data', async () => {
  const r = await post('/dev/reset', {});
  assert.equal(r.status, 303);
});

test('signed out: pages redirect to sign-in; unknown emails see "Ask IT to add you."', async () => {
  const r = await get('/items');
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/signin');
  const bad = await post('/dev/sign-in-email', { email: 'nobody@fernway.example' });
  assert.equal(bad.status, 403);
  assert.match(await bad.text(), /Ask IT to add you\./);
  const ok = await post('/dev/sign-in-email', { email: 'ben@fernway.example' });
  assert.equal(ok.status, 303);
});

test('an inactive person sees "Ask IT to add you."', async () => {
  app.db.prepare("UPDATE person SET active = 0 WHERE id = 'person-priya'").run();
  try {
    const cookie = await signInAs('person-priya');
    const r = await get('/', cookie);
    assert.equal(r.status, 403);
    assert.match(await r.text(), /data-testid="ask-it">Ask IT to add you\./);
  } finally {
    app.db.prepare("UPDATE person SET active = 1 WHERE id = 'person-priya'").run();
  }
});

test('check 1: Ben sees 8 items, $9,053 company value and 1 Ending soon (NW-0001)', async () => {
  const cookie = await signInAs('person-ben');
  const r = await get('/items', cookie);
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.equal(testid(page, 'total-items'), '8');
  assert.equal(testid(page, 'total-company-value'), '$9,053');
  assert.equal(testid(page, 'total-ending-soon'), '1');
  assert.equal((page.match(/data-testid="item-row-/g) || []).length, 8);
  const ending = await (await get('/items?warranty=ending_soon', cookie)).text();
  assert.deepEqual(ending.match(/data-testid="item-row-[^"]+"/g), ['data-testid="item-row-NW-0001"']);
  assert.match(page, /data-testid="dev-bar"/);
});

test('check 2: adding a laptop gives NW-0009, another gives NW-0010', async () => {
  const cookie = await signInAs('person-ben');
  const a = await post('/items', addForm(), cookie);
  assert.equal(a.status, 303);
  assert.equal(a.headers.get('location'), '/items/NW-0009');
  const b = await post('/items', addForm({ model: 'ThinkPad T14' }), cookie);
  assert.equal(b.headers.get('location'), '/items/NW-0010');
  const page = await (await get('/items/NW-0010', cookie)).text();
  assert.equal(testid(page, 'item-tag'), 'NW-0010');
  assert.match(page, /data-event-type="created"/);
});

test('check 3: serial C02XK1 is refused with the exact message', async () => {
  const cookie = await signInAs('person-ben');
  const r = await post('/items', addForm({ serial_number: 'C02XK1' }), cookie);
  assert.equal(r.status, 400);
  const page = await r.text();
  assert.equal(testid(page, 'form-error'), 'Serial C02XK1 is already on NW-0001.');
});

test('check 4: a warranty end before the purchase date is refused (add and edit)', async () => {
  const cookie = await signInAs('person-ben');
  const r = await post('/items', addForm({ purchase_date: '2026-05-01', warranty_end: '2026-04-30' }), cookie);
  assert.equal(r.status, 400);
  assert.equal(testid(await r.text(), 'form-error'), "Warranty end can&#39;t be before the purchase date.");
  const nw4 = app.db.prepare("SELECT * FROM item WHERE tag = 'NW-0004'").get();
  const e = await post('/items/NW-0004/edit', addForm({ make: 'Apple', model: 'MacBook Pro 14', serial_number: 'C02ZQ3', purchase_date: nw4.purchase_date, warranty_end: '2001-01-01', version: String(nw4.version) }), cookie);
  assert.equal(e.status, 400);
  assert.equal(app.db.prepare("SELECT warranty_end FROM item WHERE tag = 'NW-0004'").get().warranty_end, nw4.warranty_end);
});

test('check 5: Lee is refused on Items and on a direct add request', async () => {
  const cookie = await signInAs('person-lee');
  const page = await get('/items', cookie);
  assert.equal(page.status, 403);
  assert.equal(testid(await page.text(), 'access-denied'), 'Only IT can open this page.');
  const before = app.db.prepare('SELECT count(*) AS n FROM item').get().n;
  const r = await post('/items', addForm(), cookie);
  assert.equal(r.status, 403);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM item').get().n, before);
  // (Phase 2, R5: Lee may open NW-0001, which he holds; other items show only the found-item message.)
  for (const p of ['/items/new', '/items/NW-0001/edit', '/items/NW-0001/label', '/admin/types', '/admin/settings', '/people', '/admin/outbox', '/labels']) {
    assert.equal((await get(p, cookie)).status, 403, p);
  }
  const other = await (await get('/items/NW-0002', cookie)).text();
  assert.match(other, /data-testid="found-item-message">This item belongs to Fernway\. If you found it, contact it@fernway\.example\.</);
  assert.equal((await post('/admin/settings', { company_name: 'Hacked' }, cookie)).status, 403);
});

test('R11: an edit from a stale page is refused', async () => {
  const cookie = await signInAs('person-ben');
  const nw4 = app.db.prepare("SELECT * FROM item WHERE tag = 'NW-0004'").get();
  const form = addForm({ make: 'Apple', model: 'MacBook Pro 14', serial_number: 'C02ZQ3', purchase_date: nw4.purchase_date, warranty_end: nw4.warranty_end, cost: '2399', version: String(nw4.version) });
  const first = await post('/items/NW-0004/edit', { ...form, location: 'Storage room' }, cookie);
  assert.equal(first.status, 303);
  const second = await post('/items/NW-0004/edit', { ...form, location: 'London office' }, cookie);
  assert.equal(second.status, 409);
  assert.equal(testid(await second.text(), 'form-error'), 'NW-0004 changed. Reload to see the latest version.');
});

test('Admin: Types and Settings', async () => {
  const cookie = await signInAs('person-ben');
  assert.equal((await post('/admin/types', { name: 'Tablet' }, cookie)).status, 303);
  const dup = await post('/admin/types', { name: 'laptop' }, cookie);
  assert.equal(dup.status, 400);
  assert.equal((await post('/admin/types/type-other/deactivate', {}, cookie)).status, 303);
  const form = await (await get('/items/new', cookie)).text();
  assert.match(form, />Tablet</);
  assert.doesNotMatch(form, />Other</);
  const s = await post('/admin/settings', { company_name: 'Fernway', it_email: 'it@fernway.example', time_zone: 'America/New_York', warranty_notice_days: '30', tag_prefix: 'FW-' }, cookie);
  assert.equal(s.status, 303);
  const added = await post('/items', addForm(), cookie);
  assert.equal(added.headers.get('location'), '/items/FW-0011');
  const bad = await post('/admin/settings', { company_name: '', it_email: 'x', time_zone: 'Nope/Nope', warranty_notice_days: 'a', tag_prefix: '' }, cookie);
  assert.equal(bad.status, 400);
});

test('dev clock: moving forward changes today; reset restores seed data and real time', async () => {
  const cookie = await signInAs('person-ben');
  await post('/dev/clock', { days: '30', back: '/items' }, cookie);
  let page = await (await get('/items', cookie)).text();
  assert.match(page, /data-offset-days="30"/);
  // 30 days on, NW-0001 (T+20) has expired.
  assert.equal(testid(page, 'total-ending-soon'), '0');
  await post('/dev/reset', {}, cookie);
  page = await (await get('/items', cookie)).text();
  assert.match(page, /data-offset-days="0"/);
  assert.equal(testid(page, 'total-items'), '8');
  assert.equal(testid(page, 'total-ending-soon'), '1');
  const next = await post('/items', addForm(), cookie);
  assert.equal(next.headers.get('location'), '/items/NW-0009');
});

test('text is rendered as text, never HTML', async () => {
  const cookie = await signInAs('person-ben');
  const r = await post('/items', addForm({ model: '<img src=x onerror=alert(1)>' }), cookie);
  const page = await (await get(r.headers.get('location'), cookie)).text();
  assert.doesNotMatch(page, /<img src=x/);
  assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
