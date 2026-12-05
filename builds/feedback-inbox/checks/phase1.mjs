import { BASE, signInAs, assert, text, apiAs } from './lib.mjs';

async function customerId(page, name) {
  await page.goto(BASE + '/admin/customers');
  const href = await page.locator(`tr[data-customer="${name}"] a`).first().getAttribute('href');
  return href.split('/').pop();
}

export const checks = [
  {
    phase: 1,
    text: 'Signed in as Dana, Admin: Customers lists the four customers with their MRR and a company total of $3,929.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      await page.goto(BASE + '/admin/customers');
      const t = await text(page);
      const want = { 'Acme Corp': '$2,400', 'Ridgeway': '$890', 'Olsen & Co': '$149', 'Harbor Studio': '$490' };
      const rows = page.locator('tbody tr');
      const n = await rows.count();
      assert(n === 4, 'expected 4 customer rows, got ' + n);
      const seen = [];
      for (const [name, mrr] of Object.entries(want)) {
        const row = page.locator('tbody tr').filter({ hasText: name });
        const rt = (await row.first().innerText()).replace(/\s+/g, ' ');
        assert(rt.includes(mrr), `${name} row shows ${mrr}: ${rt}`);
        seen.push(`${name} ${mrr}`);
      }
      assert(t.includes('Company total MRR') && t.includes('$3,929'), 'company total $3,929 shown');
      return `Customers table has 4 rows: ${seen.join(', ')}; "Company total MRR" shows $3,929.`;
    },
  },
  {
    phase: 1,
    text: 'Signed in as Jo, Admin: Customers says "Only admins can open this page." and a direct request to change Acme\'s MRR is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      const acme = await customerId(page, 'Acme Corp');
      await signInAs(page, 'Jo');
      await page.goto(BASE + '/admin/customers');
      const t = await text(page);
      assert(t.includes('Only admins can open this page.'), 'refusal message shown: ' + t.slice(0, 200));
      assert(!t.includes('$3,929'), 'no customer data shown');
      const r = await apiAs(page, 'POST', `/admin/customers/${acme}`, { form: { mrr: '1' } });
      assert(r.status === 403, 'direct POST refused with 403, got ' + r.status + ' ' + r.body.slice(0, 200));
      const r2 = await apiAs(page, 'POST', `/admin/customers/${acme}`, { json: { mrr_cents: 100 } });
      assert(r2.status === 403, 'direct JSON POST refused with 403, got ' + r2.status);
      await signInAs(page, 'Dana');
      await page.goto(BASE + '/admin/customers');
      const acmeRow = (await page.locator('tr[data-customer="Acme Corp"]').innerText()).replace(/\s+/g, ' ');
      assert(acmeRow.includes('$2,400'), 'Acme MRR unchanged: ' + acmeRow);
      return `As Jo, /admin/customers shows "Only admins can open this page." and no table; POST /admin/customers/${acme} with mrr=1 (form) and mrr_cents=100 (JSON) as Jo both returned 403 (${r.body.slice(0, 80)}); as Dana Acme Corp still shows $2,400.`;
    },
  },
  {
    phase: 1,
    text: 'Adding a customer with the domain acme.example is refused with "acme.example already belongs to Acme Corp."',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      await page.goto(BASE + '/admin/customers');
      await page.fill('#c-name', 'Acme Two');
      await page.fill('#c-domains', 'acme.example');
      await page.fill('#c-mrr', '100');
      await page.getByRole('button', { name: 'Add customer' }).click();
      await page.waitForLoadState('load');
      const t = await text(page);
      assert(t.includes('acme.example already belongs to Acme Corp.'), 'message shown: ' + t.slice(0, 300));
      await page.goto(BASE + '/admin/customers');
      const n = await page.locator('tbody tr').count();
      assert(n === 4, 'still 4 customers, got ' + n);
      return 'Add customer "Acme Two" with domain acme.example showed "acme.example already belongs to Acme Corp."; the customer list still has 4 rows.';
    },
  },
  {
    phase: 1,
    text: 'Importing a CSV with the header "name,domains,mrr" and the rows "Kestrel,kestrel.example,1200" and "Bluebird,bluebird.example;bluebird.io,75" shows both rows as ready in the preview, then adds them with MRR $1,200 and $75.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana');
      await page.goto(BASE + '/admin/customers/import');
      await page.locator('#csv-file').setInputFiles({
        name: 'customers.csv', mimeType: 'text/csv',
        buffer: Buffer.from('name,domains,mrr\nKestrel,kestrel.example,1200\nBluebird,bluebird.example;bluebird.io,75\n'),
      });
      await page.waitForFunction(() => document.getElementById('csv').value.includes('Bluebird'));
      await page.getByRole('button', { name: 'Preview' }).click();
      await page.waitForLoadState('load');
      const rows = page.locator('main tbody tr');
      const n = await rows.count();
      assert(n === 2, 'preview has 2 rows, got ' + n);
      const r1 = (await rows.nth(0).innerText()).replace(/\s+/g, ' ');
      const r2 = (await rows.nth(1).innerText()).replace(/\s+/g, ' ');
      assert(/Kestrel/.test(r1) && /Ready/i.test(r1), 'Kestrel ready: ' + r1);
      assert(/Bluebird/.test(r2) && /Ready/i.test(r2) && r2.includes('bluebird.io'), 'Bluebird ready: ' + r2);
      await page.getByRole('button', { name: /Import/ }).last().click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/admin/customers');
      const k = (await page.locator('tr[data-customer="Kestrel"]').innerText()).replace(/\s+/g, ' ');
      const b = (await page.locator('tr[data-customer="Bluebird"]').innerText()).replace(/\s+/g, ' ');
      assert(k.includes('$1,200'), 'Kestrel $1,200: ' + k);
      assert(b.includes('$75') && b.includes('bluebird.example') && b.includes('bluebird.io'), 'Bluebird $75 with both domains: ' + b);
      return `Uploaded customers.csv; preview rows: "${r1}" / "${r2}"; after Import the list shows "${k}" and "${b}".`;
    },
  },
];
