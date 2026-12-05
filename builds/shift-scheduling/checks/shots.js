const L = require('./lib'); const fs = require('fs');
const D = '/tmp/ssshots'; fs.mkdirSync(D, { recursive: true });
(async () => { const b = await L.launch(); const p = await L.newPage(b);
 const shot = async (name, pg) => { await (pg || p).screenshot({ path: `${D}/${name}.png` }); console.log('shot', name, (pg || p).url()); };
 await L.reset(p); await L.signInAs(p, 'Rosa');
 await p.goto(L.BASE + '/schedule?week=2026-10-19'); await p.evaluate(() => { const m = document.querySelector('main'); window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - 8); }); await shot('schedule');
 await L.openShift(p, '2026-10-19', 'Ben Cho', 'Tue', '06:00'); await L.choosePerson(p, 'Jo Park'); await L.saveShift(p);
 await p.evaluate(() => { const m = document.querySelector('main'); window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - 8); }); await shot('override-warning');
 // phase 2 flow through publish
 const P2 = require('./phase2.js'); for (const f of P2) await f(p);
 await p.goto(L.BASE + '/outbox'); await p.evaluate(() => { const m = document.querySelector('main'); window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - 8); }); await shot('outbox');
 // phone: Lee's My shifts with the swap offer
 const ph = await L.newPage(b, { width: 390, height: 844 }); await L.signInAs(ph, 'Lee'); await ph.goto(L.BASE + '/'); await ph.evaluate(() => { const m = document.querySelector('main'); window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - 4); }); await shot('phone-my-shifts', ph);
 const P3 = require('./phase3.js'); await P3[0](p); await P3[1](p); await P3[2](p);
 // two claims, screenshot Requests before approving
 await L.signInAs(p, 'Lee'); await p.goto(L.BASE + '/'); await p.locator('main form[action="/my/claims"]').filter({ has: p.locator('input[value="shf_next_weekend_6"]') }).getByRole('button', { name: 'Claim this shift' }).click(); await p.waitForLoadState('load');
 await L.signInAs(p, 'Ana'); await p.goto(L.BASE + '/'); await p.locator('main form[action="/my/claims"]').filter({ has: p.locator('input[value="shf_next_weekend_6"]') }).getByRole('button', { name: 'Claim this shift' }).click(); await p.waitForLoadState('load');
 await L.signInAs(p, 'Rosa'); await p.goto(L.BASE + '/requests'); await p.evaluate(() => { const m = document.querySelector('main'); window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - 8); }); await shot('requests');
 await p.goto(L.BASE + '/schedule/print?week=2026-10-19'); await shot('print');
 await b.close(); })().catch(e => { console.error(e); process.exit(1); });
