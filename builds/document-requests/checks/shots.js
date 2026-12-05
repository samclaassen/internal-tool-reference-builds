'use strict';
const { launch, as, reset, clientLink, clientBrowser, outbox, runJob, BASE } = require('./lib');
const OUT = process.env.OUT || require('node:path').join(__dirname, '..', 'shots') + '/';
require('node:fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const browser = await launch();
  await reset(browser);
  // 1. Requests list as Maya
  let m = await as(browser, 'Maya Ortiz');
  await m.page.screenshot({ path: OUT + 'requests.png' });
  // 2. R-0012 request page as Sam
  const s = await as(browser, 'Sam Lee');
  await s.page.goto(BASE + '/requests/R-0012');
  await s.page.screenshot({ path: OUT + 'request-page.png' });
  // 3. client view of R-0012 as Ana
  const link12 = await clientLink(browser, 'Sam Lee', 'R-0012');
  const c = await clientBrowser(browser, link12, 'ana@bluebirdbakery.example');
  await c.page.screenshot({ path: OUT + 'client-view.png' });
  // 6. phone view of the same
  const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, storageState: await c.ctx.storageState() });
  const pp = await ph.newPage(); await pp.goto(link12); await pp.screenshot({ path: OUT + 'phone-client.png' });
  // 4. changes requested on R-0011, seen by Jo
  await s.page.goto(BASE + '/requests/R-0011');
  await s.page.getByTestId('item-1').getByTestId('changes-comment').fill('December is missing');
  await s.page.getByTestId('item-1').getByTestId('request-changes').click(); await s.page.waitForLoadState();
  const link11 = await clientLink(browser, 'Sam Lee', 'R-0011');
  const j = await clientBrowser(browser, link11, 'jo@harborstudio.example');
  await j.page.screenshot({ path: OUT + 'changes-requested.png' });
  // 5. outbox after the daily job on Oct 15
  await m.page.goto(BASE + '/'); await runJob(m.page);
  await m.page.goto(BASE + '/outbox');
  await m.page.locator('details').nth(0).evaluate((d) => { d.open = true; });
  await m.page.screenshot({ path: OUT + 'outbox.png' });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
