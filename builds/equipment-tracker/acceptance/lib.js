// Shared helpers for the Equipment Tracker acceptance checks (Playwright, Chromium at /usr/bin/chromium).
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:3101';
const PEOPLE = { ben: 'person-ben', dana: 'person-dana', lee: 'person-lee', jo: 'person-jo', sam: 'person-sam', maya: 'person-maya', priya: 'person-priya' };

function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  return { browser, context, page };
}

async function reset(page) {
  await page.goto(BASE + '/signin');
  await page.getByTestId('dev-reset').click();
  await page.waitForLoadState('load');
}

async function signInAs(page, who) {
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/signin');
  await page.getByTestId('dev-sign-in-as').selectOption(PEOPLE[who]);
  await page.getByTestId('dev-sign-in-as-submit').click();
  await page.waitForLoadState('load');
}

async function moveClock(page, days) {
  await page.getByTestId('dev-clock-days').fill(String(days));
  await page.getByTestId('dev-clock-forward').click();
  await page.waitForLoadState('load');
}

async function text(page, testid) { return (await page.getByTestId(testid).first().innerText()).trim(); }

module.exports = { BASE, PEOPLE, assert, launch, reset, signInAs, moveClock, text };
