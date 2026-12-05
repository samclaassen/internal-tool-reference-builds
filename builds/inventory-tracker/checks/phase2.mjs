import { go, text, mainText, assert, submitAndWait, signInAs, apiAs, BASE } from './lib.mjs';
import { itemsRows, locQty, historyRows, outboxRows, useAt, moveStock } from './common.mjs';
import { execFileSync } from 'node:child_process';
const LOW = 'Low stock: Glass cleaner, 32 oz (11 left, reorder at 12)';
export const checks = [
 { phase: 2, text: 'Signed in as Tom, using 2 bottles of glass cleaner at Van 2 leaves Van 2 at 0 and the total at 11, and puts exactly one low stock email each for Dana and Marco in the outbox; using 1 more at Van 1 sends no further email.', fn: async ({ page }) => {
   await signInAs(page, 'Tom');
   await useAt(page, 'GC-32', 'Van 2', 2);
   const q = await locQty(page, 'GC-32');
   assert(q['Van 2'] === 0 && q.total === 11, 'Van 2 0, total 11: ' + JSON.stringify(q));
   await signInAs(page, 'Dana');
   let ob = await outboxRows(page);
   const low = ob.filter((r) => r.some((c) => c === LOW));
   assert(ob.length === 2 && low.length === 2, 'two low stock emails, got ' + JSON.stringify(ob));
   const to = low.map((r) => r.find((c) => c.includes('@'))).sort();
   assert(to.join() === 'dana@brightside.example,marco@brightside.example', 'to Dana and Marco: ' + to);
   await signInAs(page, 'Tom');
   await useAt(page, 'GC-32', 'Van 1', 1);
   const q2 = await locQty(page, 'GC-32');
   assert(q2['Van 1'] === 2 && q2.total === 10, 'Van 1 2, total 10: ' + JSON.stringify(q2));
   await signInAs(page, 'Dana');
   const ob2 = await outboxRows(page);
   assert(ob2.length === 2, 'still two emails: ' + ob2.length);
   return `Tom used 2 at Van 2 on /i/GC-32: Van 2 ${q['Van 2']}, total ${q.total}. Outbox (as Dana) then held exactly 2 emails, "${LOW}" to ${to.join(' and ')}. Tom used 1 more at Van 1: Van 1 ${q2['Van 1']}, total ${q2.total}; the outbox still held 2 emails.`;
 } },
 { phase: 2, text: 'Tom using 1 case of trash bags at Van 2 is refused with "Only 0 on hand at Van 2."', fn: async ({ page }) => {
   await signInAs(page, 'Tom');
   const t = await useAt(page, 'TB-33', 'Van 2', 1);
   assert(t.includes('Only 0 on hand at Van 2.'), 'refusal text: ' + t.slice(0, 300));
   const q = await locQty(page, 'TB-33');
   assert(q['Van 2'] === 0 && q.total === 6, 'unchanged: ' + JSON.stringify(q));
   const r = await apiAs(page, 'POST', '/api/items/TB-33/use', { form: { location_id: 'loc_van2', quantity: '1' } });
   assert(r.status >= 400 && r.raw.includes('Only 0 on hand at Van 2.'), 'API refusal: ' + r.status + ' ' + r.raw.slice(0, 200));
   return `Use 1 case of TB-33 at Van 2 as Tom: the page shows "Only 0 on hand at Van 2."; Van 2 still 0, total 6. The same request to POST /api/items/TB-33/use returned ${r.status} with the same message.`;
 } },
 { phase: 2, text: 'Marco moving 4 bottles of glass cleaner from the Store room to Van 2 leaves Store room 4 and Van 2 4, with one move in the history showing both locations.', fn: async ({ page }) => {
   await signInAs(page, 'Marco');
   await moveStock(page, 'GC-32', 'Store room', 'Van 2', 4);
   const q = await locQty(page, 'GC-32');
   assert(q['Store room'] === 4 && q['Van 2'] === 4 && q.total === 10, 'quantities ' + JSON.stringify(q));
   const h = await historyRows(page, 'GC-32');
   const moves = h.filter((r) => /move/i.test(r[1]));
   assert(moves.length === 1, 'one move row, got ' + moves.length + ': ' + JSON.stringify(moves));
   const m = moves[0].join(' | ');
   assert(m.includes('Store room') && m.includes('Van 2') && m.includes('Marco'), 'move row shows both locations: ' + m);
   await signInAs(page, 'Dana');
   const ob = await outboxRows(page);
   assert(ob.length === 2, 'no new email after the move');
   return `Marco moved 4 GC-32 Store room → Van 2: Store room ${q['Store room']}, Van 1 ${q['Van 1']}, Van 2 ${q['Van 2']}, total ${q.total}. History has one move row: "${m}". The outbox still held 2 emails.`;
 } },
 { phase: 2, text: 'Marco adjusting the mop heads in the Store room by minus 2 with the reason Damaged leaves 16 in total; Tom has no Adjust button, and a direct adjust request from him is refused.', fn: async ({ page }) => {
   await signInAs(page, 'Marco');
   await go(page, '/i/MH-01');
   const f = page.locator('main form#adjust');
   await f.getByLabel('Location').selectOption({ label: (await f.locator('select[name=location_id] option').allTextContents()).find((o) => o.startsWith('Store room')) });
   await f.locator('input[name=quantity]').fill('-2');
   await f.getByLabel('Reason').selectOption({ label: 'Damaged' });
   await submitAndWait(page, f.getByRole('button', { name: 'Adjust', exact: true }));
   const q = await locQty(page, 'MH-01');
   assert(q.total === 16 && q['Store room'] === 10, 'mop heads 16 (Store 10): ' + JSON.stringify(q));
   const h = await historyRows(page, 'MH-01');
   const adj = h.filter((r) => /adjust/i.test(r[1]));
   assert(adj.length === 1 && adj[0].join(' ').includes('Damaged') && adj[0].join(' ').includes('-2'), 'adjust row: ' + JSON.stringify(adj));
   await signInAs(page, 'Tom');
   await go(page, '/i/MH-01');
   const n = await page.locator('main').getByRole('button', { name: /adjust/i }).count();
   assert(n === 0, 'Tom sees no Adjust button, found ' + n);
   await go(page, '/l/STORE');
   const n2 = await page.locator('main').getByRole('button', { name: /adjust/i }).count();
   assert(n2 === 0, 'no Adjust on location page for Tom');
   const r1 = await apiAs(page, 'POST', '/i/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } });
   const r2 = await apiAs(page, 'POST', '/api/items/MH-01/adjust', { form: { location_id: 'loc_store', quantity: '-2', reason: 'Damaged' } });
   assert(r1.status === 403 && r2.status === 403, 'direct adjust refused: ' + r1.status + ' ' + r2.status);
   await signInAs(page, 'Marco');
   const q2 = await locQty(page, 'MH-01');
   assert(q2.total === 16, 'still 16 after Tom\'s requests');
   return `Marco adjusted MH-01 at Store room by -2, reason Damaged: total ${q.total} (Store room ${q['Store room']}); history row "${adj[0].join(' | ')}". Signed in as Tom, the item page and /l/STORE have no Adjust button; POST /i/MH-01/adjust returned ${r1.status} and POST /api/items/MH-01/adjust returned ${r2.status}; mop heads still 16.`;
 } },
 { phase: 2, text: "The label sheet prints item labels with QR codes three across; opening a label's link signed in as Priya shows the item with Use set to Van 1.", fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   await go(page, '/labels');
   await submitAndWait(page, page.locator('main form[action="/labels/sheet"]').getByRole('button', { name: 'Make label sheet' }));
   await page.emulateMedia({ media: 'print' });
   const labels = page.locator('.sheet [data-label=item]');
   const n = await labels.count();
   assert(n >= 8, 'item labels: ' + n);
   const boxes = []; for (let i = 0; i < 6; i++) boxes.push(await labels.nth(i).boundingBox());
   const rowY = boxes.slice(0, 3).map((b) => Math.round(b.y));
   assert(new Set(rowY).size === 1 && Math.round(boxes[3].y) > rowY[0], 'three across: ' + JSON.stringify(boxes.map((b) => [Math.round(b.x), Math.round(b.y)])));
   const xs = boxes.slice(0, 3).map((b) => Math.round(b.x));
   assert(xs[0] < xs[1] && xs[1] < xs[2], 'three columns');
   const pdf = await page.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true });
   const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
   const first = labels.first();
   const name = (await first.innerText()).replace(/\s+/g, ' ').trim();
   const qr = first.locator('svg, img, canvas').first();
   await page.emulateMedia({ media: 'screen' });
   await page.setViewportSize({ width: 1440, height: 1050 });
   const shot = '/tmp/inv-qr.png';
   await qr.screenshot({ path: shot, scale: 'device' });
   const url = execFileSync('python3', ['-I', new URL('./qrdecode.py', import.meta.url).pathname, shot]).toString().trim();
   assert(/\/i\/[A-Z0-9-]+$/.test(url), 'QR decodes to an item link: ' + url);
   const sku = url.split('/i/')[1];
   assert(name.includes(sku), 'label text names SKU ' + sku + ': ' + name);
   await page.context().clearCookies();
   await page.goto(url); await page.waitForLoadState('load');
   await signInAs(page, 'Priya');
   if (!page.url().endsWith('/i/' + sku)) { await page.goto(url); await page.waitForLoadState('load'); }
   assert(page.url().endsWith('/i/' + sku), 'on item page: ' + page.url());
   const sel = await page.locator('main form#use select[name=location_id] option:checked').innerText();
   assert(sel.startsWith('Van 1'), 'Use set to Van 1: ' + sel);
   const h1 = await page.locator('main h1').innerText();
   return `Label sheet (${n} item labels, ${pages} Letter page(s) in print): the first row has 3 item labels at x=${xs.join(', ')} px, the fourth starts the next row. The first label reads "${name}"; its QR code decoded (OpenCV) to ${url}. Opening that link signed in as Priya shows "${h1}" with Use's location set to "${sel.trim()}".`;
 } },
 { phase: 2, text: 'Typing 012345678905 into the Scan screen opens glass cleaner, and typing VAN1 opens the Van 1 page.', fn: async ({ page }) => {
   await signInAs(page, 'Tom');
   const scan = async (code) => {
     await go(page, '/scan');
     const f = page.locator('main form[data-scan-form], main form[action="/scan"]').first();
     await f.locator('input[name=code]').fill(code);
     await Promise.all([page.waitForNavigation(), f.locator('input[name=code]').press('Enter')]);
     await page.waitForLoadState('load');
     return { url: page.url(), h1: (await page.locator('main h1').innerText()).trim() };
   };
   const a = await scan('012345678905');
   assert(a.url.endsWith('/i/GC-32') && a.h1.startsWith('Glass cleaner'), 'barcode opens glass cleaner: ' + JSON.stringify(a));
   const b = await scan('VAN1');
   assert(b.url.endsWith('/l/VAN1') && b.h1.includes('Van 1'), 'VAN1 opens Van 1: ' + JSON.stringify(b));
   const t = await mainText(page);
   assert(/Glass cleaner/.test(t), 'Van 1 page lists items');
   return `Signed in as Tom, typing 012345678905 in /scan (Enter) opened ${a.url.replace(BASE, '')} "${a.h1}"; typing VAN1 opened ${b.url.replace(BASE, '')} "${b.h1}".`;
 } },
];
