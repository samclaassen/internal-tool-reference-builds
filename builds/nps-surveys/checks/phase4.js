'use strict';
const L = require('../lib/logic');
async function byPlan(H, page) {
  await H.go('/reports?month=2026-09');
  const get = async (k) => (await page.locator(`[data-testid="by-plan-row"][data-key="${k}"] [data-testid="nps"]`).textContent()).trim();
  return { Pro: await get('Pro'), Starter: await get('Starter') };
}
module.exports.checks = [
  // P4.1 monthly trend + by owner adds to 40
  async (H, page) => {
    await H.signInAs('Grace Kim'); await H.go('/reports');
    const sep = (await page.locator('[data-testid="report-trend-row"][data-month="2026-09"] [data-testid="nps"]').textContent()).trim();
    const oct = (await page.locator('[data-testid="report-trend-row"][data-month="2026-10"] [data-testid="nps"]').textContent()).trim();
    H.assert.equal(sep, '35'); H.assert.equal(oct, '25');
    await page.getByTestId('report-month').selectOption({ label: 'September 2026' }); await page.getByTestId('report-go').click(); await page.waitForLoadState();
    const rows = page.getByTestId('by-owner-row');
    const parts = await rows.evaluateAll((els) => els.map((e) => [e.dataset.key, Number(e.querySelector('[data-testid="count"]').textContent), e.querySelector('[data-testid="nps"]').textContent.trim()]));
    const sum = parts.reduce((a, p) => a + p[1], 0);
    H.assert.equal(sum, 40);
    const total = (await page.locator('[data-testid="by-owner-total"] [data-testid="count"]').textContent()).trim(); H.assert.equal(total, '40');
    return `Reports trend: September 2026 ${sep}, October 2026 ${oct}; September by account owner: ${parts.map((p) => `${p[0]} NPS ${p[2]} from ${p[1]}`).join(', ')}; sum ${sum}`;
  },
  // P4.2 export
  async (H, page) => {
    await H.go('/reports?month=2026-09');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-month').click()]);
    const text = require('node:fs').readFileSync(await dl.path(), 'utf8');
    const rows = L.parseCsv(text); const header = rows[0];
    H.assert.deepEqual(header, ['date', 'contact', 'company', 'plan', 'owner', 'score', 'category', 'comment', 'tags', 'follow-up status']);
    const data = rows.slice(1); H.assert.equal(data.length, 40);
    for (const r of data) { H.assert.ok(r[0].startsWith('2026-09')); H.assert.ok(/^\d+$/.test(r[5])); H.assert.equal(r[6], L.category(Number(r[5]))); H.assert.ok(r[3] === 'Pro' || r[3] === 'Starter'); H.assert.ok(r[7].length > 0); }
    const tagged = data.filter((r) => r[8]).length; H.assert.equal(tagged, 12);
    return `Downloaded ${dl.suggestedFilename()}: header ${header.join(',')}; 40 data rows, all dated 2026-09, each with score, matching category, comment and plan; 12 rows carry tags; first row: ${data[0].slice(0, 9).join(' | ').slice(0, 160)}`;
  },
  // P4.3 plan change doesn't move September by plan
  async (H, page) => {
    const before = await byPlan(H, page);
    H.assert.deepEqual(before, { Pro: '50', Starter: '20' });
    await H.go('/responses?month=2026-09&plan=Pro');
    const row = page.getByTestId('response-row').first();
    const email = await row.getAttribute('data-contact');
    await row.locator('a').first().click();
    const was = (await page.getByTestId('contact-plan').textContent()).trim(); H.assert.equal(was, 'Pro');
    await page.getByTestId('edit-plan').fill('Starter'); await page.getByTestId('save-contact').click(); await page.waitForLoadState();
    H.assert.equal((await page.getByTestId('contact-plan').textContent()).trim(), 'Starter');
    const after = await byPlan(H, page);
    H.assert.deepEqual(after, { Pro: '50', Starter: '20' });
    await H.go('/responses?month=2026-09&plan=Pro'); H.assert.match(await H.text('filtered-nps'), /NPS 50 · 20 responses/);
    return `Changed ${email} (answered in September on Pro) to Starter on the contact page; Reports September by plan before Pro ${before.Pro}/Starter ${before.Starter}, after Pro ${after.Pro}/Starter ${after.Starter}; Responses filter Pro still NPS 50 from 20`;
  },
];
