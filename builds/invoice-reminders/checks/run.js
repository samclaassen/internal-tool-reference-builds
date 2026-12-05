// usage: node run.js 1 2 3 4  -> runs those phases, reset before each phase, writes results JSON to stdout file
const L = require('./lib'); const fs = require('fs');
const spec = fs.readFileSync(process.env.SPEC || (__dirname + '/../spec.md'), 'utf8');
function checksByPhase() {
  const out = {}; let ph = 0;
  for (const line of spec.split('\n')) {
    const m = line.match(/^### Phase (\d+)/); if (m) ph = +m[1];
    if (/^\s*- \[ \]/.test(line)) (out[ph] = out[ph] || []).push(line.replace(/^\s*- \[ \]\s*/, '').trim());
  }
  return out;
}
(async () => {
  const phases = process.argv.slice(2).filter(x => /^\d+$/.test(x)).map(Number);
  const texts = checksByPhase();
  const browser = await L.launch();
  const startedAt = new Date().toISOString(); const items = [];
  for (const ph of phases) {
    const fns = require('./phase' + ph + '.js');
    if (fns.length !== texts[ph].length) throw new Error(`phase ${ph}: ${fns.length} scripts vs ${texts[ph].length} checks`);
    const page = await L.newPage(browser);
    const ctx = { browser };
    await L.reset(page);
    for (let i = 0; i < fns.length; i++) {
      let status = 'pass', evidence;
      try { evidence = await fns[i](page, ctx); } catch (e) { status = 'fail'; evidence = String(e && e.message || e).slice(0, 2000); }
      items.push({ phase: ph, text: texts[ph][i], status, evidence });
      console.error(`[${status}] P${ph}.${i + 1} ${texts[ph][i].slice(0, 70)}\n   ${evidence.slice(0, 600)}`);
    }
    await page.context().close();
  }
  await browser.close();
  const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed: items.filter(x => x.status === 'pass').length, total: items.length, items };
  fs.writeFileSync(process.env.OUT || '/tmp/ir-run.json', JSON.stringify(run, null, 2));
  console.error(`${run.passed}/${run.total}`);
})().catch(e => { console.error(e); process.exit(1); });
