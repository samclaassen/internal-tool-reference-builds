'use strict';
// Acceptance checks for the Contract Tracker blueprint, run in Chromium with playwright-core.
// Usage: node e2e/run.js <baseUrl> <phases comma list> <out.json>
// Before each phase's checks the data is reset to the seed; checks within a phase run in order.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const PW = process.env.PW_CORE || 'playwright-core';
const { chromium } = require(PW);

const BASE = process.argv[2] || 'http://localhost:4103';
const PHASES = (process.argv[3] || '1').split(',').map(Number);
const OUT = process.argv[4] || path.join(__dirname, 'out', 'results.json');
const SPEC = fs.readFileSync(process.env.SPEC || path.join(__dirname, '..', 'spec.md'), 'utf8');

// The check texts, exactly as the spec's checklist lines, by phase.
function specChecks() {
  const out = {}; let phase = 0;
  for (const line of SPEC.split('\n')) {
    const m = line.match(/^### Phase (\d+)/); if (m) phase = Number(m[1]);
    if (line.startsWith('- [ ] ')) (out[phase] ||= []).push(line.slice(6));
  }
  return out;
}

const ID = { Grace: 'p_grace', Omar: 'p_omar', Priya: 'p_priya', Ben: 'p_ben' };
const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

function makeHelpers(browser) {
  const h = {};
  h.as = async (name) => {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 1050 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    page.on('dialog', (d) => { h.lastDialog = d.message(); d.accept(); });
    await page.goto('/sign-in');
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/sign-in')), page.selectOption('[data-testid=sign-in-as]', ID[name])]);
    const me = await page.locator('header .me').textContent();
    assert.ok(me.includes(name), `signed in as ${name}`);
    page.ctx = ctx;
    return page;
  };
  h.done = async (page) => page.ctx.close();
  h.reset = async () => {
    const page = await h.as('Grace');
    await Promise.all([page.waitForLoadState('load'), page.click('[data-testid=reset]')]);
    await page.waitForTimeout(200);
    const t = await page.locator('[data-testid=today]').textContent();
    await h.done(page);
    return t;
  };
  h.moveClock = async (page, iso) => {
    await page.fill('[data-testid=clock-date]', iso);
    await Promise.all([page.waitForLoadState('load'), page.click('[data-testid=clock-move]')]);
    await page.waitForTimeout(150);
    const t = (await page.locator('[data-testid=today]').textContent()).trim();
    const [mon, day, year] = t.replace(',', '').split(' ');
    assert.equal(`${year}-${MON[mon]}-${day.padStart(2, '0')}`, iso, `clock moved to ${iso}, shows ${t}`);
  };
  h.rowText = async (page, number) => (await page.locator(`[data-testid=contract-row-${number}]`).textContent()).replace(/\s+/g, ' ').trim();
  h.search = async (page, q) => {
    await page.goto('/contracts');
    await page.fill('[data-testid=search]', q);
    await Promise.all([page.waitForURL(/q=/), page.click('[data-testid=search-button]')]);
    return page.locator('[data-testid^=contract-row-]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('contract-row-', '')));
  };
  h.runJob = async (page) => {
    await Promise.all([page.waitForURL(/msg=/), page.click('[data-testid=run-job]')]);
    return decodeURIComponent(new URL(page.url()).searchParams.get('msg') || '');
  };
  h.outbox = async () => {
    const g = await h.as('Grace');
    await g.goto('/outbox');
    const rows = await g.locator('[data-testid^=mail-]').evaluateAll((els) => els.map((e) => { const td = e.querySelectorAll('td'); return { to: td[2].textContent.trim(), subject: td[3].textContent.trim(), status: td[4].textContent.trim() }; }));
    await h.done(g);
    return rows.reverse();
  };
  h.record = async (page, number, decision, note, noticeIso) => {
    await page.goto('/contracts/' + number);
    await page.selectOption('[data-testid=decision-select]', decision);
    if (noticeIso) await page.fill('[data-testid=notice-sent-on]', noticeIso);
    await page.fill('[data-testid=decision-note]', note);
    h.lastDialog = null;
    await Promise.all([page.waitForURL(/msg=Decision/), page.click('[data-testid=record-decision]')]);
  };
  return h;
}

const CHECKS = require('./checks');

(async () => {
  const texts = specChecks();
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const h = makeHelpers(browser);
  const startedAt = new Date().toISOString();
  const items = [];
  for (const phase of PHASES) {
    const fns = CHECKS[phase] || [];
    const want = texts[phase] || [];
    if (fns.length !== want.length) throw new Error(`Phase ${phase}: ${fns.length} scripts for ${want.length} checks`);
    const seedDay = await h.reset();
    console.log(`Phase ${phase}: reset to seed (today ${seedDay})`);
    for (let i = 0; i < fns.length; i++) {
      const evidence = [];
      const ev = (s) => evidence.push(s);
      let status = 'pass';
      try { await fns[i](h, ev); } catch (err) { status = 'fail'; ev('FAILED: ' + (err.message || String(err)).split('\n')[0]); }
      items.push({ phase, text: want[i], status, evidence: evidence.join(' ') });
      console.log(`${status === 'pass' ? 'PASS' : 'FAIL'} P${phase}.${i + 1} ${want[i]}\n     ${evidence.join(' ')}`);
    }
  }
  await browser.close();
  const passed = items.filter((x) => x.status === 'pass').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases: PHASES, passed, total: items.length, items };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(run, null, 2));
  console.log(`${passed}/${items.length} passed`);
  process.exit(passed === items.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
