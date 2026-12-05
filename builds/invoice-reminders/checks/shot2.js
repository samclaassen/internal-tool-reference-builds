const L = require('./lib');
(async () => { const b = await L.launch();
 const ph = await L.newPage(b, { width: 390, height: 844 });
 await L.reset(ph); await L.signInAs(ph, 'Theo'); await ph.goto(L.BASE + '/run');
 await ph.evaluate(() => { const h = [...document.querySelectorAll('main *')].find(x => x.children.length===0 && /^2 emails to send/.test(x.textContent.trim())); window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - 12); });
 await ph.screenshot({ path: '/tmp/irshots/phone-run.png' });
 console.log(await ph.evaluate(() => document.querySelector('main').innerText.slice(0, 1500)));
 await b.close(); })().catch(e => { console.error(e); process.exit(1); });
