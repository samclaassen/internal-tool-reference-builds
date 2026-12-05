// Screenshots of the final build from a fresh seed (clock at Thu Oct 15, 2026). Writes PNGs to ../shots/.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:4101'; const OUT = new URL('../shots/', import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } }); const page = await ctx.newPage(); page.setDefaultTimeout(20000);
const as = async (p, label) => { await p.goto(BASE + '/signin'); await p.selectOption('[data-testid="sign-in-as"]', { label }); await p.click('form[action="/dev/sign-in-as"] button'); await p.waitForURL(/work-orders/); };
await page.goto(BASE + '/signin'); await page.click('[data-testid="reset-seed"]'); await page.waitForURL(/signin/);

await as(page, 'Nora Diaz (admin)');
await page.goto(BASE + '/work-orders?tab=open'); await page.screenshot({ path: OUT + 'work-orders.png' });
await page.goto(BASE + '/pm'); await page.screenshot({ path: OUT + 'pm.png' });
await page.goto(BASE + '/reports?month=2026-09'); await page.screenshot({ path: OUT + 'reports.png' });

await as(page, 'Mia Chen (technician)');
await page.goto(BASE + '/work-orders/WO-0102');
const row = page.locator('[data-testid="checklist-item"][data-label="Temperature"]');
await row.locator('input[name="value"]').fill('45'); await row.locator('form').first().locator('button').click(); await page.waitForLoadState();
await page.locator('h2:text-is("Checklist")').scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollTo(0, 0));
await page.screenshot({ path: OUT + 'checklist.png' });

await as(page, 'Raj Patel (technician)');
await page.goto(BASE + '/work-orders/WO-0101');
await page.fill('form[action="/work-orders/WO-0101/time"] input[name="minutes"]', '30'); await page.fill('form[action="/work-orders/WO-0101/time"] input[name="note"]', 'Pulled and refit the door'); await page.click('form[action="/work-orders/WO-0101/time"] button'); await page.waitForLoadState();
await page.fill('form[action="/work-orders/WO-0101/parts"] input[name="name"]', 'Gasket'); await page.fill('form[action="/work-orders/WO-0101/parts"] input[name="unit_cost"]', '18.50'); await page.click('form[action="/work-orders/WO-0101/parts"] button'); await page.waitForLoadState();
await page.locator('h2:text-is("Time and parts")').evaluate(el => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 420));
await page.screenshot({ path: OUT + 'work-order.png' });

await page.goto(BASE + '/assets/labels'); const href = await page.locator('[data-testid="qr-link"][data-asset="Ice machine"]').getAttribute('href');
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const pp = await phone.newPage();
await pp.goto(BASE + href); await pp.fill('#title', 'Leaking onto the floor'); await pp.fill('#description', 'Water pooling under the front left foot since lunch.');
await pp.evaluate(() => window.scrollTo(0, 60));
await pp.screenshot({ path: OUT + 'phone-request.png' });
await browser.close(); console.log(fs.readdirSync(OUT));
