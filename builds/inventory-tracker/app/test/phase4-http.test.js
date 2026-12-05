// Phase 4 acceptance checks over HTTP, in order, from a fresh load of the seed; then the screens'
// permission rules (blind counts for staff, reports for admins only) and production mode.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, mainText } from './helpers.js';
import { SESSION_COOKIE } from '../src/auth.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.app.outbox.deliverQueued(); await srv.stop(); });

const settle = () => srv.app.outbox.deliverQueued();
const strip = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const rowOf = (pageHtml, attr, value) => {
  const m = new RegExp(`<tr ${attr}="${value}"[^>]*>[\\s\\S]*?</tr>`).exec(pageHtml);
  return m ? m[0] : null;
};
const VAN1_SEED = { itm_gc32: 3, itm_glm: 2, itm_ds1g: 1, itm_mf24: 2, itm_mh01: 3, itm_vb10: 1, itm_tb33: 1, itm_pt12: 1 };

async function as(personId) {
  const c = srv.client();
  await c.signInAs(personId);
  return c;
}

function countForm(values, action) {
  const form = { action };
  for (const [id, v] of Object.entries(values)) { form[`counted_${id}`] = String(v); form[`orig_${id}`] = ''; }
  return form;
}

test('check 1: after a reset, the value report shows Store room $805.20, Van 1 $197.30, Van 2 $130.55 and a total of $1,133.05', async () => {
  const dana = await as('per_dana');
  const reset = await dana.post('/dev/reset', { form: { back: '/reports' } });
  assert.equal(reset.status, 303);
  const page = await dana.get('/reports');
  assert.equal(page.status, 200);
  assert.match(strip(rowOf(page.text, 'data-location', 'STORE')), /Store room 52 \$805\.20/);
  assert.match(strip(rowOf(page.text, 'data-location', 'VAN1')), /Van 1 14 \$197\.30/);
  assert.match(strip(rowOf(page.text, 'data-location', 'VAN2')), /Van 2 10 \$130\.55/);
  const table = /<table aria-labelledby="value-location"[\s\S]*?<\/table>/.exec(page.text)[0];
  assert.match(strip(/<tfoot>[\s\S]*?<\/tfoot>/.exec(table)[0]), /Total 76 \$1,133\.05/);
  // The other reports are on the same page.
  const t = mainText(page.text);
  assert.match(t, /Stock value by supplier/);
  assert.match(strip(rowOf(page.text, 'data-supplier', 'Metro Paper Co.')), /\$355\.00/);
  assert.match(strip(rowOf(page.text, 'data-supplier', 'ProClean Wholesale')), /\$778\.05/);
  assert.match(strip(rowOf(/<table aria-labelledby="low"[\s\S]*?<\/table>/.exec(page.text)[0], 'data-sku', 'GL-M')), /Nitrile gloves, medium, box of 100 GL-M ProClean Wholesale 7 boxes 10 20 27 Covered by open orders/);
  assert.match(page.text, /<a href="\/reports">Reports<\/a>|<a href="\/reports" aria-current="page">Reports<\/a>/);
});

