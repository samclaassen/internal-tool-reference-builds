const { BASE, assert, signInAs, text } = require('./lib');

const one = (s) => s.replace(/\s+/g, ' ').trim();
const HEADER = 'type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email';

async function preview(page, csv) {
  await page.goto(BASE + '/import');
  await page.getByTestId('import-text').fill(csv);
  await page.getByTestId('import-preview-button').click();
  await page.waitForLoadState('load');
  const rows = [];
  for (const r of await page.locator('[data-testid^="import-row-"][data-status]').all()) {
    const tid = await r.getAttribute('data-testid');
    if (!/^import-row-\d+$/.test(tid)) continue;
    rows.push({ status: await r.getAttribute('data-status'), errors: one(await r.getByTestId('import-row-errors').innerText()), make: one(await r.getByTestId('import-row-make-model').innerText()) });
  }
  return rows;
}

function parseCsv(s) {
  s = s.replace(/^﻿/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [h, ...data] = rows.filter((r) => r.some((x) => x !== ''));
  return data.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}

module.exports = [
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'ben');
      const csv = [HEADER,
        'Monitor,Dell,24 monitor,CN0D24X,2026-09-01,229,Dell,2029-09-01,Storage room,',
        'Laptop,Apple,MacBook Air 13,C02YP7,2026-09-01,1299,Apple,2027-09-01,,',
        'Phone,Apple,iPhone 15,F17ZZ9,2026-09-01,899,Apple,2027-09-01,,nobody@fernway.example'].join('\n');
      const rows = await preview(page, csv);
      const ready = one(await text(page, 'import-ready-count'));
      const errs = one(await text(page, 'import-error-count'));
      await page.getByTestId('import-confirm').click();
      await page.waitForLoadState('load');
      const result = page.getByTestId('import-result');
      const tags = await result.getAttribute('data-tags');
      await page.goto(BASE + '/items');
      const n = await page.locator('[data-testid^="item-row-"]').count();
      const mm = one(await page.getByTestId('item-row-NW-0009').getByTestId('cell-make-model').innerText());
      const serialHits = await (async () => { await page.goto(BASE + '/items?q=F17ZZ9'); return page.locator('[data-testid^="item-row-"]').count(); })();
      assert(rows.length === 3 && rows[0].status === 'ready' && rows[1].status === 'error' && rows[2].status === 'error', JSON.stringify(rows));
      assert(/C02YP7/.test(rows[1].errors) && /NW-0002/.test(rows[1].errors), `dup serial: ${rows[1].errors}`);
      assert(/nobody@fernway\.example/.test(rows[2].errors), `unknown holder: ${rows[2].errors}`);
      assert(tags === 'NW-0009' && n === 9 && /24 monitor/.test(mm) && serialHits === 0, `tags ${tags}, items ${n}, ${mm}`);
      return `Preview: ready "${ready}", errors "${errs}"; row 2 "${rows[1].errors}"; row 3 "${rows[2].errors}". Confirm imported only the Dell 24 monitor as ${tags} (next tag); Items now lists ${n}, and nothing with serial F17ZZ9.`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'ben');
      const today = (await page.getByTestId('dev-clock-today').innerText()).replace(/^\w{3}\s+/, '').trim();
      const rows = await preview(page, [HEADER, 'Laptop,Apple,MacBook Pro 16,C02NEW1,2026-10-01,2999,Apple,2029-10-01,Home,lee@fernway.example'].join('\n'));
      await page.getByTestId('import-confirm').click();
      await page.waitForLoadState('load');
      const tag = await page.getByTestId('import-result').getAttribute('data-tags');
      await page.goto(BASE + '/items/' + tag);
      const status = one(await text(page, 'item-status'));
      const holder = one(await text(page, 'item-holder'));
      const r = page.locator('[data-testid="assignment-history"] [data-testid^="assignment-row-"]');
      const cnt = await r.count();
      const who = one(await r.first().getByTestId('assignment-person').innerText());
      const from = one(await r.first().getByTestId('assignment-from').innerText());
      const to = one(await r.first().getByTestId('assignment-to').innerText());
      assert(rows.length === 1 && rows[0].status === 'ready', JSON.stringify(rows));
      assert(/Assigned/i.test(status) && /Lee Park/.test(holder), `${status} ${holder}`);
      assert(cnt === 1 && who === 'Lee Park' && from.startsWith(today) && /now/i.test(to), `${cnt} ${who} ${from} ${to}`);
      return `Imported ${tag} (Apple MacBook Pro 16, holder_email lee@fernway.example): status ${status}, holder "${holder}", one assignment row ${who} from ${from} to ${to}.`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items');
      const tagsOnPage = [];
      for (const r of await page.locator('[data-testid^="item-row-"]').all()) tagsOnPage.push(one(await r.getByTestId('cell-tag').innerText()));
      await page.goto(BASE + '/import');
      const itemsHref = await page.getByTestId('export-items').getAttribute('href');
      const asgHref = await page.getByTestId('export-assignments').getAttribute('href');
      const [dl1] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-items').click()]);
      const itemsCsv = require('fs').readFileSync(await dl1.path(), 'utf8');
      const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-assignments').click()]);
      const asgCsv = require('fs').readFileSync(await dl2.path(), 'utf8');
      const items = parseCsv(itemsCsv); const asg = parseCsv(asgCsv);
      const byTag = Object.fromEntries(items.map((i) => [i.tag, i]));
      const n1 = byTag['NW-0001']; const n6 = asg.filter((a) => a.tag === 'NW-0006');
      assert(items.length === tagsOnPage.length && tagsOnPage.every((t) => byTag[t]), `export ${items.length} vs page ${tagsOnPage.length}`);
      assert(n1 && n1.holder_name === 'Lee Park' && n1.holder_email === 'lee@fernway.example' && /ending soon/i.test(n1.warranty_state), JSON.stringify(n1));
      assert(byTag['NW-0007'] && byTag['NW-0007'].warranty_state, 'retired item included with warranty state');
      assert(items.every((i) => 'warranty_state' in i && 'holder_name' in i), 'columns');
      assert(n6.length === 1 && n6[0].person_name === 'Maya Chen' && n6[0].checked_in_at, JSON.stringify(n6));
      return `Items export (${dl1.suggestedFilename()} from ${itemsHref}) has ${items.length} rows, one per tag on the Items screen; e.g. NW-0001 holder ${n1.holder_name} <${n1.holder_email}>, warranty_state "${n1.warranty_state}"; NW-0007 "${byTag['NW-0007'].warranty_state}". Assignments export (${dl2.suggestedFilename()} from ${asgHref}) has ${asg.length} rows incl. NW-0006 Maya Chen, checked out ${n6[0].checked_out_at}, checked in ${n6[0].checked_in_at} ("${n6[0].condition_in}").`;
    },
  },
];
