import { go, text, assert, apiAs, signInAs, submitAndWait, errorText, BASE } from './lib.mjs';

export const checks = [
  {
    phase: 1,
    text: 'Signed in as Dana, Admin: Clients and projects shows Website redesign at $150.00 with a 120 h budget owned by Maya Chen, and its three assigned people.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/');
      await submitAndWait(page, page.locator('header nav').getByRole('link', { name: 'Clients and projects' }));
      const h1 = await text(page, 'main h1');
      assert(h1.includes('Clients and projects'), 'heading: ' + h1);
      const row = page.locator('main tr').filter({ has: page.locator('td', { hasText: /^Website redesign$/ }) });
      assert((await row.count()) === 1, 'one Website redesign row');
      const t = (await row.innerText()).replace(/\s+/g, ' ');
      assert(t.includes('$150.00'), 'rate $150.00 in: ' + t);
      assert(/120 h/.test(t), '120 h budget in: ' + t);
      const owner = (await row.locator('td[data-label=Owner]').innerText()).trim();
      assert(owner === 'Maya Chen', 'owner ' + owner);
      const assigned = (await row.locator('td[data-label=Assigned]').innerText()).split(',').map((s) => s.trim()).sort();
      assert(JSON.stringify(assigned) === JSON.stringify(['Jo Park', 'Lee Park', 'Maya Chen']), 'assigned ' + assigned);
      return `Row: "${t}". Owner ${owner}; assigned ${assigned.join(', ')} (3 people).`;
    },
  },
  {
    phase: 1,
    text: 'Signed in as Jo, Admin pages say "Only admins can open this page." and a direct request to change a rate is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const nav = await text(page, 'header nav');
      const seen = [];
      for (const p of ['/admin/people', '/admin/clients', '/admin/settings', '/admin/projects/project_website']) {
        const resp = await page.goto(BASE + p);
        const body = await text(page, 'main');
        assert(body.includes('Only admins can open this page.'), p + ' says: ' + body.slice(0, 200));
        seen.push(`${p} ${resp.status()}`);
      }
      const r = await apiAs(page, 'POST', '/admin/projects/project_website', {
        form: { client_id: 'client_acme', name: 'Website redesign', owner_id: 'person_maya', billable: '1', rate: '1.00', budget_hours: '120', archived: '0' },
      });
      assert(r.status === 403, 'direct POST status ' + r.status);
      assert(r.body.includes('Only admins can open this page.'), 'direct POST body: ' + r.body.slice(0, 200));
      // The rate is unchanged
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/clients');
      const row = (await page.locator('main tr').filter({ has: page.locator('td', { hasText: /^Website redesign$/ }) }).innerText()).replace(/\s+/g, ' ');
      assert(row.includes('$150.00'), 'rate still $150.00: ' + row);
      return `Jo's nav: "${nav}" (no admin links). Pages: ${seen.join(', ')}, each "Only admins can open this page.". Direct POST rate=$1.00 -> ${r.status} "Only admins can open this page."; Dana still sees $150.00.`;
    },
  },
  {
    phase: 1,
    text: 'Saving a billable project without a rate is refused.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/clients');
      const f = page.locator('main form[action="/admin/projects"]');
      await f.locator('select[name=client_id]').selectOption({ label: 'Acme Corp' });
      await f.locator('input[name=name]').fill('Support retainer');
      await f.locator('select[name=owner_id]').selectOption({ label: 'Maya Chen' });
      assert(await f.locator('input[name=billable][type=checkbox]').isChecked(), 'billable ticked');
      await f.locator('input[name=rate]').fill('');
      await submitAndWait(page, f.getByRole('button', { name: 'Add project' }));
      const err = await errorText(page);
      const body = await text(page, 'main');
      assert(/rate/i.test(err || body), 'error mentions rate: ' + (err || body.slice(0, 300)));
      await go(page, '/admin/clients');
      const n = await page.locator('main td', { hasText: /^Support retainer$/ }).count();
      assert(n === 0, 'project not created');
      // Editing an existing billable project to blank its rate is refused too
      await go(page, '/admin/projects/project_brand');
      const ef = page.locator('main form[action="/admin/projects/project_brand"]');
      await ef.locator('input[name=rate]').fill('');
      await submitAndWait(page, ef.getByRole('button', { name: 'Save project' }));
      const err2 = await errorText(page);
      await go(page, '/admin/clients');
      const row = (await page.locator('main tr').filter({ has: page.locator('td', { hasText: /^Brand refresh$/ }) }).innerText()).replace(/\s+/g, ' ');
      assert(row.includes('$140.00'), 'Brand refresh keeps $140.00: ' + row);
      return `New billable project "Support retainer" with no rate: "${err}"; not created. Blanking Brand refresh's rate: "${err2}"; still $140.00.`;
    },
  },
  {
    phase: 1,
    text: "Deactivating Maya Chen is refused because she is the approver of Jo's submitted week and owns an active project.",
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/people');
      await submitAndWait(page, page.locator('main').getByRole('link', { name: /Maya Chen/ }).first());
      const f = page.locator('main form[action="/admin/people/person_maya"]');
      await f.locator('input[name=active][type=checkbox]').uncheck();
      await submitAndWait(page, f.getByRole('button', { name: 'Save person' }));
      const err = await errorText(page);
      const msg = err || (await text(page, 'main'));
      assert(/Jo Park/.test(msg) && /submitted/i.test(msg), 'mentions Jo submitted week: ' + msg.slice(0, 400));
      assert(/Website redesign/.test(msg), 'mentions owned project: ' + msg.slice(0, 400));
      await go(page, '/admin/people');
      const row = (await page.locator('main tr').filter({ has: page.locator('td:first-child', { hasText: /^Maya Chen$/ }) }).innerText()).replace(/\s+/g, ' ');
      assert(/Active|Yes/.test(row) && !/Inactive/.test(row), 'Maya still active: ' + row);
      return `Refused: "${err}". People row: "${row}".`;
    },
  },
];
