import { launch, newPage, reset, signInAs, go, BASE, submitAndWait } from './lib.mjs';
import fs from 'node:fs';
const out = process.argv[2] || '/tmp/eo-shots';
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await newPage(browser);
await reset(page);
const hide = async (p) => p.evaluate(() => { const d = document.getElementById('dev-tools'); if (d) d.style.display = 'none'; });
const snap = async (name, p = page) => { await hide(p); await p.screenshot({ path: `${out}/${name}.png` }); };

await signInAs(page, 'Dana Ruiz');
await go(page, '/onboardings');
await snap('onboardings');

await go(page, '/onboardings/onb_priya');
await snap('onboarding');

await go(page, '/onboardings/new');
const f = page.locator('#new-onboarding');
await f.locator('input[name=new_hire_mode][value=new]').check();
await f.locator('input[name=name]').fill('Rosa Diaz');
await f.locator('input[name=email]').fill('rosa.diaz@fernway.com');
await f.locator('input[name=title]').fill('Account Executive');
await f.locator('select[name=manager_id]').selectOption({ label: 'Sam Okafor' });
await f.locator('input[name=start_date]').fill('2026-11-05');
await f.locator('select[name=base_template_id]').selectOption({ label: 'Standard (14 tasks)' });
await f.locator('label.check', { hasText: 'Sales (' }).locator('input[type=checkbox]').check();
await f.locator('select[name=buddy_id]').selectOption({ label: 'Ana Lima' });
await submitAndWait(page, f.getByRole('button', { name: 'Preview tasks' }));
const prev = page.locator('#preview, .preview, section:has(h2:has-text("Preview"))').first();
if (await prev.count()) await prev.scrollIntoViewIfNeeded();
await snap('preview');

await page.reload(); await signInAs(page, 'Ben Cho');
await go(page, '/');
await snap('my-tasks');

await page.reload(); await signInAs(page, 'Leo Grant');
await go(page, '/');
await snap('first-weeks');

const phone = await newPage(browser, { width: 390, height: 844 });
await phone.goto(BASE + '/');
await signInAs(phone, 'Leo Grant');
await phone.goto(BASE + '/');
await snap('phone-first-weeks', phone);
await browser.close();
console.log('ok');
