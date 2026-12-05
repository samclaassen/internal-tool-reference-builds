// usage: node run.mjs 1,2,3 [out.json]
import fs from 'node:fs';
import { chromium, specChecks, reset } from './lib.mjs';
import { phase1 } from './phase1.mjs';
const mods = { 1: phase1 };
for (const p of [2, 3, 4]) {
  try { mods[p] = (await import(`./phase${p}.mjs`))[`phase${p}`]; } catch { /* not written yet */ }
}

const phases = (process.argv[2] || '1').split(',').map(Number);
const out = process.argv[3];
const spec = specChecks();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const startedAt = new Date().toISOString();
const items = [];
for (const p of phases) {
  const texts = spec[p]; const fns = mods[p];
  if (!fns || fns.length !== texts.length) throw new Error(`phase ${p}: ${fns ? fns.length : 0} check functions for ${texts.length} spec checks`);
  await reset(browser);
  const shared = {};
  for (let i = 0; i < texts.length; i++) {
    let status = 'passed', evidence;
    try { evidence = await fns[i](browser, shared); } catch (e) { status = 'failed'; evidence = String(e && e.message || e).slice(0, 800); }
    items.push({ phase: p, text: texts[i], status, evidence });
    console.log(`[${status}] P${p}.${i + 1} ${texts[i].slice(0, 70)}\n    ${evidence}`);
  }
}
await browser.close();
const finishedAt = new Date().toISOString();
const passed = items.filter((i) => i.status === 'passed').length;
console.log(`\n${passed}/${items.length} passed`);
if (out) fs.writeFileSync(out, JSON.stringify({ startedAt, finishedAt, phases, passed, total: items.length, items }, null, 2));
process.exit(passed === items.length ? 0 : 1);
