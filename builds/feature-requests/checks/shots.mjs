import { chromium, reset, loginAs, newPage } from './lib.mjs';
const OUT = '/tmp/frshots';
import fs from 'node:fs';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
await reset(browser);
const clean = async (page) => page.evaluate(() => document.querySelector('[data-testid="dev-bar"]')?.remove());
const shot = async (page, name, full = false) => { await clean(page); await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); };

// team actions first so the outbox has content
const nina = await newPage(browser);
await loginAs(nina.page, 'nina@quill.example');
await nina.page.goto('/ideas/3');
await nina.page.getByTestId('status-select').selectOption({ label: 'In progress' });
await nina.page.getByTestId('status-note-input').fill('Work has started; a beta is due next month.');
await nina.page.getByTestId('status-submit').click();
await nina.page.waitForLoadState('load');

// 1 board signed out
const anon = await newPage(browser);
await anon.page.goto('/ideas');
await shot(anon.page, 'board');
// 2 post page as team
await nina.page.goto('/ideas/2');
await shot(nina.page, 'post-team', true);
// 3 admin sorted by revenue
await nina.page.goto('/admin?sort=revenue');
await shot(nina.page, 'admin-revenue');
// 4 outbox
await nina.page.goto('/admin/outbox');
await shot(nina.page, 'outbox');
// 5 roadmap
await anon.page.goto('/roadmap');
await shot(anon.page, 'roadmap');
// 6 phone: Kim's new idea with suggestion
const phone = await newPage(browser, { width: 390, height: 844 });
await loginAs(phone.page, 'kim@example.com');
await phone.page.goto('/ideas/new');
await phone.page.getByTestId('title-input').pressSequentially('export word', { delay: 30 });
await phone.page.getByTestId('suggestion-2').waitFor();
await shot(phone.page, 'phone-new-idea');
await browser.close();
console.log('done');
