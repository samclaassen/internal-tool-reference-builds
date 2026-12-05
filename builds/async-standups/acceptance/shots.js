const { BASE, launch, reset, signInAs, setClock, runJob } = require('./lib');
const OUT = require('path').join(__dirname, 'shots');
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const { browser, context, page } = await launch();
  const shot = async (name) => { await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log('saved', name); };
  await reset(page);
  // 1. Feed on a fresh seed as Ana
  await signInAs(page, 'ana');
  await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
  await shot('test-feed');
  // 2. Jo's check-in form
  await signInAs(page, 'jo');
  await page.goto(BASE + '/');
  await page.getByTestId('today-post-Product daily').click();
  await page.waitForLoadState('load');
  await page.getByTestId('checkin-answer-1').fill('Finished the offline sync spike');
  await page.getByTestId('checkin-answer-2').fill('Start the sync conflict UI');
  await page.getByTestId('checkin-blocker-still_blocked').check();
  await page.getByTestId('checkin-choice-4-Heavy').check();
  await shot('test-checkin');
  // phone view of the same form
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('test-phone-checkin');
  await page.setViewportSize({ width: 1440, height: 1050 });
  // 3. Schedule preview as Sam
  await signInAs(page, 'sam');
  await page.goto(BASE + '/standups/product-daily/settings');
  await page.getByTestId('schedule-preview').scrollIntoViewIfNeeded();
  await page.evaluate(() => { const el = document.querySelector('[data-testid="schedule-preview"]'); window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 80); });
  await shot('test-schedule-preview');
  // 4. Outbox after the job runs and a nudge
  await setClock(page, '2026-10-14T15:05'); await runJob(page);
  await setClock(page, '2026-10-14T16:35'); await runJob(page);
  await signInAs(page, 'sam');
  await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
  await page.getByTestId('feed-nudge-Jo Park').click();
  await page.waitForLoadState('load');
  await setClock(page, '2026-10-14T17:05'); await runJob(page);
  await signInAs(page, 'ana');
  await page.goto(BASE + '/admin/outbox');
  await shot('test-outbox');
  // 5. Insights as Sam (fresh seed)
  await reset(page);
  await signInAs(page, 'sam');
  await page.goto(BASE + '/standups/product-daily/insights');
  await shot('test-insights');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
