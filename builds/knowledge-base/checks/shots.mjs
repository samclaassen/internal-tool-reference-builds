import { launch, newPage, reset, signInAs, go, BASE, submitAndWait } from './lib.mjs';
import fs from 'node:fs';
const out = process.argv[2] || '/tmp/kb-shots';
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await newPage(browser);
await reset(page);
const hide = async (p) => p.evaluate(() => { const d = document.getElementById('dev-tools'); if (d) d.style.display = 'none'; });
const snap = async (name, p = page) => { await hide(p); await p.screenshot({ path: `${out}/${name}.png` }); };

await page.reload(); await signInAs(page, 'Jo Park');
await go(page, '/');
await page.locator('#q').fill('laptop');
await submitAndWait(page, page.locator('form.search').getByRole('button', { name: 'Search' }));
await snap('search');

await go(page, '/cards/101');
await snap('card');

await go(page, '/cards/101/compare/2');
await snap('compare');

await page.reload(); await signInAs(page, 'Ben Cho');
await go(page, '/my-cards');
await snap('my-cards');

await page.reload(); await signInAs(page, 'Dana Ruiz');
await go(page, '/insights');
await snap('insights');

const phone = await newPage(browser, { width: 390, height: 844 });
await phone.goto(BASE + '/');
await signInAs(phone, 'Jo Park');
await phone.goto(BASE + '/cards/105');
await snap('phone-card', phone);
await browser.close();
console.log('ok');
