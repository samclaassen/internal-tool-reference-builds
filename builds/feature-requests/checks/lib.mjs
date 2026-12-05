import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PLAYWRIGHT_BASE || import.meta.url);
export const { chromium } = require('playwright-core');

export const BASE = process.env.BASE || 'http://127.0.0.1:3100';
export const SPEC = new URL('../spec.md', import.meta.url).pathname;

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
  return { ctx, page };
}

export async function reset(browser) {
  const { ctx, page } = await newPage(browser);
  await page.goto('/ideas');
  await page.getByTestId('dev-reset-button').click();
  await page.waitForLoadState('load');
  await ctx.close();
}

export async function loginAs(page, email) {
  await page.goto('/ideas');
  await page.getByTestId('dev-login-input').fill(email);
  await page.getByTestId('dev-login-email').locator('button').click();
  await page.waitForLoadState('load');
}

export async function text(loc) { return (await loc.innerText()).trim(); }

export async function outboxRows(page) {
  await page.goto('/dev/outbox');
  const rows = page.getByTestId('outbox-row');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    out.push({
      to: await text(r.getByTestId('outbox-to')),
      subject: (await text(r.getByTestId('outbox-subject'))).split('\n')[0].trim(),
      status: (await text(r.getByTestId('outbox-status'))).split('\n')[0].trim(),
      body: await text(r.getByTestId('outbox-body')),
    });
  }
  return out;
}

export async function boardCounts(page, url = '/ideas') {
  await page.goto(url);
  const rows = page.locator('[data-testid^="post-"][data-post]');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    out.push([await text(r.getByTestId('post-title')), Number(await text(r.getByTestId('vote-count')))]);
  }
  return out;
}

export async function postVotes(page, n) {
  await page.goto(`/ideas/${n}`);
  return Number(await text(page.locator(`article[data-testid="post-${n}"]`).getByTestId('vote-count').first()));
}
