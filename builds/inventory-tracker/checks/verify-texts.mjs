import fs from 'node:fs';
const spec = fs.readFileSync(new URL('../spec.md', import.meta.url), 'utf8');
const lines = spec.split('\n').filter((l) => l.startsWith('- [ ] ')).map((l) => l.slice(6));
const all = [];
for (const p of [1, 2, 3, 4]) all.push(...(await import(`./phase${p}.mjs`)).checks.map((c) => c.text));
let ok = lines.length === all.length;
lines.forEach((l, i) => { if (l !== all[i]) { ok = false; console.log('DIFF', i + 1, '\n spec:', l, '\n test:', all[i]); } });
console.log(ok ? `texts match (${lines.length})` : 'MISMATCH'); process.exit(ok ? 0 : 1);
