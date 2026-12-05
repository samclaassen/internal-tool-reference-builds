const { BASE, assert, click, signInAs, setClock, mainText, direct } = require('./lib');

const M_WELL = 'Leo stabilised the search indexing deploys and now owns the service end to end.';
const M_BETTER = 'Raise risks earlier in planning, and write down decisions so the team can follow them.';
const REASON = 'Across engineering, the same evidence was rated Meets expectations for other engineers.';
const ACK = 'Thanks, Marcus. I agree on raising risks earlier and will start with the Q1 plan.';

async function fillManager(page) {
  await page.locator('textarea[name="q_went_well"]').fill(M_WELL);
  await page.locator('textarea[name="q_do_better"]').fill(M_BETTER);
  await page.locator('select[name="q_quality"]').selectOption('4');
  await page.locator('select[name="q_collaboration"]').selectOption('3');
  await page.locator('select[name="q_ownership"]').selectOption('4');
  await page.locator('select[name="q_overall"]').selectOption('4');
}

async function outboxRows(page) {
  await signInAs(page, 'Hannah Cole');
  await page.goto(BASE + '/outbox');
  const rows = page.getByTestId('outbox-row');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const cells = (await rows.nth(i).locator('td').allTextContents()).map((s) => s.trim());
    out.push({ kind: cells[1], to: cells[2], subject: cells[3], status: cells[4], body: cells[5] || '' });
  }
  return out;
}

