// Phase 3 acceptance checks over HTTP, in order, continuing from the end of the Phase 2 checks;
// then the daily job (cron endpoint and the development bar button) and R9 on the new screens.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, mainText } from './helpers.js';
import { dateInZone, addDaysYmd, formatDate } from '../src/format.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const settle = () => srv.app.outbox.deliverQueued();
const qtyAt = (pageHtml, code) => {
  const m = new RegExp(`<tr data-location="${code}">[\\s\\S]*?<td class="num">(\\d+) `).exec(pageHtml);
  return m ? Number(m[1]) : null;
};
const totalOf = (pageHtml) => Number(/<strong data-total="(-?\d+)"/.exec(pageHtml)[1]);
const itemRow = (listHtml, sku) => new RegExp(`<tr data-sku="${sku}">[\\s\\S]*?</tr>`).exec(listHtml)[0];
const lineIdOf = (poHtml, sku) => {
  const table = /<table class="receive-lines">[\s\S]*?<\/table>/.exec(poHtml)[0];
  return new RegExp(`<tr data-sku="${sku}">[\\s\\S]*?name="receive_(pol_[a-z0-9_]+)"`).exec(table)[1];
};
const outboxRows = (boxHtml, kind) => [...boxHtml.matchAll(new RegExp(`<tr data-kind="${kind}" data-status="[a-z]+">([\\s\\S]*?)</tr>`, 'g'))]
  .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

async function as(personId) {
  const c = srv.client();
  await c.signInAs(personId);
  return c;
}

