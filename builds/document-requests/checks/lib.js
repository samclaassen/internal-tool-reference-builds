'use strict';
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:' + (process.env.PORT || 4102);
const assert = require('node:assert/strict');

async function launch() { return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] }); }
// A fresh browser context signed in as a named staff member through the development switcher.
async function as(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  ctx.setDefaultTimeout(20000);
  const page = await ctx.newPage();
  await page.goto(BASE + '/signin');
  await page.getByTestId('sign-in-as').selectOption({ label: name });
  await page.getByRole('button', { name: 'Switch' }).click();
  await page.waitForURL(BASE + '/');
  return { ctx, page };
}
async function reset(browser) {
  const { ctx, page } = await as(browser, 'Maya Ortiz');
  await page.getByTestId('reset').click();
  await page.waitForLoadState();
  await ctx.close();
}
async function moveClock(page, { days = 0, minutes = 0 }) {
  await page.getByLabel('Days').fill(String(days));
  await page.getByLabel('Minutes').fill(String(minutes));
  await page.getByRole('button', { name: 'Move the clock forward' }).click();
  await page.waitForLoadState();
}
async function runJob(page) { await page.getByTestId('run-job').click(); await page.waitForLoadState(); return (await page.getByRole('alert').textContent().catch(() => '')) || ''; }
async function outbox(page) {
  await page.goto(BASE + '/outbox');
  return page.$$eval('[data-testid=mail]', (rows) => rows.map((r) => ({ to: r.querySelector('[data-testid=mail-to]').textContent, subject: r.querySelector('[data-testid=mail-subject]').textContent, body: r.querySelector('[data-testid=mail-body]').textContent })));
}
async function rowText(page, number, testid) { return (await page.getByTestId('row-' + number).getByTestId(testid).textContent()).replace(/\s+/g, ' ').trim(); }
module.exports = { launch, as, reset, moveClock, runJob, outbox, rowText, BASE, assert };

// The client link from the owner's Request page.
async function clientLink(browser, ownerName, number) {
  const { ctx, page } = await as(browser, ownerName);
  await page.goto(BASE + '/requests/' + number);
  const link = await page.getByTestId('client-link').getAttribute('href');
  await ctx.close();
  return link;
}
// The newest access code in the outbox for an address, read by Maya on the Outbox screen.
async function latestCode(browser, to) {
  const { ctx, page } = await as(browser, 'Maya Ortiz');
  const mails = await outbox(page);
  await ctx.close();
  const m = mails.find((x) => x.to === to && /^Your code for Ledger & Co: \d{6}$/.test(x.subject));
  if (!m) throw new Error('no access code email to ' + to);
  return m.subject.slice(-6);
}
// A brand-new browser that opens the link, asks for a code and enters it.
async function clientBrowser(browser, link, to) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  ctx.setDefaultTimeout(20000);
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByTestId('send-code').click();
  await page.waitForLoadState();
  const code = await latestCode(browser, to);
  await page.getByTestId('code-input').fill(code);
  await page.getByTestId('verify-code').click();
  await page.getByTestId('client-progress').waitFor();
  return { ctx, page, code };
}
Object.assign(module.exports, { clientLink, latestCode, clientBrowser });
