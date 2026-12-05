// Runs the acceptance checks for the given phases (default all), resetting to the seed before each phase.
// Usage: node run.mjs [1,2,3,4] [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { launch, reset, runChecks } from './harness.mjs';

const phases = (process.argv[2] || '1,2,3,4').split(',').map(Number);
const spec = readFileSync(new URL('../spec.md', import.meta.url), 'utf8');
const sections = spec.split(/^### Phase /m).slice(1);
const checksByPhase = Object.fromEntries(sections.map((s) => [Number(s.match(/^(\d+)/)[1]), s.split('\n').filter((l) => l.startsWith('- [ ] ')).map((l) => l.slice(6))]));

const { browser, page, context } = await launch();
const startedAt = new Date().toISOString();
const items = [];
for (const ph of phases) {
  const fns = (await import(`./phase${ph}.mjs`)).default;
  const texts = checksByPhase[ph];
  if (fns.length !== texts.length) throw new Error(`phase ${ph}: ${fns.length} scripts for ${texts.length} checks`);
  await reset(page);
  items.push(...(await runChecks(ph, texts.map((t, i) => [t, fns[i]]), { page, context, browser })));
}
await browser.close();
const passed = items.filter((i) => i.status === 'passed').length;
const run = { startedAt, finishedAt: new Date().toISOString(), phases, passed, total: items.length, items };
console.log(`\n${passed}/${items.length} passed`);
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(run, null, 2));
process.exit(passed === items.length ? 0 : 1);
