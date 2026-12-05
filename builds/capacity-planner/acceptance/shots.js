const { launch, newPage, reset, signInAs, BASE } = require('./lib');
const out = '/tmp/cp-shots';
require('fs').mkdirSync(out, { recursive: true });
async function selectByText(locator, text) {
  const v = await locator.evaluate((el, t) => { const o = [...el.options].find(o => o.textContent.trim() === t) || [...el.options].find(o => o.textContent.trim().startsWith(t + ' (')); return o ? o.value : null; }, text);
  await locator.selectOption(v);
}
(async () => {
  const b = await launch(); const page = await newPage(b);
  await reset(page); await signInAs(page, 'Ana Lima');
  await page.goto(BASE + '/'); await page.screenshot({ path: out + '/schedule.png' });
  const ppl = await (await page.request.get(BASE + '/api/dev/people')).json(); const P = n => (ppl.people || ppl).find(p => p.name === n).id;
  await page.goto(BASE + '/?person=' + P('Priya Nair') + '&week=2026-11-23'); await page.getByTestId('week-detail').scrollIntoViewIfNeeded(); await page.screenshot({ path: out + '/week-detail.png' });
  await page.goto(BASE + '/bookings/new');
  await selectByText(page.getByTestId('booking-person'), 'Sam Okafor'); await selectByText(page.getByTestId('booking-project'), 'Orchard app redesign'); await selectByText(page.getByTestId('booking-phase'), 'Design');
  await page.getByTestId('booking-first-week').fill('2026-12-07'); await page.getByTestId('booking-last-week').fill('2026-12-07'); await page.getByTestId('booking-hours').fill('20'); await selectByText(page.getByTestId('booking-unit'), 'a week');
  await page.getByTestId('booking-preview-phase').waitFor(); await page.waitForTimeout(800); await page.screenshot({ path: out + '/booking-preview.png' });
  await page.goto(BASE + '/projects'); await Promise.all([page.waitForEvent('load'), page.getByTestId('project-link-brightline-website').click()]); await page.screenshot({ path: out + '/project.png' });
  await page.goto(BASE + '/who-has-time'); const sel = page.getByTestId('wht-skill'); await selectByText(sel, 'UI design');
  await page.getByTestId('wht-first-week').fill('2026-11-30'); await page.getByTestId('wht-last-week').fill('2026-12-14'); await page.getByTestId('wht-count-tentative').check();
  await Promise.all([page.waitForEvent('load'), page.getByTestId('wht-search').click()]); await page.screenshot({ path: out + '/who-has-time.png' });
  const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const pp = await phone.newPage(); await pp.goto(BASE + '/sign-in'); await signInAs(pp, 'Maya Chen'); await pp.goto(BASE + '/'); await pp.screenshot({ path: out + '/phone-schedule.png' });
  await b.close(); console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
