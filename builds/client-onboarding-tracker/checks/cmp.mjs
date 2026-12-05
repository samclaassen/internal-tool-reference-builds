import fs from 'node:fs';
const spec = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l.startsWith('- [ ] ')).map((l) => l.slice(6));
const all = [];
for (const p of [1, 2, 3, 4]) all.push(...(await import(`./phase${p}.mjs`)).checks.map((c) => c.text));
let bad = 0;
spec.forEach((t, i) => { if (t !== all[i]) { bad++; console.log('MISMATCH', i + 1, '\nspec:', t, '\nchk: ', all[i]); } });
console.log(spec.length, all.length, bad ? 'BAD' : 'all match');
