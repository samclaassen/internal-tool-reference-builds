// The check texts in phase1-4.mjs must equal the spec's checklist lines, in order
import fs from 'node:fs';
const spec = fs.readFileSync(new URL('../spec.md', import.meta.url), 'utf8');
const lines = spec.split('\n').filter((l) => l.startsWith('- [ ] ')).map((l) => l.slice(6));
const texts = [];
for (const p of [1, 2, 3, 4]) texts.push(...(await import(`./phase${p}.mjs`)).checks.map((c) => c.text));
const bad = lines.map((l, i) => (l === texts[i] ? null : i + 1)).filter(Boolean);
console.log(lines.length, 'spec lines,', texts.length, 'checks,', bad.length ? 'MISMATCH at ' + bad : 'all identical');
process.exit(bad.length || lines.length !== texts.length ? 1 : 0);
