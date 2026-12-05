import { chromium } from 'playwright-core';
const BASE = 'http://localhost:4104';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const out = process.argv[2];
async function as(name, viewport = { width: 1440, height: 1050 }) {
  const context = await browser.newContext({ viewport }); const page = await context.newPage();
  await page.goto(`${BASE}/signin`);
  const sel = page.getByTestId('sign-in-as');
  const label = (await sel.locator('option').allTextContents()).find((t) => t.startsWith(name));
  await Promise.all([page.waitForNavigation(), sel.selectOption({ label })]);
  return { context, page };
}
{ const { page, context } = await as('Kim Olsen'); page.once('dialog', (d) => d.accept()); await Promise.all([page.waitForNavigation(), page.getByTestId('reset').click()]); await context.close(); }
const kim = await as('Kim Olsen');
await kim.page.goto(`${BASE}/`); await kim.page.screenshot({ path: `${out}/test-on-site.png` });
await kim.page.goto(`${BASE}/log`); await kim.page.screenshot({ path: `${out}/test-log.png` });
await kim.page.goto(`${BASE}/mine`); await kim.page.screenshot({ path: `${out}/test-invites.png` });
await kim.page.goto(`${BASE}/outbox`);
const html = await kim.page.locator('[data-testid=outbox-row][data-to="mark@clientco.example"] [data-testid=outbox-body]').innerHTML();
const code = html.match(/data-testid="invite-code">([A-Z0-9]+)</)[1];
const k = await as('Device: Reception iPad');
await k.page.getByTestId('k-sign-in').click(); await k.page.getByRole('button', { name: 'Guest', exact: true }).click();
await k.page.getByTestId('k-name').fill('Lucy Chen'); await k.page.getByTestId('k-company').fill('Northwind Studio');
await k.page.getByTestId('k-host').fill('Raj'); await k.page.getByTestId('k-host-list').getByRole('button', { name: 'Raj Patel' }).click();
await k.page.getByTestId('k-next').click(); await k.page.getByTestId('k-doc-title').waitFor();
await k.page.getByTestId('k-typed').fill('Lucy Chen');
await k.page.screenshot({ path: `${out}/test-kiosk-nda.png` });
await k.page.goto(`${BASE}/kiosk`);
await k.page.getByTestId('k-invite').click(); await k.page.getByTestId('k-code').fill(code); await k.page.getByTestId('k-use-invite').click();
await k.page.getByTestId('k-name').waitFor(); await k.page.waitForTimeout(200);
await k.page.screenshot({ path: `${out}/test-kiosk-invite.png` });
const ph = await as('Device: Reception iPad', { width: 390, height: 844 });
await ph.page.getByTestId('k-sign-out').click(); await ph.page.getByTestId('k-out-name').fill('Omar'); await ph.page.getByTestId('k-out-match').first().waitFor();
await ph.page.screenshot({ path: `${out}/test-phone-sign-out.png` });
console.log('code', code);
await browser.close();
