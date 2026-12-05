const { BASE, assert, signInAs, text } = require('./lib');

async function addItem(page, f) {
  await page.goto(BASE + '/items/new');
  await page.getByTestId('input-type').selectOption({ label: f.type });
  await page.getByTestId('input-make').fill(f.make);
  await page.getByTestId('input-model').fill(f.model);
  if (f.serial) await page.getByTestId('input-serial').fill(f.serial);
  if (f.purchase) await page.getByTestId('input-purchase-date').fill(f.purchase);
  if (f.cost) await page.getByTestId('input-cost').fill(f.cost);
  if (f.warranty) await page.getByTestId('input-warranty-end').fill(f.warranty);
  await page.getByTestId('item-save').click();
  await page.waitForLoadState('load');
}

module.exports = [
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items');
      const rows = await page.locator('[data-testid^="item-row-"]').count();
      const value = await text(page, 'total-company-value');
      const ending = await text(page, 'total-ending-soon');
      const items = await text(page, 'total-items');
      const w1 = await page.getByTestId('item-row-NW-0001').getByTestId('cell-warranty').innerText();
      const endingRows = [];
      for (const r of await page.locator('[data-testid^="item-row-"]').all()) {
        if (/Ending soon/.test(await r.getByTestId('cell-warranty').innerText())) endingRows.push(await r.getByTestId('cell-tag').innerText());
      }
      assert(rows === 8, `8 rows, got ${rows}`);
      assert(/\b8\b/.test(items), `items total 8: ${items}`);
      assert(value.includes('$9,053'), `company value $9,053: ${value}`);
      assert(/\b1\b/.test(ending), `ending soon 1: ${ending}`);
      assert(endingRows.length === 1 && endingRows[0].includes('NW-0001') && /Ending soon/.test(w1), `only NW-0001 Ending soon: ${endingRows}`);
      return `Items table has ${rows} rows; totals "${items.replace(/\s+/g, ' ')}", "${value.replace(/\s+/g, ' ')}", "${ending.replace(/\s+/g, ' ')}"; only NW-0001 row shows "${w1.trim()}".`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ben');
      await addItem(page, { type: 'Laptop', make: 'Apple', model: 'MacBook Air 15', serial: 'TESTA1', cost: '1499' });
      const t1 = await text(page, 'item-tag');
      await addItem(page, { type: 'Laptop', make: 'Apple', model: 'MacBook Air 15', serial: 'TESTA2', cost: '1499' });
      const t2 = await text(page, 'item-tag');
      assert(t1.includes('NW-0009'), `first tag NW-0009: ${t1}`);
      assert(t2.includes('NW-0010'), `second tag NW-0010: ${t2}`);
      return `Added two Apple MacBook Air 15 laptops through the Add item form; their pages show tags ${t1} and ${t2}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ben');
      await addItem(page, { type: 'Laptop', make: 'Apple', model: 'MacBook Pro 14', serial: 'C02XK1' });
      const err = await text(page, 'form-errors');
      assert(err.includes('Serial C02XK1 is already on NW-0001.'), `message: ${err}`);
      await page.goto(BASE + '/items');
      const rows = await page.locator('[data-testid^="item-row-"]').count();
      return `Add item with serial C02XK1 stayed on the form with "${err.replace(/\s+/g, ' ')}"; Items still lists ${rows} items.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'ben');
      const before = await (async () => { await page.goto(BASE + '/items'); return page.locator('[data-testid^="item-row-"]').count(); })();
      await addItem(page, { type: 'Monitor', make: 'Dell', model: '24 monitor', purchase: '2026-05-01', warranty: '2026-04-01' });
      const err1 = await text(page, 'form-errors');
      // Also editing an existing item (NW-0004, purchased before its warranty end) to an earlier warranty end.
      await page.goto(BASE + '/items/NW-0004/edit');
      const purchase = await page.getByTestId('input-purchase-date').inputValue();
      const d = new Date(purchase + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
      await page.getByTestId('input-warranty-end').fill(d.toISOString().slice(0, 10));
      await page.getByTestId('item-save').click();
      await page.waitForLoadState('load');
      const err2 = await text(page, 'form-errors');
      await page.goto(BASE + '/items/NW-0004');
      const w = await text(page, 'item-warranty');
      await page.goto(BASE + '/items');
      const after = await page.locator('[data-testid^="item-row-"]').count();
      assert(/warranty/i.test(err1) && /before/i.test(err1), `add refused: ${err1}`);
      assert(/warranty/i.test(err2) && /before/i.test(err2), `edit refused: ${err2}`);
      assert(before === after, `no new item (${before} -> ${after})`);
      return `New item purchased 2026-05-01 with warranty end 2026-04-01 refused: "${err1.replace(/\s+/g, ' ')}". Editing NW-0004 (purchased ${purchase}) to a warranty end of ${d.toISOString().slice(0, 10)} refused the same way; NW-0004 still shows "${w}", item count unchanged at ${after}.`;
    },
  },
  {
    phase: 1,
    run: async (page) => {
      await signInAs(page, 'lee');
      const resp = await page.goto(BASE + '/items');
      const body = await page.locator('main').innerText();
      const rows = await page.locator('[data-testid^="item-row-"]').count();
      assert(body.includes('Only IT can open this page.'), `items page message: ${body.slice(0, 200)}`);
      assert(rows === 0, 'no item rows for Lee');
      const post = await page.request.post(BASE + '/items', {
        form: { type_id: 'type-laptop', make: 'Apple', model: 'Sneaky', serial_number: 'SNEAK1' },
        headers: { Origin: BASE }, maxRedirects: 0,
      });
      const ptxt = await post.text();
      await signInAs(page, 'ben');
      await page.goto(BASE + '/items?q=SNEAK1');
      const found = await page.locator('[data-testid^="item-row-"]').count();
      assert(post.status() === 403, `POST status ${post.status()}`);
      assert(found === 0, 'no item created');
      return `As Lee, /items returned ${resp.status()} with "Only IT can open this page." and no rows; a direct POST /items as Lee returned ${post.status()} (${/Only IT can open this page\./.test(ptxt) ? 'same message' : 'refused'}); Ben's search for SNEAK1 finds 0 items.`;
    },
  },
];
