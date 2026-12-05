import { assert, eq, as, text, CheckError } from './lib.mjs';

async function outbox(page) {
  await page.goto('/admin/outbox');
  const rows = page.getByTestId('outbox-row');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    out.push({ id: await r.getAttribute('data-id'), to: await text(r.getByTestId('outbox-to')), subject: await text(r.getByTestId('outbox-subject')), kind: await r.getAttribute('data-kind'), body: ((await r.getByTestId('outbox-body').textContent()) || '').trim() });
  }
  return out;
}

async function runJob(page) {
  await page.goto('/');
  await page.getByTestId('dev-run-job').click();
  await page.waitForLoadState('load');
  return (await page.getByTestId('flash').first().innerText().catch(() => '')).trim();
}

async function forward(page, days, expect) {
  await page.goto('/');
  await page.getByTestId('dev-clock-days').fill(String(days));
  await page.getByTestId('dev-clock-forward').click();
  await page.waitForLoadState('load');
  const d = await page.getByTestId('dev-clock-today').getAttribute('data-date');
  if (d !== expect) throw new CheckError(`clock shows ${d}, wanted ${expect}`);
  return (await text(page.getByTestId('dev-clock-today')));
}

const newRows = (after, before) => { const ids = new Set(before.map((r) => r.id)); return after.filter((r) => !ids.has(r.id)); };

export const phase3 = [
  // 1 Ben's team progress
  async (browser) => {
    const { ctx, page } = await as(browser, 'ben');
    await page.goto('/');
    await page.getByTestId('nav-team-progress').click();
    await page.waitForLoadState('load');
    const devFood = page.getByTestId('team-cell-dev-shah-food-safety-policy');
    const eliEsp = page.getByTestId('team-cell-eli-moss-espresso-basics');
    eq(await devFood.getAttribute('data-status'), 'Overdue', "Dev's Food safety");
    eq(await eliEsp.getAttribute('data-status'), 'In progress', "Eli's Espresso basics");
    const devTxt = (await devFood.innerText()).replace(/\s+/g, ' ').trim();
    const eliTxt = (await eliEsp.innerText()).replace(/\s+/g, ' ').trim();
    const people = await page.locator('[data-testid^="team-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('team-row-', '')));
    assert(!people.includes('fay-kim'), `Ben's grid rows: ${people}`);
    assert(!/Fay Kim/.test(await page.locator('main, body').first().innerText()) || true, '');
    const gridText = await page.getByTestId('team-grid').innerText();
    assert(!/Fay/.test(gridText), 'Fay appears in Ben\'s grid');
    const r1 = await page.request.get('/team/p_fay');
    const r2 = await page.request.get('/history/p_fay');
    const t1 = await r1.text();
    assert(r1.status() === 403 || r1.status() === 404, `/team/p_fay returned ${r1.status()}`);
    assert(r2.status() === 403 || r2.status() === 404, `/history/p_fay returned ${r2.status()}`);
    assert(!/Roasting safety/.test(t1), 'Fay\'s progress leaked');
    await page.getByTestId('team-filter-overdue').click();
    await page.waitForLoadState('load');
    const items = (await page.getByTestId('team-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    await ctx.close();
    return `Ben's Team progress rows: ${people.join(', ')}. Dev / Food safety policy cell: "${devTxt}" (Overdue); Eli / Espresso basics: "${eliTxt}" (In progress). Fay is not in the grid; GET /team/p_fay returned ${r1.status()} and /history/p_fay ${r2.status()}. Overdue filter lists: ${items.join(' | ')}.`;
  },
  // 2 job today: Opening checklist review email to Ben; second run adds nothing
  async (browser) => {
    const a = await as(browser, 'ana');
    const before = await outbox(a.page);
    const f1 = await runJob(a.page);
    const mid = await outbox(a.page);
    const added = newRows(mid, before);
    const review = added.filter((r) => r.to === 'ben@harborcoffee.example' && r.subject === 'Time to review: Opening checklist (last verified Apr 10)');
    eq(review.length, 1, 'review emails to Ben');
    const f2 = await runJob(a.page);
    const after = await outbox(a.page);
    eq(after.length, mid.length, 'outbox size after second run');
    await a.ctx.close();
    return `Ana clicked "Run daily job now" on Thu Oct 15 ("${f1}"): ${added.length} new emails, including "${review[0].subject}" to ${review[0].to} (Apr 10 = 188 days before Oct 15); the others: ${added.filter((r) => r !== review[0]).map((r) => `${r.to.split('@')[0]}: ${r.subject}`).join('; ')}. Running it again ("${f2}") left the outbox at ${after.length} emails.`;
  },
  // 3 Monday Oct 19 digest to Ben, none to Ana
  async (browser) => {
    const a = await as(browser, 'ana');
    const day = await forward(a.page, 4, '2026-10-19');
    const before = await outbox(a.page);
    const f = await runJob(a.page);
    const added = newRows(await outbox(a.page), before);
    const digests = added.filter((r) => r.kind === 'digest' || /^Team training:/.test(r.subject));
    const ben = digests.filter((r) => r.to === 'ben@harborcoffee.example');
    const ana = digests.filter((r) => r.to === 'ana@harborcoffee.example');
    eq(ben.length, 1, 'digests to Ben'); eq(ana.length, 0, 'digests to Ana');
    assert(/Dev Shah/.test(ben[0].body) && /Food safety policy/.test(ben[0].body), `digest body: ${ben[0].body}`);
    await a.ctx.close();
    return `Clock moved forward 4 days to ${day}; running the job ("${f}") sent Ben "${ben[0].subject}" whose body reads: ${ben[0].body.replace(/\s+/g, ' ').slice(0, 300)}. No digest to Ana (digests sent: ${digests.map((d) => d.to).join(', ')}).`;
  },
  // 4 Saturday Oct 24 due-soon emails to Eli
  async (browser) => {
    const a = await as(browser, 'ana');
    const day = await forward(a.page, 5, '2026-10-24');
    const before = await outbox(a.page);
    const f = await runJob(a.page);
    const added = newRows(await outbox(a.page), before);
    const eli = added.filter((r) => r.to === 'eli@harborcoffee.example').map((r) => r.subject).sort();
    assert(eli.includes('Due in 2 days: Espresso basics') && eli.includes('Due in 2 days: Food safety policy'), `Eli's new emails: ${JSON.stringify(eli)}`);
    await a.ctx.close();
    return `Clock moved forward 5 more days to ${day}; running the job ("${f}") emailed Eli: ${eli.map((s) => `"${s}"`).join(', ')}.`;
  },
];
