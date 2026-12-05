'use strict';
// Usage: node run.js 1,2,3,4 [out.json]. Resets to the seed (the app's reset button) before each phase.
const fs = require('node:fs');
const { launch, reset } = require('./lib');
const spec = fs.readFileSync(process.env.SPEC || require('node:path').join(__dirname, '..', 'spec.md'), 'utf8');
function checkLines() {
  const out = []; let phase = 0;
  for (const line of spec.split('\n')) {
    const m = line.match(/^### Phase (\d+)/); if (m) phase = Number(m[1]);
    if (line.startsWith('- [ ] ')) out.push({ phase, text: line.slice(6).trim() });
  }
  return out;
}
(async () => {
  const phases = (process.argv[2] || '1,2,3,4').split(',').map(Number);
  const lines = checkLines();
  const browser = await launch();
  const items = []; const startedAt = new Date().toISOString();
  for (const ph of phases) {
    const checks = require(`./phase${ph}.js`);
    const specLines = lines.filter((l) => l.phase === ph);
    if (checks.length !== specLines.length) throw new Error(`phase ${ph}: ${checks.length} scripts for ${specLines.length} spec checks`);
    await reset(browser);
    for (let i = 0; i < checks.length; i++) {
      const t0 = Date.now(); let status = 'pass', evidence;
      try { evidence = await checks[i](browser); } catch (e) { status = 'fail'; evidence = String(e && e.message || e).split('\n').slice(0, 6).join(' '); }
      items.push({ phase: ph, text: specLines[i].text, status, evidence });
      console.log(`${status === 'pass' ? 'PASS' : 'FAIL'} P${ph}.${i + 1} (${Date.now() - t0} ms) ${specLines[i].text.slice(0, 90)}\n      ${evidence}`);
    }
  }
  await browser.close();
  const passed = items.filter((x) => x.status === 'pass').length;
  console.log(`\n${passed}/${items.length} passed`);
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), phases: phases.length, passed, total: items.length, items }, null, 2));
  process.exit(passed === items.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
