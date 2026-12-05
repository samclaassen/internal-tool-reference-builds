const { BASE, launch, reset, signInAs, moveClock } = require('./lib');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const OUT = require('path').join(__dirname, 'shots');
require('fs').mkdirSync(OUT, { recursive: true });

(async () => {
  const { browser, page } = await launch();
  const shot = async (name) => { await page.screenshot({ path: `${OUT}/${name}.png` }); console.log('shot', name); };
  await reset(page);
  await signInAs(page, 'ben');
  await page.goto(BASE + '/items');
  await shot('items');

  await page.goto(BASE + '/items/NW-0004');
  await page.getByTestId('check-out-person').selectOption({ label: 'Priya Nair' });
  await page.getByTestId('check-out-condition').fill('New');
  await page.getByTestId('check-out-submit').click();
  await page.waitForLoadState('load');
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/admin/outbox');
  await shot('outbox');

  await page.goto(BASE + '/items/NW-0004/label');
  await shot('label');

  await page.goto(BASE + '/items/NW-0003');
  await page.getByTestId('check-in-condition').fill('Good');
  await page.getByTestId('check-in-submit').click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/items/NW-0003');
  await page.getByTestId('check-out-person').selectOption({ label: 'Maya Chen' });
  await page.getByTestId('check-out-condition').fill('Good');
  await page.getByTestId('check-out-submit').click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/items/NW-0003');
  await page.getByTestId('assignment-history').scrollIntoViewIfNeeded();
  await page.evaluate(() => { const el = document.querySelector('[data-testid="assignment-history"]'); window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 520); });
  await shot('item-history');

  // Asset check
  await reset(page);
  await signInAs(page, 'ben');
  await moveClock(page, 123);
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/checks');
  await page.getByTestId('start-check').click();
  await page.waitForLoadState('load');
  // Phone view of Jo's My equipment with the check to answer
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const pp = await phone.newPage();
  await pp.goto(BASE + '/signin');
  await pp.getByTestId('dev-sign-in-as').selectOption('person-jo');
  await pp.getByTestId('dev-sign-in-as-submit').click();
  await pp.waitForLoadState('load');
  await pp.goto(BASE + '/my');
  await pp.getByTestId('check-have-it-NW-0002').click();
  await pp.waitForLoadState('load');
  await pp.getByTestId('check-note-NW-0003').fill('Left at the old office');
  await pp.evaluate(() => { const el = document.querySelector('[data-testid="my-check"]'); if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 10); });
  await pp.screenshot({ path: `${OUT}/phone-my-equipment.png` });
  console.log('shot phone');
  await pp.getByTestId('check-dont-have-it-NW-0003').click();
  await pp.waitForLoadState('load');
  await phone.close();
  await page.goto(BASE + '/signin');
  await moveClock(page, 7);
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/checks');
  await shot('asset-check');

  await page.goto(BASE + '/import');
  await page.getByTestId('import-text').fill(['type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email',
    'Monitor,Dell,24 monitor,CN0D24X,2026-09-01,229,Dell,2029-09-01,Storage room,',
    'Laptop,Apple,MacBook Air 13,C02YP7,2026-09-01,1299,Apple,2027-09-01,,',
    'Phone,Apple,iPhone 15,F17ZZ9,2026-09-01,899,Apple,2027-09-01,,nobody@fernway.example'].join('\n'));
  await page.getByTestId('import-preview-button').click();
  await page.waitForLoadState('load');
  await shot('import-preview');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
