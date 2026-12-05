// Shared helpers for the Performance Reviews acceptance checks (Playwright).
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const BASE = process.env.BASE || 'http://localhost:3111';

async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(BASE + '/login');
  return page;
}

function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

async function click(page, name) {
  await Promise.all([page.waitForLoadState('load'), page.getByRole('button', { name, exact: true }).click()]);
  await page.waitForLoadState('load');
}

async function resetSeed(page) {
  await page.goto(BASE + '/login');
  await click(page, 'Reset to seed data');
}

async function signInAs(page, name) {
  await page.goto(BASE + '/login');
  const sel = page.getByLabel('Sign in as', { exact: true });
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.startsWith(name));
  assert(label, 'switcher has ' + name);
  await sel.selectOption({ label });
  await click(page, 'Switch user');
  await page.goto(BASE + '/');
  const who = await page.getByTestId('signed-in-as').innerText();
  assert(who.trim() === name, 'signed in as ' + name + ' (got ' + who + ')');
}

async function setClock(page, to) {
  await page.goto(BASE + '/');
  await page.getByLabel('Set clock to').fill(to);
  await click(page, 'Set clock');
  const now = await page.getByTestId('clock-now').innerText();
  return now;
}

async function mainText(page) { return page.locator('main').innerText(); }

// Direct HTTP request with the page's session cookie.
async function direct(page, method, url, form) {
  const req = page.context().request;
  const opts = { maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  const res = method === 'GET' ? await req.get(BASE + url, opts) : await req.post(BASE + url, opts);
  return { status: res.status(), text: await res.text() };
}

// Section of the review page under a heading (h2) up to the next h2.
async function section(page, heading) {
  return page.evaluate((h) => {
    const hs = [...document.querySelectorAll('main h2')];
    const i = hs.findIndex((x) => x.textContent.trim() === h);
    if (i < 0) return null;
    let n = hs[i].nextElementSibling, out = [];
    // walk siblings until next h2 (at same level) - fallback: closest section
    const sec = hs[i].closest('section');
    if (sec && sec.querySelectorAll('h2').length === 1) return sec.innerText;
    while (n && n.tagName !== 'H2') { out.push(n.innerText); n = n.nextElementSibling; }
    return out.join('\n');
  }, heading);
}

async function outbox(page) {
  // Admin outbox rows as text
  await page.goto(BASE + '/outbox');
  return page.locator('main table tbody tr').allInnerTexts();
}

module.exports = { BASE, launch, newPage, assert, click, resetSeed, signInAs, setClock, mainText, direct, section, outbox };
