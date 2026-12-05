import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://localhost:3100';
export const SECRET = process.env.INBOUND_SECRET || 'dev-inbound-secret';

export async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
}

export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return page;
}

export async function reset(page) {
  await page.goto(BASE + '/sign-in');
  await page.getByRole('button', { name: 'Reset to seed data' }).click();
  await page.waitForLoadState('load');
}

export async function signInAs(page, name) {
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/sign-in');
  const sel = page.locator('#dev-person');
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.startsWith(name));
  if (!label) throw new Error('No person ' + name + ' in switcher: ' + opts.join(', '));
  await sel.selectOption({ label });
  await page.locator('form[action="/dev/sign-in-as"] button').click();
  await page.waitForLoadState('load');
}

export function assert(cond, msg) {
  if (!cond) throw new Error('Assertion failed: ' + msg);
}

export async function text(page) {
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
}

// Run a list of checks. Each check: {phase, text, fn: async (ctx) => evidenceString}
export async function runChecks(checks, { fresh = true } = {}) {
  const browser = await launch();
  const results = [];
  let page = await newPage(browser);
  let lastPhase = null;
  for (const c of checks) {
    if (fresh && c.phase !== lastPhase) {
      await reset(page);
      lastPhase = c.phase;
    }
    try {
      const evidence = await c.fn({ page, browser });
      results.push({ phase: c.phase, text: c.text, status: 'pass', evidence });
      console.log('PASS', c.phase, c.text.slice(0, 80));
    } catch (e) {
      results.push({ phase: c.phase, text: c.text, status: 'fail', evidence: String(e && e.message || e).slice(0, 800) });
      console.log('FAIL', c.phase, c.text.slice(0, 80), '\n   ', String(e && e.message || e).slice(0, 800));
    }
  }
  await browser.close();
  return results;
}

// Direct HTTP helper that uses the page's cookies (so it acts as the signed-in person)
export async function apiAs(page, method, path, { form, json, headers = {} } = {}) {
  const req = page.context().request;
  const opts = { headers: { accept: 'application/json', ...headers }, maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  if (json) opts.data = json;
  const r = await req.fetch(BASE + path, { method, ...opts });
  let body = '';
  try { body = await r.text(); } catch {}
  return { status: r.status(), body };
}

export async function selectByPrefix(locator, prefix) {
  const opts = await locator.locator('option').allTextContents();
  const label = opts.find((o) => o.trim().startsWith(prefix));
  if (!label) throw new Error(`No option starting "${prefix}" in [${opts.join(' | ')}]`);
  await locator.selectOption({ label });
}
