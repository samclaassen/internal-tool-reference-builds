// Shared helpers for the acceptance-check scripts (Playwright, real Chromium).
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const assert = require('assert');

const BASE = process.env.BASE || 'http://localhost:3000';

async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  return browser;
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('dialog', d => d.accept());
  return page;
}

// Reset through the dev toolbar, as the spec's build plan says.
async function reset(page) {
  await page.goto(BASE + '/');
  if (!(await page.getByTestId('dev-reset').count())) {
    // signed out: the sign-in page still has the toolbar
    await page.goto(BASE + '/sign-in');
  }
  await Promise.all([page.waitForEvent('load'), page.getByTestId('dev-reset').click()]);
  await page.waitForLoadState('load');
}

// The switcher's options read "Name (role)"; pick the one for this name.
async function pickPerson(page, name) {
  const sel = page.getByTestId('dev-sign-in-as');
  const value = await sel.evaluate((el, n) => { const o = [...el.options].find(o => o.textContent.trim() === n || o.textContent.trim().startsWith(n + ' (')); return o ? o.value : null; }, name);
  if (!value) throw new Error('no switcher option for ' + name);
  await sel.selectOption(value);
}

async function signInAs(page, name) {
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/');
  if (!(await page.getByTestId('dev-sign-in-as').count())) await page.goto(BASE + '/sign-in');
  await pickPerson(page, name);
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.getByTestId('dev-sign-in-button').click()]);
  await page.waitForLoadState('load');
  await page.waitForTimeout(150);
}

// A direct request with the page's session cookie.
async function api(page, method, url, body) {
  const res = await page.request.fetch(BASE + url, {
    method, data: body === undefined ? undefined : body,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    failOnStatusCode: false,
  });
  let json = null; const text = await res.text();
  try { json = JSON.parse(text); } catch {}
  return { status: res.status(), json, text };
}

// Poll until the locator's text equals the expected text (UI updates are async), then assert.
async function waitText(locator, expected, ms = 5000) {
  const end = Date.now() + ms; let last = '';
  while (Date.now() < end) {
    try { last = (await locator.innerText({ timeout: 1000 })).replace(/\s+/g, ' ').trim(); } catch {}
    if (last === expected) return last;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.strictEqual(last, expected);
}
async function txt(locator) { return (await locator.innerText()).replace(/\s+/g, ' ').trim(); }
async function bodyText(page) { return (await page.locator('body').innerText()).replace(/\s+/g, ' '); }

function eq(a, b, msg) { assert.strictEqual(a, b, msg); }
function has(hay, needle, msg) { assert.ok(String(hay).includes(needle), (msg || '') + ` expected to contain ${JSON.stringify(needle)}; got ${JSON.stringify(String(hay).slice(0, 400))}`); }
function lacks(hay, needle, msg) { assert.ok(!String(hay).includes(needle), (msg || '') + ` expected NOT to contain ${JSON.stringify(needle)}`); }
function refused(r, message) {
  assert.ok(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status} ${r.text.slice(0, 200)}`);
  if (message) eq(r.json && r.json.error, message);
}

module.exports = { waitText, BASE, pickPerson, launch, newPage, reset, signInAs, api, txt, bodyText, eq, has, lacks, refused, assert };