test('check 2: Priya starts a count at Van 1, never sees expected quantities, enters microfiber 1, gloves 3 and the seed quantity for the rest, and submits', async () => {
  const priya = await as('per_priya');
  const list = await priya.get('/counts');
  assert.equal(list.status, 200);
  assert.match(list.text, /<option value="loc_van1" selected>Van 1<\/option>/, 'starts on her default location');
  const r = await priya.post('/counts/start', { form: { location_id: 'loc_van1' } });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/counts/C-0001?notice=started');
  const page = await priya.get(r.location);
  assert.equal(page.status, 200);
  const t = mainText(page.text);
  assert.match(t, /C-0001 started at Van 1/);
  assert.match(t, /blind count: expected quantities are not shown/);
  assert.doesNotMatch(t, /Expected|On hand now|Difference/);
  const table = /<table class="count-lines">[\s\S]*?<\/table>/.exec(page.text)[0];
  assert.equal((table.match(/name="counted_itm_[a-z0-9]+"/g) || []).length, 8);
  assert.equal((table.match(/value=""/g) || []).length, 16, 'every counted box and its orig are empty');
  // Nothing in the table reveals a quantity: strip SKUs and the only digits left would be leaks.
  const visible = strip(table).replace(/[A-Z]{2}-[0-9A-Z]+/g, '').replace(/32 oz|box of 100|1 gal|pack of 24|pack of 10|33 gal|case of 250|case of 12|Van 1/g, '');
  assert.doesNotMatch(visible, /\d/, `no numbers in the count table: ${visible}`);
  const api = await priya.get('/api/counts/C-0001');
  assert.equal(api.status, 200);
  assert.doesNotMatch(api.text, /expected|on_hand|difference|value_cents/);
  // Save part, then submit the rest.
  const save = await priya.post('/counts/C-0001/lines', { form: countForm({ itm_mf24: 1, itm_glm: 3 }, 'save') });
  assert.equal(save.status, 303);
  const saved = await priya.get('/counts/C-0001');
  assert.match(mainText(saved.text), /2 of 8 lines counted/);
  const missing = await priya.post('/counts/C-0001/lines', { form: { action: 'submit' } });
  assert.equal(missing.status, 422);
  assert.match(mainText(missing.text), /Enter a counted quantity for every line before submitting \(6 missing\)/);
  const rest = { ...VAN1_SEED };
  delete rest.itm_mf24; delete rest.itm_glm;
  const sub = await priya.post('/counts/C-0001/lines', { form: countForm(rest, 'submit') });
  assert.equal(sub.status, 303);
  assert.equal(sub.location, '/counts/C-0001?notice=submitted');
  const done = await priya.get(sub.location);
  assert.match(mainText(done.text), /C-0001 submitted\. The admins have been emailed to review it\./);
  assert.doesNotMatch(mainText(done.text), /Expected|Difference|\$/);
  assert.doesNotMatch((await priya.get('/api/counts/C-0001')).text, /expected|on_hand|difference/);
  // Priya cannot approve.
  assert.equal((await priya.post('/counts/C-0001/approve', { form: {} })).status, 403);
});

test('check 3: Dana sees two differences, microfiber -1 (-$18.00) and gloves +1 (+$9.80); approving posts two count movements and Van 1 becomes $189.10', async () => {
  await settle();
  const dana = await as('per_dana');
  const box = await dana.get('/outbox');
  const subjects = [...box.text.matchAll(/<tr data-kind="count_submitted"[\s\S]*?<\/tr>/g)].map((m) => strip(m[0]));
  assert.equal(subjects.length, 2);
  assert.ok(subjects.some((s) => /dana@brightside\.example Count C-0001 at Van 1 is ready to review \(2 differences\)/.test(s)));
  assert.ok(subjects.some((s) => /marco@brightside\.example Count C-0001 at Van 1 is ready to review \(2 differences\)/.test(s)));
  const page = await dana.get('/counts/C-0001');
  assert.equal(page.status, 200);
  const t = mainText(page.text);
  assert.match(t, /2 differences, net -\$8\.20/);
  assert.match(strip(rowOf(page.text, 'data-sku', 'MF-24')), /Microfiber cloths, pack of 24 MF-24 2 2 1 -1 -\$18\.00/);
  assert.match(strip(rowOf(page.text, 'data-sku', 'GL-M')), /Nitrile gloves, medium, box of 100 GL-M 2 2 3 \+1 \+\$9\.80/);
  assert.equal((page.text.match(/data-difference="0"/g) || []).length, 6);
  const list = await dana.get('/counts');
  assert.match(strip(rowOf(list.text, 'data-count', 'C-0001')), /C-0001 Van 1 Submitted .* Priya Shah Priya Shah — 8 of 8 2 -\$8\.20/);
  const before = srv.app.db.prepare(`SELECT COUNT(*) AS n FROM movement WHERE type = 'count'`).get().n;
  const ok = await dana.post('/counts/C-0001/approve', { form: {} });
  assert.equal(ok.status, 303);
  const approved = await dana.get(ok.location);
  assert.match(mainText(approved.text), /C-0001 approved\./);
  assert.match(mainText(approved.text), /2 count movements posted, net -\$8\.20/);
  assert.equal(srv.app.db.prepare(`SELECT COUNT(*) AS n FROM movement WHERE type = 'count'`).get().n, before + 2);
  const reports = await dana.get('/reports');
  assert.match(strip(rowOf(reports.text, 'data-location', 'VAN1')), /Van 1 14 \$189\.10/);
  // The item page history shows the count movement with its number.
  const item = await dana.get('/i/MF-24');
  assert.match(item.text, /<a href="\/counts\/C-0001">C-0001<\/a>/);
  assert.match(strip(rowOf(item.text, 'data-location', 'VAN1')), /Van 1 1 pack/);
});

