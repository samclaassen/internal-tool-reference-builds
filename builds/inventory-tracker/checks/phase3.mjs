import { go, text, mainText, assert, submitAndWait, signInAs, apiAs, moveClock, BASE } from './lib.mjs';
import { itemsRows, locQty, outboxRows, useAt, receive, poStatus, runDailyJob } from './common.mjs';
export const checks = [
 { phase: 3, text: 'After the Phase 2 checks, Reorder suggestions list glass cleaner, 24 bottles from ProClean Wholesale at $102.00, and do not list nitrile gloves; creating the draft makes PO-0008.', fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   await go(page, '/reorder');
   const rows = page.locator('main table tbody tr');
   const n = await rows.count();
   const all = []; for (let i = 0; i < n; i++) all.push((await rows.nth(i).locator('th,td').allInnerTexts()).map((c) => c.trim()).join(' | '));
   assert(n === 1, 'one suggestion: ' + JSON.stringify(all));
   const r = all[0];
   assert(r.includes('Glass cleaner') && r.includes('24 bottles') && r.includes('$102.00'), 'glass cleaner 24 $102: ' + r);
   const sup = await page.locator('main table').first().getAttribute('data-supplier') || (await page.locator('main h2').first().innerText());
   assert(sup.includes('ProClean Wholesale'), 'supplier ' + sup);
   const t = await mainText(page);
   assert(!t.includes('Nitrile gloves'), 'gloves not listed');
   await submitAndWait(page, page.locator('main form[action="/reorder"]').getByRole('button', { name: /create draft/i }));
   const h1 = (await page.locator('main h1').innerText()).trim();
   assert(h1.startsWith('PO-0008') && (await poStatus(page, 'PO-0008')) === 'Draft', 'PO-0008 draft: ' + h1);
   return `Signed in as Dana, /reorder shows one group, ${sup}, with one row: "${r}"; nitrile gloves are not on the page. "Create draft purchase orders" opened "${h1}", status Draft.`;
 } },
 { phase: 3, text: 'Sending PO-0008 emails orders@proclean.example with the line and the total and sets the expected date 5 days ahead.', fn: async ({ page }) => {
   await go(page, '/purchase-orders/PO-0008');
   const f = page.locator('main form[action$="/send"]');
   const exp = await f.locator('input[name=expected_date]').inputValue();
   await submitAndWait(page, f.getByRole('button', { name: /send purchase order/i }));
   const st = await poStatus(page, 'PO-0008');
   assert(st === 'Sent', 'status Sent: ' + st);
   const det = await text(page, 'main dl');
   const clock = await page.locator('[data-devbar] [data-app-clock]').getAttribute('data-app-clock');
   const d = new Date(clock); d.setUTCDate(d.getUTCDate() + 5);
   const want = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
   assert(det.includes('Expected ' + want), 'expected date ' + want + ' in ' + det);
   const ob = await outboxRows(page);
   const em = ob.filter((r) => r.includes('orders@proclean.example') && r.some((c) => c === 'Purchase order PO-0008 from Brightside Cleaning Co.'));
   assert(em.length === 1, 'one email to ProClean: ' + JSON.stringify(ob));
   await go(page, '/outbox');
   await submitAndWait(page, page.locator('main table tbody tr', { hasText: 'PO-0008' }).locator('a').first());
   const body = await mainText(page);
   assert(body.includes('Glass cleaner') && body.includes('24') && body.includes('$4.25') && body.includes('$102.00'), 'email body has line + total: ' + body.slice(0, 600));
   assert(body.includes(want.replace(/^\w+, /, '')) || body.includes(d.toISOString().slice(0, 10)), 'body has expected date');
   return `Sent PO-0008 (expected date field defaulted to ${exp}); status Sent, Expected ${want} (app clock ${clock.slice(0, 10)} + 5 days). Outbox: one email to orders@proclean.example, "Purchase order PO-0008 from Brightside Cleaning Co."; its body lists Glass cleaner, 32 oz, 24 bottles at $4.25, total $102.00 and the expected date.`;
 } },
 { phase: 3, text: 'Receiving 20 boxes of gloves on PO-0007 into the Store room leaves 24 there and 27 in total, clears the Low badge, and marks PO-0007 partially received.', fn: async ({ page }) => {
   await signInAs(page, 'Priya');
   await receive(page, 'PO-0007', { 'GL-M': 20 }, 'Store room');
   const q = await locQty(page, 'GL-M');
   assert(q['Store room'] === 24 && q.total === 27, 'gloves Store 24 total 27: ' + JSON.stringify(q));
   const rows = await itemsRows(page, '/');
   const gl = rows['GL-M'].join(' | ');
   assert(!/\bLow\b/.test(gl), 'no Low badge: ' + gl);
   const st = await poStatus(page, 'PO-0007');
   assert(/partially received/i.test(st), 'PO-0007 partially received: ' + st);
   return `Signed in as Priya (staff), received 20 GL-M on PO-0007 into Store room: Store room ${q['Store room']}, total ${q.total}. Items row: "${gl.replace(/No photo \| /, '')}" (no Low badge). PO-0007 status: ${st}.`;
 } },
 { phase: 3, text: 'Receiving 10 packs of vacuum bags on PO-0007 is refused with "Ordered 8, 0 received; you can receive up to 8."; receiving 8 marks PO-0007 received.', fn: async ({ page }) => {
   await signInAs(page, 'Tom');
   const t = await receive(page, 'PO-0007', { 'VB-10': 10 });
   assert(t.includes('Ordered 8, 0 received; you can receive up to 8.'), 'refusal: ' + t.slice(0, 400));
   const q0 = await locQty(page, 'VB-10');
   assert(q0.total === 6, 'vacuum bags unchanged at 6');
   await receive(page, 'PO-0007', { 'VB-10': 8 });
   const st = await poStatus(page, 'PO-0007');
   assert(st === 'Received', 'PO-0007 received: ' + st);
   const q = await locQty(page, 'VB-10');
   assert(q.total === 14 && q['Store room'] === 13, 'vacuum bags 14: ' + JSON.stringify(q));
   return `Signed in as Tom, receiving 10 VB-10 on PO-0007 was refused: "Ordered 8, 0 received; you can receive up to 8." (stock stayed 6). Receiving 8 set PO-0007 to ${st}; vacuum bags Store room ${q['Store room']}, total ${q.total}.`;
 } },
 { phase: 3, text: 'Receiving all of PO-0008 takes glass cleaner to 34 and clears its Low badge; recording use until it is at 12 again sends a new low stock email.', fn: async ({ page }) => {
   await signInAs(page, 'Marco');
   await receive(page, 'PO-0008', { 'GC-32': 24 });
   assert((await poStatus(page, 'PO-0008')) === 'Received', 'PO-0008 received');
   const q = await locQty(page, 'GC-32');
   assert(q.total === 34, 'glass cleaner 34: ' + JSON.stringify(q));
   const rows = await itemsRows(page, '/');
   assert(!/\bLow\b/.test(rows['GC-32'].join(' ')), 'no Low badge on GC-32');
   const before = (await outboxRows(page)).length;
   await signInAs(page, 'Tom');
   await useAt(page, 'GC-32', 'Store room', 20);
   await signInAs(page, 'Marco');
   const mid = (await outboxRows(page)).length;
   assert(mid === before, 'no email at 14');
   await signInAs(page, 'Tom');
   await useAt(page, 'GC-32', 'Store room', 2);
   const q2 = await locQty(page, 'GC-32');
   assert(q2.total === 12, 'at 12: ' + JSON.stringify(q2));
   await signInAs(page, 'Marco');
   const ob = await outboxRows(page);
   const subj = 'Low stock: Glass cleaner, 32 oz (12 left, reorder at 12)';
   const fresh = ob.filter((r) => r.some((c) => c === subj));
   assert(ob.length === before + 2 && fresh.length === 2, 'two new low stock emails: ' + JSON.stringify(ob.slice(0, 4)));
   const rows2 = await itemsRows(page, '/');
   assert(/\bLow\b/.test(rows2['GC-32'].join(' ')), 'Low badge back');
   return `Marco received 24 GC-32 on PO-0008 (status Received): glass cleaner total ${q.total}, no Low badge. Tom then used 20 (total 14, no email) and 2 more (total ${q2.total}) at the Store room; the outbox gained exactly two emails, "${subj}", to ${fresh.map((r) => r.find((c) => c.includes('@'))).join(' and ')}, and the Low badge is back.`;
 } },
 { phase: 3, text: 'After a reset, moving the clock 6 days ahead and running the daily job puts one overdue email to Marco about PO-0007 in the outbox; running the job again adds nothing.', fn: async ({ page }) => {
   await go(page, '/');
   await submitAndWait(page, page.locator('[data-devbar]').getByRole('button', { name: 'Reset to seed data' }));
   await signInAs(page, 'Dana');
   assert((await outboxRows(page)).length === 0, 'empty outbox after reset');
   await moveClock(page, 5);
   await runDailyJob(page);
   assert((await outboxRows(page)).length === 0, 'nothing on day 5 (expected date)');
   await moveClock(page, 1);
   await runDailyJob(page);
   const ob = await outboxRows(page);
   const subj = 'PO-0007 from ProClean Wholesale is overdue';
   assert(ob.length === 1 && ob[0].includes(subj) && ob[0].includes('marco@brightside.example'), 'one overdue email to Marco: ' + JSON.stringify(ob));
   await runDailyJob(page);
   const r = await apiAs(page, 'POST', '/cron/daily', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
   const bad = await apiAs(page, 'POST', '/cron/daily', { headers: { 'x-cron-secret': 'wrong' } });
   const ob2 = await outboxRows(page);
   assert(ob2.length === 1, 'still one email: ' + ob2.length);
   assert(r.status === 200 && bad.status === 401, 'cron endpoint ' + r.status + '/' + bad.status);
   return `After Reset to seed data the outbox was empty. Clock +5 days (PO-0007's expected date) and "Run daily job now": nothing. Clock +1 more day (6 ahead) and the job: one email, "${subj}" to marco@brightside.example. Running the job again from the button and POST /cron/daily with the secret (${r.status}) added nothing (a wrong secret got ${bad.status}); the outbox still holds 1 email.`;
 } },
];
