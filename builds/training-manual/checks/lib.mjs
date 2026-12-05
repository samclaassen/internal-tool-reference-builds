import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://127.0.0.1:3100';
export const SPEC = process.env.SPEC || new URL('../spec.md', import.meta.url).pathname;

export function specChecks() {
  const lines = fs.readFileSync(SPEC, 'utf8').split('\n');
  const phases = {}; let cur = null;
  for (const l of lines) {
    const m = l.match(/^### Phase (\d+)/);
    if (m) { cur = Number(m[1]); phases[cur] = []; continue; }
    if (/^## /.test(l)) cur = null;
    if (l.startsWith('- [ ] ')) {
      if (cur == null) throw new Error('check outside phase: ' + l);
      phases[cur].push(l.slice(6));
    }
  }
  return phases;
}

export class CheckError extends Error {}
export function assert(cond, msg) { if (!cond) throw new CheckError(msg); }
export function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new CheckError(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

export async function newPage(browser, viewport = { width: 1440, height: 1050 }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport });
  ctx.setDefaultTimeout(20000);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  return { ctx, page };
}

export async function reset(browser) {
  const { ctx, page } = await newPage(browser);
  await page.goto('/signin');
  await page.getByTestId('dev-reset').click();
  await page.waitForLoadState('load');
  await ctx.close();
}

const IDS = { ana: 'p_ana', ben: 'p_ben', cara: 'p_cara', dev: 'p_dev', eli: 'p_eli', fay: 'p_fay' };
export async function loginAs(page, who) {
  await page.goto('/signin');
  await page.getByTestId('dev-sign-in-as-select').selectOption(IDS[who]);
  await page.getByTestId('dev-sign-in-as-submit').click();
  await page.waitForLoadState('load');
}

export async function as(browser, who) {
  const { ctx, page } = await newPage(browser);
  await loginAs(page, who);
  return { ctx, page };
}

export async function text(loc) { return (await loc.innerText()).trim(); }

export async function myTraining(page) {
  await page.goto('/');
  const rows = page.locator('[data-testid^="training-row-"]');
  const n = await rows.count();
  const out = {};
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    const tid = await r.getAttribute('data-testid');
    const title = (await text(r.locator('td').first().locator('a'))).trim();
    out[title] = { testid: tid, status: await r.getAttribute('data-status'), percent: Number(await r.getAttribute('data-percent')), dueAttr: await r.getAttribute('data-due'), row: (await r.innerText()).replace(/\s+/g, ' ').trim() };
  }
  const open = await page.locator('[data-testid^="open-row-"]').allInnerTexts();
  return { rows: out, order: Object.keys(out), open: open.map((t) => t.replace(/\s+/g, ' ').trim()) };
}

export async function setClock(page, ymd) {
  await page.goto('/signin');
  await page.getByTestId('dev-clock-date').fill(ymd);
  await page.getByTestId('dev-clock-jump').click();
  await page.waitForLoadState('load');
  const d = await page.getByTestId('dev-clock-today').getAttribute('data-date');
  if (d !== ymd) throw new CheckError(`clock shows ${d}, wanted ${ymd}`);
}