test('check 4: in a second count at Van 1, using 1 disinfectant there before approval flags the line, and approval waits until Dana recounts', async () => {
  const priya = await as('per_priya');
  const dana = await as('per_dana');
  const r = await priya.post('/counts/start', { form: { location_id: 'loc_van1' } });
  assert.equal(r.location, '/counts/C-0002?notice=started');
  // Only one count at a time at Van 1, with a link to the open one.
  const tom = await as('per_tom');
  const dup = await tom.post('/counts/start', { form: { location_id: 'loc_van1' } });
  assert.equal(dup.status, 409);
  assert.match(mainText(dup.text), /Count C-0002 is already open at Van 1\./);
  assert.match(dup.text, /<a href="\/counts\/C-0002">Open C-0002<\/a>/);
  const now = { ...VAN1_SEED, itm_mf24: 1, itm_glm: 3 };
  assert.equal((await priya.post('/counts/C-0002/lines', { form: countForm(now, 'submit') })).status, 303);
  // Before approval, disinfectant is used at Van 1.
  assert.equal((await priya.post('/i/DS-1G/use', { form: { location_id: 'loc_van1', quantity: '1' } })).status, 303);
  const page = await dana.get('/counts/C-0002');
  const ds = strip(rowOf(page.text, 'data-sku', 'DS-1G'));
  assert.match(ds, /Disinfectant concentrate, 1 gal DS-1G 1 0 1 \+1 \+\$22\.75 Changed during count Needs a recount or confirmation\./);
  assert.match(page.text, /Confirm 1<span class="visually-hidden"> for Disinfectant concentrate, 1 gal<\/span>/);
  assert.match(mainText(page.text), /Changed during count: recount or confirm Disinfectant concentrate, 1 gal before approving\./);
  // Staff also see the flag (it does not reveal expected quantities).
  assert.match(strip(rowOf((await priya.get('/counts/C-0002')).text, 'data-sku', 'DS-1G')), /Changed during count/);
  const refused = await dana.post('/counts/C-0002/approve', { form: {} });
  assert.equal(refused.status, 409);
  assert.match(mainText(refused.text), /Recount or confirm the line changed during the count before approving: Disinfectant concentrate, 1 gal\./);
  assert.equal(srv.app.db.prepare(`SELECT COUNT(*) AS n FROM movement WHERE count_id = (SELECT id FROM "count" WHERE number = 'C-0002')`).get().n, 0);
  // Staff cannot recount or confirm.
  assert.equal((await priya.post('/counts/C-0002/lines/itm_ds1g/recount', { form: { counted: '0' } })).status, 403);
  assert.equal((await priya.post('/counts/C-0002/lines/itm_ds1g/confirm', { form: {} })).status, 403);
  const bad = await dana.post('/counts/C-0002/lines/itm_ds1g/recount', { form: { counted: 'x' } });
  assert.equal(bad.status, 422);
  assert.match(mainText(bad.text), /Disinfectant concentrate, 1 gal: enter a whole number/);
  const rc = await dana.post('/counts/C-0002/lines/itm_ds1g/recount', { form: { counted: '0' } });
  assert.equal(rc.status, 303);
  const after = await dana.get('/counts/C-0002');
  assert.match(strip(rowOf(after.text, 'data-sku', 'DS-1G')), /DS-1G 1 0 0 0 Changed during count Recounted by Dana Reyes/);
  assert.match(mainText(after.text), /0 differences/);
  const ok = await dana.post('/counts/C-0002/approve', { form: {} });
  assert.equal(ok.status, 303);
  assert.match(mainText((await dana.get(ok.location)).text), /C-0002 approved\. .*0 count movements posted/);
});

