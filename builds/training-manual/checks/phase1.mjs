import { assert, eq, as, myTraining, text } from './lib.mjs';

export const phase1 = [
  // 1 Eli's My training; Cash handling and Roasting safety hidden, also by direct request
  async (browser) => {
    const { ctx, page } = await as(browser, 'eli');
    const mt = await myTraining(page);
    const esp = mt.rows['Espresso basics'], open = mt.rows['Opening checklist'], food = mt.rows['Food safety policy'];
    assert(esp && open && food, `missing rows: ${JSON.stringify(mt.order)}`);
    assert(/In progress/.test(esp.row) && /33%/.test(esp.row) && /Oct 26/.test(esp.row), `Espresso basics row: ${esp.row}`);
    assert(/Oct 19/.test(open.row), `Opening checklist row: ${open.row}`);
    assert(/Oct 26/.test(food.row), `Food safety row: ${food.row}`);
    const all = (mt.order.join(' ') + ' ' + mt.open.join(' '));
    assert(!/Cash handling|Roasting safety/.test(all), `Eli sees: ${all}`);
    const body = await page.locator('body').innerText();
    assert(!/Cash handling|Roasting safety/.test(body), 'Cash handling or Roasting safety appears on My training');
    const r1 = await page.request.get('/subjects/s_cash');
    const r2 = await page.request.get('/subjects/s_roast');
    const t1 = await r1.text(), t2 = await r2.text();
    assert(r1.status() >= 400 && r2.status() >= 400, `direct requests returned ${r1.status()} and ${r2.status()}`);
    assert(!/Cash handling policy/.test(t1.replace(/<title>.*<\/title>/, '')) || r1.status() === 404, 'Cash handling content leaked');
    assert(!/Fire safety/.test(t2) && !/Fire safety/.test(t1), 'Roasting safety step text leaked');
    await ctx.close();
    return `Eli's My training: ${esp.row}; ${open.row}; ${food.row}. No Cash handling or Roasting safety on the page; GET /subjects/s_cash returned ${r1.status()} and /subjects/s_roast ${r2.status()} with no subject content.`;
  },
  // 2 Eli reads steps 3 to 6
  async (browser) => {
    const { ctx, page } = await as(browser, 'eli');
    await page.goto('/');
    await page.getByTestId('open-espresso-basics').click();
    await page.waitForLoadState('load');
    const startCounter = await text(page.getByTestId('step-counter'));
    assert(/^Step 3 of 6/.test(startCounter), `reader opened at: ${startCounter}`);
    const seen = [];
    for (let n = 3; n <= 6; n++) {
      seen.push(await text(page.getByTestId('step-title')));
      const btn = n < 6 ? page.getByTestId('next-step') : page.getByTestId('finish');
      await btn.click();
      await page.waitForLoadState('load');
    }
    const pct = await text(page.getByTestId('reader-percent'));
    eq(pct, '100%', 'reader percent after step 6');
    const mt = await myTraining(page);
    const esp = mt.rows['Espresso basics'];
    eq(esp.percent, 100, 'My training percent');
    assert(/100%/.test(esp.row), `row: ${esp.row}`);
    await ctx.close();
    return `Eli opened Espresso basics (reader at "${startCounter}"), clicked Next through ${seen.join(', ')} and Finish; the reader shows ${pct} read and My training shows "${esp.row}".`;
  },
  // 3 Ana gives Dev the Roaster role
  async (browser) => {
    const a = await as(browser, 'ana');
    await a.page.goto('/admin/people');
    await a.page.getByTestId('edit-person-dev-shah').click();
    await a.page.waitForLoadState('load');
    await a.page.getByTestId('person-role-roaster').check();
    await a.page.getByTestId('save-person').click();
    await a.page.waitForLoadState('load');
    await a.page.goto('/admin/people');
    const roles = await text(a.page.getByTestId('person-roles-dev-shah'));
    assert(/Roaster/.test(roles), `Dev's roles: ${roles}`);
    await a.ctx.close();
    const d = await as(browser, 'dev');
    const mt = await myTraining(d.page);
    const rs = mt.rows['Roasting safety'];
    assert(rs, `Dev's training: ${mt.order.join(', ')}`);
    eq(rs.dueAttr, '2026-10-29', 'Roasting safety due date (today Oct 15 + 14)');
    assert(/Oct 29/.test(rs.row), `row: ${rs.row}`);
    await d.ctx.close();
    return `Ana ticked Roaster on Dev Shah's person page and saved (roles now "${roles}"). Signed in as Dev, My training shows "${rs.row}" (due 2026-10-29 = Oct 15 + 14 days).`;
  },
  // 4 Ben edits Opening checklist but not Food safety
  async (browser) => {
    const { ctx, page } = await as(browser, 'ben');
    await page.goto('/editor');
    const list = await page.locator('[data-testid^="subject-row-"]').allInnerTexts();
    const r = await page.goto('/editor/s_opening');
    eq(r.status(), 200, 'Opening checklist editor status');
    await page.getByTestId('step-body-1').fill((await page.getByTestId('step-body-1').inputValue()) + '\n\nCheck the grinder hopper is full.');
    await page.getByTestId('step-body-1').locator('xpath=ancestor::form').locator('button[type=submit], button:not([type])').first().click();
    await page.waitForLoadState('load');
    const saved = await page.getByTestId('step-body-1').inputValue();
    assert(/grinder hopper is full/.test(saved), 'edit to the Opening checklist was not saved');
    const r2 = await page.goto('/editor/s_food');
    const s2 = r2.status();
    assert(s2 === 403 || s2 === 404, `Food safety editor returned ${s2}`);
    assert(await page.getByTestId('field-title').count() === 0, 'Food safety edit form shown to Ben');
    const d = await page.request.post('/editor/s_food/details', { form: { title: 'Food safety policy (edited by Ben)', due_days: '14', verify_every_days: '180' } });
    const ds = d.status();
    assert(ds === 403 || ds === 404, `direct POST returned ${ds}`);
    const a = await as(browser, 'ana');
    await a.page.goto('/editor/s_food');
    const title = await a.page.getByTestId('field-title').inputValue();
    eq(title, 'Food safety policy', 'Food safety title after Ben\'s request');
    await a.ctx.close();
    await ctx.close();
    return `Ben's subject list: ${list.map((t) => t.split('\n')[0].trim()).join('; ')}. He edited step 1 of the Opening checklist and the change saved. GET /editor/s_food returned ${s2} with no form; a direct POST /editor/s_food/details was refused with ${ds}, and the title is still "${title}".`;
  },
];
