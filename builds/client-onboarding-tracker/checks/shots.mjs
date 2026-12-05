import { launch, newPage, reset, signInAs, go } from './lib.mjs';
import { openProject, setClock, isoToday } from './common.mjs';
import fs from 'node:fs';
const OUT = process.argv[2] || '/tmp/cot-shots';
fs.mkdirSync(OUT, { recursive: true });
const b = await launch();
const p = await newPage(b);
await reset(p);
const snap = async (page, name) => {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('=====', name, '\n' + (await page.locator('body').innerText()).slice(0, 1800));
};
// 1 board, as Maya (no admin menu noise)
await signInAs(p, 'Maya Chen');
await go(p, '/');
await snap(p, 'board');
// 2 Bluebird project detail as Sam
await signInAs(p, 'Sam Okafor');
await openProject(p, 'Bluebird');
await p.evaluate(() => document.querySelector('#stage-setup')?.scrollIntoView({ block: 'start' }));
await p.evaluate(() => window.scrollBy(0, -260));
await snap(p, 'project');
// 3 new project preview as Jo
await signInAs(p, 'Jo Park');
await go(p, '/projects/new');
await p.getByLabel('Client name').fill('Ridgeway');
await p.getByLabel('Project name').fill('Partner portal');
await p.getByLabel('Template').selectOption({ label: 'Implementation · standard' });
await p.getByLabel('Project owner').selectOption({ label: 'Dana Ruiz' });
await p.waitForFunction(() => document.body.innerText.includes('Approve go-live checklist'));
await p.waitForTimeout(400);
await p.evaluate(() => document.querySelector('#new-project')?.scrollIntoView({ block: 'start' }));
await snap(p, 'new-project');
// 4 digest for Dana
await signInAs(p, 'Dana Ruiz');
await setClock(p, isoToday(), '08:00');
await go(p, '/admin/outbox');
await Promise.all([p.waitForNavigation(), p.getByRole('button', { name: 'Run job now' }).click()]);
await go(p, '/admin/outbox');
const href = await p.locator('main tbody tr', { hasText: 'Dana Ruiz' }).locator('a').first().getAttribute('href');
await go(p, href);
await snap(p, 'digest');
await go(p, '/admin/outbox');
await snap(p, 'outbox');
// 5 client page for Bluebird
await signInAs(p, 'Sam Okafor');
await openProject(p, 'Bluebird');
await Promise.all([p.waitForNavigation(), p.locator('#link-create').click()]);
const url = await p.locator('#link-url').inputValue();
const ctx = await b.newContext({ viewport: { width: 1440, height: 1050 } });
const pub = await ctx.newPage();
await pub.goto(url);
await snap(pub, 'client-page');
// 6 phone: My tasks for Maya
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
const pp = await phone.newPage();
await signInAs(pp, 'Maya Chen');
await go(pp, '/my-tasks');

await snap(pp, 'phone-my-tasks');
// 7 handoffs
await go(p, '/handoffs');
await snap(p, 'handoffs');
await b.close();
