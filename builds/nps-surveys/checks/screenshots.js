'use strict';
// Takes the published screenshots from a fresh seed. Usage: node checks/screenshots.js OUTDIR
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const ROOT = path.join(__dirname, '..'); const BASE = 'http://localhost:4106';
const OUT = process.argv[2] || path.join(ROOT, 'screenshots'); fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const dbFile = path.join(ROOT, 'data', 'shots.db'); for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) fs.rmSync(f, { force: true });
  const srv = spawn(process.execPath, ['--no-warnings', '-r', path.join(__dirname, 'shift-date.js'), 'server.js'], { cwd: ROOT, env: { ...process.env, PORT: '4106', DB_FILE: dbFile }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/signin')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
    const page = await ctx.newPage(); page.setDefaultTimeout(20000);
    const H = require('./helpers')(page, ctx, BASE);
    const { anaLink } = require('./phase2');
    await H.reset(); await H.signInAs('Grace Kim');
    await H.go('/'); await page.screenshot({ path: path.join(OUT, 'dashboard.png') });
    await H.go('/responses?month=2026-09&plan=Pro'); await page.screenshot({ path: path.join(OUT, 'responses.png') });
    await H.go('/reports?month=2026-09'); await page.locator('h2', { hasText: 'Segments for' }).scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollTo(0, document.querySelector('h2:nth-of-type(2)').offsetTop - 20));
    await page.screenshot({ path: path.join(OUT, 'reports.png') });
    await H.go('/send'); await page.screenshot({ path: path.join(OUT, 'send-preview.png') });
    await page.getByTestId('run-job').click(); await page.waitForLoadState();
    const three = await anaLink(H, page, '3');
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const pp = await phone.newPage(); await pp.goto(three);
    await pp.getByTestId('comment-box').fill('Exports to Excel keep breaking the date columns.');
    await pp.screenshot({ path: path.join(OUT, 'phone-score.png') });
    await pp.getByTestId('comment-submit').click(); await pp.waitForLoadState();
    await H.signInAs('Omar Ali'); await H.go('/follow-ups'); await page.screenshot({ path: path.join(OUT, 'follow-ups.png') });
  } finally { await browser.close(); srv.kill(); }
})();
