const path = require('path');
const L = require('./lib');
const { BASE, tid, assert } = L;

const AUDIT_ALL_YES = {
  'fs-entrance': 'yes', 'fs-windows': 'na', 'fs-prices': 'yes', 'fs-shelves': 'yes', 'fs-signage': 'yes', 'fs-floors': 'yes', 'fs-checkout': 'yes', 'fs-uniform': 'yes',
};

async function auditQuestionIds(page, number) {
  const r = await page.request.get(`${BASE}/inspections/${number}`, { headers: { Accept: 'application/json' } });
  const j = await r.json();
  return j.template.sections.map((s) => s.questions.map((q) => ({ id: q.id, kind: q.kind, text: q.text })));
}

// Start a Monthly store audit at a site through the Start inspection form; returns its number.
async function startByHand(page, templateLabel, siteLabel) {
  await page.goto(BASE + '/');
  await tid(page, 'start-template').selectOption({ label: templateLabel });
  await tid(page, 'start-site').selectOption({ label: siteLabel });
  await Promise.all([page.waitForURL(/\/inspections\/I-\d+/), tid(page, 'start-button').click()]);
  return page.url().match(/(I-\d+)/)[1];
}

// Build an answer map: all yes / rating 5, with overrides.
async function answersFor(page, number, overrides) {
  const secs = await auditQuestionIds(page, number);
  const out = {};
  for (const sec of secs) for (const q of sec) {
    if (q.kind === 'yes_no') out[q.id] = 'yes';
    else if (q.kind === 'rating') out[q.id] = '5';
    else if (q.kind === 'number') out[q.id] = { value: 3 };
  }
  return Object.assign(out, overrides);
}

