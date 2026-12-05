'use strict';
const path = require('node:path');
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const BASE = process.env.BASE || 'http://localhost:4103';
const OUT = path.join(__dirname, 'out', 'shots');
const ID = { Grace: 'p_grace', Omar: 'p_omar', Priya: 'p_priya', Ben: 'p_ben' };
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const as = async (name, vp = { width: 1440, height: 1050 }) => {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: vp, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('dialog', (d) => d.accept());
    await p.goto('/sign-in');
    await Promise.all([p.waitForURL((u) => !u.pathname.startsWith('/sign-in')), p.selectOption('[data-testid=sign-in-as]', ID[name])]);
    return p;
  };
  const reset = async () => { const p = await as('Grace'); await Promise.all([p.waitForLoadState('load'), p.click('[data-testid=reset]')]); await p.waitForTimeout(200); await p.context().close(); };
  const clock = async (p, iso) => { await p.fill('[data-testid=clock-date]', iso); await Promise.all([p.waitForLoadState('load'), p.click('[data-testid=clock-move]')]); await p.waitForTimeout(150); };
  const job = async (p) => { await Promise.all([p.waitForURL(/msg=/), p.click('[data-testid=run-job]')]); };
  const shot = (p, name) => p.screenshot({ path: path.join(OUT, name + '.png') });

  await reset();
  let g = await as('Grace');
  await g.goto('/'); await shot(g, 'test-dashboard');
  await g.goto('/contracts'); await shot(g, 'test-contracts');
  await g.context().close();
  const o = await as('Omar');
  await clock(o, '2026-11-05');
  await o.goto('/contracts/C-001');
  await o.selectOption('[data-testid=decision-select]', 'cancel');
  await o.fill('[data-testid=decision-note]', 'Notice emailed to Acme legal');
  await Promise.all([o.waitForURL(/msg=Decision/), o.click('[data-testid=record-decision]')]);
  await shot(o, 'test-late-notice');
  await o.context().close();

  await reset();
  g = await as('Grace');
  await clock(g, '2026-12-16'); await job(g);
  await g.goto('/outbox'); await shot(g, 'test-outbox');
  await g.context().close();
  const b = await as('Ben');
  await b.goto('/contracts/C-002'); await shot(b, 'test-renewed');
  await b.context().close();

  await reset();
  const p = await as('Priya', { width: 390, height: 844 });
  await p.goto('/'); await shot(p, 'test-phone-dashboard');
  await p.context().close();
  await reset();
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
