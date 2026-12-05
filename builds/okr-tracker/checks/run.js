// Usage: node run.js SPEC_PATH OUT_JSON PHASES(e.g. 1,2,3,4)
const fs = require('fs');
const path = require('path');
const { launch, newPage, resetSeed } = require('./lib');

function checksFromSpec(spec) {
  const lines = fs.readFileSync(spec, 'utf8').split('\n');
  const byPhase = {};
  let phase = null;
  for (const l of lines) {
    const m = l.match(/^### Phase (\d+)/);
    if (m) phase = Number(m[1]);
    if (l.startsWith('- [ ]')) (byPhase[phase] ||= []).push(l.slice(6).trim());
  }
  return byPhase;
}

(async () => {
  const [spec, out, phasesArg] = process.argv.slice(2);
  const phases = phasesArg.split(',').map(Number);
  const byPhase = checksFromSpec(spec);
  const browser = await launch();
  const startedAt = new Date().toISOString();
  const items = [];
  for (const ph of phases) {
    const fns = require(path.join(__dirname, `phase${ph}.js`));
    const texts = byPhase[ph];
    if (fns.length !== texts.length) throw new Error(`phase ${ph}: ${fns.length} scripts for ${texts.length} checks`);
    const page = await newPage(browser);
    await resetSeed(page);
    for (let i = 0; i < fns.length; i++) {
      let status = 'passed', evidence;
      try { evidence = await fns[i](page); } catch (e) {
        status = 'failed'; evidence = String(e.message || e).split('\n')[0];
        try { await page.screenshot({ path: `/tmp/fail-p${ph}-${i + 1}.png`, fullPage: true }); } catch {}
      }
      console.log(`${status === 'passed' ? 'PASS' : 'FAIL'} P${ph}.${i + 1} ${texts[i].slice(0, 70)}\n     ${evidence}`);
      items.push({ phase: ph, text: texts[i], status, evidence });
    }
    await page.context().close();
  }
  await browser.close();
  const passed = items.filter((x) => x.status === 'passed').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed, total: items.length, items };
  fs.writeFileSync(out, JSON.stringify(run, null, 2));
  console.log(`\n${passed}/${items.length} passed`);
  process.exit(passed === items.length ? 0 : 1);
})();
