// Shared helpers for the OKR Tracker acceptance checks (Playwright).
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const BASE = process.env.BASE || 'http://localhost:3101';

async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  return browser;
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(BASE + '/');
  return page;
}

function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

async function resetSeed(page) {
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Reset to seed data' }).click();
  await page.waitForLoadState('load');
}

async function signInAs(page, name) {
  await page.goto(BASE + '/');
  const sel = page.getByLabel('Sign in as', { exact: true });
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.startsWith(name));
  assert(label, 'switcher has ' + name);
  await sel.selectOption({ label });
  await page.getByRole('button', { name: 'Sign in as this person' }).click();
  await page.waitForLoadState('load');
  const t = await page.locator('header').innerText();
  assert(t.includes(name), 'signed in as ' + name);
}

async function bodyText(page) { return page.locator('main').innerText(); }

function objCard(page, title) {
  return page.locator('article.objective').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

function krRow(scope, title) {
  return scope.locator('tbody tr').filter({ hasText: title }).first();
}

module.exports = { BASE, launch, newPage, assert, resetSeed, signInAs, bodyText, objCard, krRow };
