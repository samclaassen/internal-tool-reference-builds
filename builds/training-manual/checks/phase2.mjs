import { assert, eq, as, myTraining, text } from './lib.mjs';

async function outbox(page, query = '') {
  await page.goto('/admin/outbox' + query);
  const rows = page.getByTestId('outbox-row');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    out.push({ to: await text(r.getByTestId('outbox-to')), subject: await text(r.getByTestId('outbox-subject')), kind: await r.getAttribute('data-kind'), status: await r.getAttribute('data-status') });
  }
  return out;
}

async function readAll(page, subjectId, steps) {
  for (let n = 1; n <= steps; n++) {
    await page.goto(`/subjects/${subjectId}?step=${n}`);
    await page.getByTestId(n < steps ? 'next-step' : 'finish').click();
    await page.waitForLoadState('load');
  }
}

async function editStep(page, subjectId, n, fn) {
  await page.goto(`/editor/${subjectId}`);
  const box = page.getByTestId(`step-body-${n}`);
  await box.fill(fn(await box.inputValue()));
  await page.getByTestId(`save-step-${n}`).click();
  await page.waitForLoadState('load');
}

async function publishVersion(page, subjectId, note, resign) {
  await page.goto(`/editor/${subjectId}`);
  await page.getByTestId('version-change-note').fill(note);
  const box = page.getByTestId('field-requires-resign');
  if (resign) await box.check(); else await box.uncheck();
  await page.getByTestId('publish-version').click();
  await page.waitForLoadState('load');
  return (await text(page.getByTestId('policy-version').first()));
}

async function sign(page, subjectId, name) {
  await page.goto(`/subjects/${subjectId}?done=1`);
  await page.getByTestId('signature-input').fill(name);
  await page.getByTestId('signature-submit').click();
  await page.waitForLoadState('load');
}

