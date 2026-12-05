// Take screenshots of the final build from a fresh seed (today = Oct 15, 2026).
const path = require('path');
const L = require('./lib');
const P1 = require('./phase1');
const P2 = require('./phase2');
const { BASE, tid } = L;
const OUT = process.argv[2] || '/tmp/insp-shots';
require('fs').mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await L.launch();
  const page = await L.newPage(browser);
  await L.resetSeed(page);
  // Sam does today's Harbor checklist with the fridge at 9 °C
  await L.signInAs(page, 'sam');
  const n = await P2.startTodaysDaily(page, 'Harbor');
  const answers = await P1.answersFor(page, n, {});
  const r = await page.request.get(`${BASE}/inspections/${n}`, { headers: { Accept: 'application/json' } });
  const fridge = (await r.json()).template.sections.flatMap((s) => s.questions).find((q) => /Fridge/.test(q.text));
  answers[fridge.id] = { value: 9 };
  await L.answerInspection(page, n, answers);
  // phone view of the in-progress inspection, before completing
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await phone.addCookies(await page.context().cookies());
  const pp = await phone.newPage();
  await pp.goto(`${BASE}/inspections/${n}?s=0`);
  await pp.evaluate(() => { const d = document.querySelector('[data-testid="dev-bar"]'); if (d) d.style.display = 'none'; });
  await pp.locator(`[data-testid="question-${fridge.id}"]`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pp.evaluate(() => window.scrollBy(0, -250));
  await pp.screenshot({ path: path.join(OUT, 'phone-inspection.png') });
  await phone.close();
  await L.sign(page, n, 'Sam Patel');
  await Promise.all([page.waitForURL(/\/report/), tid(page, 'complete-button').click()]);

  const hideDev = async () => page.evaluate(() => { const d = document.querySelector('[data-testid="dev-bar"]'); if (d) d.style.display = 'none'; });
  // Today for Sam (Riverside still due)
  await page.goto(BASE + '/today'); await hideDev();
  await page.screenshot({ path: path.join(OUT, 'today.png') });
  // I-0042 report as Dana
  await page.goto(BASE + '/today');
  await L.signInAs(page, 'dana');
  await page.goto(BASE + '/inspections/I-0042/report'); await hideDev();
  await page.screenshot({ path: path.join(OUT, 'report.png') });
  // Actions
  await page.goto(BASE + '/actions'); await hideDev();
  await page.screenshot({ path: path.join(OUT, 'actions.png') });
  // Sites
  await page.goto(BASE + '/sites'); await hideDev();
  await page.screenshot({ path: path.join(OUT, 'sites.png') });
  // Outbox
  await page.goto(BASE + '/outbox'); await hideDev();
  await page.screenshot({ path: path.join(OUT, 'outbox.png') });
  console.log('inspection', n);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
