// Phase 2 acceptance checks over HTTP, in order on one fresh seed, plus the new screens.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, mainText } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

const settle = () => srv.app.outbox.deliverQueued();
const qtyAt = (pageHtml, code) => {
  const m = new RegExp(`<tr data-location="${code}">[\\s\\S]*?<td class="num">(\\d+) `).exec(pageHtml);
  return m ? Number(m[1]) : null;
};
const totalOf = (pageHtml) => Number(/<strong data-total="(-?\d+)"/.exec(pageHtml)[1]);
const selectedOption = (pageHtml, selectId) => {
  const sel = new RegExp(`<select id="${selectId}"[\\s\\S]*?</select>`).exec(pageHtml)[0];
  return /<option value="([^"]*)" selected>/.exec(sel)?.[1] ?? null;
};

async function as(personId) {
  const c = srv.client();
  await c.signInAs(personId);
  return c;
}

test('check 1: Tom uses 2 glass cleaner at Van 2; Van 2 0, total 11, one low email each for Dana and Marco; 1 more at Van 1 sends nothing', async () => {
  const tom = await as('per_tom');
  const r = await tom.post('/i/GC-32/use', { form: { location_id: 'loc_van2', quantity: '2' } });
  assert.equal(r.status, 303);
  assert.match(r.location, /^\/i\/GC-32\?recorded=mov_[a-z0-9]+&location=VAN2$/);
  const page = await tom.get(r.location);
  assert.equal(qtyAt(page.text, 'VAN2'), 0);
  assert.equal(totalOf(page.text), 11);
  const t = mainText(page.text);
  assert.match(t, /Recorded: Tom Bell used 2 bottles of Glass cleaner, 32 oz at Van 2\. Van 2 now has 0; 11 in total\./);
  assert.match(t, /a low stock email went to every admin/);
  assert.equal(selectedOption(page.text, 'use-location'), 'loc_van2');
  await settle();

  const dana = await as('per_dana');
  const box = await dana.get('/outbox');
  assert.equal(box.status, 200);
  const rows = [...box.text.matchAll(/<tr data-kind="low_stock" data-status="logged">([\s\S]*?)<\/tr>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  assert.equal(rows.length, 2);
  assert.ok(rows.some((x) => /dana@brightside\.example Low stock: Glass cleaner, 32 oz \(11 left, reorder at 12\) Logged \(not sent\)/.test(x)), rows.join('\n'));
  assert.ok(rows.some((x) => /marco@brightside\.example Low stock: Glass cleaner, 32 oz \(11 left, reorder at 12\)/.test(x)));
  assert.match(mainText(box.text), /No email provider is configured, so emails are written here and logged, not sent ?\./);
  // The email itself opens from the outbox.
  const id = /href="\/outbox\/(ntf_[a-z0-9]+)"/.exec(box.text)[1];
  const one = await dana.get(`/outbox/${id}`);
  assert.equal(one.status, 200);
  assert.match(mainText(one.text), /Glass cleaner, 32 oz \(GC-32\) is low: 11 bottles left/);

  const again = await tom.post('/i/GC-32/use', { form: { location_id: 'loc_van1', quantity: '1' } });
  assert.equal(again.status, 303);
  await settle();
  const box2 = await dana.get('/outbox');
  assert.equal([...box2.text.matchAll(/<tr data-kind="low_stock"/g)].length, 2, 'no further email');
  assert.equal(totalOf((await tom.get('/i/GC-32')).text), 10);
  // Staff cannot open the outbox.
  assert.equal((await tom.get('/outbox')).status, 403);
  assert.equal((await tom.get(`/outbox/${id}`)).status, 403);
});

test('check 2: Tom using 1 case of trash bags at Van 2 is refused with "Only 0 on hand at Van 2."', async () => {
  const tom = await as('per_tom');
  const r = await tom.post('/i/TB-33/use', { form: { location_id: 'loc_van2', quantity: '1' } });
  assert.equal(r.status, 409);
  assert.match(mainText(r.text), /Only 0 on hand at Van 2\./);
  assert.match(r.text, /<p class="error" role="alert">Only 0 on hand at Van 2\.<\/p>/);
  assert.equal(totalOf(r.text), 6, 'nothing recorded');
  const api = await tom.request('POST', '/api/items/TB-33/use', { headers: { 'content-type': 'application/json' }, form: undefined });
  assert.equal(api.status, 422, 'API validates too');
});

test('check 3: Marco moves 4 glass cleaner from the Store room to Van 2; one move in the history showing both locations', async () => {
  const marco = await as('per_marco');
  const r = await marco.post('/i/GC-32/move', { form: { from_location_id: 'loc_store', to_location_id: 'loc_van2', quantity: '4' } });
  assert.equal(r.status, 303);
  const page = await marco.get(r.location);
  assert.equal(qtyAt(page.text, 'STORE'), 4);
  assert.equal(qtyAt(page.text, 'VAN2'), 4);
  assert.equal(totalOf(page.text), 10);
  const moves = [...page.text.matchAll(/<tr data-type="move">([\s\S]*?)<\/tr>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  const last = moves.at(-1);
  assert.match(last, /Move Store room → Van 2 4 moved 10 Marco Silva/);
  assert.match(mainText(page.text), /Recorded: Marco Silva moved 4 bottles of Glass cleaner, 32 oz from Store room to Van 2\. Store room now has 4 and Van 2 has 4; 10 in total\./);
  // Same source and destination is refused on the page.
  const same = await marco.post('/i/GC-32/move', { form: { from_location_id: 'loc_store', to_location_id: 'loc_store', quantity: '1' } });
  assert.equal(same.status, 422);
  assert.match(mainText(same.text), /The destination must be different from the source/);
});

test('check 4: Marco adjusts mop heads in the Store room by -2 (Damaged) leaving 16; Tom has no Adjust button and a direct request is refused', async () => {
  const marco = await as('per_marco');
  const page0 = await marco.get('/i/MH-01');
  assert.match(page0.text, />Adjust<\/button>/);
  const r = await marco.post('/i/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } });
  assert.equal(r.status, 303);
  const page = await marco.get(r.location);
  assert.equal(totalOf(page.text), 16);
  assert.match(mainText(page.text), /Adjust Store room -2 16 Marco Silva Damaged/);

  const tom = await as('per_tom');
  const tomPage = await tom.get('/i/MH-01');
  assert.ok(!/>Adjust<\/button>/.test(tomPage.text));
  assert.ok(!/id="adjust"/.test(tomPage.text));
  assert.ok(!/>Adjust<\/button>/.test((await tom.get('/l/STORE')).text));
  const direct = await tom.post('/i/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } });
  assert.equal(direct.status, 403);
  assert.match(mainText(direct.text), /Only admins can adjust stock\./);
  assert.equal((await tom.post('/l/STORE/adjust', { form: { item_id: 'itm_mh01', quantity: '-2', reason: 'Damaged' } })).status, 403);
  const api = await tom.post('/api/items/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } });
  assert.equal(api.status, 403);
  assert.equal(JSON.parse(api.text).error, 'Only admins can adjust stock.');
  assert.equal(totalOf((await marco.get('/i/MH-01')).text), 16, 'nothing changed');
  // A missing reason is shown on the page.
  const bad = await marco.post('/i/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: '' } });
  assert.equal(bad.status, 422);
  assert.match(mainText(bad.text), /Choose a reason/);
});

test('check 5: the label sheet has item labels with QR codes three across; Priya opening a label link sees Use set to Van 1', async () => {
  const dana = await as('per_dana');
  const labels = await dana.get('/labels');
  assert.equal(labels.status, 200);
  assert.match(labels.text, /<form method="get" action="\/labels\/sheet"/);
  const skus = [...labels.text.matchAll(/name="item" value="([^"]+)" checked/g)].map((m) => m[1]);
  assert.equal(skus.length, 8);
  const qs = new URLSearchParams();
  for (const s of skus) qs.append('item', s);
  qs.append('copies.GC-32', '3');
  qs.append('location', 'VAN1');
  const sheet = await dana.get(`/labels/sheet?${qs}`);
  assert.equal(sheet.status, 200);
  const itemLabels = [...sheet.text.matchAll(/<div class="label item-label" data-label="item" data-url="([^"]+)">/g)].map((m) => m[1]);
  assert.equal(itemLabels.length, 10, '8 items, glass cleaner three times');
  assert.equal(itemLabels.filter((u) => u === `${srv.base}/i/GC-32`).length, 3);
  assert.equal((sheet.text.match(/<svg [^>]*class="qr"/g) || []).length, 11);
  assert.match(sheet.text, /data-url="http:\/\/127\.0\.0\.1:\d+\/l\/VAN1"/);
  assert.match(mainText(sheet.text), /11 labels on 1 US Letter sheet of 30 \(3 across, 10 down/);
  assert.equal((sheet.text.match(/<section class="sheet"/g) || []).length, 1);
  assert.equal((sheet.text.match(/<div class="label /g) || []).length, 30, 'a full sheet of 30 slots');
  const css = (await dana.get('/static/app.css')).text;
  assert.match(css, /grid-template-columns: repeat\(3, 2\.625in\)/);
  assert.match(css, /grid-template-rows: repeat\(10, 1in\)/);
  // Item name and SKU are printed on the label.
  assert.match(sheet.text, /<span class="label-name">Glass cleaner, 32 oz<\/span><span class="label-sku">GC-32<\/span>/);
  // More than 30 labels make a second sheet; skipped positions are left blank.
  const two = await dana.get('/labels/sheet?item=MH-01&copies.MH-01=25&skip=10');
  assert.equal((two.text.match(/<section class="sheet"/g) || []).length, 2);
  assert.equal((two.text.match(/class="label blank"/g) || []).length, 10 + 25);
  // Staff cannot print labels.
  const tom = await as('per_tom');
  assert.equal((await tom.get('/labels')).status, 403);
  assert.equal((await tom.get(`/labels/sheet?${qs}`)).status, 403);

  // Priya follows the label link with her phone: sign in, then the item page with Use set to Van 1.
  const priya = srv.client();
  const link = new URL(itemLabels[0]).pathname;
  const first = await priya.get(link);
  assert.equal(first.status, 303);
  const back = await priya.post('/dev/sign-in-as', { form: { person_id: 'per_priya', back: first.location } });
  assert.equal(back.location, link);
  const page = await priya.get(link);
  assert.equal(page.status, 200);
  assert.equal(selectedOption(page.text, 'use-location'), 'loc_van1');
  assert.match(page.text, /data-step="1" data-target="use-quantity"/, 'quantity stepper');
  assert.ok(!/\$\d/.test(mainText(page.text)), 'no money shown to staff');
});

test('check 6: typing 012345678905 into Scan opens glass cleaner, and VAN1 opens the Van 1 page', async () => {
  const priya = await as('per_priya');
  const scan = await priya.get('/scan');
  assert.equal(scan.status, 200);
  assert.match(scan.text, /<label for="code">Barcode, SKU or location code<\/label>/);
  assert.match(scan.text, /data-scanner/);
  const r = await priya.get('/scan?code=012345678905');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/i/GC-32');
  const v = await priya.get('/scan?code=VAN1');
  assert.equal(v.location, '/l/VAN1');
  assert.equal((await priya.get('/scan?code=van1')).location, '/l/VAN1');
  assert.equal((await priya.get('/scan?code=mh-01')).location, '/i/MH-01', 'a SKU opens the item');
  assert.equal((await priya.get(`/scan?code=${encodeURIComponent(srv.base + '/i/DS-1G')}`)).location, '/i/DS-1G', 'a scanned label URL');
  assert.equal((await priya.get('/scan?code=%20%20')).status, 422);
  const page = await priya.get('/l/VAN1');
  assert.equal(page.status, 200);
  assert.match(mainText(page.text), /Van 1 VAN1/);
});

test('scan: a barcode that matches nothing offers admins "Create item with this barcode" and tells staff "No item has this barcode"', async () => {
  const tom = await as('per_tom');
  const s = await tom.get('/scan?code=4006381333931');
  assert.equal(s.status, 200);
  assert.match(mainText(s.text), /No item has this barcode\./);
  assert.ok(!/Create item with this barcode/.test(s.text));
  const dana = await as('per_dana');
  const a = await dana.get('/scan?code=4006381333931');
  assert.match(a.text, /<a class="button" href="\/items\/new\?barcode=4006381333931">Create item with this barcode<\/a>/);
  const form = await dana.get('/items/new?barcode=4006381333931');
  assert.match(form.text, /name="barcode" type="text" value="4006381333931"/);
});

test('location page: every item there with its quantity and a one-tap Use; Use, Move and Adjust work from it', async () => {
  const priya = await as('per_priya');
  const page = await priya.get('/l/VAN1');
  const rows = [...page.text.matchAll(/<tr data-sku="([^"]+)">[\s\S]*?data-quantity="(\d+)"/g)].map((m) => [m[1], Number(m[2])]);
  const here = Object.fromEntries(rows);
  assert.equal(here['DS-1G'], 1);
  assert.equal(here['GC-32'], 2, 'after check 1 (Tom used one at Van 1)');
  assert.match(page.text, /<button type="submit">Use 1<span class="visually-hidden"> jug of Disinfectant concentrate, 1 gal<\/span><\/button>/);
  const one = await priya.post('/l/VAN1/use', { form: { item_id: 'itm_ds1g', quantity: '1' } });
  assert.equal(one.status, 303);
  assert.match(one.location, /^\/l\/VAN1\?recorded=mov_/);
  const after1 = await priya.get(one.location);
  assert.match(mainText(after1.text), /Recorded: Priya Shah used 1 jug of Disinfectant concentrate, 1 gal at Van 1\. Van 1 now has 0; 7 in total\./);
  assert.match(mainText(after1.text), /None left here .*Disinfectant concentrate, 1 gal DS-1G 0 jugs/);
  // The last one is gone: tapping again is refused with the R1 message.
  const again = await priya.post('/l/VAN1/use', { form: { item_id: 'itm_ds1g', quantity: '1' } });
  assert.equal(again.status, 409);
  assert.match(mainText(again.text), /Only 0 on hand at Van 1\./);
  // Move from the location page.
  const mv = await priya.post('/l/VAN1/move', { form: { item_id: 'itm_mf24', from_location_id: 'loc_van1', to_location_id: 'loc_van2', quantity: '1' } });
  assert.equal(mv.status, 303);
  assert.equal(srv.app.stock.onHandAt('itm_mf24', 'loc_van2'), 3);
  const noItem = await priya.post('/l/VAN1/use', { form: { item_id: '', quantity: '1' } });
  assert.equal(noItem.status, 422);
  assert.match(mainText(noItem.text), /Choose an item\./);
  // Admins adjust from the location page.
  const dana = await as('per_dana');
  const dp = await dana.get('/l/VAN1');
  assert.match(dp.text, />Adjust<\/button>/);
  const adj = await dana.post('/l/VAN1/adjust', { form: { item_id: 'itm_ds1g', quantity: '2', reason: 'Found' } });
  assert.equal(adj.status, 303);
  assert.equal(srv.app.stock.onHandAt('itm_ds1g', 'loc_van1'), 2);
  assert.equal((await dana.get('/l/NOPE')).status, 404);
  assert.ok(!/\$\d/.test(mainText(page.text)), 'no money shown to staff');
});

test('JSON API: use and move follow the same rules', async () => {
  const tom = await as('per_tom');
  const ok = await tom.request('POST', '/api/items/MH-01/use', { headers: { 'content-type': 'application/json' } });
  assert.equal(ok.status, 422);
  const init = { method: 'POST', headers: { 'content-type': 'application/json', cookie: tom.cookieHeader() }, body: JSON.stringify({ location_id: 'VAN2', quantity: 1 }) };
  const res = await fetch(`${srv.base}/api/items/MH-01/use`, init);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.item.sku, 'MH-01');
  assert.equal(body.total, 15);
  assert.ok(!('unit_cost_cents' in body.item), 'R9 for staff');
  const refused = await fetch(`${srv.base}/api/items/TB-33/use`, { ...init, body: JSON.stringify({ location_id: 'loc_van2', quantity: 1 }) });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, 'Only 0 on hand at Van 2.');
});

test('new screens have one <main>, the development bar, and the right navigation', async () => {
  const dana = await as('per_dana');
  for (const p of ['/scan', '/labels', '/labels/sheet?item=GC-32', '/outbox', '/l/STORE', '/i/GC-32']) {
    const r = await dana.get(p);
    assert.equal(r.status, 200, p);
    assert.equal((r.text.match(/<main\b/g) || []).length, 1, p);
    assert.match(r.text, /<div data-devbar/, p);
  }
  const nav = (await dana.get('/')).text;
  for (const label of ['Items', 'Scan', 'Labels', 'Outbox']) assert.match(nav, new RegExp(`<a href="[^"]+"[^>]*>${label}</a>`));
  const tomNav = (await (await as('per_tom')).get('/')).text;
  assert.match(tomNav, /<a href="\/scan"/);
  assert.ok(!/href="\/outbox"/.test(tomNav) && !/href="\/labels"/.test(tomNav));
  const js = await dana.get('/static/app.js');
  assert.equal(js.status, 200);
  assert.match(js.text, /BarcodeDetector/);
});

test('dev reset empties the outbox and restores the seed quantities', async () => {
  const dana = await as('per_dana');
  await dana.post('/dev/reset', { form: { back: '/' } });
  assert.match(mainText((await dana.get('/outbox')).text), /The outbox is empty\./);
  const page = await dana.get('/i/GC-32');
  assert.equal(totalOf(page.text), 13);
  assert.equal(srv.app.domain.getItemRowById('itm_gc32').low_alerted, 0);
});
