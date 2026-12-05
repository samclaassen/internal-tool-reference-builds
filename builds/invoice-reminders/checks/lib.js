const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:3100';
const PEOPLE = { Maya: 'Maya Ortiz', Nina: 'Nina Shah', Theo: 'Theo Park' };
async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  return browser;
}
async function newPage(browser, vp) {
  const ctx = await browser.newContext({ viewport: vp || { width: 1440, height: 1050 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  return page;
}
// Dev controls through the UI (yellow bar)
async function reset(page) {
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: 'Reset to seed data' }).click();
  await page.waitForLoadState('load');
}
async function signInAs(page, who) {
  await page.goto(BASE + '/');
  const sel = page.locator('form[action="/dev/sign-in-as"] select').first();
  const opts = await sel.locator('option').allInnerTexts();
  const label = opts.find(o => o.includes(PEOPLE[who]));
  if (!label) throw new Error('no switcher option for ' + who + ': ' + opts.join('|'));
  await sel.selectOption({ label });
  await page.locator('header form[action="/dev/sign-in-as"], .devbar form[action="/dev/sign-in-as"]').first().getByRole('button', { name: 'Switch' }).click();
  await page.waitForLoadState('load');
  const who2 = await page.locator('header').innerText();
  if (!who2.includes(PEOPLE[who].split(' ')[0])) throw new Error('not signed in as ' + who + ': ' + who2);
}
async function setClock(page, date, time) {
  await page.locator('form[action="/dev/clock"] input[name=date]').fill(date);
  if (time) await page.locator('form[action="/dev/clock"] input[name=time]').fill(time);
  await page.locator('form[action="/dev/clock"]').filter({ has: page.locator('input[name=date]') }).getByRole('button').click();
  await page.waitForLoadState('load');
}
async function mainText(page) { return (await page.locator('main').innerText()).replace(/[ \t]+/g, ' '); }
function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }
function has(text, s) { assert(text.includes(s), `expected "${s}" in: ${text.slice(0, 1500)}`); }
function hasNot(text, s) { assert(!text.includes(s), `did not expect "${s}" in: ${text.slice(0, 1500)}`); }
async function rowText(page, firstCell) {
  const rows = page.locator('main table tbody tr, main table tfoot tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const c = (await rows.nth(i).locator('td').first().innerText()).trim();
    if (c === firstCell || c.startsWith(firstCell)) return (await rows.nth(i).innerText()).replace(/\s+/g, ' ').trim();
  }
  return null;
}
async function cookieHeader(page) {
  const cs = await page.context().cookies();
  return cs.map(c => `${c.name}=${c.value}`).join('; ');
}
async function direct(page, method, path, body, extraHeaders) {
  const res = await fetch(BASE + path, { method, headers: { cookie: await cookieHeader(page), 'content-type': 'application/x-www-form-urlencoded', origin: BASE, ...(extraHeaders || {}) }, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
module.exports = { BASE, launch, newPage, reset, signInAs, setClock, mainText, assert, has, hasNot, rowText, direct, cookieHeader };
async function runJob(page) {
  await page.locator('.devbar').getByRole('button', { name: /Run job now/ }).click();
  await page.waitForLoadState('load');
  const flash = await page.locator('main').innerText();
  return flash.split('\n')[0];
}
async function outboxRows(page, status) {
  await page.goto(BASE + '/outbox' + (status ? '?status=' + status : ''));
  return (await page.locator('main table tbody tr').allInnerTexts()).map(r => r.replace(/\s+/g, ' ').trim());
}
async function openOutboxEmail(page, matchText) {
  await page.goto(BASE + '/outbox');
  const rows = page.locator('main table tbody tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) { const t = await rows.nth(i).innerText(); if (t.includes(matchText)) { await rows.nth(i).locator('a').first().click(); await page.waitForLoadState('load'); return mainText(page); } }
  throw new Error('no outbox row with ' + matchText);
}
module.exports.runJob = runJob; module.exports.outboxRows = outboxRows; module.exports.openOutboxEmail = openOutboxEmail;