module.exports = {
  startByHand, answersFor,
  checks: [
    {
      text: "I-0042's report shows 89% with Fire exit clear and Stockroom tidy listed first as failed.",
      async run(page) {
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/inspections/I-0042/report');
        const score = (await tid(page, 'report-score').innerText()).trim();
        assert(score === '89%', 'score is ' + score);
        const failed = tid(page, 'failed-answers');
        const failedIds = await failed.locator('[data-testid^="report-failed-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
        assert(failedIds.length === 2 && failedIds.includes('report-failed-sf-fire-exit') && failedIds.includes('report-failed-sr-tidy'), 'failed list ' + failedIds);
        const ftext = await failed.innerText();
        assert(ftext.includes('Fire exit clear') && ftext.includes('Stockroom tidy'), 'failed text missing names');
        // failed answers come before every other answer on the page
        const order = await page.evaluate(() => {
          const f = document.querySelector('[data-testid="failed-answers"]');
          const o = document.querySelector('[data-testid="other-answers"]');
          return !!(f && o && (f.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING));
        });
        assert(order, 'failed answers are not listed before the others');
        const firstAnswer = await page.locator('[data-testid^="report-failed-"], [data-testid^="report-answer-"]').first().getAttribute('data-testid');
        assert(firstAnswer.startsWith('report-failed-'), 'first answer on report is ' + firstAnswer);
        return `Dana opens /inspections/I-0042/report: score "89%"; the failed-answers block comes first and holds exactly Fire exit clear (No, with A-0031) and Stockroom tidy (2 of 5, with A-0032); all other answers follow.`;
      },
    },
    {
      text: 'Signed in as Sam, completing a Monthly store audit at Harbor with Fire exit clear answered No and no photo is refused; with a photo it completes, and the score excludes questions marked not applicable.',
      async run(page) {
        await L.signInAs(page, 'sam');
        const n = await startByHand(page, 'Monthly store audit (v3)', 'Harbor');
        const answers = await answersFor(page, n, { 'fs-windows': 'na', 'sr-damaged': 'na', 'sf-fire-exit': 'no' });
        await L.answerInspection(page, n, answers);
        await L.sign(page, n, 'Sam Patel');
        await Promise.all([page.waitForLoadState('load'), tid(page, 'complete-button').click()]);
        await page.waitForLoadState('load');
        const errBox = tid(page, 'completion-errors');
        assert(await errBox.count() === 1, 'no completion error shown');
        const errText = await errBox.innerText();
        assert(/photo/i.test(errText) && /fire exit/i.test(errText), 'error does not mention the photo: ' + errText);
        assert((await tid(page, 'inspection-status').innerText()).includes('In progress'), 'status changed after refusal');
        // direct request is refused too
        const direct = await page.request.post(`${BASE}/inspections/${n}/complete`, { headers: { Accept: 'application/json', Origin: BASE }, form: {} });
        assert(direct.status() >= 400 && direct.status() < 500, 'direct complete status ' + direct.status());
        // add the photo, then complete
        await L.uploadPhoto(page, n, 2, 'sf-fire-exit', path.join(L.FIX, 'fire-exit.jpg'));
        await page.goto(`${BASE}/inspections/${n}?s=3`);
        await Promise.all([page.waitForURL(/\/report/), tid(page, 'complete-button').click()]);
        const score = (await tid(page, 'report-score').innerText()).trim();
        const status = (await tid(page, 'report-status').innerText()).trim();
        assert(status === 'Completed', 'status ' + status);
        // 20 scorable questions, 2 not applicable -> 18 possible, 17 earned -> 94%
        assert(score === '94%', 'score ' + score + ' (expected 17/18 = 94%)');
        const naCount = await page.locator('[data-testid^="report-value-"]', { hasText: 'Not applicable' }).count();
        assert(naCount === 2, 'N/A shown ' + naCount);
        return `Sam started ${n} (Monthly store audit, Harbor), answered Fire exit clear No, marked 2 questions N/A and signed; Complete was refused with "${errText.split('\n').slice(1).join(' ').trim()}" (direct POST ${direct.status()}). After uploading a photo it completed with score ${score} = 17 of 18 scorable points (20 minus 2 not applicable).`;
      },
    },
    {
      text: 'Publishing a change to "Monthly store audit" creates version 4, and I-0042 still shows version 3\'s questions.',
      async run(page) {
        await L.signInAs(page, 'dana');
        await page.goto(BASE + '/templates/t_audit');
        await Promise.all([page.waitForURL(/draft/), tid(page, 'edit-template').click()]);
        const oldText = await tid(page, 'question-text-0-0').inputValue();
        const newText = 'Entrance clean, lit and unobstructed';
        await tid(page, 'question-text-0-0').fill(newText);
        await Promise.all([page.waitForLoadState('load'), tid(page, 'publish-draft').click()]);
        await page.goto(BASE + '/templates/t_audit');
        const cur = (await tid(page, 'template-current-version').innerText()).trim();
        assert(cur === '4', 'current version ' + cur);
        assert((await tid(page, 'version-status-4').innerText()).includes('Published'), 'v4 not published');
        assert((await tid(page, 'version-status-3').innerText()).includes('Archived'), 'v3 not archived');
        await page.goto(BASE + '/inspections/I-0042/report');
        const ver = (await tid(page, 'report-version').innerText()).trim();
        assert(ver === 'Version 3', 'report version ' + ver);
        const body = await page.locator('main').innerText();
        assert(body.includes(oldText) && !body.includes(newText), 'I-0042 shows the new question text');
        return `Dana edited question 1 ("${oldText}" -> "${newText}") and published: Templates shows current version 4 (Published), version 3 Archived. I-0042's report still says "Version 3" and shows "${oldText}".`;
      },
    },
    {
      text: "Signed in as Sam, Hilltop's inspections are not visible, and a direct request for one is refused.",
      async run(page) {
        await L.signInAs(page, 'sam');
        await page.goto(BASE + '/inspections');
        const hill = await page.locator('[data-site="s_hilltop"]').count();
        const rows = await page.locator('[data-testid^="inspection-row-"]').count();
        assert(rows > 0 && hill === 0, `rows ${rows}, hilltop ${hill}`);
        const text = await tid(page, 'inspections-table').innerText();
        assert(!text.includes('Hilltop'), 'Hilltop appears in the list');
        const siteOpts = await tid(page, 'filter-site').locator('option').allInnerTexts();
        assert(!siteOpts.join(',').includes('Hilltop'), 'Hilltop is in the site filter');
        const r1 = await page.request.get(`${BASE}/inspections/I-0041`, { maxRedirects: 0 });
        const r2 = await page.request.get(`${BASE}/inspections/I-0041/report`, { maxRedirects: 0 });
        assert(r1.status() === 403 && r2.status() === 403, `direct ${r1.status()} ${r2.status()}`);
        const t = await r2.text();
        assert(!t.includes('Front of store'), 'refusal leaks the report');
        return `Sam's inspection list has ${rows} rows and none at Hilltop (site filter offers no Hilltop); GET /inspections/I-0041 (Hilltop's October audit) -> ${r1.status()}, its report -> ${r2.status()}.`;
      },
    },
  ],
};
