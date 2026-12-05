// Usage: node checks/run.js 1 2 3 4  [--out results.json]
// Resets to the seed (spec's "today" = Oct 15, 2026) before each phase, then runs that phase's checks in order.
const fs = require('fs');
const L = require('./lib');

(async () => {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? args[outIdx + 1] : null;
  const phases = args.filter((a, i) => /^\d$/.test(a) && (outIdx < 0 || i !== outIdx + 1)).map(Number);
  const startedAt = new Date().toISOString();
  const browser = await L.launch();
  const items = [];
  for (const p of phases) {
    const mod = require(`./phase${p}.js`);
    const page = await L.newPage(browser);
    await L.resetSeed(page);
    for (const c of mod.checks) {
      const t0 = Date.now();
      let status = 'passed', evidence;
      try { evidence = await c.run(page); } catch (e) { status = 'failed'; evidence = String(e && e.message || e).slice(0, 600); }
      items.push({ phase: p, text: c.text, status, evidence });
      console.log(`[phase ${p}] ${status.toUpperCase()} (${((Date.now() - t0) / 1000).toFixed(1)}s) ${c.text}\n    ${evidence}`);
    }
    await page.context().close();
  }
  await browser.close();
  const passed = items.filter((i) => i.status === 'passed').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed, total: items.length, items };
  console.log(`\n${passed}/${items.length} passed`);
  if (out) fs.writeFileSync(out, JSON.stringify(run, null, 2));
  process.exit(passed === items.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
