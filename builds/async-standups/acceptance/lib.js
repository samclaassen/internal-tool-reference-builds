// Shared helpers for the Async Standups acceptance checks (Playwright, Chromium at /usr/bin/chromium).
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:3101';
const EMAIL = { dana: 'dana@tidewater.example', ana: 'ana@tidewater.example', sam: 'sam@tidewater.example', ben: 'ben@tidewater.example', lee: 'lee@tidewater.example', maya: 'maya@tidewater.example', jo: 'jo@tidewater.example', tom: 'tom@tidewater.example', priya: 'priya@tidewater.example' };

function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, acceptDownloads: true });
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
  await page.getByTestId('dev-sign-in-as').selectOption(EMAIL[who]);
  await page.getByTestId('dev-sign-in-as-submit').click();
  await page.waitForLoadState('load');
}

async function setClock(page, iso) { // iso 'YYYY-MM-DDTHH:MM' UTC
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/signin');
  await page.getByTestId('dev-clock-input').fill(iso);
  await page.getByTestId('dev-clock-set').click();
  await page.waitForLoadState('load');
}

async function runJob(page) {
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/signin');
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
}

async function text(page, testid) { return norm(await page.getByTestId(testid).first().innerText()); }
async function has(page, testid) { return (await page.getByTestId(testid).count()) > 0; }

// Direct request with the page's cookies. Returns {status, body}.
async function post(page, path, data, json = true) {
  const opts = json ? { data, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, maxRedirects: 0 } : { form: data, maxRedirects: 0 };
  const r = await page.request.post(BASE + path, opts);
  return { status: r.status(), body: await r.text() };
}
async function get(page, path) {
  const r = await page.request.get(BASE + path, { headers: { Accept: 'application/json' }, maxRedirects: 0 });
  return { status: r.status(), body: await r.text() };
}

module.exports = { BASE, EMAIL, assert, norm, launch, reset, signInAs, setClock, runJob, text, has, post, get };