export const phase2 = [
  // 1 Dev retakes the quiz, 4 of 5
  async (browser) => {
    const { ctx, page } = await as(browser, 'dev');
    let mt = await myTraining(page);
    const before = mt.rows['Espresso basics'].row;
    await page.goto('/subjects/s_espresso/quiz');
    const picks = [2, 2, 1, 2, 3]; // Q5 wrong on purpose
    for (let q = 1; q <= 5; q++) await page.getByTestId(`quiz-option-${q}-${picks[q - 1]}`).check();
    await page.getByTestId('quiz-submit').click();
    await page.waitForLoadState('load');
    const score = await text(page.getByTestId('quiz-score'));
    const result = await text(page.getByTestId('quiz-result'));
    const count = await text(page.getByTestId('quiz-correct-count'));
    eq(score, '80%', 'score'); eq(result, 'Passed', 'result');
    assert(/4 of 5/.test(count), `count: ${count}`);
    mt = await myTraining(page);
    const after = mt.rows['Espresso basics'];
    eq(after.status, 'Completed', 'Espresso basics status');
    await page.goto('/history?type=quiz');
    const hist = page.locator('[data-testid="history-row"][data-type="quiz"]');
    const scores = [];
    for (let i = 0; i < await hist.count(); i++) scores.push(await hist.nth(i).getAttribute('data-score'));
    assert(scores.includes('60') && scores.includes('80'), `history quiz scores: ${scores}`);
    const histText = (await hist.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    await ctx.close();
    return `Before: "${before}". Dev answered 4 of 5 correctly: result page "${score}", "${result}", "${count}". My training now "${after.row}". His history lists both attempts: ${histText.join(' | ')}.`;
  },
  // 2 Ben signs Cash handling v3
  async (browser) => {
    const { ctx, page } = await as(browser, 'ben');
    let mt = await myTraining(page);
    const row = mt.rows['Cash handling policy'];
    assert(row && /Needs signature/.test(row.row), `Cash handling row: ${row && row.row}`);
    await page.goto('/subjects/s_cash?done=1');
    const ver = await text(page.getByTestId('policy-version'));
    assert(/Version 3/.test(ver), `reader version: ${ver}`);
    const readerStatus = await text(page.getByTestId('reader-status'));
    assert(/Needs signature/.test(readerStatus), `reader status: ${readerStatus}`);
    await sign(page, 's_cash', 'Ben O.');
    const err = await text(page.getByTestId('flash-error'));
    eq(err, 'Type your full name as it appears in the app: Ben Ortiz.', 'refusal message');
    const direct = await page.request.post('/subjects/s_cash/sign', { form: { typed_name: 'Ben O.' }, maxRedirects: 0 });
    mt = await myTraining(page);
    assert(/Needs signature/.test(mt.rows['Cash handling policy'].row), 'refused signature changed the status');
    await sign(page, 's_cash', 'ben ortiz');
    const st = await text(page.getByTestId('signature-status'));
    assert(/version 3/i.test(st), `signature status: ${st}`);
    mt = await myTraining(page);
    const after = mt.rows['Cash handling policy'];
    eq(after.status, 'Completed', 'Cash handling status after signing');
    await ctx.close();
    return `Ben's My training: "${row.row}"; reader shows "${ver}", "${readerStatus}". Signing "Ben O." was refused with "${err}" (a direct POST returned ${direct.status()}); signing "ben ortiz" showed "${st}" and the row became "${after.row}".`;
  },
  // 3 Food safety v3 with re-signing, Cara signs, v4 typo fix
  async (browser, shared) => {
    const a = await as(browser, 'ana');
    const before = await outbox(a.page);
    await editStep(a.page, 's_food', 3, (b) => b + ' Throw away opened milk after 3 days.');
    const v3 = await publishVersion(a.page, 's_food', 'Opened milk now kept for 3 days at most', true);
    assert(/3/.test(v3), `version after publish: ${v3}`);
    const statuses = {};
    for (const who of ['ben', 'cara', 'fay']) {
      const p = await as(browser, who);
      const mt = await myTraining(p.page);
      statuses[who] = mt.rows['Food safety policy'].status;
      await p.ctx.close();
    }
    eq(statuses, { ben: 'Needs signature', cara: 'Needs signature', fay: 'Needs signature' }, 'statuses after v3');
    const after = await outbox(a.page);
    const fresh = after.slice(0, after.length - before.length).filter((r) => /Food safety policy, version 3/.test(r.subject));
    const recipients = fresh.map((r) => r.to).sort();
    eq(recipients, ['ana@harborcoffee.example', 'ben@harborcoffee.example', 'cara@harborcoffee.example', 'dev@harborcoffee.example', 'eli@harborcoffee.example', 'fay@harborcoffee.example'], 'one re-sign email per assigned person');
    eq(after.length - before.length, 6, 'new outbox rows');
    const c = await as(browser, 'cara');
    await sign(c.page, 's_food', 'Cara Lin');
    let mt = await myTraining(c.page);
    eq(mt.rows['Food safety policy'].status, 'Completed', 'Cara after signing v3');
    await editStep(a.page, 's_food', 1, (b) => b.replace('warm water', 'warm running water'));
    const v4 = await publishVersion(a.page, 's_food', 'Typo fix', false);
    assert(/4/.test(v4), `version after typo fix: ${v4}`);
    mt = await myTraining(c.page);
    const caraRow = mt.rows['Food safety policy'];
    eq(caraRow.status, 'Completed', 'Cara after v4 typo fix');
    const after4 = await outbox(a.page);
    await c.ctx.close(); await a.ctx.close();
    return `Ana added a line to step 3 and published "${v3}" with requires re-signing: Ben, Cara and Fay show ${statuses.ben}/${statuses.cara}/${statuses.fay}; the outbox gained exactly 6 emails "${fresh[0].subject}" to ${recipients.join(', ')}. Cara signed version 3 (Completed). Ana fixed a typo in step 1 and published "${v4}" without re-signing; Cara's row: "${caraRow.row}"; no new emails (${after4.length - after.length}).`;
  },
  // 4 Cara's v2 signature shows the v2 text
  async (browser) => {
    const { ctx, page } = await as(browser, 'cara');
    await page.goto('/history?type=signature');
    const rows = page.locator('[data-testid="history-row"][data-type="signature"][data-version="2"]');
    assert(await rows.count() >= 1, 'no version 2 signature in Cara\'s history');
    await rows.first().getByTestId('history-detail').locator('a').first().click();
    await page.waitForLoadState('load');
    const ver = await text(page.getByTestId('signature-version'));
    assert(/version 2/.test(ver), `signature page version: ${ver}`);
    const body = await text(page.getByTestId('signature-text'));
    assert(/Label everything you open with the date/.test(body), 'v2 text missing');
    assert(!/Throw away opened milk/.test(body), 'signature shows the version 3 change');
    assert(!/warm running water/.test(body) && /warm water/.test(body), 'signature shows the version 4 typo fix');
    await ctx.close();
    return `Cara's history links her version 2 signature; its page shows "${ver}" and the version 2 text (step 3 ends "Label everything you open with the date.", no "Throw away opened milk" from v3, and step 1 still says "warm water", not v4's "warm running water").`;
  },
];
