// Usage: node run.mjs 1 2 3   (phases to run; each phase starts from a reset to the seed)
import { runChecks } from './lib.mjs';
import fs from 'node:fs';
const phases = process.argv.slice(2).map(Number);
const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null; // 1-based indices within run, for debugging
const all = [];
for (const p of phases) {
  const mod = await import(`./phase${p}.mjs?${Date.now()}`);
  all.push(...mod.checks);
}
const startedAt = new Date().toISOString();
const items = await runChecks(all, { only });
const finishedAt = new Date().toISOString();
const passed = items.filter((i) => i.status === 'pass').length;
const run = { startedAt, finishedAt, phases, passed, total: items.length, items };
fs.writeFileSync(`results-${phases.join('')}.json`, JSON.stringify(run, null, 2));
console.log(`${passed}/${items.length} passed`);
