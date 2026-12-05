import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://localhost:3100';
export const CRON = process.env.CRON_SECRET || 'dev-cron-secret';

export async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
}

export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return page;
}

export async function signInAs(page, name) {
  await page.goto(BASE + '/signin');
  const btn = page.locator('form[action="/dev/signin-as"] button', { hasText: name });
  if (await btn.count()) {
    await btn.first().click();
  } else {
    const sel = page.locator('form[action="/dev/signin-as"] select');
    const opts = await sel.locator('option').allTextContents();
    const label = opts.find((o) => o.trim().startsWith(name));
    if (!label) throw new Error('No person ' + name + ' in switcher: ' + opts.join(', '));
    await Promise.all([page.waitForNavigation(), sel.selectOption({ label })]);
  }
  await page.waitForLoadState('load');
  const who = await page.locator('header').first().innerText();
  if (!who.includes(name)) throw new Error('sign-in as ' + name + ' failed; header: ' + who.slice(0, 200));
}

export function assert(cond, msg) {
  if (!cond) throw new Error('Assertion failed: ' + msg);
}

export async function text(page, sel = 'body') {
  return (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ');
}

export async function go(page, path) {
  await page.goto(BASE + path);
  await page.waitForLoadState('load');
}

// Reset clock to real time and reload seed (as Dana, an admin)
export async function reset(page) {
  await signInAs(page, 'Dana Ruiz');
  await go(page, '/admin/settings');
  const back = page.getByRole('button', { name: /real time/i });
  if (await back.count() && await back.first().isEnabled()) { await back.first().click(); await page.waitForLoadState('load'); }
  await go(page, '/admin/settings');
  await page.getByRole('button', { name: 'Reload seed data' }).click();
  await page.waitForLoadState('load');
}

export async function runChecks(checks, { fresh = true, only = null } = {}) {
  const browser = await launch();
  const results = [];
  let page = await newPage(browser);
  let lastPhase = null;
  let idx = 0;
  for (const c of checks) {
    idx++;
    if (fresh && c.phase !== lastPhase) {
      await reset(page);
      lastPhase = c.phase;
    }
    if (only && !only.includes(idx)) continue;
    try {
      const evidence = await c.fn({ page, browser });
      results.push({ phase: c.phase, text: c.text, status: 'pass', evidence });
      console.log('PASS', c.phase, c.text.slice(0, 80));
    } catch (e) {
      results.push({ phase: c.phase, text: c.text, status: 'fail', evidence: String((e && e.message) || e).slice(0, 1200) });
      console.log('FAIL', c.phase, c.text.slice(0, 80), '\n   ', String((e && e.message) || e).slice(0, 1200));
    }
  }
  await browser.close();
  return results;
}

// Direct HTTP request with the page's cookies (acts as the signed-in person)
export async function apiAs(page, method, path, { form, json, headers = {} } = {}) {
  const req = page.context().request;
  const opts = { headers: { origin: BASE, ...headers }, maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  if (json) opts.data = json;
  const r = await req.fetch(BASE + path, { method, ...opts });
  let body = '';
  try { body = await r.text(); } catch {}
  return { status: r.status(), body, headers: r.headers() };
}

export async function selectByPrefix(locator, prefix) {
  const opts = await locator.locator('option').allTextContents();
  const label = opts.find((o) => o.trim().startsWith(prefix));
  if (!label) throw new Error(`No option starting "${prefix}" in [${opts.join(' | ')}]`);
  await locator.selectOption({ label });
}

export async function htmlOf(page) { return await page.content(); }
