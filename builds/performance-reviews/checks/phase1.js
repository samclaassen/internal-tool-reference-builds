const { BASE, assert, click, signInAs, mainText, direct } = require('./lib');

const LEO_DRAFT = 'I took over the search indexing service';

module.exports = [
  // 1. Hannah: H2 2026 has seven reviews; Nate and Dan have none.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    await page.goto(BASE + '/cycles');
    await Promise.all([page.waitForLoadState('load'), page.getByRole('link', { name: /H2 2026/ }).first().click()]);
    const rows = page.locator('tr[data-testid^="review-row-"]');
    const n = await rows.count();
    const names = (await rows.locator('td:first-child').allInnerTexts()).map((s) => s.trim());
    assert(n === 7, 'seven reviews, got ' + n);
    assert(!names.includes('Nate Bell') && !names.includes('Dan Price'), 'no Nate/Dan: ' + names.join(', '));
    const t = await mainText(page);
    assert(/Reviews\s*\(\s*7\s*\)/.test(t), 'Reviews (7) heading');
    return `H2 2026 dashboard lists 7 reviews: ${names.join(', ')}; no row for Nate Bell or Dan Price`;
  },
  // 2. Marcus sees Ivy's submitted self review; Leo's says not submitted, no draft answers.
  async (page) => {
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/');
    await Promise.all([page.waitForLoadState('load'), page.getByRole('link', { name: "Open Ivy Tan's review" }).click()]);
    let t = await mainText(page);
    assert(t.includes('I shipped the new billing export'), "Ivy's self answer visible");
    assert(/Submitted/.test(t), 'submitted');
    await page.goto(BASE + '/');
    await Promise.all([page.waitForLoadState('load'), page.getByRole('link', { name: "Open Leo Grant's review" }).click()]);
    t = await mainText(page);
    assert(t.includes("Leo hasn't submitted his self review yet."), 'not-submitted message');
    assert(!t.includes(LEO_DRAFT), 'no draft text');
    const html = await page.content();
    assert(!html.includes(LEO_DRAFT), 'draft text not in HTML');
    return `Ivy's self review shown ("I shipped the new billing export..."); Leo's review shows "Leo hasn't submitted his self review yet." and the draft text is absent from the page HTML`;
  },
  // 3. Kai refused on Ivy's review: on screen and direct request.
  async (page) => {
    await signInAs(page, 'Kai Moore');
    const resp = await page.goto(BASE + '/reviews/r_h2_ivy');
    const t = await mainText(page);
    assert(resp.status() === 403, 'screen 403, got ' + resp.status());
    assert(/neither Ivy Tan's manager nor an admin/.test(t), 'refusal message');
    assert(!t.includes('I shipped the new billing export'), 'no content');
    const d = await direct(page, 'POST', '/reviews/r_h2_ivy/self', { q_went_well: 'Kai trying to write into Ivy review text', action: 'save' });
    const g = await direct(page, 'GET', '/reviews/r_h2_ivy?format=json');
    assert(d.status === 403 && g.status === 403, `direct requests refused ${d.status} ${g.status}`);
    assert(!g.text.includes('I shipped the new billing export'), 'direct GET leaks nothing');
    return `Page: HTTP 403 "You can't open this review: you are neither Ivy Tan's manager nor an admin."; direct POST to /reviews/r_h2_ivy/self -> ${d.status}; direct GET -> ${g.status} with no answers`;
  },
  // 4. Leo: empty required answer refused; complete -> submits, read-only, Marcus can read.
  async (page) => {
    await signInAs(page, 'Leo Grant');
    await page.goto(BASE + '/reviews/r_h2_leo');
    await page.locator('textarea[name="q_do_better"]').fill('');
    await page.locator('select[name="q_collaboration"]').selectOption('3');
    await page.locator('select[name="q_ownership"]').selectOption('4');
    await click(page, 'Submit self review');
    let t = await mainText(page);
    assert(/not submitted/i.test(await page.getByRole('alert').first().innerText()), 'refused alert');
    assert(t.includes('is required'), 'required message');
    const db = await direct(page, 'GET', '/reviews/r_h2_leo');
    assert(/Status: Draft/.test(db.text), 'still draft');
    await page.locator('textarea[name="q_do_better"]').fill('I want to ask for code review earlier and split large changes into smaller pull requests.');
    await page.locator('select[name="q_collaboration"]').selectOption('3');
    await page.locator('select[name="q_ownership"]').selectOption('4');
    await click(page, 'Submit self review');
    t = await mainText(page);
    assert(t.includes('Your self review is submitted.'), 'submitted notice');
    assert((await page.locator('textarea[name="q_do_better"]').count()) === 0, 'form gone (read-only)');
    assert((await page.getByRole('button', { name: 'Submit self review' }).count()) === 0, 'no submit button');
    const edit = await direct(page, 'POST', '/reviews/r_h2_leo/self', { q_went_well: 'Changing my answer after submitting it.', action: 'save' });
    assert(edit.status === 403, 'edit after submit refused ' + edit.status);
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/reviews/r_h2_leo');
    t = await mainText(page);
    assert(t.includes('split large changes into smaller pull requests'), 'Marcus reads it');
    assert(!t.includes("hasn't submitted"), 'no longer not-submitted');
    return `Empty "What would you like to do better next half?" -> alert "Your self review was not submitted." and still Draft; completed -> "Your self review is submitted.", form removed, direct edit -> ${edit.status}; Marcus now reads Leo's answers`;
  },
];
