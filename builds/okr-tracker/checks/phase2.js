const { BASE, assert, signInAs, bodyText, objCard, krRow } = require('./lib');

const clean = (x) => x.replace(/\s+/g, ' ').trim();

async function checkIn(page, { value, done, confidence, comment }) {
  if (value !== undefined) await page.getByLabel(/^New value/).fill(String(value));
  if (done) await page.getByLabel(done, { exact: true }).check();
  await page.getByLabel(confidence, { exact: true }).check();
  await page.getByLabel(/^Comment/).fill(comment);
  await page.getByRole('button', { name: 'Save check-in' }).click();
  await page.waitForLoadState('load');
}

module.exports = [
  // 1
  async (page) => {
    await signInAs(page, 'Ben Ortiz');
    await page.getByRole('link', { name: 'My check-ins' }).first().click();
    await page.waitForLoadState('load');
    const table = page.locator('#my-check-ins');
    const mrr = krRow(table, 'Grow self-serve MRR');
    const pp = krRow(table, 'Launch the partner program page');
    const s10 = krRow(table, 'Sign 10 new partners');
    assert((await mrr.count()) === 1 && (await pp.count()) === 1 && (await s10.count()) === 1, 'all three listed');
    assert((await table.locator('tbody tr').count()) === 3, 'exactly three rows');
    assert((await pp.innerText()).includes('Not checked in for 9 days'), 'partner page flagged');
    assert(!(await mrr.innerText()).includes('Not checked in for') && !(await s10.innerText()).includes('Not checked in for'), 'only the page flagged');
    const rows = (await table.locator('tbody tr td:first-child a').allInnerTexts()).map(clean);
    return `Listed in order: ${rows.join(' | ')}; only the partner program page flagged "Not checked in for 9 days"`;
  },
  // 2
  async (page) => {
    await page.goto(BASE + '/check-ins');
    await page.getByRole('link', { name: 'Check in Grow self-serve MRR from $40,000 to $55,000' }).click();
    await page.waitForLoadState('load');
    await checkIn(page, { value: 47000, confidence: 'At risk', comment: 'Two annual upgrades closed this week.' });
    await page.goto(BASE + '/');
    const card = objCard(page, 'Grow revenue from self-serve customers');
    const cells = await krRow(card, 'Grow self-serve MRR').locator('td').allInnerTexts();
    assert(cells[0].trim().startsWith('47%') && cells[1].trim() === 'Ahead', 'MRR row ' + cells.join('|'));
    const op = (await card.locator('.bar .pct').innerText()).trim();
    assert(op === '36%', 'objective ' + op);
    await page.goto(BASE + '/key-results/kr_revenue_2');
    const hist = page.locator('#check-in-history tbody tr').first();
    const ht = clean(await hist.innerText());
    assert(ht.includes('Ben Ortiz') && ht.includes('$47,000') && ht.includes('Two annual upgrades closed this week.'), 'history ' + ht);
    return `Home: MRR ${cells[0].trim()} ${cells[1].trim()}, objective ${op}; history first row: ${ht}`;
  },
  // 3
  async (page) => {
    await signInAs(page, 'Mia Chen');
    await page.goto(BASE + '/check-ins');
    const listed = await krRow(page.locator('#my-check-ins'), 'Grow self-serve MRR').count();
    assert(listed === 0, 'MRR not in Mia list');
    await page.goto(BASE + '/key-results/kr_revenue_2');
    assert((await page.getByRole('link', { name: 'Check in', exact: true }).count()) === 0, 'no Check in button for Mia');
    const ui = await page.goto(BASE + '/key-results/kr_revenue_2/check-in');
    const uiText = clean(await page.locator('main').innerText());
    assert(ui.status() === 403, 'form refused ' + ui.status());
    const r = await page.request.post(BASE + '/key-results/kr_revenue_2/check-ins', { form: { value: '50000', confidence: 'on_track', comment: 'Mia was here' }, maxRedirects: 0 });
    const rt = clean(await r.text()).replace(/<[^>]+>/g, ' ');
    assert(r.status() === 403, 'direct ' + r.status());
    await page.goto(BASE + '/key-results/kr_revenue_2');
    assert(!(await bodyText(page)).includes('Mia was here'), 'no check-in saved');
    return `Mia: not in My check-ins, no Check in button, form ${ui.status()} ("${uiText.slice(0, 90)}"), direct POST ${r.status()}`;
  },
  // 4
  async (page) => {
    await signInAs(page, 'Priya Rao');
    await page.goto(BASE + '/key-results/kr_revenue_1');
    await page.getByText('Change start or target').click();
    await page.getByLabel('Target value').fill('11');
    await page.getByRole('button', { name: 'Save start and target' }).click();
    await page.waitForLoadState('load');
    const err = clean(await page.locator('.errors').first().innerText());
    await page.goto(BASE + '/key-results/kr_revenue_1');
    assert((await page.locator('#kr-progress').innerText()).trim() === '25%', 'unchanged without reason');
    await page.getByText('Change start or target').click();
    await page.getByLabel('Target value').fill('11');
    await page.getByLabel(/^Reason for the change/).fill('Price change made 12% unrealistic.');
    await page.getByRole('button', { name: 'Save start and target' }).click();
    await page.waitForLoadState('load');
    await page.goto(BASE + '/key-results/kr_revenue_1');
    const t = clean(await page.locator('main').innerText());
    assert(/Target changed from 12% to 11% on \w{3} \d+ by Priya Rao: Price change made 12% unrealistic\./.test(t), 'sentence shown');
    const prog = (await page.locator('#kr-progress').innerText()).trim();
    assert(prog === '33%', 'progress ' + prog);
    const sentence = t.match(/Target changed from 12% to 11% on \w{3} \d+ by Priya Rao: [^.]*\./)[0];
    await signInAs(page, 'Nora Quinn');
    await page.getByRole('link', { name: 'Outbox' }).first().click();
    await page.waitForLoadState('load');
    const rows = page.locator('main tbody tr').filter({ hasText: 'nora@fernway.example' }).filter({ hasText: 'Target changed' });
    assert((await rows.count()) === 1, 'one email to Nora');
    const row = clean(await rows.first().innerText());
    return `Without a reason: "${err}"; then "${sentence}", progress ${prog}; outbox: ${row.slice(0, 160)}`;
  },
  // 5
  async (page) => {
    await signInAs(page, 'Ben Ortiz');
    await page.goto(BASE + '/check-ins');
    await page.getByRole('link', { name: 'Check in Launch the partner program page' }).click();
    await page.waitForLoadState('load');
    await checkIn(page, { done: 'Done', confidence: 'On track', comment: 'Partner page is live.' });
    await page.goto(BASE + '/');
    const card = objCard(page, 'Build a partner channel');
    const cells = await krRow(card, 'Launch the partner program page').locator('td').allInnerTexts();
    assert(cells[0].trim().startsWith('100%') && cells[1].trim() === 'Done', 'partner page ' + cells.join('|'));
    const op = (await card.locator('.bar .pct').innerText()).trim();
    assert(op === '65%', 'objective ' + op);
    return `Partner program page ${cells[0].trim()} ${cells[1].trim()}; Build a partner channel ${op}`;
  },
];
