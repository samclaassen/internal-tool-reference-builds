const L = require('./lib');
(async () => { const b = await L.launch(); const p = await L.newPage(b);
 const shot = async (name) => { await p.screenshot({ path: `/tmp/irshots/${name}.png` }); console.log('shot', name, p.url()); };
 await L.reset(p); await L.signInAs(p, 'Maya');
 await p.goto(L.BASE + '/'); await shot('invoices');
 await p.goto(L.BASE + '/run'); await shot('todays-run');
 await p.goto(L.BASE + '/aging?view=customer'); await shot('aging');
 await L.runJob(p);
 await L.openOutboxEmail(p, 'ap@acme.example'); await shot('outbox-email');
 // promise broken on Oct 21
 await p.goto(L.BASE + '/'); await L.setClock(p, '2026-10-21', '10:00'); await p.goto(L.BASE + '/run'); await L.runJob(p);
 await p.goto(L.BASE + '/invoices/inv_1035'); await p.locator('main h2', { hasText: 'Notes' }).first().scrollIntoViewIfNeeded().catch(()=>{});
 await p.evaluate(() => { const h = [...document.querySelectorAll('main h2')].find(x => x.textContent.trim().startsWith('Reminders')); if (h) window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - 20); });
 await shot('promise-broken');
 await p.goto(L.BASE + '/calls'); await shot('needs-a-call');
 // phone: Theo, Today's run on a fresh seed
 const ph = await L.newPage(b, { width: 390, height: 844 });
 await L.reset(ph); await L.signInAs(ph, 'Theo'); await ph.goto(L.BASE + '/run'); await ph.screenshot({ path: '/tmp/irshots/phone-run.png' });
 await ph.goto(L.BASE + '/'); await ph.screenshot({ path: '/tmp/irshots/phone-invoices.png' });
 await b.close(); })().catch(e => { console.error(e); process.exit(1); });
