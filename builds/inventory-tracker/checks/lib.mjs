import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');
export const BASE = process.env.BASE || 'http://localhost:3100';
export const CRON = process.env.CRON_SECRET || 'dev-cron-secret';
export async function launch() { return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] }); }
export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return page;
}
export function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }
export async function text(page, sel = 'body') { return (await page.locator(sel).first().innerText()).replace(/\s+/g, ' '); }
export async function mainText(page) { return text(page, 'main'); }
export async function go(page, path) { await page.goto(BASE + path); await page.waitForLoadState('load'); }
export async function submitAndWait(page, locator) { await Promise.all([page.waitForNavigation(), locator.click()]); await page.waitForLoadState('load'); }
export async function signInAs(page, name) {
  if (!page.url().startsWith(BASE)) await go(page, '/signin');
  const sel = page.locator('[data-devbar] select[name=person_id]');
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.trim().startsWith(name));
  if (!label) throw new Error('No ' + name + ' in switcher: ' + opts.join(', '));
  await sel.selectOption({ label });
  await submitAndWait(page, page.locator('[data-devbar] form[action="/dev/sign-in-as"]').first().getByRole('button', { name: 'Sign in', exact: true }));
  const t = await text(page, 'header');
  if (!t.includes(name.split(' ')[0])) throw new Error('sign-in as ' + name + ' failed: ' + t);
}
export async function reset(page) {
  if (!page.url().startsWith(BASE)) await go(page, '/signin');
  await submitAndWait(page, page.locator('[data-devbar]').getByRole('button', { name: 'Reset to seed data' }));
}
export async function moveClock(page, days, hours = 0) {
  const f = page.locator('[data-devbar] form[action="/dev/clock"]');
  await f.locator('input[name=days]').fill(String(days)); await f.locator('input[name=hours]').fill(String(hours));
  await submitAndWait(page, f.getByRole('button', { name: 'Move the clock forward' }));
}
const strip = (h) => h.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
export { strip };
export async function apiAs(page, method, path, { form, json, headers = {} } = {}) {
  const req = page.context().request;
  const opts = { headers: { origin: BASE, ...headers }, maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  if (json) opts.data = json;
  const r = await req.fetch(BASE + path, { method, ...opts });
  let body = ''; try { body = await r.text(); } catch {}
  return { status: r.status(), body: strip(body), raw: body, headers: r.headers() };
}
export async function runChecks(checks, { fresh = true, only = null, freshPhases = null } = {}) {
  const browser = await launch();
  const results = [];
  let page = await newPage(browser);
  let lastPhase = null; let idx = 0;
  for (const c of checks) {
    idx++;
    if (fresh && c.phase !== lastPhase) { if (!freshPhases || freshPhases.includes(c.phase)) await reset(page); lastPhase = c.phase; }
    if (only && !only.includes(idx)) continue;
    try {
      const evidence = await c.fn({ page, browser });
      results.push({ phase: c.phase, text: c.text, status: 'pass', evidence });
      console.log('PASS', c.phase, c.text.slice(0, 90));
    } catch (e) {
      results.push({ phase: c.phase, text: c.text, status: 'fail', evidence: String((e && e.message) || e).slice(0, 1500) });
      console.log('FAIL', c.phase, c.text.slice(0, 90), '\n   ', String((e && e.message) || e).slice(0, 1500));
    }
  }
  await browser.close();
  return results;
}