test('check 5: usage for the last 30 days shows 18 bottles of glass cleaner, and the export has every movement with type, person, PO and count numbers', async () => {
  const dana = await as('per_dana');
  const page = await dana.get('/reports?days=30');
  assert.match(page.text, /<option value="30" selected>Last 30 days<\/option>/);
  const usage = /<table class="report-usage">[\s\S]*?<\/table>/.exec(page.text)[0];
  assert.match(strip(rowOf(usage, 'data-sku', 'GC-32')), /Glass cleaner, 32 oz GC-32 18 bottles 12 \$76\.50/);
  // Check 4 used one more disinfectant: 5 in the seed + 1.
  assert.match(strip(rowOf(usage, 'data-sku', 'DS-1G')), /DS-1G 6 jugs/);
  const p90 = await dana.get('/reports?days=90');
  assert.match(p90.text, /<option value="90" selected>Last 90 days<\/option>/);
  assert.match(page.text, /href="\/reports\/movements\.csv"/);
  const csv = await dana.get('/reports/movements.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv; charset=utf-8/);
  assert.match(csv.headers.get('content-disposition'), /^attachment; filename="movements-\d{4}-\d{2}-\d{2}\.csv"$/);
  const lines = csv.text.replace(/^﻿/, '').split('\r\n').filter(Boolean);
  assert.equal(lines[0], 'Date and time (UTC),SKU,Item,Location,Type,Quantity,Person,Reason,Purchase order,Count');
  assert.equal(lines.length - 1, srv.app.db.prepare('SELECT COUNT(*) AS n FROM movement').get().n);
  assert.ok(lines.some((l) => /,TB-33,"Trash bags, 33 gal, case of 250",Store room,receive,6,Dana Reyes,,PO-0006,$/.test(l)));
  assert.ok(lines.some((l) => /,MF-24,"Microfiber cloths, pack of 24",Van 1,count,-1,Dana Reyes,,,C-0001$/.test(l)));
  assert.ok(lines.some((l) => /,GL-M,"Nitrile gloves, medium, box of 100",Van 1,count,1,Dana Reyes,,,C-0001$/.test(l)));
  assert.ok(lines.some((l) => /,DS-1G,"Disinfectant concentrate, 1 gal",Van 1,use,-1,Priya Shah,,,$/.test(l)));
  assert.ok(lines.some((l) => /,opening,/.test(l)) && lines.some((l) => /,move,/.test(l)));
});

test('R9: staff get 403 on reports, the export and the reports API, and no Reports link', async () => {
  const tom = await as('per_tom');
  assert.equal((await tom.get('/reports')).status, 403);
  assert.equal((await tom.get('/reports/movements.csv')).status, 403);
  assert.equal((await tom.get('/api/reports')).status, 403);
  const home = await tom.get('/');
  assert.doesNotMatch(home.text, /href="\/reports"/);
  assert.match(home.text, /<a href="\/counts"\s*>Counts<\/a>/);
  // Staff see counts without expected quantities, differences or values, even when approved.
  const list = await tom.get('/counts');
  assert.doesNotMatch(mainText(list.text), /Differences|\$/);
  const c1 = await tom.get('/counts/C-0001');
  assert.doesNotMatch(mainText(c1.text), /Expected|Posted|\$/);
  assert.doesNotMatch((await tom.get('/api/counts')).text, /expected|on_hand|difference|value_cents/);
  const dana = await as('per_dana');
  const api = JSON.parse((await dana.get('/api/reports')).text);
  assert.equal(api.stock_value_by_location.value_cents, 113305 - 820 - 2275);
});

test('cancelling: the starter can cancel an open count; the location page links to Counts', async () => {
  const tom = await as('per_tom');
  const loc = await tom.get('/l/VAN2');
  assert.match(loc.text, /<a class="button secondary-link" href="\/counts\?location=VAN2">Count this location<\/a>/);
  const pre = await tom.get('/counts?location=VAN2');
  assert.match(pre.text, /<option value="loc_van2" selected>Van 2<\/option>/);
  const r = await tom.post('/counts/start', { form: { location_id: 'loc_van2' } });
  assert.equal(r.status, 303);
  const priya = await as('per_priya');
  assert.equal((await priya.post('/counts/C-0003/cancel', { form: {} })).status, 403);
  const c = await tom.post('/counts/C-0003/cancel', { form: { reason: 'Started by mistake' } });
  assert.equal(c.status, 303);
  assert.match(mainText((await tom.get(c.location)).text), /C-0003 cancelled\. Nothing was posted\./);
  const missing = await tom.post('/counts/start', { form: { location_id: '' } });
  assert.equal(missing.status, 422);
  assert.match(mainText(missing.text), /Choose a location to count\./);
});

test('production mode: counts and reports work without the development bar', async () => {
  const prod = await startServer({ production: true });
  try {
    const c = prod.client();
    // There is no development sign-in in production: create the session the way Google sign-in would.
    c.cookies[SESSION_COOKIE] = prod.app.auth.completeSignIn('dana@brightside.example').sessionId;
    const rep = await c.get('/reports');
    assert.equal(rep.status, 200);
    assert.doesNotMatch(rep.text, /data-devbar/);
    assert.match(mainText(rep.text), /\$1,133\.05/);
    assert.equal((await c.get('/counts')).status, 200);
  } finally { await prod.stop(); }
});
