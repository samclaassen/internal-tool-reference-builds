// Screenshots of the final build from a fresh seed (PNG; converted to WebP afterwards).
import { mkdirSync } from 'node:fs';
import { BASE, launch, reset, signInAs, setClock } from './harness.mjs';
import { book } from './phase2.mjs';

const out = process.argv[2] || new URL('../shots', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const { browser, page } = await launch();
const hideDev = () => page.addStyleTag({ content: '.dev{display:none!important}' });
const shot = async (name) => { await hideDev(); await page.screenshot({ path: `${out}/${name}.png` }); };

await reset(page);
await signInAs(page, 'Grace Lee');
await page.getByTestId('floor-tab').filter({ hasText: 'Floor 3' }).click();
await page.waitForLoadState('load');
await shot('test-day-view');

await signInAs(page, 'Priya Nair');
await book(page, { room: 'Atlas', title: 'Roadmap review', date: '2026-10-15', start: '10:30', end: '11:30' });
await page.waitForFunction(() => document.querySelector('[data-testid=rule-check]')?.textContent.length > 0);
await shot('test-overlap-refused');

await book(page, { room: 'Cedar', title: 'Design crit', date: '2026-10-20', start: '15:00', end: '16:00', repeat: true, until: '2026-12-08' });
await shot('test-weekly-booking');

await signInAs(page, 'Grace Lee');
await page.goto(BASE + '/admin/reports?week=2026-10-05');
await shot('test-report');

await page.goto(BASE + '/admin/displays');
const link = await page.locator('[data-testid="display-link"][data-room="Atlas"]').getAttribute('href');
await setClock(page, '2026-10-15', '10:05');
await page.goto(BASE + link);
await shot('test-room-display');

await signInAs(page, 'Zoe Hart');
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE + '/desks?date=2026-10-16');
await Promise.all([page.waitForURL(/booked=/), page.locator('[data-testid="desk"][data-desk="B4"]').getByTestId('book-desk').click()]);
await hideDev();
await page.evaluate(() => document.querySelector('[data-testid=whos-in]').scrollIntoView({ block: 'end' }));
await page.evaluate(() => window.scrollBy(0, 12));
await page.screenshot({ path: `${out}/test-phone-desks.png` });
await browser.close();
console.log('done');
