import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://localhost:3100';
export const CRON = process.env.CRON_SECRET || 'dev-cron-secret';

export async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
}

export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, timezoneId: 'America/Chicago' });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return page;
}

export function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

export async function text(page, sel = 'body') {
  return (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ');
}
// main text without the dev toolbar
export async function mainText(page) { return text(page, 'main'); }

export async function go(page, path) {
  await page.goto(BASE + path);
  await page.waitForLoadState('load');
}

export async function submitAndWait(page, locator) {
  await Promise.all([page.waitForNavigation(), locator.click()]);
  await page.waitForLoadState('load');
}

export async function signInAs(page, name, { expectOk = true } = {}) {
  if (!page.url().startsWith(BASE)) await go(page, '/');
  const sel = page.locator('#dev-sign-in-as');
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.trim().startsWith(name));
  if (!label) throw new Error('No ' + name + ' in switcher: ' + opts.join(', '));
  await sel.selectOption({ label });
  await submitAndWait(page, page.locator('#dev-tools form[action="/dev/sign-in"]').first().getByRole('button', { name: 'Sign in', exact: true }));
  if (expectOk) {
    const who = await text(page, 'header');
    if (!who.includes(name)) throw new Error('sign-in as ' + name + ' failed; header: ' + who.slice(0, 200));
  }
}

export async function reset(page) {
  await go(page, '/');
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: 'Reset to seed data' }));
}

export async function clockText(page) { return (await text(page, '#dev-clock')).trim(); }

export async function setClock(page, isoDate, hhmm) {
  const f = page.locator('#dev-tools form[action="/dev/clock"]');
  await f.locator('input[name=date]').fill(isoDate);
  await f.locator('input[name=time]').fill(hhmm);
  await submitAndWait(page, f.getByRole('button', { name: 'Set clock' }));
  return clockText(page);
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
      console.log('PASS', c.phase, c.text.slice(0, 90));
    } catch (e) {
      results.push({ phase: c.phase, text: c.text, status: 'fail', evidence: String((e && e.message) || e).slice(0, 1500) });
      console.log('FAIL', c.phase, c.text.slice(0, 90), '\n   ', String((e && e.message) || e).slice(0, 1500));
    }
  }
  await browser.close();
  return results;
}

const strip = (h) => h.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

// Direct HTTP request with the page's cookies (acts as the signed-in person)
export async function apiAs(page, method, path, { form, json, headers = {}, data } = {}) {
  const req = page.context().request;
  const opts = { headers: { origin: BASE, ...headers }, maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  if (json) opts.data = json;
  if (data !== undefined) opts.data = data;
  const r = await req.fetch(BASE + path, { method, ...opts });
  let body = '';
  try { body = await r.text(); } catch {}
  let msg = '';
  const m = body.match(/<(\w+)[^>]*class="[^"]*\balert\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/);
  if (m) msg = strip(m[2]);
  else { try { const j = JSON.parse(body); msg = j.error || ''; } catch {} }
  if (!msg) { const mm = body.match(/<main[^>]*>([\s\S]*?)<\/main>/); msg = strip(mm ? mm[1] : body).slice(0, 300); }
  return { status: r.status(), msg, body: strip(body), raw: body, headers: r.headers() };
}

export async function errorText(page) {
  const e = page.locator('main .alert');
  return (await e.count()) ? (await e.first().innerText()).replace(/\s+/g, ' ').trim() : '';
}

export function idFromHref(href) { return href.split('/').filter(Boolean).pop(); }

// Seed-day helpers: the app's clock (page time zone America/Chicago) after a reset
export async function appNow(page) {
  if (!(await page.locator('#dev-clock').count())) await go(page, '/');
  return new Date(await page.locator('#dev-clock').getAttribute('data-iso'));
}
export function chicagoDate(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export async function seedDay(page) { return chicagoDate(await appNow(page)); }

export async function componentRow(page, name) {
  return page.locator(`main .component[data-component="${name}"]`);
}
export async function componentStatus(page, name) {
  const row = page.locator('main .component').filter({ has: page.locator('.component-name', { hasText: new RegExp('^' + name + '$') }) });
  return (await row.locator('.component-head .status-text').innerText()).trim();
}
export async function banner(page) {
  return (await page.locator('main #overall-status h1').innerText()).trim();
}
export async function uptime(page, name) {
  const row = page.locator('main .component').filter({ has: page.locator('.component-name', { hasText: new RegExp('^' + name + '$') }) });
  const t = (await row.locator('.uptime').innerText()).trim();
  return t.match(/[\d.]+%/)[0];
}
