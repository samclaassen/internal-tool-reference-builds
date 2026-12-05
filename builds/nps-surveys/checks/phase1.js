'use strict';
const SAMPLE = `email,name,company,plan,account_owner_email
ana@acmebooks.example,Ana Lopez,Acme Books,Pro,omar@tallyco.example
new.one@harbor.example,Jo Harbor,Harbor Accounting,Starter,priya@tallyco.example
ben@bluebird.example,Ben Cole,Bluebird Ltd,Pro,priya@tallyco.example
broken-email,No Name,Nowhere,Starter,omar@tallyco.example
`;
module.exports.SAMPLE = SAMPLE;
module.exports.checks = [
  // P1.1 dashboard
  async (H, page) => {
    await H.signInAs('Grace Kim'); await H.go('/');
    const last = await H.text('nps-last-month'); const cur = await H.text('nps-this-month');
    H.assert.match(last, /September 2026/); H.assert.match(last, /NPS 35 from 40 responses \(22 promoters, 10 passives, 8 detractors\)/); H.assert.match(last, /response rate 40%/);
    H.assert.match(cur, /October 2026/); H.assert.match(cur, /NPS 25 from 12 responses/);
    return `Dashboard as Grace: "${last.slice(0, 140)}"; "${cur.slice(0, 60)}"`;
  },
  // P1.2 filter by plan
  async (H, page) => {
    await H.go('/responses');
    const got = [];
    for (const plan of ['Pro', 'Starter']) {
      await page.getByTestId('filter-month').selectOption({ label: 'September 2026' });
      await page.getByTestId('filter-plan').selectOption({ label: plan });
      await page.getByTestId('apply-filters').click(); await page.waitForLoadState();
      const t = await H.text('filtered-nps'); got.push(`${plan}: ${t}`);
      H.assert.match(t, plan === 'Pro' ? /NPS 50 · 20 responses/ : /NPS 20 · 20 responses/);
    }
    return 'Responses filtered to September 2026: ' + got.join(' | ');
  },
  // P1.3 import preview
  async (H, page) => {
    await H.go('/contacts'); await page.getByTestId('import-link').click();
    await page.getByTestId('import-csv').fill(SAMPLE); await page.getByTestId('import-check').click(); await page.waitForLoadState();
    const sum = await H.text('pv-summary');
    H.assert.equal(sum, '1 new, 1 updated, 1 unchanged, 1 error');
    const nw = await H.text('pv-new'), up = await H.text('pv-updated'), un = await H.text('pv-unchanged'), er = await H.text('pv-errors');
    H.assert.match(nw, /Jo Harbor/); H.assert.match(un, /Ana Lopez/); H.assert.match(up, /Ben Cole: plan Starter to Pro/); H.assert.match(er, /broken-email/);
    return `Preview: ${sum}. New: ${nw}. Updated: ${up}. Unchanged: ${un}. Errors: ${er}`;
  },
  // P1.4 Omar can't reach Settings or Import
  async (H, page) => {
    await H.signInAs('Omar Ali');
    await H.go('/');
    H.assert.equal(await page.locator('header nav a', { hasText: 'Settings' }).count(), 0);
    await H.go('/contacts');
    H.assert.equal(await page.getByTestId('import-link').count(), 0);
    const r = [];
    for (const [m, p, d] of [['GET', '/settings'], ['POST', '/settings', { sending_enabled: '1', question: 'x' }], ['GET', '/contacts/import'], ['POST', '/contacts/import', { csv: 'email,name,company,plan,account_owner_email\nx@y.example,X,Co,Pro,\n', action: 'apply' }]]) {
      const res = await H.request(m, p, d); r.push(`${m} ${p} ${res.status}`); H.assert.equal(res.status, 403);
    }
    await H.signInAs('Grace Kim'); await H.go('/settings');
    H.assert.equal(await page.getByTestId('set-sending').isChecked(), false);
    return `As Omar: no Settings link in the nav, no Import button on Contacts; direct requests refused: ${r.join(', ')}; sending switch still off`;
  },
];
