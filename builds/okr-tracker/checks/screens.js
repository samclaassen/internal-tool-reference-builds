// Capture screenshots of the final build. Usage: node screens.js OUTDIR
const fs = require('fs');
const { BASE, launch, resetSeed, signInAs } = require('./lib');
(async () => {
  const out = process.argv[2];
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(BASE + '/');
  await resetSeed(page);
  const notes = {};
  const shot = async (name, sel) => {
    if (sel) await page.locator(sel).first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 16));
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${out}/test-${name}.png` });
    notes[name] = (await page.locator('main').innerText()).slice(0, 2500);
  };
  await signInAs(page, 'Nora Quinn');
  await page.goto(BASE + '/');
  await shot('okrs', 'main h1');
  await page.goto(BASE + '/alignment');
  await shot('alignment', 'main h1');
  // Ben checks in MRR
  await signInAs(page, 'Ben Ortiz');
  await page.goto(BASE + '/key-results/kr_revenue_2/check-in');
  await page.getByLabel(/^New value/).fill('47000');
  await page.getByLabel('At risk', { exact: true }).check();
  await page.getByLabel(/^Comment/).fill('Two annual upgrades closed this week.');
  await page.getByRole('button', { name: 'Save check-in' }).click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/key-results/kr_revenue_2');
  await shot('key-result', '#chart-h');
  // phone: Ben's My check-ins
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const pp = await phone.newPage();
  await pp.context().addCookies(await ctx.cookies());
  await pp.goto(BASE + '/check-ins');
  await pp.locator('main h1').evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 8));
  await pp.waitForTimeout(200);
  await pp.screenshot({ path: `${out}/test-phone-my-check-ins.png` });
  notes['phone-my-check-ins'] = await pp.locator('main').innerText();
  // Monday reminder job
  await signInAs(page, 'Nora Quinn');
  const t = (await page.locator('#app-clock').innerText()).trim();
  const m = t.match(/^\w{3}, (\w{3}) (\d+), (\d{4})/);
  const d = new Date(`${m[1]} ${m[2]}, ${m[3]} 12:00 UTC`);
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 1);
  await page.getByLabel('Set clock to (company time)').fill(d.toISOString().slice(0, 10) + 'T09:00');
  await page.getByRole('button', { name: 'Set clock', exact: true }).click();
  await page.waitForLoadState('load');
  await page.getByRole('button', { name: 'Run hourly job now' }).click();
  await page.waitForLoadState('load');
  await page.goto(BASE + '/outbox');
  const row = page.locator('main tbody tr').filter({ hasText: 'ben@fernway.example' }).filter({ hasText: 'check-in' }).first();
  await row.getByText('Show email').click();
  await shot('outbox', 'main h1');
  // Close screen with carry-forward ticked
  await page.goto(BASE + '/cycles/cycle_q4_2026/close');
  await page.getByLabel('Carry forward "Sign 10 new partners" to Q1 2027').check();
  await shot('close', 'fieldset[data-objective="obj_partners"]');
  fs.writeFileSync(`${out}/notes.json`, JSON.stringify(notes, null, 2));
  await browser.close();
})();
