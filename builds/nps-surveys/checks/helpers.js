'use strict';
const assert = require('node:assert');
module.exports = (page, ctx, BASE) => {
  const H = {
    BASE, assert,
    async go(p) { await page.goto(BASE + p); },
    async reset() { await page.goto(BASE + '/signin'); await page.getByTestId('reset').click(); await page.waitForLoadState(); },
    async signInAs(name) {
      if (!page.url().startsWith(BASE) || (await page.getByTestId('switcher').count()) === 0) await page.goto(BASE + '/signin');
      const current = await page.getByTestId('switcher').evaluate((s) => s.options[s.selectedIndex].text);
      if (current === name) return;
      await Promise.all([page.waitForNavigation(), page.getByTestId('switcher').selectOption({ label: name })]);
    },
    async moveClock(hours) { await page.getByTestId('clock-hours').fill(String(hours)); await page.getByTestId('clock-forward').click(); await page.waitForLoadState(); },
    async text(testid) { return (await page.getByTestId(testid).first().textContent()).replace(/\s+/g, ' ').trim(); },
    // Direct request with the page's cookies (as the signed-in person).
    async request(method, p, data, headers = {}) {
      const opts = { headers: { accept: 'application/json', ...headers }, maxRedirects: 0 };
      if (data !== undefined) opts.form = data;
      const r = method === 'GET' ? await ctx.request.get(BASE + p, opts) : await ctx.request.post(BASE + p, opts);
      return { status: r.status(), body: await r.text(), headers: r.headers() };
    },
    async responsesRow(email) { return page.locator(`[data-testid="response-row"][data-contact="${email}"]`).first(); },
  };
  return H;
};