module.exports = [
  // 1. Marcus drafts; submit today refused with exact message; after Oct 22 he submits with overall 4.
  async (page) => {
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/reviews/r_h2_leo');
    await fillManager(page);
    const mgr = page.getByTestId('manager-section');
    await Promise.all([page.waitForLoadState('load'), mgr.getByRole('button', { name: 'Save draft' }).click()]);
    let t = await mainText(page);
    assert(/draft saved/i.test(t), 'draft saved: ' + t.slice(0, 200));
    await page.goto(BASE + '/reviews/r_h2_leo');
    assert((await page.locator('textarea[name="q_went_well"]').inputValue()) === M_WELL, 'draft persisted');
    await click(page, 'Submit manager review');
    const alert = (await page.getByRole('alert').first().innerText()).trim();
    assert(alert === "Leo hasn't submitted his self review. You can submit after Oct 22.", 'R4 alert: ' + alert);
    const now = await setClock(page, '2026-10-23T09:00');
    await page.goto(BASE + '/reviews/r_h2_leo');
    await fillManager(page);
    await click(page, 'Submit manager review');
    t = await mainText(page);
    assert(t.includes('Your manager review is submitted.'), 'submitted');
    const ov = (await page.getByTestId('overall-rating').innerText()).trim();
    assert(ov.includes('4, Exceeds expectations'), 'overall ' + ov);
    return `Draft saved and reloaded; submit on Oct 15 -> alert "${alert}"; clock ${now}: submitted, "${ov}"`;
  },
  // 2. Hannah calibrates 4 -> 3 with reason; Marcus emailed and sees the reason.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    await page.goto(BASE + '/cycles/c_h2_2026');
    await page.getByLabel('Calibrated rating for Leo Grant').selectOption('3');
    await page.getByLabel('Reason for calibrating Leo Grant').fill(REASON);
    await click(page, 'Calibrate Leo Grant');
    const t = await mainText(page);
    assert(t.includes("Calibrated Leo Grant's overall rating from 4 to 3"), 'calibrated notice');
    const rows = await outboxRows(page);
    const mail = rows.find((r) => r.to === 'marcus@pinecrest.example' && r.subject === "Leo Grant's overall rating was calibrated to 3");
    assert(mail && mail.body.includes(REASON), 'calibration email with reason');
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/reviews/r_h2_leo');
    const cr = await page.getByTestId('calibration-reason').innerText();
    assert(cr.includes(REASON), 'Marcus sees reason');
    return `Notice "Calibrated Leo Grant's overall rating from 4 to 3..."; outbox: "${mail.subject}" to marcus@ (${mail.status}) with the reason; Marcus's review page shows "${cr.trim().slice(0, 60)}..."`;
  },
  // 3. Before release Leo sees no part of Marcus's review, including by direct request.
  async (page) => {
    await signInAs(page, 'Leo Grant');
    await page.goto(BASE + '/reviews/r_h2_leo');
    const html = await page.content();
    for (const s of [M_WELL, M_BETTER, REASON, 'Exceeds expectations', 'Meets expectations']) assert(!html.includes(s), 'page leaks ' + s);
    const j = await page.context().request.get(BASE + '/reviews/r_h2_leo', { headers: { Accept: 'application/json' } });
    const jt = await j.text();
    for (const s of [M_WELL, M_BETTER, REASON, 'calibrat']) assert(!jt.includes(s), 'json leaks ' + s);
    const m = await direct(page, 'GET', '/reviews/r_h2_leo/manager');
    assert(!m.text.includes(M_WELL), 'manager route leaks');
    const p = await direct(page, 'POST', '/reviews/r_h2_leo/manager', { q_went_well: 'Leo writing into his own manager review here.', action: 'save' });
    assert(p.status === 403, 'Leo write manager refused ' + p.status);
    return `Leo's page and JSON (${j.status()}) contain none of Marcus's answers, ratings or calibration; GET /reviews/r_h2_leo/manager -> ${m.status} without content; POST -> ${p.status}`;
  },
  // 4. Clock Nov 12: Hannah releases; Leo emailed, sees answers and "3, Meets expectations", nothing about calibration, no peer section.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    const now = await setClock(page, '2026-11-12T09:00');
    await page.goto(BASE + '/cycles/c_h2_2026');
    await click(page, "Release Leo Grant's review");
    assert((await mainText(page)).includes("Released Leo Grant's review"), 'released notice');
    const rows = await outboxRows(page);
    const mail = rows.find((r) => r.to === 'leo@pinecrest.example' && r.subject === 'Your H2 2026 review is ready');
    assert(mail, 'release email');
    await signInAs(page, 'Leo Grant');
    await page.goto(BASE + '/reviews/r_h2_leo');
    const t = await mainText(page);
    assert(t.includes(M_WELL) && t.includes(M_BETTER), "Marcus's answers");
    const fr = (await page.getByTestId('final-rating').innerText()).trim();
    assert(fr.includes('3, Meets expectations'), 'final ' + fr);
    const html = (await page.content()).toLowerCase();
    assert(!html.includes('calibrat') && !html.includes(REASON.toLowerCase()) && !html.includes('exceeds expectations'), 'no calibration info');
    assert((await page.getByTestId('peer-feedback-shared').count()) === 0, 'no peer feedback section');
    const heads = await page.locator('main h2').allInnerTexts();
    assert(!heads.some((h) => /peer feedback/i.test(h)), 'no Peer feedback heading: ' + heads.join('|'));
    return `Clock ${now}; outbox "${mail.subject}" to leo@; Leo sees Marcus's answers and "${fr}"; no "calibrat", no reason, no 4/Exceeds; sections: ${heads.join(', ')}`;
  },
  // 5. Leo acknowledges with comment; Acknowledged; answers and rating locked incl. direct request.
  async (page) => {
    await signInAs(page, 'Leo Grant');
    await page.goto(BASE + '/reviews/r_h2_leo');
    await page.getByLabel('Comment (optional)').fill(ACK);
    await click(page, 'Acknowledge review');
    const ackT = (await page.getByTestId('acknowledged').innerText()).trim();
    assert(/Acknowledged/.test(ackT), 'acknowledged');
    assert((await page.getByTestId('acknowledgement-comment').innerText()).includes(ACK), 'comment shown');
    assert((await page.locator('main form textarea, main form select').count()) === 0, 'no editable fields');
    const tries = [];
    tries.push(['Leo self', await direct(page, 'POST', '/reviews/r_h2_leo/self', { q_went_well: 'Changing my self review after acknowledging.', action: 'save' })]);
    tries.push(['Leo ack again', await direct(page, 'POST', '/reviews/r_h2_leo/acknowledge', { comment: 'again' })]);
    await signInAs(page, 'Marcus Webb');
    tries.push(['Marcus manager', await direct(page, 'POST', '/reviews/r_h2_leo/manager', { q_went_well: 'Marcus changing his manager review afterwards.', q_overall: '5', action: 'submit' })]);
    await signInAs(page, 'Hannah Cole');
    tries.push(['Hannah calibrate', await direct(page, 'POST', '/reviews/r_h2_leo/calibrate', { calibrated_rating: '5', reason: 'Trying to change after acknowledgement.' })]);
    tries.push(['Hannah reopen', await direct(page, 'POST', '/reviews/r_h2_leo/reopen', { section: 'manager', reason: 'Trying to reopen after acknowledgement.' })]);
    for (const [n, r] of tries) assert(r.status >= 400, n + ' allowed ' + r.status);
    await page.goto(BASE + '/reviews/r_h2_leo');
    const t = await mainText(page);
    assert(t.includes(M_WELL), 'answers unchanged');
    const ov = await page.getByTestId('final-rating').innerText();
    assert(ov.includes('3, Meets expectations'), 'rating unchanged ' + ov);
    assert(t.includes(ACK), 'manager/admin sees comment');
    return `"${ackT}" with the comment; no editable fields; direct requests refused: ${tries.map(([n, r]) => n + ' ' + r.status).join(', ')}; rating still "3, Meets expectations"`;
  },
];
