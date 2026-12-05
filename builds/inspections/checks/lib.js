// Shared helpers for the acceptance-check scripts.
const path = require('path');
const { chromium } = require(process.env.PW_PATH || 'playwright-core');

const BASE = process.env.BASE || 'http://localhost:3100';
const FIX = path.join(__dirname, 'fixtures');
const EMAIL = { dana: 'dana@northline.example', luis: 'luis@northline.example', amy: 'amy@northline.example', sam: 'sam@northline.example' };

async function launch() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  return browser;
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  return page;
}

const tid = (page, id) => page.locator(`[data-testid="${id}"]`);

// Fresh load of the seed through the dev bar: set the clock to the spec's "today" and press Reset.
async function resetSeed(page) {
  await page.goto(BASE + '/login');
  await tid(page, 'dev-signin-select').selectOption(EMAIL.dana);
  await tid(page, 'dev-signin-button').click();
  await page.waitForLoadState('load');
  await tid(page, 'dev-clock-input').fill('2026-10-15T10:00');
  await tid(page, 'dev-clock-set').click();
  await page.waitForLoadState('load');
  await tid(page, 'dev-reset-button').click();
  await page.waitForLoadState('load');
  await signInAs(page, 'dana');
  const clock = await tid(page, 'dev-clock').innerText();
  if (!clock.includes('Oct 15, 2026')) throw new Error('clock not at Oct 15 after reset: ' + clock);
}

async function signInAs(page, who) {
  if (!page.url().startsWith(BASE)) await page.goto(BASE + '/');
  await tid(page, 'dev-signin-select').selectOption(EMAIL[who]);
  await tid(page, 'dev-signin-button').click();
  await page.waitForLoadState('load');
  const cur = await tid(page, 'current-user').getAttribute('data-email');
  if (cur !== EMAIL[who]) throw new Error('sign in as ' + who + ' failed: ' + cur);
}

async function setClock(page, local) {
  await tid(page, 'dev-clock-input').fill(local);
  await tid(page, 'dev-clock-set').click();
  await page.waitForLoadState('load');
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

module.exports = { BASE, FIX, EMAIL, launch, newPage, tid, resetSeed, signInAs, setClock, assert };

// Click an answer button on the inspection screen; the page saves by fetch and reloads.
async function clickAndReload(page, locator) {
  await Promise.all([page.waitForEvent('load'), locator.click()]);
}

// Answer every question listed in `answers` ({qid: 'yes'|'no'|'na'|'1'..'5'|{value}}) section by section.
async function answerInspection(page, number, answers) {
  for (let s = 0; s < 10; s++) {
    await page.goto(`${BASE}/inspections/${number}?s=${s}`);
    const title = await tid(page, 'section-title').count();
    if (!title) break;
    const qs = await page.locator('[data-testid^="question-"][data-state]').evaluateAll(els => els.map(e => e.getAttribute('data-testid').slice('question-'.length)));
    if (!qs.length) break;
    for (const q of qs) {
      if (!(q in answers)) continue;
      const a = answers[q];
      if (typeof a === 'object') {
        await tid(page, `answer-${q}-input`).fill(String(a.value));
        await clickAndReload(page, tid(page, `answer-${q}-save`));
      } else {
        await clickAndReload(page, tid(page, `answer-${q}-${a}`));
      }
    }
    const tabs = await page.locator('[data-testid^="section-tab-"]').count();
    if (s + 1 >= tabs) break;
  }
}

async function sign(page, number, name) {
  await page.goto(`${BASE}/inspections/${number}?s=99`);
  const tabs = await page.locator('[data-testid^="section-tab-"]').count();
  await page.goto(`${BASE}/inspections/${number}?s=${tabs - 1}`);
  if (await tid(page, 'signature-name').count()) {
    await tid(page, 'signature-name').fill(name);
    await clickAndReload(page, tid(page, 'signature-submit'));
  }
}

async function uploadPhoto(page, number, sectionIndex, qid, file) {
  await page.goto(`${BASE}/inspections/${number}?s=${sectionIndex}`);
  await tid(page, `photo-input-${qid}`).setInputFiles(file);
  await clickAndReload(page, tid(page, `photo-upload-${qid}`));
}

module.exports.clickAndReload = clickAndReload;
module.exports.answerInspection = answerInspection;
module.exports.sign = sign;
module.exports.uploadPhoto = uploadPhoto;
