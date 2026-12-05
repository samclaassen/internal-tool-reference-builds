import { go, text, mainText, assert, submitAndWait, signInAs, apiAs, BASE } from './lib.mjs';
import { locQty, historyRows, outboxRows, useAt, SEED_TOTALS } from './common.mjs';
import { parseCSV } from './csv.mjs';
import fs from 'node:fs';
const VAN1 = { 'GC-32': 3, 'GL-M': 2, 'DS-1G': 1, 'MF-24': 2, 'MH-01': 3, 'VB-10': 1, 'TB-33': 1, 'PT-12': 1 };
async function valueByLocation(page) {
  await go(page, '/reports');
  const t = page.locator('main table').first();
  const rows = t.locator('tbody tr, tfoot tr'); const out = {};
  for (let i = 0; i < await rows.count(); i++) { const c = (await rows.nth(i).locator('th,td').allInnerTexts()).map((x) => x.trim()); out[c[0]] = c[c.length - 1]; }
  return out;
}
async function startCount(page, loc) {
  await go(page, '/counts');
  const f = page.locator('main form[action="/counts/start"]');
  const s = f.locator('select[name=location_id]');
  await s.selectOption({ label: loc });
  await submitAndWait(page, f.getByRole('button', { name: 'Start count' }));
  return (await page.locator('main h1').innerText()).trim();
}
async function enterAndSubmit(page, values) {
  for (const [sku, n] of Object.entries(values)) await page.locator(`main table tr[data-sku="${sku}"] input[type=number]`).fill(String(n));
  await submitAndWait(page, page.locator('main').getByRole('button', { name: 'Submit count' }));
}
async function approve(page) {
  await submitAndWait(page, page.locator('main').getByRole('button', { name: /^Approve/ }).first());
  return mainText(page);
}
export const checks = [
 { phase: 4, text: 'After a reset, the value report shows Store room $805.20, Van 1 $197.30, Van 2 $130.55 and a total of $1,133.05.', fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   const v = await valueByLocation(page);
   assert(v['Store room'] === '$805.20' && v['Van 1'] === '$197.30' && v['Van 2'] === '$130.55' && v['Total'] === '$1,133.05', 'values ' + JSON.stringify(v));
   await signInAs(page, 'Tom');
   const r = await apiAs(page, 'GET', '/reports');
   assert(r.status === 403, 'staff refused reports: ' + r.status);
   return `After Reset to seed data, Reports (as Dana), Stock value by location: Store room ${v['Store room']}, Van 1 ${v['Van 1']}, Van 2 ${v['Van 2']}, Total ${v['Total']}. Tom gets ${r.status} on /reports.`;
 } },
 { phase: 4, text: 'Priya starts a count at Van 1 and never sees expected quantities; she enters microfiber cloths 1, nitrile gloves 3 and the seed quantity for everything else, and submits.', fn: async ({ page }) => {
   await signInAs(page, 'Priya');
   const h1 = await startCount(page, 'Van 1');
   assert(/C-0001/.test(h1) && h1.includes('Van 1'), 'count C-0001 at Van 1: ' + h1);
   const head = (await page.locator('main table thead').innerText()).replace(/\s+/g, ' ');
   assert(!/expected|on hand/i.test(head), 'no expected column: ' + head);
   const vals = await page.locator('main table tbody input[type=number]').evaluateAll((els) => els.map((e) => e.value));
   assert(vals.every((v) => v === ''), 'inputs start blank: ' + vals);
   const body = await mainText(page);
   assert(!/expected:? \d|on hand:? \d/i.test(body), 'no expected numbers on the page');
   const html = (await page.locator('main').innerHTML());
   assert(!/data-expected|expected=/i.test(html), 'no expected in HTML');
   const rows = await page.locator('main table tbody tr').count();
   const v = { ...VAN1, 'MF-24': 1, 'GL-M': 3 };
   await enterAndSubmit(page, v);
   const st = (await page.locator('main .page-head .badge').innerText()).trim();
   assert(st === 'Submitted', 'submitted: ' + st);
   const after = (await page.locator('main table thead').innerText()).replace(/\s+/g, ' ');
   assert(!/expected|on hand|difference/i.test(after), 'still blind after submit: ' + after);
   const api = await apiAs(page, 'GET', '/api/counts/C-0001');
   assert(api.status === 200 && !/"expected"|"difference"/.test(api.raw), 'API hides expected from Priya: ' + api.raw.slice(0, 300));
   return `Signed in as Priya, Start count at Van 1 opened "${h1}" with ${rows} blank lines; the columns are "${head}", no expected or on-hand figures in the page or its HTML. She entered MF-24 1, GL-M 3 and the seed Van 1 quantity for the other six (GC-32 3, DS-1G 1, MH-01 3, VB-10 1, TB-33 1, PT-12 1) and submitted: status ${st}; her view still shows only "${after}"; GET /api/counts/C-0001 as Priya has no expected or difference fields.`;
 } },
 { phase: 4, text: 'Dana sees two differences: microfiber cloths minus 1 (minus $18.00) and nitrile gloves plus 1 (plus $9.80); approving posts two count movements and Van 1\'s value becomes $189.10.', fn: async ({ page }) => {
   await signInAs(page, 'Dana');
   const ob = await outboxRows(page);
   const em = ob.filter((r) => r.some((c) => c === 'Count C-0001 at Van 1 is ready to review (2 differences)'));
   assert(em.length === 2, 'count submitted email to both admins: ' + JSON.stringify(ob));
   await go(page, '/counts/C-0001');
   const rows = page.locator('main table tbody tr');
   const diffs = [];
   for (let i = 0; i < await rows.count(); i++) {
     const c = (await rows.nth(i).locator('th,td').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
     if (c[4] && c[4] !== '0') diffs.push(c);
   }
   assert(diffs.length === 2, 'two differences: ' + JSON.stringify(diffs));
   const mf = diffs.find((c) => c[0].startsWith('Microfiber')); const gl = diffs.find((c) => c[0].startsWith('Nitrile'));
   assert(mf && mf[4] === '-1' && mf[5] === '-$18.00', 'microfiber -1 -$18.00: ' + mf);
   assert(gl && gl[4] === '+1' && gl[5] === '+$9.80', 'gloves +1 +$9.80: ' + gl);
   const t = await approve(page);
   const st = (await page.locator('main .page-head .badge').innerText()).trim();
   assert(st === 'Approved', 'approved: ' + st);
   const counts = [];
   for (const sku of Object.keys(SEED_TOTALS)) { const h = await historyRows(page, sku); h.filter((r) => /count/i.test(r[1])).forEach((r) => counts.push(sku + ' ' + r.slice(1, 4).join(' ') + ' ' + r[7])); }
   assert(counts.length === 2 && counts.some((c) => c.startsWith('MF-24') && c.includes('-1')) && counts.some((c) => c.startsWith('GL-M') && c.includes('+1')), 'two count movements: ' + counts);
   const v = await valueByLocation(page);
   assert(v['Van 1'] === '$189.10', 'Van 1 $189.10: ' + JSON.stringify(v));
   return `Outbox: "Count C-0001 at Van 1 is ready to review (2 differences)" to both admins. Dana's review of C-0001 lists two differences: "${mf.slice(0, 6).join(' | ')}" and "${gl.slice(0, 6).join(' | ')}". Approve: status ${st}; item histories show exactly two count movements (${counts.join('; ')}); the value report shows Van 1 ${v['Van 1']}.`;
 } },
 { phase: 4, text: 'In a second count at Van 1, using 1 disinfectant there before approval flags that line "Changed during count", and approval waits until Dana recounts or confirms it.', fn: async ({ page }) => {
   await signInAs(page, 'Priya');
   const h1 = await startCount(page, 'Van 1');
   assert(/C-0002/.test(h1), 'C-0002: ' + h1);
   const v = { ...VAN1, 'MF-24': 1, 'GL-M': 3 };
   await enterAndSubmit(page, v);
   await signInAs(page, 'Tom');
   await useAt(page, 'DS-1G', 'Van 1', 1);
   const q = await locQty(page, 'DS-1G');
   assert(q['Van 1'] === 0, 'DS-1G Van 1 now 0');
   await signInAs(page, 'Dana');
   await go(page, '/counts/C-0002');
   const ds = page.locator('main table tbody tr[data-sku="DS-1G"]');
   const dsText = (await ds.innerText()).replace(/\s+/g, ' ');
   assert(dsText.includes('Changed during count'), 'DS-1G flagged: ' + dsText);
   const flagged = await page.locator('main table tbody tr', { hasText: 'Changed during count' }).count();
   assert(flagged === 1, 'only one flagged line: ' + flagged);
   const ab = page.locator('main').getByRole('button', { name: /^Approve/ });
   let refused = '';
   if (await ab.count() === 0 || await ab.first().isDisabled()) {
     refused = 'Approve not available: ' + (await mainText(page)).match(/[^.]*(recount|confirm)[^.]*\./i)?.[0];
     const r = await apiAs(page, 'POST', '/counts/C-0002/approve');
     const after = await apiAs(page, 'GET', '/counts/C-0002');
     assert(!/\bApproved\b/.test(after.body.split('Review')[0]) , 'direct approve did not approve');
     refused += `; direct POST /counts/C-0002/approve returned ${r.status}`;
   } else {
     const t = await approve(page);
     const st = (await page.locator('main .page-head .badge').innerText()).trim();
     assert(st !== 'Approved', 'approval refused while flagged');
     refused = 'Approve refused: "' + ((t.match(/Changed during count: [^.]*\./i) || t.match(/[^.]*(recount|confirm)[^.]*\./i) || [''])[0].trim()) + '"';
   }
   await go(page, '/counts/C-0002');
   const qs = await historyRows(page, 'DS-1G');
   await go(page, '/counts/C-0002');
   const row = page.locator('main table tbody tr[data-sku="DS-1G"]');
   await row.locator('input[type=number]').fill('0');
   await submitAndWait(page, row.getByRole('button', { name: /recount/i }));
   const how = 'Recount with 0 (what is there now)';
   const t2 = await approve(page);
   const st2 = (await page.locator('main .page-head .badge').innerText()).trim();
   assert(st2 === 'Approved', 'approved after ' + how + ': ' + st2 + ' ' + t2.slice(0, 300));
   const q2 = await locQty(page, 'DS-1G');
   return `Priya started ${h1} and submitted the seed quantities (MF-24 1, GL-M 3). Tom then used 1 DS-1G at Van 1 (Van 1 0). Dana's review shows the DS-1G line "${dsText.replace(/Recount.*$/, '').trim()}" (the only flagged line). ${refused}. After Dana pressed ${how} on that line, Approve succeeded (status ${st2}); DS-1G Van 1 is now ${q2['Van 1']}, total ${q2.total}.`;

 } },
 { phase: 4, text: 'The usage report for the last 30 days shows 18 bottles of glass cleaner used, and the movement export includes every movement with its type, person and any purchase order or count number.', fn: async ({ page }) => {
   await go(page, '/reports');
   const usage = page.locator('main table', { has: page.locator('caption, th', { hasText: /Used/ }) }).last();
   const gc = (await usage.locator('tbody tr', { hasText: 'Glass cleaner' }).innerText()).replace(/\s+/g, ' ');
   assert(/\b18 bottles\b/.test(gc), 'GC 18 bottles: ' + gc);
   const per = await page.locator('main').innerText();
   assert(/Last 30 days|last 30 days/.test(per), '30-day window');
   const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('main').getByRole('link', { name: /Download movements/i }).click()]);
   const p = await dl.path(); const csv = fs.readFileSync(p, 'utf8');
   const rows = parseCSV(csv); const head = rows[0].map((h) => h.toLowerCase()); const data = rows.slice(1);
   const col = (re) => head.findIndex((h) => re.test(h));
   const ci = { type: col(/^type/), person: col(/person/), po: col(/purchase order|^po/), count: col(/^count/), sku: col(/^sku/), qty: col(/quantity/), loc: col(/location/) };
   assert(Object.values(ci).every((i) => i >= 0), 'columns ' + head.join(','));
   // expected movements: history rows of every item, a move counts twice (one per location)
   let expected = 0; let countMoves = 0; const totals = {};
   for (const sku of Object.keys(SEED_TOTALS)) {
     const h = await historyRows(page, sku);
     expected += h.reduce((a, r) => a + (/move/i.test(r[1]) ? 2 : 1), 0);
     countMoves += h.filter((r) => /count/i.test(r[1])).length;
     totals[sku] = (await locQty(page, sku)).total;
   }
   assert(data.length === expected, `export rows ${data.length} = movements ${expected}`);
   const sums = {}; for (const r of data) sums[r[ci.sku]] = (sums[r[ci.sku]] || 0) + Number(r[ci.qty]);
   for (const [s, n] of Object.entries(totals)) assert(sums[s] === n, `CSV sum for ${s} ${sums[s]} = on hand ${n}`);
   assert(data.every((r) => r[ci.type] && r[ci.person]), 'every row has type and person');
   const rec = data.filter((r) => /receive/i.test(r[ci.type])); const cnt = data.filter((r) => /count/i.test(r[ci.type]));
   assert(rec.length && rec.every((r) => /^PO-\d{4}$/.test(r[ci.po])), 'receive rows carry PO numbers');
   assert(cnt.length === countMoves && cnt.length > 0 && cnt.every((r) => /^C-\d{4}$/.test(r[ci.count])), 'count rows carry count numbers: ' + cnt.length + ' of ' + countMoves);
   const types = [...new Set(data.map((r) => r[ci.type]))];
   const people = [...new Set(data.map((r) => r[ci.person]))];
   return `Reports, usage for the last 30 days: "${gc}". Download movements (CSV): ${data.length} rows with columns ${rows[0].join(', ')}; that equals every movement on the eight item pages (${expected}, a move counted once per location), and each SKU's quantities sum to its on-hand total. Types: ${types.join(', ')}; people: ${people.join(', ')}; ${rec.length} receive rows all carry ${[...new Set(rec.map((r) => r[ci.po]))].join(', ')}; ${cnt.length} count rows carry ${[...new Set(cnt.map((r) => r[ci.count]))].join(', ')}.`;
 } },
];
