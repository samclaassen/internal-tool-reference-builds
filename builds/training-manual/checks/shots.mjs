import { chromium, reset, newPage, loginAs } from './lib.mjs';
const OUT = '/tmp/tm-shots';
import fs from 'node:fs';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
await reset(browser);
async function shot(who, url, name, viewport, prep) {
  const { ctx, page } = await newPage(browser, viewport);
  await loginAs(page, who);
  await page.goto(url);
  if (prep) await prep(page);
  await page.waitForLoadState('load');
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  await ctx.close();
}
const W = { width: 1440, height: 1050 };
// fresh seed: Eli's My training
await shot('eli', '/', 'my-training', W);
// Ben's Cash handling signature page (Needs signature, version 3)
await shot('ben', '/subjects/s_cash?done=1', 'signature', W, async (p) => { await p.getByTestId('signature-block').scrollIntoViewIfNeeded().catch(() => {}); });
// Ben's Team progress
await shot('ben', '/team', 'team', W);
// Ana's Reports
await shot('ana', '/reports', 'reports', W);
// Dev's quiz result: retake 4 of 5
{
  const { ctx, page } = await newPage(browser, W);
  await loginAs(page, 'dev');
  await page.goto('/subjects/s_espresso/quiz');
  const picks = [2, 2, 1, 2, 3];
  for (let q = 1; q <= 5; q++) await page.getByTestId(`quiz-option-${q}-${picks[q - 1]}`).check();
  await page.getByTestId('quiz-submit').click();
  await page.waitForLoadState('load');
  await page.screenshot({ path: `${OUT}/quiz.png` });
  await ctx.close();
}
// phone: Eli reading step 3
await shot('eli', '/subjects/s_espresso?step=3', 'phone-reader', { width: 390, height: 844 });
await browser.close();
console.log('ok');
