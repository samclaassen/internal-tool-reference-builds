'use strict';
// Acceptance-check runner: starts the build on port 4106 with a fresh database and the clock at the
// spec's example date, resets to the seed before each phase, runs each phase's checks in order on
// the same data, and writes results JSON. Usage: node checks/run.js [phases e.g. 1,2] [out.json]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const PORT = +(process.env.PORT || 4106); const BASE = `http://localhost:${PORT}`;
const phases = (process.argv[2] || '1,2,3,4').split(',').map(Number);
const out = process.argv[3] || path.join(__dirname, 'results.json');
const spec = fs.readFileSync(path.join(ROOT, 'spec.md'), 'utf8');

// The exact checklist lines from the spec, grouped by phase.
function specChecks() {
  const byPhase = {}; let ph = 0;
  for (const line of spec.split('\n')) {
    const m = line.match(/^### Phase (\d+)/); if (m) ph = Number(m[1]);
    if (line.startsWith('- [ ] ')) (byPhase[ph] = byPhase[ph] || []).push(line.slice(6).trim());
  }
  return byPhase;
}

async function waitUp() {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(BASE + '/signin'); if (r.ok) return; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('server did not start');
}

(async () => {
  const dbFile = path.join(ROOT, 'data', 'checks.db');
  for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) fs.rmSync(f, { force: true });
  const srv = spawn(process.execPath, ['--no-warnings', '-r', path.join(__dirname, 'shift-date.js'), 'server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DB_FILE: dbFile, CRON_SECRET: 'test-cron-secret' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const startedAt = new Date().toISOString();
  const items = []; let browser;
  try {
    await waitUp();
    browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
    const texts = specChecks();
    for (const ph of phases) {
      const mod = require(`./phase${ph}.js`);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage(); page.setDefaultTimeout(20000);
      const H = require('./helpers')(page, ctx, BASE);
      await H.reset();
      const list = texts[ph] || [];
      if (list.length !== mod.checks.length) throw new Error(`phase ${ph}: spec has ${list.length} checks, script has ${mod.checks.length}`);
      for (let i = 0; i < list.length; i++) {
        const item = { phase: ph, text: list[i], status: 'fail', evidence: '' };
        try { item.evidence = await mod.checks[i](H, page); item.status = 'pass'; }
        catch (e) { item.evidence = 'FAILED: ' + (e && e.message ? e.message.split('\n').slice(0, 4).join(' ') : String(e)); }
        items.push(item);
        console.log(`[${item.status}] P${ph}.${i + 1} ${item.text.slice(0, 80)}\n        ${item.evidence}`);
      }
      await ctx.close();
    }
  } catch (e) { console.error('RUNNER ERROR', e); }
  finally {
    if (browser) await browser.close();
    srv.kill();
  }
  const passed = items.filter((i) => i.status === 'pass').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed, total: items.length, items };
  fs.writeFileSync(out, JSON.stringify(run, null, 2));
  console.log(`\n${passed} of ${items.length} passed`);
  if (passed !== items.length) { fs.writeFileSync(out + '.server.log', log); process.exitCode = 1; }
})();
