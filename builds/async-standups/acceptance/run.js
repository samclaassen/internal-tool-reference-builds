// Usage: node run.js <phases comma list> <out.json>
// Resets to seed before each phase; checks within a phase run in order on the same data.
const fs = require('fs');
const path = require('path');
const { launch, reset } = require('./lib');

const SPEC = process.env.SPEC || require('path').join(__dirname, 'spec-tested.md');
function specChecks() {
  const lines = fs.readFileSync(SPEC, 'utf8').split('\n');
  const out = []; let phase = 0;
  for (const l of lines) {
    const m = l.match(/^### Phase (\d+)/); if (m) phase = Number(m[1]);
    if (l.startsWith('- [ ] ')) out.push({ phase, text: l.slice(6).trim() });
  }
  return out;
}

(async () => {
  const phases = (process.argv[2] || '1,2,3,4').split(',').map(Number);
  const outFile = process.argv[3] || path.join(__dirname, 'results.json');
  const spec = specChecks();
  const all = [];
  for (let p = 1; p <= 4; p++) {
    const f = path.join(__dirname, `phase${p}.js`);
    if (fs.existsSync(f)) all.push(...require(f));
  }
  const specByPhase = {}; spec.forEach((s) => (specByPhase[s.phase] ||= []).push(s));
  const implByPhase = {}; all.forEach((c) => (implByPhase[c.phase] ||= []).push(c));
  const startedAt = new Date().toISOString();
  const items = [];
  const { browser, page } = await launch();
  for (const p of phases) {
    const sp = specByPhase[p] || []; const ip = implByPhase[p] || [];
    if (sp.length !== ip.length) throw new Error(`Phase ${p}: spec has ${sp.length} checks, implemented ${ip.length}`);
    await reset(page);
    for (let i = 0; i < sp.length; i++) {
      let status = 'passed', evidence;
      try { evidence = await ip[i].run(page); } catch (e) { status = 'failed'; evidence = String(e && e.message || e).slice(0, 600); }
      items.push({ phase: p, text: sp[i].text, status, evidence });
      console.log(`[${status.toUpperCase()}] P${p}.${i + 1} ${sp[i].text.slice(0, 80)}\n    ${evidence}`);
    }
  }
  await browser.close();
  const passed = items.filter((x) => x.status === 'passed').length;
  const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed, total: items.length, items };
  fs.writeFileSync(outFile, JSON.stringify(run, null, 2));
  console.log(`\n${passed}/${items.length} passed`);
  process.exit(passed === items.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
