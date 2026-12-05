import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://localhost:3100';
export const CRON = process.env.CRON_SECRET || 'dev-cron-secret';
export const TZ = 'America/New_York';

export async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
}

export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return page;
}

export function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }

export async function text(page, sel = 'body') {
  return (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ');
}

export async function go(page, path) {
  await page.goto(BASE + path);
  await page.waitForLoadState('load');
}

async function submitAndWait(page, locator) {
  await Promise.all([page.waitForNavigation(), locator.click()]);
  await page.waitForLoadState('load');
}

// Sign in through the development switcher at the bottom of every page
export async function signInAs(page, name) {
  if (!page.url().startsWith(BASE)) await go(page, '/signin');
  const dev = page.locator('#dev-tools form[action="/dev/login"]');
  if (await dev.count()) {
    const sel = dev.locator('select[name=person_id]');
    const opts = await sel.locator('option').allTextContents();
    const label = opts.find((o) => o.trim().startsWith(name));
    if (!label) throw new Error('No ' + name + ' in switcher: ' + opts.join(', '));
    await sel.selectOption({ label });
    await submitAndWait(page, dev.getByRole('button', { name: 'Sign in as' }));
  } else {
    await go(page, '/signin');
    await submitAndWait(page, page.locator('form[action="/dev/login"] button', { hasText: name }).first());
  }
  const who = await text(page, 'header');
  if (!who.includes(name)) throw new Error('sign-in as ' + name + ' failed; header: ' + who.slice(0, 200));
}

export async function reset(page) {
  await go(page, '/signin');
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: 'Reset to seed data' }));
}

// Set the development clock to a team-time date and time
export async function setClock(page, isoDate, hhmm) {
  const f = page.locator('#dev-tools form[action="/dev/clock"]').filter({ has: page.locator('input[name=at]') });
  await f.locator('input[name=at]').fill(`${isoDate}T${hhmm}`);
  await submitAndWait(page, f.getByRole('button', { name: 'Set clock' }));
  const shown = await text(page, '[data-testid=dev-clock]');
  return shown;
}

export async function clockText(page) { return await text(page, '[data-testid=dev-clock]'); }

// Today in team time per the app's dev clock (read from /dev/state)
export async function appNow(page) {
  const r = await page.context().request.get(BASE + '/dev/state', { headers: { accept: 'application/json' } });
  return await r.json();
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

// Direct HTTP request with the page's cookies (acts as the signed-in person)
export async function apiAs(page, method, path, { form, json, headers = {} } = {}) {
  const req = page.context().request;
  const opts = { headers: { origin: BASE, ...headers }, maxRedirects: 0, failOnStatusCode: false };
  if (form) opts.form = form;
  if (json) opts.data = json;
  const r = await req.fetch(BASE + path, { method, ...opts });
  let body = '';
  try { body = await r.text(); } catch {}
  const strip = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  let msg = '';
  const m = body.match(/<(\w+)[^>]*(?:role="alert"|class="[^"]*\berror\b[^"]*")[^>]*>([\s\S]*?)<\/\1>/);
  if (m) msg = strip(m[2]);
  else { try { const j = JSON.parse(body); msg = j.error || ''; } catch {} }
  if (!msg) { const mm = body.match(/<main[^>]*>([\s\S]*?)<\/main>/); msg = strip(mm ? mm[1] : body).slice(0, 200); }
  return { status: r.status(), msg, body: body.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), headers: r.headers() };
}

export async function errorText(page) {
  const e = page.locator('.error, [role=alert], .flash.bad, .notice.bad');
  return (await e.count()) ? (await e.first().innerText()).trim() : '';
}

export { submitAndWait };

// Date helpers (calendar arithmetic on YYYY-MM-DD)
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function short(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
// Monday of the week containing the given ISO date
export function mondayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(iso, -((wd + 6) % 7));
}
// Team-time today's date from the clock text "Tue Oct 27, 2026 09:00"
export function isoFromClock(s) {
  const m = s.match(/([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${m[3]}-${String(months.indexOf(m[1]) + 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
}
