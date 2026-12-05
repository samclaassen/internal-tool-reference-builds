import { launch, newPage, reset, signInAs, BASE } from './lib.mjs';
const b = await launch();
const p = await newPage(b);
await reset(p);
await signInAs(p, process.argv[2] || 'Dana');
for (const path of process.argv.slice(3)) {
  await p.goto(BASE + path);
  console.log('=== ' + path + ' ' + p.url());
  const html = await p.locator('main').innerHTML();
  console.log(html.replace(/\s+/g, ' ').slice(0, 6000));
}
await b.close();
