const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:3100';
const PEOPLE = { Rosa: 'Rosa Diaz', Ana: 'Ana Lima', Ben: 'Ben Cho', Jo: 'Jo Park', Lee: 'Lee Grant', Sam: 'Sam Okafor', Kai: 'Kai Brooks', Mia: 'Mia Torres' };
async function launch() { return chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] }); }
async function newPage(browser, vp) {
  const ctx = await browser.newContext({ viewport: vp || { width: 1440, height: 1050 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  return page;
}
async function reset(page) {
  await page.goto(BASE + '/signin');
  await page.locator('form[action="/dev/reset"] button').click();
  await page.waitForLoadState('load');
}
async function signInAs(page, who) {
  await page.goto(BASE + '/signin');
  const sel = page.locator('form[action="/dev/sign-in-as"] select').first();
  const opts = await sel.locator('option').allInnerTexts();
  const label = opts.find(o => o.startsWith(PEOPLE[who]));
  if (!label) throw new Error('no switcher option for ' + who + ': ' + opts.join('|'));
  await sel.selectOption({ label });
  await page.locator('form[action="/dev/sign-in-as"]').first().getByRole('button').click();
  await page.waitForLoadState('load');
  const hdr = await page.locator('header').first().innerText();
  if (!hdr.includes(PEOPLE[who].split(' ')[0])) throw new Error('not signed in as ' + who + ': ' + hdr);
}
async function mainText(page) { return (await page.locator('main').innerText()).replace(/[ \t]+/g, ' '); }
function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }
function has(text, s) { assert(text.includes(s), `expected "${s}" in: ${text.slice(0, 1500)}`); }
function hasNot(text, s) { assert(!text.includes(s), `did not expect "${s}" in: ${text.slice(0, 1500)}`); }
async function rowText(page, firstCell, scope) {
  const rows = page.locator(scope && scope.endsWith(',') ? scope.slice(0, -1) + ' tr' : (scope || 'main') + ' table tbody tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const c = (await rows.nth(i).locator('td, th').first().innerText()).trim();
    if (c === firstCell || c.startsWith(firstCell)) return (await rows.nth(i).innerText()).replace(/\s+/g, ' ').trim();
  }
  return null;
}
async function cookieHeader(page) { return (await page.context().cookies()).map(c => `${c.name}=${c.value}`).join('; '); }
async function direct(page, method, path, body, extraHeaders) {
  const res = await fetch(BASE + path, { method, headers: { cookie: await cookieHeader(page), 'content-type': 'application/x-www-form-urlencoded', origin: BASE, ...(extraHeaders || {}) }, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function outbox(page) {
  await page.goto(BASE + '/outbox');
  return (await page.locator('main table tbody tr').allInnerTexts()).map(r => r.replace(/\s+/g, ' ').trim());
}
module.exports = { BASE, PEOPLE, launch, newPage, reset, signInAs, mainText, assert, has, hasNot, rowText, direct, cookieHeader, outbox };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
async function gridRow(page, rowName) {
  const rows = page.locator('main table tbody tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) { const c = (await rows.nth(i).locator('th, td').first().innerText()).trim(); if (c.startsWith(rowName)) return rows.nth(i); }
  throw new Error('no grid row ' + rowName);
}
async function openShift(page, week, rowName, day, hasText) {
  await page.goto(BASE + '/schedule?week=' + week);
  const row = await gridRow(page, rowName);
  let link = row.locator('th, td').nth(DAYS.indexOf(day) + 1).locator('a[href^="/shifts/shf"]');
  if (hasText) link = link.filter({ hasText });
  const n = await link.count(); if (n !== 1) throw new Error(`${n} shift links for ${rowName} ${day}`);
  const label = (await link.innerText()).replace(/\s+/g, ' ').trim();
  await link.click(); await page.waitForLoadState('load');
  return label;
}
async function choosePerson(page, name) {
  const sel = page.locator('main form select[name=person_id]').first();
  const opts = await sel.locator('option').allInnerTexts();
  const label = opts.find(o => o.trim().startsWith(name)); if (!label) throw new Error('no person option ' + name + ': ' + opts.join('|'));
  await sel.selectOption({ label });
}
async function saveShift(page) { await page.locator('main form').first().getByRole('button', { name: /Save/ }).first().click(); await page.waitForLoadState('load'); return mainText(page); }
module.exports.gridRow = gridRow; module.exports.openShift = openShift; module.exports.choosePerson = choosePerson; module.exports.saveShift = saveShift;
