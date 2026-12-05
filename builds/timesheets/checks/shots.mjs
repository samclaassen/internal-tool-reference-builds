import { launch, newPage, reset, signInAs, go, BASE } from './lib.mjs';
const out = process.argv[2] || '/tmp/ts-shots';
import fs from 'node:fs';
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await newPage(browser);
await reset(page);
const snap = async (name) => { await page.evaluate(() => { const d = document.getElementById('dev-tools'); if (d) d.style.display = 'none'; }); await page.screenshot({ path: `${out}/${name}.png` }); };

await go(page, '/signin'); await signInAs(page, 'Lee Park');
await go(page, '/');
await page.getByRole('link', { name: 'Previous week' }).click();
await page.waitForLoadState('load');
await snap('my-week');

await go(page, '/signin'); await signInAs(page, 'Maya Chen');
await go(page, '/approvals');
await snap('approvals');

await go(page, '/signin'); await signInAs(page, 'Dana Ruiz');
await go(page, '/projects');
await snap('projects');
await go(page, '/projects/project_website');
await snap('project-website');
await go(page, '/reports?group=client');
await page.getByRole('link', { name: 'Last 30 days' }).click();
await page.waitForLoadState('load');
await snap('reports');

const phone = await newPage(browser, { width: 390, height: 844 });
await phone.context().addCookies(await page.context().cookies());
await phone.goto(BASE + '/signin');
await signInAs(phone, 'Lee Park');
await phone.goto(BASE + '/');
await phone.evaluate(() => { const d = document.getElementById('dev-tools'); if (d) d.style.display = 'none'; });
await phone.screenshot({ path: `${out}/phone.png` });
await browser.close();
console.log('ok');
