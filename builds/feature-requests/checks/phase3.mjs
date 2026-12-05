import { assert, eq, newPage, loginAs, outboxRows, text } from './lib.mjs';

async function revenue(page, n) {
  await page.goto(`/ideas/${n}`);
  return text(page.getByTestId('post-revenue'));
}

export const phase3 = [
  // 1 revenue behind Export to Word, Pine Labs change
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    const r1 = await revenue(page, 2);
    eq(r1, '$3,600 a month', 'revenue behind Export to Word');
    const accRows = page.getByTestId('revenue-account-row');
    const accTexts = [];
    for (let i = 0; i < await accRows.count(); i++) accTexts.push((await accRows.nth(i).innerText()).trim());
    eq(accTexts.filter((t) => /^Acme Books/.test(t)).length, 1, 'Acme Books rows in the revenue breakdown');
    await page.goto('/admin/accounts');
    const pine = page.getByTestId('account-row-pinelabs.example');
    await pine.getByTestId('account-mrr-input').fill('500');
    await pine.getByTestId('account-mrr-save').click();
    await page.waitForLoadState('load');
    await page.goto('/admin/accounts');
    const pineNow = await text(page.getByTestId('account-row-pinelabs.example').getByTestId('account-mrr'));
    const r2 = await revenue(page, 2);
    eq(r2, '$3,800 a month', 'revenue after Pine Labs changes to $500');
    await ctx.close();
    return `As Nina, Export to Word shows "Revenue behind this idea: ${r1}" from ${accTexts.join('; ')} (Acme Books once); after setting Pine Labs to $500 on the Accounts screen (now ${pineNow}) it shows ${r2}.`;
  },
  // 2 admin sorted by revenue
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    await page.goto('/admin');
    await page.getByTestId('admin-sort-revenue').click();
    await page.waitForLoadState('load');
    const rows = page.getByTestId('admin-posts').locator('tbody tr');
    const n = await rows.count();
    const list = [];
    for (let i = 0; i < n; i++) {
      list.push([await text(rows.nth(i).getByTestId('admin-post-title')), Number(await rows.nth(i).getByTestId('admin-post-revenue').getAttribute('data-cents'))]);
    }
    eq(list[0][0], 'Export to Word', 'first row when sorted by revenue');
    for (let i = 1; i < list.length; i++) assert(list[i - 1][1] >= list[i][1], 'revenue column not descending');
    await ctx.close();
    return `Sorting the admin list by Revenue puts Export to Word first ($${(list[0][1] / 100).toLocaleString("en-US")} a month); the rest follow in descending revenue: ${list.slice(1).map(([t, c]) => `${t} $${(c / 100).toLocaleString("en-US")}`).join(', ')}.`;
  },
  // 3 roadmap columns
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await page.goto('/roadmap');
    const col = async (k) => {
      const c = page.getByTestId(`roadmap-column-${k}`).getByTestId('roadmap-card-title');
      const out = [];
      for (let i = 0; i < await c.count(); i++) out.push((await c.nth(i).innerText()).trim());
      return out;
    };
    const planned = await col('planned'), progress = await col('in_progress'), shipped = await col('shipped');
    eq([...planned].sort(), ['Dark mode', 'Offline editing'], 'Planned column');
    eq(shipped, ['Comment mentions'], 'Shipped column');
    const all = [...planned, ...progress, ...shipped];
    for (const t of ['Export to Word', 'Dark theme please', 'Native Linux app']) assert(!all.includes(t), `${t} is on the roadmap`);
    const main = await page.locator('main').innerText().catch(async () => page.locator('body').innerText());
    for (const t of ['Export to Word', 'Dark theme please', 'Native Linux app']) assert(!main.includes(t), `${t} appears on the roadmap page`);
    await ctx.close();
    return `Signed out, /roadmap shows Planned: ${planned.join(', ')}; In progress: ${progress.join(', ') || 'none'}; Shipped: ${shipped.join(', ')}. Export to Word and Dark theme please (Under review) and Native Linux app (Declined) do not appear.`;
  },
  // 4 ship Offline editing, publish changelog
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    await page.goto('/ideas/3');
    const vc = page.getByTestId('voters').getByTestId('voter-email');
    const voters = [];
    for (let i = 0; i < await vc.count(); i++) voters.push((await vc.nth(i).innerText()).trim());
    eq(voters.length, 22, 'Offline editing voters');
    await page.getByTestId('status-select').selectOption({ label: 'Shipped' });
    await page.getByTestId('status-submit').click();
    await page.waitForLoadState('load');
    await page.goto('/ideas/3');
    eq(await text(page.locator('article[data-testid="post-3"]').getByTestId('post-status').first()), 'Shipped', 'Offline editing status');
    const outBefore = (await outboxRows(page)).length;
    await page.goto('/admin/changelog');
    const title = 'Offline editing';
    await page.getByTestId('changelog-title').fill(title);
    await page.getByTestId('changelog-body').fill('Keep writing without a connection; Quill syncs when you are back online.');
    await page.getByTestId('changelog-post-checkbox-3').check();
    await page.getByTestId('changelog-publish').click();
    await page.waitForLoadState('load');
    const pub = await newPage(browser);
    await pub.page.goto('/changelog');
    const entries = pub.page.getByTestId('changelog-entry');
    const first = entries.first();
    eq(await text(first.getByTestId('changelog-entry-title')), title, 'newest changelog entry title');
    assert(await first.getByTestId('changelog-entry-post-3').count() === 1, 'entry does not link Offline editing');
    const entryCount = await entries.count();
    await pub.ctx.close();
    const rows = await outboxRows(page);
    const fresh = rows.slice(0, rows.length - outBefore);
    const mails = fresh.filter((x) => x.subject === `New in Quill: ${title}`);
    eq(mails.length, fresh.length, 'only changelog emails were written by publishing');
    const tos = mails.map((x) => x.to);
    eq(new Set(tos).size, tos.length, 'each voter once');
    eq([...tos].sort(), [...voters].sort(), 'changelog email recipients are the 22 voters');
    await ctx.close();
    return `As Nina, Offline editing set to Shipped; publishing the changelog entry "${title}" linked to it shows it first on /changelog (${entryCount} entries) with a link to #3, and writes ${mails.length} emails "New in Quill: ${title}", one to each of its 22 voters.`;
  },
];
