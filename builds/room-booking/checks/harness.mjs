// Shared Playwright harness for the acceptance checks.
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(process.env.PW_FROM || import.meta.url);
const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://localhost:4105';
export const DB_FILE = process.env.DB_FILE || new URL('../app/data/app.db', import.meta.url).pathname;

export async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  context.setDefaultTimeout(20000);
  const page = await context.newPage();
  return { browser, context, page };
}

export function assert(cond, msg) { if (!cond) throw new Error(msg); }

/** Reset to the seed with the development button. */
export async function reset(page) {
  await page.goto(BASE + '/signin');
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('reset').click();
  await page.waitForURL(/\/signin/);
}
/** Sign in as a person through the development switcher (by visible name). */
export async function signInAs(page, name) {
  await page.goto(BASE + '/signin');
  const sel = page.getByTestId('signin-as');
  const label = await sel.locator('option').filter({ hasText: name }).first().textContent();
  await Promise.all([page.waitForURL(BASE + '/'), sel.selectOption({ label })]);
}
/** Move the development clock forward to a local date and time. */
export async function setClock(page, date, time) {
  await page.getByTestId('clock-date').fill(date);
  await page.getByTestId('clock-time').fill(time);
  await Promise.all([page.waitForLoadState('load'), page.getByTestId('clock-set').click()]);
  await page.waitForLoadState('load');
}
export async function clockText(page) { return (await page.getByTestId('clock').textContent()).trim(); }

/** Direct HTTP request carrying the page's session cookie. */
export async function direct(page, method, path, form) {
  const opts = { method, headers: { accept: 'application/json' }, maxRedirects: 0 };
  if (form) opts.form = form;
  return page.request.fetch(BASE + path, opts);
}

export function openDb() { return new DatabaseSync(DB_FILE); }

/** Run a list of checks, collecting results. */
export async function runChecks(phase, checks, ctx) {
  const items = [];
  for (const [text, fn] of checks) {
    let status = 'passed', evidence = '';
    try { evidence = (await fn(ctx)) || ''; } catch (e) { status = 'failed'; evidence = String(e.message || e).slice(0, 600); }
    items.push({ phase, text, status, evidence });
    console.log(`${status === 'passed' ? 'PASS' : 'FAIL'} [P${phase}] ${text.slice(0, 90)}${status === 'failed' ? '\n     ' + evidence : ''}`);
  }
  return items;
}
