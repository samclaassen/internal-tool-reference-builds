import { go, text, mainText, assert, submitAndWait, signInAs, apiAs, BASE } from './lib.mjs';
import { SEED_TOTALS, itemsRows, locQty, historyRows } from './common.mjs';
export const checks = [
 { phase: 1, text: 'Items lists the eight seed items with their totals; nitrile gloves show a Low badge with "20 on order".', fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   const rows = await itemsRows(page, '/');
   const skus = Object.keys(rows).sort();
   assert(skus.length === 8 && skus.join() === Object.keys(SEED_TOTALS).sort().join(), 'eight seed items, got ' + skus.join());
   const got = {};
   for (const [sku, n] of Object.entries(SEED_TOTALS)) {
     const cell = rows[sku].find((c) => new RegExp('^' + n + ' [a-z]+$').test(c));
     assert(cell, sku + ' total ' + n + ' in ' + rows[sku].join(' | ')); got[sku] = cell;
   }
   const gl = rows['GL-M'].join(' | ');
   assert(/\bLow\b/.test(gl) && gl.includes('20 on order'), 'gloves Low + 20 on order: ' + gl);
   const others = Object.entries(rows).filter(([s]) => s !== 'GL-M').filter(([, c]) => c.some((x) => /\bLow\b/.test(x)));
   assert(others.length === 0, 'no other Low badges: ' + others.map((o) => o[0]));
   return 'Signed in as Dana, Items shows 8 rows: ' + Object.entries(got).map(([s, c]) => s + ' ' + c).join(', ') + '. Nitrile gloves row: "' + gl.replace(/No photo \| /, '') + '"; no other row has a Low badge.';
 } },
 { phase: 1, text: "Glass cleaner's page shows Store room 8, Van 1 3 and Van 2 2, and a movement history that adds up to 13.", fn: async ({ page }) => {
   const q = await locQty(page, 'GC-32');
   assert(q['Store room'] === 8 && q['Van 1'] === 3 && q['Van 2'] === 2, 'location quantities ' + JSON.stringify(q));
   const hist = await historyRows(page, 'GC-32');
   const sum = hist.reduce((a, r) => a + (parseInt(r[3].replace('+', ''), 10) || 0), 0);
   assert(sum === 13, 'history sums to 13, got ' + sum);
   const types = [...new Set(hist.map((r) => r[1]))];
   return `Item page GC-32: Store room ${q['Store room']}, Van 1 ${q['Van 1']}, Van 2 ${q['Van 2']}, total ${q.total}. Movement history has ${hist.length} rows (${types.join(', ')}) whose changes sum to ${sum}.`;
 } },
 { phase: 1, text: 'Signed in as Tom, unit costs and values appear nowhere, and a direct request for an item\'s cost is refused.', fn: async ({ page }) => {
   await signInAs(page, 'Tom');
   const pages = ['/', '/i/GC-32', '/i/GL-M', '/i/TB-33', '/?low=1'];
   for (const p of pages) {
     await go(page, p);
     const t = await text(page, 'body');
     assert(!/\$\s?\d/.test(t), 'no dollar amounts on ' + p + ': ' + (t.match(/.{30}\$\s?\d.{20}/) || [''])[0]);
     assert(!/unit cost|stock value|\bvalue\b/i.test(t), 'no cost/value words on ' + p + ': ' + (t.match(/.{30}(unit cost|stock value|value).{20}/i) || [''])[0]);
     const html = await page.content();
     assert(!/unit_cost|4\.25|425\b/.test(html.replace(/<style[\s\S]*?<\/style>/g, '')), 'no cost in HTML of ' + p);
   }
   const r1 = await apiAs(page, 'GET', '/api/items/GC-32/cost');
   assert(r1.status === 403, 'cost endpoint refused, got ' + r1.status + ' ' + r1.body.slice(0, 200));
   const r2 = await apiAs(page, 'GET', '/api/items/GC-32');
   assert(r2.status === 200 && !/cost|value|425|4\.25/i.test(r2.raw), 'item JSON without cost: ' + r2.raw.slice(0, 300));
   const r3 = await apiAs(page, 'GET', '/api/items');
   assert(r3.status === 200 && !/cost|value/i.test(r3.raw), 'items JSON without cost');
   const r4 = await apiAs(page, 'GET', '/i/GC-32/edit');
   assert(r4.status === 403 || r4.status === 404 || (r4.status >= 300 && r4.status < 400), 'edit form refused: ' + r4.status);
   return `Signed in as Tom: ${pages.join(', ')} show no dollar amounts and no "unit cost" or "value" (HTML checked too). GET /api/items/GC-32/cost returned ${r1.status} (${r1.body.slice(0, 80)}); GET /api/items/GC-32 returned ${r2.status} with no cost or value fields; /api/items likewise; GET /i/GC-32/edit returned ${r4.status}.`;
 } },
 { phase: 1, text: 'Creating another item with SKU GC-32 is refused as a duplicate, and archiving the mop heads is refused because 18 are on hand.', fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   await go(page, '/items/new');
   const f = page.locator('main form').filter({ has: page.locator('input[name=sku]') });
   await f.getByLabel('SKU', { exact: true }).fill('GC-32'); await f.getByLabel('Name', { exact: true }).fill('Glass cleaner, 1 gal'); await f.getByLabel('Unit', { exact: true }).fill('jug');
   await f.getByLabel('Unit cost ($)').fill('12.00'); await f.getByLabel('Reorder point').fill('2'); await f.getByLabel('Reorder quantity').fill('4');
   await f.getByLabel('Supplier', { exact: true }).selectOption({ label: 'ProClean Wholesale' });
   await submitAndWait(page, f.getByRole('button', { name: 'Create item' }));
   const t = await mainText(page);
   assert(/already|duplicate|unique/i.test(t) && t.includes('GC-32'), 'duplicate refusal: ' + t.slice(0, 300));
   const rows = await itemsRows(page, '/');
   assert(Object.keys(rows).length === 8 && !Object.values(rows).some((c) => c.join(' ').includes('1 gal') && c.join(' ').includes('Glass')), 'still 8 items');
   const msg1 = (t.match(/[^.]*GC-32[^.]*\.[^.]*\./) || [t.slice(0, 160)])[0].trim();
   await go(page, '/i/MH-01');
   await submitAndWait(page, page.locator('main').getByRole('button', { name: 'Archive' }));
   const t2 = await mainText(page);
   assert(/cannot be archived|can't be archived|refused/i.test(t2) && t2.includes('18'), 'archive refusal mentions 18: ' + t2.slice(0, 300));
   const msg2 = (t2.match(/Mop head (cannot|can't)[^)]*\)?\.?/i) || t2.match(/[^.]*archived[^.]*\.?/i) || [''])[0].trim();
   const q = await locQty(page, 'MH-01');
   const r = await apiAs(page, 'GET', '/api/items/MH-01');
   assert(q.total === 18 && !/"archived":\s*(true|1)/.test(r.raw), 'mop heads not archived');
   return `Create item with SKU GC-32 refused: "${msg1}"; Items still lists 8. Archive on Mop head refused: "${msg2}"; Mop head still active with 18 on hand.`;
 } },
];
