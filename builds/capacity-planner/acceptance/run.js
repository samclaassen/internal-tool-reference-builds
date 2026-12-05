// Usage: node run.js OUT.json 1 [2 3 4]   (server must be running at BASE, dev mode)
const fs = require('fs');
const path = require('path');
const { launch, newPage, reset } = require('./lib');
const spec = fs.readFileSync(path.join(__dirname, '../spec.md'), 'utf8');
function checksByPhase() {
  const out = {}; let ph = null;
  for (const line of spec.split('\n')) {
    const m = line.match(/^### Phase (\d+):/); if (m) ph = +m[1];
    if (line.startsWith('- [ ] ')) (out[ph] = out[ph] || []).push(line.slice(6));
  }
  return out;
}
(async () => {
  const [outFile, ...phases] = process.argv.slice(2);
  const texts = checksByPhase();
  const browser = await launch();
  const startedAt = new Date().toISOString();
  const items = [];
  for (const p of phases.map(Number)) {
    const fns = require(`./phase${p}.js`);
    if (fns.length !== texts[p].length) throw new Error(`phase ${p}: ${fns.length} scripts for ${texts[p].length} checks`);
    const page = await newPage(browser);
    await reset(page);
    for (let i = 0; i < fns.length; i++) {
      let status = 'passed', evidence;
      try { evidence = await fns[i](page); }
      catch (e) { status = 'failed'; evidence = String(e && e.message || e).slice(0, 1500); try { await page.screenshot({ path: `/tmp/fail-p${p}-c${i + 1}.png` }); } catch {} }
      items.push({ phase: p, text: texts[p][i], status, evidence });
      console.log(`P${p} C${i + 1} ${status.toUpperCase()}: ${evidence.slice(0, 300)}`);
    }
    await page.context().close();
  }
  await browser.close();
  const passed = items.filter(i => i.status === 'passed').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases: phases.map(Number), passed, total: items.length, items };
  fs.writeFileSync(outFile, JSON.stringify(run, null, 2));
  console.log(`RESULT ${passed}/${items.length}`);
})().catch(e => { console.error(e); process.exit(1); });
