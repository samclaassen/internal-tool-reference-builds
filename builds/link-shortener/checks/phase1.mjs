import { go, text, mainText, assert, submitAndWait, signInAs, linkRow, apiAs, BASE } from './lib.mjs';
import { linksCounts, fillLinkForm, previewText, save, formErrors } from './common.mjs';
const P = 1;
export const checks = [
  { phase: P, text: 'Links shows the five seed links; /spring shows 342 clicks in the last 30 days and /flyer shows 57 scans.', fn: async ({ page }) => {
    await signInAs(page, 'Maya');
    await go(page, '/admin/links');
    const slugs = await page.locator('main table tbody tr td:first-child code').allInnerTexts();
    const set = slugs.map((s) => s.trim()).sort();
    assert(JSON.stringify(set) === JSON.stringify(['go.northwind.example/flyer', 'go.northwind.example/q4-podcast', 'go.northwind.example/spring', 'go.northwind.example/spring-li', 'go.northwind.example/webinar-may']), 'five seed links: ' + set);
    const s = await linksCounts(page, 'spring'); const f = await linksCounts(page, 'flyer');
    assert(s.clicks === 342, '/spring clicks ' + s.clicks); assert(f.scans === 57, '/flyer scans ' + f.scans);
    return `Signed in as Maya Lopez, Links lists 5 rows (${set.map((x) => x.split('/')[1]).join(', ')}); /spring row shows ${s.clicks} clicks (30 days), /flyer row shows ${f.scans} scans.`;
  } },
  { phase: P, text: 'Building a link from https://northwind.example/demo?ref=partner#form with linkedin, paid-social, spring-sale-2026 and content "Carousel A" previews exactly the second URL in section 6\'s examples.', fn: async ({ page }) => {
    const want = 'https://northwind.example/demo?ref=partner&utm_source=linkedin&utm_medium=paid-social&utm_campaign=spring-sale-2026&utm_content=carousel-a#form';
    await go(page, '/admin/links/new');
    await fillLinkForm(page, { title: 'Demo carousel', base_url: 'https://northwind.example/demo?ref=partner#form', source: 'linkedin', medium: 'paid-social', campaign: 'spring-sale-2026', content: 'Carousel A' });
    await page.waitForFunction((w) => document.querySelector('aside [data-preview-url]')?.textContent.trim() === w, want, { timeout: 5000 }).catch(() => {});
    const got = await previewText(page);
    assert(got === want, 'preview ' + got);
    return 'New link live preview shows exactly ' + got;
  } },
  { phase: P, text: 'The source "fb", the slug "spring", the slug "admin" and the destination javascript:alert(1) are each refused with the messages in section 6 or R1.', fn: async ({ page }) => {
    const out = [];
    const tryIt = async (f, expect) => {
      await go(page, '/admin/links/new');
      await fillLinkForm(page, { title: 'Refusal test', base_url: 'https://northwind.example/pricing', source: 'newsletter', medium: 'email', campaign: 'spring-sale-2026', slug: 'refusal-test', ...f });
      await save(page);
      const e = await formErrors(page);
      assert(page.url().includes('/admin/links') && e.includes(expect), `expected "${expect}", got "${e}" at ${page.url()}`);
      out.push(`${JSON.stringify(f)} -> "${expect}"`);
    };
    await tryIt({ source: 'fb' }, "fb isn't an allowed source. Allowed: facebook, google, linkedin, newsletter, partner, podcast, print.");
    await tryIt({ slug: 'spring' }, 'go.northwind.example/spring is taken. Try spring-2.');
    await tryIt({ slug: 'admin' }, 'admin is a reserved word. Choose another slug.');
    await tryIt({ base_url: 'javascript:alert(1)' }, 'Links must start with http:// or https://.');
    await go(page, '/admin/links');
    const n = await page.locator('main table tbody tr').count();
    assert(n === 5, 'no link created, rows ' + n);
    return 'Create link refused each: ' + out.join('; ') + '; Links still has 5 rows.';
  } },
  { phase: P, text: 'Changing the slug of /spring is refused because it has clicks; changing the slug of a new link with no clicks works.', fn: async ({ page }) => {
    await go(page, '/admin/links/lnk_spring/edit');
    const slugInput = page.locator('form[data-link-form] input[name=slug]');
    const ro = await slugInput.getAttribute('readonly');
    const pageNote = await mainText(page);
    // direct request trying to change the slug
    const form = Object.fromEntries(await page.locator('form[data-link-form]').evaluate((f) => [...new FormData(f).entries()]));
    form.slug = 'spring-new'; form.intent = 'save';
    const r = await apiAs(page, 'POST', '/admin/links/lnk_spring', { form });
    await go(page, '/admin/links');
    assert(await linkRow(page, 'spring').count() === 1 && await linkRow(page, 'spring-new').count() === 0, 'slug unchanged');
    assert(r.status >= 400 || /permanent|can't change|cannot change/i.test(r.body), 'direct change refused: ' + r.status + ' ' + r.body.slice(0, 300));
    const msg = (r.body.match(/[^.]*(permanent|can't be changed|cannot be changed)[^.]*\./i) || [''])[0];
    // new link without clicks
    await go(page, '/admin/links/new');
    await fillLinkForm(page, { title: 'Partner page', base_url: 'https://northwind.example/partners', source: 'partner', medium: 'referral', campaign: 'q4-launch', slug: 'partner-page' });
    await save(page);
    const editUrl = (await page.url());
    await go(page, '/admin/links');
    const href = await linkRow(page, 'partner-page').locator('a', { hasText: /^Edit$/ }).getAttribute('href');
    await go(page, href);
    await page.locator('form[data-link-form] input[name=slug]').fill('partners');
    await save(page);
    await go(page, '/admin/links');
    assert(await linkRow(page, 'partners').count() === 1 && await linkRow(page, 'partner-page').count() === 0, 'new slug saved');
    return `Edit /spring: slug field readonly=${ro !== null}; a direct POST changing it to spring-new returned ${r.status} ("${msg.trim()}") and Links still shows /spring. New link /partner-page (no clicks) renamed to /partners and Links shows /partners.`;
  } },
  { phase: P, text: 'Signed in as Chris, he can edit /flyer but not /spring, and a direct request to edit /spring is refused.', fn: async ({ page }) => {
    await signInAs(page, 'Chris');
    await go(page, '/admin/links');
    const flyerEdit = await linkRow(page, 'flyer').locator('a', { hasText: /^Edit$/ }).count();
    const springEdit = await linkRow(page, 'spring').locator('a', { hasText: /^Edit$/ }).count();
    assert(flyerEdit === 1 && springEdit === 0, `edit links flyer ${flyerEdit} spring ${springEdit}`);
    await go(page, '/admin/links/lnk_flyer/edit');
    await page.locator('form[data-link-form] input[name=title]').fill('Q4 launch flyer (v2)');
    await save(page);
    await go(page, '/admin/links');
    const t = await linkRow(page, 'flyer').locator('td').nth(1).innerText();
    assert(t.includes('Q4 launch flyer (v2)'), 'flyer title saved ' + t);
    const g = await apiAs(page, 'GET', '/admin/links/lnk_spring/edit');
    const p = await apiAs(page, 'POST', '/admin/links/lnk_spring', { form: { title: 'Hacked', base_url: 'https://northwind.example/pricing', utm_source: 'newsletter', utm_medium: 'email', campaign_id: 'cmp_spring_sale_2026', slug: 'spring', intent: 'save' } });
    assert(g.status === 403 && p.status === 403, `direct ${g.status} ${p.status}`);
    await go(page, '/admin/links');
    const st = await linkRow(page, 'spring').locator('td').nth(1).innerText();
    assert(!st.includes('Hacked'), 'spring unchanged');
    return `As Chris Doyle, Links shows Edit on /flyer only (not /spring); he saved /flyer's title as "Q4 launch flyer (v2)". Direct GET /admin/links/lnk_spring/edit returned ${g.status}, direct POST returned ${p.status} ("${p.body.slice(0, 80)}"), and /spring's title is still "${st.trim()}".`;
  } },
];
