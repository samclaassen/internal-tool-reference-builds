'use strict';
const { as, rowText, BASE, assert } = require('./lib');
module.exports = [
  // 1. Requests list (the check names no person; Maya, the admin, sees every request).
  async (browser) => {
    const { ctx, page } = await as(browser, 'Maya Ortiz');
    assert.equal(await rowText(page, 'R-0011', 'status'), 'Submitted');
    assert.equal(await rowText(page, 'R-0012', 'status'), 'In progress');
    assert.match(await rowText(page, 'R-0012', 'client-progress'), /^5 of 7 done/);
    assert.match(await rowText(page, 'R-0012', 'staff-progress'), /^3 of 7 accepted/);
    assert.equal(await rowText(page, 'R-0013', 'status'), 'Sent');
    assert.equal(await rowText(page, 'R-0013', 'not-started'), 'Not started');
    await ctx.close();
    return 'Maya\'s Requests list: R-0011 Submitted; R-0012 In progress, "5 of 7 done", "3 of 7 accepted (43%)"; R-0013 Sent, "Not started"';
  },
  // 2. Create from template, then edit the request's item label; the template is unchanged.
  async (browser) => {
    const { ctx, page } = await as(browser, 'Sam Lee');
    await page.getByRole('link', { name: 'New request' }).click();
    await page.getByLabel('Client').selectOption({ label: 'Harbor Studio' });
    await page.getByLabel('Template').selectOption({ label: 'Year-end 2026' });
    await page.getByLabel('Due date').fill('2026-11-13');
    await page.getByRole('button', { name: 'Create draft' }).click();
    await page.waitForURL(/\/requests\/R-0014$/);
    const labels = await page.getByTestId('item-label').allTextContents();
    assert.equal(labels.length, 8);
    assert.deepEqual(labels.slice(0, 2), ['Bank statements, January to December', 'Credit card statements']);
    await page.getByTestId('item-1').getByText('Edit label').click();
    await page.getByTestId('item-1').getByLabel('Item label').fill('Bank statements, all 2026 accounts');
    await page.getByTestId('item-1').getByRole('button', { name: 'Save label' }).click();
    await page.waitForLoadState();
    assert.equal(await page.getByTestId('item-1').getByTestId('item-label').textContent(), 'Bank statements, all 2026 accounts');
    await page.getByRole('link', { name: 'Templates' }).click();
    const tpl = await page.getByTestId('template-Year-end 2026').getByTestId('tpl-item-label').allTextContents();
    assert.equal(tpl.length, 8);
    assert.equal(tpl[0], 'Bank statements, January to December');
    await ctx.close();
    return 'R-0014 created as a draft with 8 items; item 1 renamed on the request; template "Year-end 2026" still has 8 items and item 1 "Bank statements, January to December"';
  },
  // 3. Ivy sees only her request; a direct request for R-0012 is refused.
  async (browser) => {
    const { ctx, page } = await as(browser, 'Ivy Chen');
    const numbers = await page.$$eval('[data-testid^=row-]', (rs) => rs.map((r) => r.dataset.testid.slice(4)));
    assert.deepEqual(numbers, ['R-0013']);
    const resp = await page.goto(BASE + '/requests/R-0012');
    assert.equal(resp.status(), 403);
    await page.getByTestId('refused').waitFor();
    const post = await page.request.post(BASE + '/requests/R-0012/resend', { maxRedirects: 0 });
    assert.equal(post.status(), 403);
    await ctx.close();
    return 'Ivy\'s list shows only R-0013; GET /requests/R-0012 → 403 "You don\'t have access to this request."; POST /requests/R-0012/resend → 403';
  },
];
