'use strict';
// The Phase 2 acceptance checks, in order, over HTTP against a real server, starting from a fresh reset.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const { decodeQr, modulesFromSvg } = require('../test-support/qr-decode');
const { dateInTimeZone } = require('../lib/dates');

let app;
let base;
let dir;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-p2-'));
  app = createApp({ dbPath: path.join(dir, 'app.db'), dev: true, emailLog: null });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://localhost:${app.server.address().port}`;
});

test.after(() => {
  app.server.close();
  app.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (p, fields, cookie) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie: cookie || '', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const get = (p, cookie) => fetch(base + p, { redirect: 'manual', headers: { cookie: cookie || '' } });
const page = async (p, cookie) => (await get(p, cookie)).text();
async function signInAs(personId) {
  const r = await post('/dev/sign-in-as', { person_id: personId, back: '/' });
  return r.headers.get('set-cookie').split(';')[0];
}
// Text of the first element with this data-testid (text directly inside it).
const testid = (htmlText, id) => {
  const m = new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(htmlText);
  return m ? m[1].trim() : null;
};
// The HTML of the element (tr/div/svg) carrying this data-testid, up to its closing tag.
const block = (htmlText, id, tagName = 'tr') => {
  const m = new RegExp(`<${tagName}[^>]*data-testid="${id}"[\\s\\S]*?</${tagName}>`).exec(htmlText);
  return m ? m[0] : null;
};
const unescape = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const versionOf = (htmlText) => testid(htmlText, 'field-version');
const outboxRows = () => app.db.prepare('SELECT * FROM notification ORDER BY created_at, rowid').all();
const todayText = () => {
  const d = dateInTimeZone(app.clock.now().getTime(), 'America/New_York');
  const [y, m, day] = d.split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${day}, ${y}`;
};

let ben;

test('reset to seed data', async () => {
  assert.equal((await post('/dev/reset', {})).status, 303);
  ben = await signInAs('person-ben');
  assert.equal(outboxRows().length, 0);
});

test('check 1: Ben checks out NW-0004 to Priya ("New"): Assigned, history from today, email in the outbox', async () => {
  const before = await page('/items/NW-0004', ben);
  assert.match(before, /data-testid="action-check-out"[^>]*data-allowed="true"/);
  assert.match(before, /data-testid="check-out-person-option-person-priya"/);
  const r = await post('/items/NW-0004/check-out', { person_id: 'person-priya', condition_out: 'New', version: versionOf(before) }, ben);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/items/NW-0004');
  const after = await page('/items/NW-0004', ben);
  assert.match(after, /data-testid="item-status" data-status="assigned">Assigned</);
  assert.equal(testid(after, 'item-holder'), 'Priya Nair');
  const rows = after.match(/data-testid="assignment-row-[^"]+"/g);
  assert.equal(rows.length, 1);
  const row = block(after, 'assignment-row-[^"]+');
  assert.equal(testid(row, 'assignment-person'), 'Priya Nair');
  assert.ok(testid(row, 'assignment-from').startsWith(todayText()), testid(row, 'assignment-from'));
  assert.equal(testid(row, 'assignment-to'), 'Now');
  assert.equal(testid(row, 'assignment-condition-out'), 'New');
  assert.match(after, /data-event-type="checked_out"/);

  const outbox = await page('/admin/outbox', ben);
  const mail = outboxRows().find((n) => n.subject === 'You now have NW-0004 MacBook Pro 14');
  assert.ok(mail);
  assert.equal(mail.to_email, 'priya@fernway.example');
  assert.equal(mail.status, 'logged');
  assert.match(mail.body, /NW-0004 Apple MacBook Pro 14/);
  const orow = block(outbox, `outbox-row-${mail.id}`);
  assert.equal(testid(orow, 'outbox-to'), 'priya@fernway.example');
  assert.equal(testid(orow, 'outbox-subject'), 'You now have NW-0004 MacBook Pro 14');
  assert.equal(testid(orow, 'outbox-status'), 'logged');
});

test('check 2: checking out NW-0002 to Priya is refused with the R2 message', async () => {
  const before = await page('/items/NW-0002', ben);
  const r = await post('/items/NW-0002/check-out', { person_id: 'person-priya', condition_out: '', version: versionOf(before) }, ben);
  assert.equal(r.status, 409);
  assert.equal(testid(await r.text(), 'form-error'), 'NW-0002 is assigned to Jo Park. Check it in first.');
  const nw2 = app.db.prepare("SELECT status, holder_id FROM item WHERE tag = 'NW-0002'").get();
  assert.deepEqual({ ...nw2 }, { status: 'assigned', holder_id: 'person-jo' });
});

test('check 3: transferring NW-0003 from Jo to Maya leaves two history rows and Jo holding $1,299', async () => {
  let p = await page('/items/NW-0003', ben);
  assert.equal((await post('/items/NW-0003/check-in', { condition_in: 'Good', version: versionOf(p) }, ben)).status, 303);
  p = await page('/items/NW-0003', ben);
  assert.match(p, /data-testid="item-status" data-status="in_stock"/);
  assert.equal((await post('/items/NW-0003/check-out', { person_id: 'person-maya', condition_out: 'Good', version: versionOf(p) }, ben)).status, 303);
  p = await page('/items/NW-0003', ben);
  const rows = p.match(/data-testid="assignment-row-[^"]+"/g);
  assert.equal(rows.length, 2);
  assert.match(p, /data-testid="assignment-person">Maya Chen</);
  assert.match(p, /data-testid="assignment-person">Jo Park</);
  const people = await page('/people', ben);
  const jo = block(people, 'person-row-person-jo');
  assert.equal(testid(jo, 'person-item-count'), '1');
  assert.match(jo, /data-testid="person-value" data-cents="129900">\$1,299</);
  const maya = block(people, 'person-row-person-maya');
  assert.match(maya, /data-testid="person-value" data-cents="37900">\$379</);
});

test('check 4: deactivating Lee Park is refused with a message listing NW-0001', async () => {
  const r = await post('/people/person-lee/deactivate', { back: '/people' }, ben);
  assert.equal(r.status, 409);
  assert.equal(testid(await r.text(), 'form-error'), 'Collect 1 item from Lee Park first: NW-0001 MacBook Pro 14.');
  assert.equal(app.db.prepare("SELECT active FROM person WHERE id = 'person-lee'").get().active, 1);
  // The same from the person's own page.
  const r2 = await post('/people/person-lee/deactivate', { back: '/people/person-lee' }, ben);
  assert.equal(r2.status, 409);
  assert.match(await r2.text(), /NW-0001 MacBook Pro 14/);
});

test('check 5: Jo sees only her items; NW-0001\'s URL shows only the found-item message', async () => {
  const jo = await signInAs('person-jo');
  const home = await page('/', jo);
  const rows = (home.match(/data-testid="my-item-row-[^"]+"/g) || []);
  assert.deepEqual(rows, ['data-testid="my-item-row-NW-0002"']); // NW-0003 went to Maya in check 3
  assert.match(home, /data-testid="my-past-row-/); // her past NW-0003 assignment
  assert.equal((await get('/items', jo)).status, 403);
  const r = await get('/items/NW-0001', jo);
  assert.equal(r.status, 200);
  // (The development bar, which lists every person for "sign in as", is not part of the page.)
  const found = (await r.text()).replace(/<section class="devbar"[\s\S]*?<\/section>/, '');
  assert.equal(testid(found, 'found-item-message'), 'This item belongs to Fernway. If you found it, contact it@fernway.example.');
  for (const leak of ['MacBook', 'Lee Park', 'C02XK1', 'NW-0001', 'assignment-history', 'event-log']) {
    assert.ok(!found.includes(leak), `found-item page leaks ${leak}`);
  }
  // Her own item opens.
  const own = await page('/items/NW-0002', jo);
  assert.match(own, /data-testid="item-holder-view"/);
  // Signed out, the QR link also shows only the found-item message.
  const anon = await get('/items/NW-0001');
  assert.equal(anon.status, 200);
  assert.equal(testid(await anon.text(), 'found-item-message'), 'This item belongs to Fernway. If you found it, contact it@fernway.example.');
  // Employees cannot run IT actions directly.
  const nw2 = app.db.prepare("SELECT version FROM item WHERE tag = 'NW-0002'").get().version;
  assert.equal((await post('/items/NW-0002/check-in', { version: String(nw2) }, jo)).status, 403);
  assert.equal(app.db.prepare("SELECT status FROM item WHERE tag = 'NW-0002'").get().status, 'assigned');
});

test('check 6: Lee reports a problem with NW-0001; both IT admins get the email', async () => {
  const lee = await signInAs('person-lee');
  const home = await page('/', lee);
  assert.match(home, /data-testid="report-problem-form-NW-0001"/);
  const r = await post('/items/NW-0001/report-problem', { note: 'Battery drains in two hours', back: '/my' }, lee);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/my');
  const mails = outboxRows().filter((n) => n.subject === 'Problem reported with NW-0001 by Lee Park');
  assert.deepEqual(mails.map((m) => m.to_email).sort(), ['ben@fernway.example', 'dana@fernway.example']);
  assert.ok(mails.every((m) => m.status === 'logged' && m.body.includes('Battery drains in two hours')));
  const item = await page('/items/NW-0001', ben);
  assert.match(item, /data-event-type="problem_reported"/);
  // Jo cannot report a problem with Lee's laptop.
  const jo = await signInAs('person-jo');
  assert.equal((await post('/items/NW-0001/report-problem', { note: 'Not mine at all' }, jo)).status, 403);
  // A blank note is refused.
  const blank = await post('/items/NW-0001/report-problem', { note: '', back: '/my' }, lee);
  assert.equal(blank.status, 400);
});

test('check 7: retiring assigned NW-0001 is refused; marking NW-0005 lost closes Sam\'s assignment with "Lost"', async () => {
  let p = await page('/items/NW-0001', ben);
  assert.match(p, /data-testid="action-retire"[^>]*data-allowed="false"/);
  const r = await post('/items/NW-0001/retire', { reason: 'Battery failure', version: versionOf(p) }, ben);
  assert.equal(r.status, 409);
  assert.equal(testid(await r.text(), 'form-error'), "Can&#39;t retire NW-0001: it is assigned to Lee Park. Only items that are in stock or in repair can be retired.");
  assert.equal(app.db.prepare("SELECT status FROM item WHERE tag = 'NW-0001'").get().status, 'assigned');

  const itemsBefore = await page('/items', ben);
  assert.equal(testid(itemsBefore, 'total-company-value'), '$9,053');
  p = await page('/items/NW-0005', ben);
  const lost = await post('/items/NW-0005/mark-lost', { note: 'Left on a train', version: versionOf(p) }, ben);
  assert.equal(lost.status, 303);
  p = await page('/items/NW-0005', ben);
  assert.match(p, /data-testid="item-status" data-status="lost"/);
  const row = block(p, 'assignment-row-[^"]+');
  assert.equal(testid(row, 'assignment-person'), 'Sam Okafor');
  assert.equal(testid(row, 'assignment-condition-in'), 'Lost');
  assert.notEqual(testid(row, 'assignment-to'), 'Now');
  const itemsAfter = await page('/items', ben);
  assert.equal(testid(itemsAfter, 'total-company-value'), '$8,154');
});

test('check 8: the label for NW-0004 shows Fernway, the tag, the model and a QR code that opens NW-0004', async () => {
  const r = await get('/items/NW-0004/label', ben);
  assert.equal(r.status, 200);
  const p = await r.text();
  const label = block(p, 'label-NW-0004', 'div');
  assert.ok(label);
  assert.equal(testid(p, 'label-company'), 'Fernway');
  assert.equal(testid(p, 'label-tag'), 'NW-0004');
  assert.equal(testid(p, 'label-make-model'), 'Apple MacBook Pro 14');
  const svg = /<svg[^>]*data-testid="label-qr"[\s\S]*?<\/svg>/.exec(p)[0];
  const url = unescape(/data-qr-url="([^"]+)"/.exec(svg)[1]);
  assert.equal(url, `${base}/items/NW-0004`);
  assert.equal(decodeQr(modulesFromSvg(svg)).text, url);
  const opened = await get(new URL(url).pathname, ben);
  assert.equal(opened.status, 200);
  assert.equal(testid(await opened.text(), 'item-tag'), 'NW-0004');
  // Priya (the holder) opens it too; the item page's label preview has the same QR code.
  const priya = await signInAs('person-priya');
  assert.match(await page('/items/NW-0004', priya), /data-testid="item-holder-view"/);
  assert.match(await page('/items/NW-0004', ben), /<svg[^>]*data-testid="label-qr"[^>]*data-qr-url="http:\/\/localhost:\d+\/items\/NW-0004"/);
  // A sheet for a selection.
  const sheet = await page('/labels?tag=NW-0001&tag=NW-0004', ben);
  assert.equal((sheet.match(/data-testid="label-NW-/g) || []).length, 2);
  assert.equal((await get('/items/NW-0004/label', priya)).status, 403);
});

test('R13: events are written for every action and never edited or deleted', async () => {
  const count = (type) => app.db.prepare('SELECT count(*) AS n FROM event WHERE type = ? AND (data IS NULL OR json_extract(data, \'$.source\') IS NULL)').get(type).n;
  assert.equal(count('checked_out'), 2); // NW-0004 to Priya, NW-0003 to Maya
  assert.equal(count('checked_in'), 1); // NW-0003 from Jo
  assert.equal(count('problem_reported'), 1);
  assert.equal(count('marked_lost'), 1);
  assert.throws(() => app.db.prepare('DELETE FROM event').run(), /append-only/);
});
