const { BASE, assert, signInAs, bodyText, objCard, krRow } = require('./lib');

async function addKr(page, { title, owner = 'Nora Quinn', metric = 'Number', unit = '', direction, start, target }) {
  const form = page.locator('form[action$="/key-results"]');
  await form.getByLabel('Key result title').fill(title);
  await form.getByLabel('Key result owner').selectOption({ label: owner });
  await form.getByLabel('Metric').selectOption({ label: metric });
  if (unit) await form.getByLabel(/^Unit/).fill(unit);
  if (direction) await form.getByLabel('Direction').selectOption({ label: direction });
  if (start !== undefined) await form.getByLabel('Start value').fill(String(start));
  if (target !== undefined) await form.getByLabel('Target value').fill(String(target));
  await form.getByRole('button', { name: 'Add key result' }).click();
  await page.waitForLoadState('load');
}

module.exports = [
  // 1
  async (page) => {
    await signInAs(page, 'Nora Quinn');
    await page.goto(BASE + '/');
    const t = await bodyText(page);
    assert(t.includes('Q4 2026'), 'Q4 2026 shown');
    assert((await page.locator('#elapsed').innerText()).trim() === 'Day 15 of 92', 'Day 15 of 92');
    const ev = [];
    for (const [title, pct, krs] of [
      ['Grow revenue from self-serve customers', '14%', ['Increase trial-to-paid conversion from 8% to 12%', 'Grow self-serve MRR from $40,000 to $55,000']],
      ['Keep customers longer', '35%', ['Reduce monthly logo churn from 3.0% to 2.0%', 'Raise NPS from 32 to 40']],
    ]) {
      const card = objCard(page, title);
      assert((await card.count()) === 1, title + ' card');
      const p = (await card.locator('.bar .pct').innerText()).trim();
      assert(p === pct, `${title} ${p} == ${pct}`);
      const rows = card.locator('tbody tr');
      assert((await rows.count()) === 2, title + ' has 2 KRs');
      for (const k of krs) assert((await krRow(card, k).count()) === 1, 'KR ' + k);
      ev.push(`${title} ${p} with 2 key results`);
    }
    return 'Day 15 of 92; ' + ev.join('; ');
  },
  // 2
  async (page) => {
    await page.goto(BASE + '/');
    const ev = [];
    for (const [title, pct, sup] of [
      ['Build a partner channel', '15%', 'Grow revenue from self-serve customers'],
      ['Make the trial easier to start', '70%', 'Grow revenue from self-serve customers'],
      ['Answer customers faster', '69%', 'Keep customers longer'],
    ]) {
      const card = objCard(page, title);
      const p = (await card.locator('.bar .pct').innerText()).trim();
      assert(p === pct, `${title} ${p} == ${pct}`);
      const meta = await card.locator('.meta').first().innerText();
      assert(meta.includes('Supports: ' + sup), `${title} supports ${sup}`);
      ev.push(`${title} ${p}, supports ${sup}`);
    }
    return ev.join('; ');
  },
  // 3
  async (page) => {
    await page.goto(BASE + '/');
    const row = async (obj, kr) => {
      const r = krRow(objCard(page, obj), kr);
      const cells = await r.locator('td').allInnerTexts();
      return { progress: cells[0].trim(), pace: cells[1].trim() };
    };
    const a = await row('Answer customers faster', 'Reduce median first response time');
    assert(a.progress.startsWith('38%') && a.pace === 'Ahead', 'first response ' + JSON.stringify(a));
    const b = await row('Grow revenue from self-serve customers', 'Grow self-serve MRR');
    assert(b.progress.startsWith('3%') && b.pace === 'Behind', 'MRR ' + JSON.stringify(b));
    const c = await row('Answer customers faster', 'Publish 20 help articles');
    assert(c.pace === 'Done', 'help articles ' + JSON.stringify(c));
    const d = await row('Build a partner channel', 'Launch the partner program page');
    assert(!/Ahead|Behind|On pace|Done/.test(d.pace), 'partner page no pace ' + JSON.stringify(d));
    return `First response ${a.progress} ${a.pace}; MRR ${b.progress} ${b.pace}; help articles ${c.progress} ${c.pace}; partner page ${d.progress}, pace cell "${d.pace}"`;
  },
  // 4
  async (page) => {
    await signInAs(page, 'Mia Chen');
    await page.goto(BASE + '/');
    for (const t of ['Grow revenue from self-serve customers', 'Keep customers longer', 'Make the trial easier to start']) {
      const n = await objCard(page, t).getByRole('link', { name: /Edit/ }).count();
      assert(n === 0, 'Mia sees no edit on ' + t);
    }
    assert((await page.getByRole('link', { name: 'New company objective' }).count()) === 0, 'no new company objective for Mia');
    const ui = await page.goto(BASE + '/objectives/obj_revenue/edit');
    assert(ui.status() === 403, 'edit page refused for Mia: ' + ui.status());
    const r1 = await page.request.post(BASE + '/objectives/obj_revenue', { form: { title: 'Hacked by Mia', description: '', owner_id: 'person_mia' }, maxRedirects: 0 });
    const r2 = await page.request.post(BASE + '/objectives/obj_trial', { form: { title: 'Hacked by Mia', description: '', owner_id: 'person_mia' }, maxRedirects: 0 });
    const r3 = await page.request.post(BASE + '/key-results/kr_trial_1', { form: { title: 'Hacked', owner_id: 'person_mia', metric: 'number', unit: 'minutes', direction: 'decrease', start: '20', target: '5' }, maxRedirects: 0 });
    assert(r1.status() === 403 && r2.status() === 403 && r3.status() === 403, `direct requests ${r1.status()} ${r2.status()} ${r3.status()}`);
    await page.goto(BASE + '/');
    assert(!(await bodyText(page)).includes('Hacked'), 'nothing changed');
    await signInAs(page, 'Nora Quinn');
    await page.goto(BASE + '/');
    await objCard(page, 'Keep customers longer').getByRole('link', { name: /Edit objective/ }).click();
    await page.getByLabel('Description (optional)').fill('Retention first: churn and NPS.');
    await page.getByRole('button', { name: 'Save objective' }).click();
    await page.waitForLoadState('load');
    await page.goto(BASE + '/objectives/obj_retention/edit');
    const desc = await page.getByLabel('Description (optional)').inputValue();
    assert(desc === 'Retention first: churn and NPS.', 'Nora edit saved');
    await page.goto(BASE + '/objectives/obj_trial/edit');
    assert((await page.getByLabel('Objective title').count()) === 1, 'Nora can open Product objective');
    return `Mia: no Edit controls on company or Product objectives; edit page 403; direct POSTs ${r1.status()}, ${r2.status()}, ${r3.status()}; Nora saved a description on "Keep customers longer"`;
  },
  // 5
  async (page) => {
    await signInAs(page, 'Nora Quinn');
    await page.goto(BASE + '/objectives/obj_revenue/edit');
    for (let i = 3; i <= 5; i++) {
      await addKr(page, { title: `Extra key result ${i}`, unit: 'deals', start: 0, target: 10 });
      await page.goto(BASE + '/objectives/obj_revenue/edit');
    }
    assert((await page.locator('.meta').first().innerText()).includes('5 of 5 key results'), '5 of 5');
    await addKr(page, { title: 'Sixth key result', unit: 'deals', start: 0, target: 10 });
    const e1 = await page.locator('.errors').first().innerText();
    await page.goto(BASE + '/');
    assert((await objCard(page, 'Grow revenue from self-serve customers').locator('tbody tr').count()) === 5, 'still 5');
    assert(!(await bodyText(page)).includes('Sixth key result'), 'sixth not saved');
    await page.goto(BASE + '/objectives/obj_retention/edit');
    await addKr(page, { title: 'Same start and target', unit: 'deals', start: 5, target: 5 });
    const e2 = await page.locator('.errors').first().innerText();
    await page.goto(BASE + '/objectives/obj_retention/edit');
    await addKr(page, { title: 'Lower is better but target above start', metric: 'Percent', direction: 'Lower is better (decrease)', start: 3, target: 4 });
    const e3 = await page.locator('.errors').first().innerText();
    assert(e3.includes('For lower is better, the target must be below the start.'), 'direction message: ' + e3);
    await page.goto(BASE + '/');
    const t = await bodyText(page);
    assert(!t.includes('Same start and target') && !t.includes('Lower is better but target above start'), 'not saved');
    const s = await page.request.post(BASE + '/objectives/obj_retention/key-results', { form: { title: 'Direct same', owner_id: 'person_nora', metric: 'number', unit: 'x', direction: 'increase', start: '5', target: '5' }, maxRedirects: 0 });
    assert(s.status() >= 400, 'direct same refused ' + s.status());
    const clean = (x) => x.replace(/\s+/g, ' ').trim();
    return `Sixth: "${clean(e1)}"; equal: "${clean(e2)}"; direction: "${clean(e3)}"; direct request ${s.status()}`;
  },
];
