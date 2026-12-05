import { BASE, assert } from './lib.mjs';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
export const DB = process.env.DB_PATH || '/tmp/ls-check.db';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a visitor browser context (no admin cookies); main-site pages are stubbed so the browser can land
export async function visitorPage(browser, ua) {
  const ctx = await browser.newContext(ua ? { userAgent: ua } : {});
  return ctx.newPage();
}
// open a short link in a real browser page, return the redirect status/location and final URL
export async function openShort(page, path) {
  const hops = [];
  const onResp = (r) => { if (r.url().startsWith(BASE)) hops.push({ url: r.url(), status: r.status(), location: r.headers()['location'] || '' }); };
  page.on('response', onResp);
  // the main site does not resolve in the test sandbox, so the browser's attempt to load the destination is recorded
  let failedUrl = null;
  const onFail = (r) => { if (r.isNavigationRequest()) failedUrl = r.url(); };
  page.on('requestfailed', onFail);
  let resp = null;
  try { resp = await page.goto(BASE + path); } catch (e) { if (!failedUrl) throw e; }
  page.off('response', onResp); page.off('requestfailed', onFail);
  await sleep(300);
  const txt = resp ? (await page.locator('body').innerText()).replace(/\s+/g, ' ') : '';
  return { first: hops[0], finalUrl: resp ? page.url() : failedUrl, finalStatus: resp ? resp.status() : null, text: txt };
}
export async function rawGet(ctx, path, headers = {}, method = 'GET') {
  const r = await ctx.request.fetch(BASE + path, { method, headers, maxRedirects: 0, failOnStatusCode: false });
  await sleep(300);
  return { status: r.status(), location: r.headers()['location'] || '', body: await r.text() };
}
export function q(sql, ...args) {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
export function decodeQr(file) {
  return execFileSync('python3', ['-I', '-c', 'import cv2,sys; d=cv2.QRCodeDetector(); im=cv2.imread(sys.argv[1]); v,_,_=d.detectAndDecode(im); print(v)', file]).toString().trim();
}
