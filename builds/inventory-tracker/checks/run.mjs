// Usage: node run.mjs 1 2 3 4  (phases; each phase starts from a reset except phase 3, which continues from phase 2)
import { runChecks } from './lib.mjs';
import fs from 'node:fs';
const phases = process.argv.slice(2).map(Number);
const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null;
const all = [];
for (const p of phases) { const mod = await import(`./phase${p}.mjs?${Date.now()}`); all.push(...mod.checks); }
const freshPhases = phases.filter((p) => p !== 3 || !phases.includes(2));
const startedAt = new Date().toISOString();
const items = await runChecks(all, { only, freshPhases });
const finishedAt = new Date().toISOString();
const passed = items.filter((i) => i.status === 'pass').length;
const run = { startedAt, finishedAt, phases, passed, total: items.length, items };
fs.writeFileSync(new URL(`./results-${phases.join('')}.json`, import.meta.url), JSON.stringify(run, null, 2));
console.log(`${passed}/${items.length} passed`);
