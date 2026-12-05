import fs from 'node:fs';
import { assert, eq, as, text } from './lib.mjs';

function parseCsv(s) {
  s = s.replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0]);
}

export const phase4 = [
  // 1 Eli searches "grinder"
  async (browser) => {
    const { ctx, page } = await as(browser, 'eli');
    await page.goto('/');
    await page.getByTestId('nav-search').click();
    await page.waitForLoadState('load');
    await page.getByTestId('search-input').first().fill('grinder');
    await page.getByTestId('search-submit').first().click();
    await page.waitForLoadState('load');
    const steps = page.locator('[data-testid*="-step-"][data-step-title]');
    const found = [];
    for (let i = 0; i < await steps.count(); i++) found.push(`${await steps.nth(i).getAttribute('data-subject-title')} / step ${await steps.nth(i).getAttribute('data-step')} "${await steps.nth(i).getAttribute('data-step-title')}"`);
    const esp = page.getByTestId('search-result-espresso-basics-step-2');
    eq(await esp.count(), 1, 'Espresso basics step 2 result');
    eq(await esp.getAttribute('data-step-title'), 'Dialling in the grinder', 'step title');
    const body = await page.locator('main').first().innerText().catch(() => page.locator('body').innerText());
    assert(!/Roasting safety|roaster/i.test(body), 'Roasting safety content in Eli\'s results');
    assert(await page.locator('[data-testid^="search-result-roasting-safety"]').count() === 0, 'Roasting safety result present');
    const r = await page.request.get('/search?q=roaster');
    const rt = await r.text();
    assert(!/Cleaning the grinder and roaster/.test(rt), 'direct search returned Roasting safety');
    await ctx.close();
    return `Eli searched "grinder" from the Search page; results: ${found.join('; ')}. Nothing from Roasting safety (whose step "Cleaning the grinder and roaster" also mentions it); a direct GET /search?q=roaster returned no Roasting safety step either.`;
  },
  // 2 completion report
  async (browser) => {
    const { ctx, page } = await as(browser, 'ana');
    await page.goto('/');
    await page.getByTestId('nav-reports').click();
    await page.waitForLoadState('load');
    const esp = page.getByTestId('report-row-espresso-basics-barista');
    const food = page.getByTestId('report-row-food-safety-policy-all');
    const e = [await esp.getAttribute('data-completed'), await esp.getAttribute('data-total')];
    const f = [await food.getAttribute('data-completed'), await food.getAttribute('data-total')];
    eq(e, ['1', '3'], 'Espresso basics, Barista');
    eq(f, ['3', '6'], 'Food safety policy, everyone assigned');
    const et = (await esp.innerText()).replace(/\s+/g, ' ').trim();
    const ft = (await food.innerText()).replace(/\s+/g, ' ').trim();
    assert(/1 of 3/.test(et) && /3 of 6/.test(ft), `rows: ${et} | ${ft}`);
    const b = await as(browser, 'ben');
    const rb = await b.page.request.get('/reports');
    assert(rb.status() === 403, `Ben's /reports returned ${rb.status()}`);
    await b.ctx.close();
    await ctx.close();
    return `Ana's Reports, completion by subject and role: "${et}"; "${ft}". (Ben, not an admin, gets ${rb.status()} for /reports.)`;
  },
  // 3 CSV export
  async (browser) => {
    const { ctx, page } = await as(browser, 'ana');
    await page.goto('/reports');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv-export').click()]);
    const p = await dl.path();
    const csv = fs.readFileSync(p, 'utf8');
    fs.writeFileSync('/tmp/tm-export.csv', csv);
    const rows = parseCsv(csv);
    const head = rows[0].map((h) => h.replace(/\s*\(.*\)\s*/, '').trim().toLowerCase());
    for (const col of ['person', 'subject', 'status', 'best quiz score', 'signed version']) assert(head.includes(col), `missing column ${col}: ${head}`);
    const ix = (c) => head.indexOf(c);
    const data = rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    const keys = data.map((r) => `${r.person}|${r.subject}`);
    eq(new Set(keys).size, keys.length, 'unique person+subject rows');
    const expected = ['Ana Ruiz|Food safety policy', 'Ben Ortiz|Cash handling policy', 'Ben Ortiz|Food safety policy', 'Ben Ortiz|Opening checklist', 'Cara Lin|Espresso basics', 'Cara Lin|Food safety policy', 'Cara Lin|Opening checklist', 'Dev Shah|Espresso basics', 'Dev Shah|Food safety policy', 'Dev Shah|Opening checklist', 'Eli Moss|Espresso basics', 'Eli Moss|Food safety policy', 'Eli Moss|Opening checklist', 'Fay Kim|Food safety policy', 'Fay Kim|Roasting safety'];
    eq([...keys].sort(), expected, 'person+subject rows');
    const get = (p, s) => data.find((r) => r.person === p && r.subject === s);
    const dev = get('Dev Shah', 'Espresso basics'), cara = get('Cara Lin', 'Espresso basics'), ben = get('Ben Ortiz', 'Cash handling policy'), caraF = get('Cara Lin', 'Food safety policy'), devF = get('Dev Shah', 'Food safety policy');
    eq([dev.status, dev['best quiz score']], ['In progress', '60'], 'Dev, Espresso basics');
    eq([cara.status, cara['best quiz score']], ['Completed', '80'], 'Cara, Espresso basics');
    eq([ben.status, ben['signed version']], ['Needs signature', '2'], 'Ben, Cash handling');
    eq([caraF.status, caraF['signed version']], ['Completed', '2'], 'Cara, Food safety');
    eq(devF.status, 'Overdue', 'Dev, Food safety');
    await ctx.close();
    return `Ana clicked Export CSV and got ${dl.suggestedFilename()} with columns: ${rows[0].join(', ')}. ${data.length} rows, one per person and assigned subject (no duplicates): ${keys.join('; ')}. Samples: Dev/Espresso basics ${dev.status}, best score ${dev['best quiz score']}; Cara/Espresso basics ${cara.status}, ${cara['best quiz score']}; Ben/Cash handling ${ben.status}, signed version ${ben['signed version']}; Cara/Food safety ${caraF.status}, signed version ${caraF['signed version']}; Dev/Food safety ${devF.status}.`;
  },
];