test('Phase 2 checks first (the Phase 3 checks continue from their end)', async () => {
  const tom = await as('per_tom');
  const marco = await as('per_marco');
  assert.equal((await tom.post('/i/GC-32/use', { form: { location_id: 'loc_van2', quantity: '2' } })).status, 303);
  assert.equal((await tom.post('/i/GC-32/use', { form: { location_id: 'loc_van1', quantity: '1' } })).status, 303);
  assert.equal((await tom.post('/i/TB-33/use', { form: { location_id: 'loc_van2', quantity: '1' } })).status, 409);
  assert.equal((await marco.post('/i/GC-32/move', { form: { from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' } })).status, 303);
  assert.equal((await marco.post('/i/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } })).status, 303);
  await settle();
  const gc = await marco.get('/i/GC-32');
  assert.equal(totalOf(gc.text), 10);
});

test('check 1: suggestions list glass cleaner, 24 bottles from ProClean Wholesale at $102.00, not nitrile gloves; creating the draft makes PO-0008', async () => {
  const dana = await as('per_dana');
  const page = await dana.get('/reorder');
  assert.equal(page.status, 200);
  const t = mainText(page.text);
  assert.match(t, /ProClean Wholesale/);
  const row = itemRow(page.text, 'GC-32').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(row, /Glass cleaner, 32 oz GC-32 10 0 12 24 bottles \$4\.25 \$102\.00/);
  assert.doesNotMatch(t, /Nitrile gloves/);
  assert.doesNotMatch(page.text, /data-sku="GL-M"/);
  assert.match(page.text, /<input type="checkbox" id="sg-itm_gc32" name="item" value="itm_gc32"  ?checked>/);
  const r = await dana.post('/reorder', { form: { item: 'itm_gc32' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/purchase-orders/PO-0008?notice=created');
  const po = await dana.get(r.location);
  assert.match(mainText(po.text), /Draft PO-0008 created for ProClean Wholesale\./);
  assert.match(mainText(po.text), /Total \$102\.00/);
  // The suggestions page now points at the draft.
  assert.match(mainText((await dana.get('/reorder')).text), /already on draft PO-0008/);
});

test('check 2: sending PO-0008 emails orders@proclean.example with the line and total, expected 5 days ahead', async () => {
  const dana = await as('per_dana');
  const draft = await dana.get('/purchase-orders/PO-0008');
  const expected = addDaysYmd(dateInZone(srv.app.clock.now()), 5);
  assert.match(draft.text, new RegExp(`<input id="send-expected" name="expected_date" type="date" value="${expected}"`), 'the form defaults to today + lead time');
  const r = await dana.post('/purchase-orders/PO-0008/send', { form: { expected_date: expected } });
  assert.equal(r.status, 303);
  const page = await dana.get(r.location);
  assert.match(mainText(page.text), new RegExp(`PO-0008 sent: the email to orders@proclean\\.example is in the outbox\\. Expected ${formatDate(expected)}\\.`));
  await settle();
  const box = await dana.get('/outbox');
  const rows = outboxRows(box.text, 'po_sent');
  assert.equal(rows.length, 1);
  assert.match(rows[0], /orders@proclean\.example Purchase order PO-0008 from Brightside Cleaning Co\. Logged \(not sent\)/);
  const id = /<tr data-kind="po_sent"[\s\S]*?href="\/outbox\/(ntf_[a-z0-9]+)"/.exec(box.text)[1];
  const email = mainText((await dana.get(`/outbox/${id}`)).text);
  assert.match(email, /Glass cleaner, 32 oz: 24 bottles at \$4\.25 = \$102\.00/);
  assert.match(email, /Total: \$102\.00/);
  assert.match(email, new RegExp(`Expected delivery: ${formatDate(expected)}`));
  assert.equal(srv.app.purchasing.getPO({ role: 'admin' }, 'PO-0008').expected_date, expected);
});

test('check 3: receiving 20 boxes of gloves on PO-0007 into the Store room leaves 24 there, 27 total, no Low badge, partially received', async () => {
  const tom = await as('per_tom');
  const po = await tom.get('/purchase-orders/PO-0007');
  assert.equal(po.status, 200);
  assert.doesNotMatch(mainText(po.text), /\$/, 'staff see no costs or totals (R9)');
  assert.match(po.text, /<select id="receive-location" name="location_id"[^>]*>[\s\S]*?<option value="loc_store" selected>Store room<\/option>/);
  const gl = lineIdOf(po.text, 'GL-M');
  const vb = lineIdOf(po.text, 'VB-10');
  const r = await tom.post('/purchase-orders/PO-0007/receive', { form: { location_id: 'loc_store', [`receive_${gl}`]: '20', [`receive_${vb}`]: '0' } });
  assert.equal(r.status, 303);
  const after = await tom.get(r.location);
  assert.match(mainText(after.text), /Received into Store room: 20 boxes of Nitrile gloves, medium, box of 100\. PO-0007 is now partially received\./);
  const item = await tom.get('/i/GL-M');
  assert.equal(qtyAt(item.text, 'STORE'), 24);
  assert.equal(totalOf(item.text), 27);
  const list = await tom.get('/');
  assert.doesNotMatch(itemRow(list.text, 'GL-M'), /badge low/);
  const dana = await as('per_dana');
  const poRow = /<tr data-po="PO-0007" data-status="([a-z_]+)">[\s\S]*?<\/tr>/.exec((await dana.get('/purchase-orders')).text);
  assert.equal(poRow[1], 'partially_received');
  assert.match(poRow[0], /Partially received/);
});

test('check 4: receiving 10 vacuum bags on PO-0007 is refused with the exact message; receiving 8 marks PO-0007 received', async () => {
  const priya = await as('per_priya');
  const po = await priya.get('/purchase-orders/PO-0007');
  const vb = lineIdOf(po.text, 'VB-10');
  const gl = lineIdOf(po.text, 'GL-M');
  const refused = await priya.post('/purchase-orders/PO-0007/receive', { form: { location_id: 'loc_store', [`receive_${gl}`]: '0', [`receive_${vb}`]: '10' } });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /<p class="error" role="alert">Ordered 8, 0 received; you can receive up to 8\.<\/p>/);
  assert.match(refused.text, /<p class="field-error" id="receive-pol_[a-z0-9_]+-error">Ordered 8, 0 received; you can receive up to 8\.<\/p>/);
  assert.match(refused.text, /name="receive_pol_[a-z0-9_]+" type="number" min="0" step="1" value="10"/, 'the typed value is kept');
  const ok = await priya.post('/purchase-orders/PO-0007/receive', { form: { location_id: 'loc_store', [`receive_${vb}`]: '8' } });
  assert.equal(ok.status, 303);
  const after = await priya.get(ok.location);
  assert.match(mainText(after.text), /PO-0007 is now received\./);
  assert.doesNotMatch(after.text, /id="receive-h"/, 'no receive form on a received order');
  // A late extra receipt is refused.
  const late = await priya.post('/purchase-orders/PO-0007/receive', { form: { [`receive_${vb}`]: '1' } });
  assert.equal(late.status, 409);
  assert.match(mainText(late.text), /PO-0007 is received; deliveries can be received only against sent or partially received orders\./);
});

test('check 5: receiving all of PO-0008 takes glass cleaner to 34, clears Low; using it down to 12 sends a new low stock email', async () => {
  const marco = await as('per_marco');
  const po = await marco.get('/purchase-orders/PO-0008');
  const gc = lineIdOf(po.text, 'GC-32');
  const r = await marco.post('/purchase-orders/PO-0008/receive', { form: { location_id: 'loc_store', [`receive_${gc}`]: '24' } });
  assert.equal(r.status, 303);
  let item = await marco.get('/i/GC-32');
  assert.equal(totalOf(item.text), 34);
  assert.doesNotMatch(itemRow((await marco.get('/')).text, 'GC-32'), /badge low/);
  await settle();
  const dana = await as('per_dana');
  assert.equal(outboxRows((await dana.get('/outbox')).text, 'low_stock').length, 2, 'only the Phase 2 emails so far');
  const tom = await as('per_tom');
  // Store room 4 + 24 = 28; Van 1 2; Van 2 4. Use 22 to reach 12.
  assert.equal((await tom.post('/i/GC-32/use', { form: { location_id: 'loc_store', quantity: '20' } })).status, 303);
  await settle();
  assert.equal(outboxRows((await dana.get('/outbox')).text, 'low_stock').length, 2, 'still above 12');
  assert.equal((await tom.post('/i/GC-32/use', { form: { location_id: 'loc_store', quantity: '2' } })).status, 303);
  await settle();
  item = await tom.get('/i/GC-32');
  assert.equal(totalOf(item.text), 12);
  const rows = outboxRows((await dana.get('/outbox')).text, 'low_stock');
  assert.equal(rows.length, 4);
  assert.equal(rows.filter((x) => /Low stock: Glass cleaner, 32 oz \(12 left, reorder at 12\)/.test(x)).length, 2);
});

test('check 6: after a reset, moving the clock 6 days ahead and running the daily job puts one overdue email to Marco about PO-0007 in the outbox; again adds nothing', async () => {
  const dana = await as('per_dana');
  assert.equal((await dana.post('/dev/reset', { form: { back: '/outbox' } })).status, 303);
  assert.equal((await dana.post('/dev/clock', { form: { days: '6', hours: '0', back: '/outbox' } })).status, 303);
  const bar = await dana.get('/outbox');
  const devbar = /<div data-devbar[\s\S]*?<\/div>\s*<header/.exec(bar.text)[0];
  assert.match(devbar, /<form method="post" action="\/dev\/run-daily-job" class="inline">[\s\S]*?<button type="submit">Run daily job now<\/button>/);
  const r = await dana.post('/dev/run-daily-job', { form: { back: '/outbox' } });
  assert.equal(r.status, 303);
  const box = await dana.get(r.location);
  assert.match(box.text, /Daily job ran: 1 overdue reminder written to the outbox, 0 failed emails retried\./);
  let rows = outboxRows(box.text, 'po_overdue');
  assert.equal(rows.length, 1);
  assert.match(rows[0], /marco@brightside\.example PO-0007 from ProClean Wholesale is overdue/);
  const again = await dana.post('/dev/run-daily-job', { form: { back: '/outbox' } });
  const box2 = await dana.get(again.location);
  assert.match(box2.text, /Daily job ran: 0 overdue reminders written/);
  rows = outboxRows(box2.text, 'po_overdue');
  assert.equal(rows.length, 1);
  assert.equal(outboxRows(box2.text, '[a-z_]+').length, 1, 'nothing else in the outbox');
  // The order shows as overdue, with when the reminder went.
  const po = mainText((await dana.get('/purchase-orders/PO-0007')).text);
  assert.match(po, /Overdue/);
  assert.match(po, /Overdue reminder Sent .* to marco@brightside\.example/);
});

test('the cron endpoint needs the CRON_SECRET header; with it, it runs the same job', async () => {
  const anon = srv.client();
  assert.equal((await anon.post('/cron/daily')).status, 401);
  assert.equal((await anon.post('/cron/daily', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await anon.post('/cron/daily', { headers: { 'x-cron-secret': 'test-secret-x' } })).status, 401);
  // A signed-in admin without the secret is refused too.
  const dana = await as('per_dana');
  assert.equal((await dana.post('/cron/daily')).status, 401);
  srv.app.clock.advance(24 * 3600 * 1000);
  const ok = await anon.post('/cron/daily', { headers: { authorization: 'Bearer test-secret' } });
  assert.equal(ok.status, 200);
  const body = JSON.parse(ok.text);
  assert.deepEqual(body.overdue_reminders, [], 'PO-0007 was already reminded');
  assert.ok(body.ran_at);
  const get = await anon.get('/cron/daily', { headers: { 'x-cron-secret': 'test-secret' } });
  assert.equal(get.status, 200);
  assert.equal(srv.app.db.prepare(`SELECT COUNT(*) AS n FROM notification WHERE kind = 'po_overdue'`).get().n, 1);
});

test('R9 on the new screens and APIs: staff get no costs, no totals, no drafts, no suggestions, and no admin actions', async () => {
  const dana = await as('per_dana');
  await dana.post('/dev/reset', { form: { back: '/' } });
  const tom = await as('per_tom');
  assert.equal((await tom.get('/reorder')).status, 403);
  assert.equal((await tom.post('/reorder', { form: { item: 'itm_gc32' } })).status, 403);
  assert.equal((await tom.get('/purchase-orders/new')).status, 403);
  assert.equal((await tom.post('/purchase-orders/new', { form: { supplier_id: 'sup_metro' } })).status, 403);
  assert.equal((await tom.post('/purchase-orders/PO-0007/cancel', { form: {} })).status, 403);
  assert.equal((await tom.post('/purchase-orders/PO-0007/send', { form: {} })).status, 403);
  assert.equal((await tom.get('/api/reorder-suggestions')).status, 403);
  const list = await tom.get('/purchase-orders');
  assert.equal(list.status, 200);
  assert.doesNotMatch(mainText(list.text), /\$|PO-0006/);
  assert.match(mainText(list.text), /Purchase orders to receive/);
  const api = await tom.get('/api/purchase-orders/PO-0007');
  assert.equal(api.status, 200);
  assert.doesNotMatch(api.text, /cost|total_cents|supplier_email/);
  // A draft is invisible to staff.
  const d = await dana.post('/purchase-orders/new', { form: { supplier_id: 'sup_metro', notes: '' } });
  assert.equal(d.location, '/purchase-orders/PO-0008?notice=created');
  assert.equal((await tom.get('/purchase-orders/PO-0008')).status, 404);
  assert.equal((await tom.get('/api/purchase-orders/PO-0008')).status, 404);
  // Staff navigation shows Purchase orders but not Reorder; admins see both.
  assert.match(list.text, /<a href="\/purchase-orders" aria-current="page">Purchase orders<\/a>/);
  assert.doesNotMatch(list.text, /href="\/reorder"/);
  assert.match((await dana.get('/')).text, /href="\/reorder"/);
  // Staff can receive via the API (same rules).
  const rec = await tom.request('POST', '/api/purchase-orders/PO-0007/receive', {
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(rec.status, 422, 'empty receipt refused');
});

test('draft editing over HTTP: add a line, change it, remove it, cancel', async () => {
  const dana = await as('per_dana');
  let r = await dana.post('/purchase-orders/PO-0008/add-line', { form: { item_id: 'itm_pt12', qty_ordered: '3', unit_cost: '' } });
  assert.equal(r.status, 303);
  let page = await dana.get('/purchase-orders/PO-0008');
  assert.match(mainText(page.text), /Total \$93\.00/);
  const id = /name="qty_(pol_[a-z0-9]+)"/.exec(page.text)[1];
  r = await dana.post('/purchase-orders/PO-0008/lines', { form: { [`qty_${id}`]: '0', [`cost_${id}`]: '31.00', notes: '', save: '1' } });
  assert.equal(r.status, 422);
  assert.match(mainText(r.text), /Paper towels, case of 12 rolls: quantity must be a whole number of at least 1\./);
  r = await dana.post('/purchase-orders/PO-0008/lines', { form: { [`qty_${id}`]: '5', [`cost_${id}`]: '30.00', notes: 'Call first', save: '1' } });
  assert.equal(r.status, 303);
  page = await dana.get('/purchase-orders/PO-0008');
  assert.match(mainText(page.text), /Total \$150\.00/);
  r = await dana.post('/purchase-orders/PO-0008/lines', { form: { remove: id } });
  assert.equal(r.status, 303);
  page = await dana.get(r.location);
  assert.match(mainText(page.text), /Line removed\. .*No lines yet/);
  r = await dana.post('/purchase-orders/PO-0008/send', { form: {} });
  assert.equal(r.status, 409);
  assert.match(mainText(r.text), /PO-0008 has no lines; add at least one item before sending it\./);
  r = await dana.post('/purchase-orders/PO-0008/cancel', { form: { reason: '' } });
  assert.equal(r.status, 303);
  assert.match(mainText((await dana.get(r.location)).text), /PO-0008 cancelled\./);
});

test('production mode: no development bar or /dev/run-daily-job, but the cron endpoint works', async () => {
  const prod = await startServer({ production: true });
  try {
    const c = prod.client();
    assert.equal((await c.post('/dev/run-daily-job', { form: {} })).status, 404);
    assert.doesNotMatch((await c.get('/signin')).text, /data-devbar|Run daily job now/);
    const ok = await c.post('/cron/daily', { headers: { authorization: 'Bearer test-secret' } });
    assert.equal(ok.status, 200);
  } finally { await prod.stop(); }
  const off = await startServer({ cronSecret: '' });
  try {
    const r = await off.client().post('/cron/daily', { headers: { authorization: 'Bearer ' } });
    assert.equal(r.status, 503);
    assert.match(r.text, /CRON_SECRET is not set/);
  } finally { await off.stop(); }
});
