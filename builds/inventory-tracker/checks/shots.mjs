import { launch, newPage, go, signInAs, reset, submitAndWait, apiAs } from './lib.mjs';
import { useAt, moveStock, receive } from './common.mjs';
const OUT = '/tmp/inv-shots/'; import fs from 'node:fs'; fs.mkdirSync(OUT, { recursive: true });
const b = await launch(); const p = await newPage(b);
const shot = async (name) => { await p.evaluate(() => window.scrollTo(0, 0)); await p.screenshot({ path: OUT + name + '.png' }); console.log('shot', name, p.url()); };
const hideDev = async () => p.addStyleTag({ content: '[data-devbar]{display:none!important}' });
await go(p, '/signin'); await reset(p);
await go(p, '/signin'); await signInAs(p, 'Dana'); await go(p, '/'); await hideDev(); await shot('items');
// phase 2 actions
await go(p, '/signin'); await signInAs(p, 'Tom'); await useAt(p, 'GC-32', 'Van 2', 2); await useAt(p, 'GC-32', 'Van 1', 1);
await go(p, '/signin'); await signInAs(p, 'Marco'); await moveStock(p, 'GC-32', 'Store room', 'Van 2', 4);
await go(p, '/i/GC-32'); await hideDev(); await p.locator('#by-location').scrollIntoViewIfNeeded();
await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await p.screenshot({ path: OUT + 'item-page.png' }); console.log('shot item-page');
await go(p, '/reorder'); await hideDev(); await shot('reorder');
await go(p, '/labels/sheet?item=GC-32&item=GL-M&item=DS-1G&item=MF-24&item=MH-01&item=VB-10&item=TB-33&item=PT-12'); await hideDev(); await shot('labels');
// count
await go(p, '/'); await reset(p); await go(p, '/signin'); await signInAs(p, 'Priya');
await go(p, '/counts'); await submitAndWait(p, p.locator('main form[action="/counts/start"] button'));
const V = { 'GC-32': 3, 'GL-M': 3, 'DS-1G': 1, 'MF-24': 1, 'MH-01': 3, 'VB-10': 1, 'TB-33': 1, 'PT-12': 1 };
for (const [s, n] of Object.entries(V)) await p.locator(`main tr[data-sku="${s}"] input[type=number]`).fill(String(n));
await submitAndWait(p, p.getByRole('button', { name: 'Submit count' }));
await go(p, '/signin'); await signInAs(p, 'Dana'); await go(p, '/counts/C-0001'); await hideDev();
await p.evaluate(() => { const h = document.querySelector('#lines'); window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - 20); });
await p.screenshot({ path: OUT + 'count-review.png' }); console.log('shot count-review');
// phone
await go(p, '/'); await reset(p);
const ph = await newPage(b, { width: 390, height: 844 });
await ph.goto('http://localhost:3100/signin');
const sel = ph.locator('[data-devbar] select[name=person_id]'); await sel.selectOption({ label: 'Priya Shah (Staff)' });
await Promise.all([ph.waitForNavigation(), ph.locator('[data-devbar] form[action="/dev/sign-in-as"]').first().getByRole('button', { name: 'Sign in', exact: true }).click()]);
await ph.goto('http://localhost:3100/l/VAN1'); await ph.addStyleTag({ content: '[data-devbar]{display:none!important}' });
await ph.screenshot({ path: OUT + 'phone-van1.png' }); console.log('shot phone');
await b.close();
