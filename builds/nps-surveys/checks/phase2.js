'use strict';
// Opens a link from Ana's survey email in the outbox.
async function anaLink(H, page, label) {
  await H.signInAs('Grace Kim');
  await H.go('/outbox?kind=survey&to=ana%40acmebooks.example');
  await page.locator('[data-testid="outbox-row"][data-to="ana@acmebooks.example"] a').first().click();
  const body = await page.getByTestId('email-body').textContent();
  const re = label === 'unsubscribe' ? /Unsubscribe: (\S+)/ : new RegExp(`^${label}: (\\S+)$`, 'm');
  const m = body.match(re); if (!m) throw new Error('link not found in Ana\'s email: ' + label);
  return m[1];
}
async function anaResponse(H, page) {
  await H.signInAs('Grace Kim'); await H.go('/responses');
  const row = await H.responsesRow('ana@acmebooks.example');
  return { score: (await row.getByTestId('score').textContent()).trim(), category: (await row.getByTestId('category').textContent()).trim(), count: await page.locator('[data-testid="response-row"][data-contact="ana@acmebooks.example"]').count() };
}
module.exports = { anaLink, anaResponse };
module.exports.checks = [
  // P2.1 send preview
  async (H, page) => {
    await H.signInAs('Grace Kim'); await H.go('/send');
    const rows = page.getByTestId('due-row'); const n = await rows.count();
    const emails = await rows.evaluateAll((els) => els.map((e) => e.dataset.email));
    H.assert.ok(emails.includes('ana@acmebooks.example'), 'Ana listed');
    for (const e of ['ben@bluebird.example', 'cara@pinelabs.example', 'dev@tallyco.example']) H.assert.ok(!emails.includes(e), e + ' must not be listed');
    H.assert.ok(n <= 100 && n > 0, 'at most 100 rows');
    const sum = await H.text('due-summary');
    return `Send preview as Grace: "${sum}"; ${n} rows listed, Ana Lopez at #${emails.indexOf('ana@acmebooks.example') + 1}; Ben Cole, Cara Diaz and dev@tallyco.example not listed`;
  },
  // P2.2 held, idempotent
  async (H, page) => {
    await H.go('/settings'); H.assert.equal(await page.getByTestId('set-sending').isChecked(), false);
    await H.go('/send'); await page.getByTestId('run-job').click(); await page.waitForLoadState();
    const flash1 = await H.text('flash');
    await H.go('/outbox?kind=survey'); const c1 = await H.text('outbox-count');
    const statuses = await page.getByTestId('outbox-status').evaluateAll((els) => [...new Set(els.map((e) => e.textContent.trim()))]);
    H.assert.equal(c1, '100 emails'); H.assert.deepEqual(statuses, ['held']);
    await H.go('/send'); await page.getByTestId('run-job').click(); await page.waitForLoadState();
    const flash2 = await H.text('flash');
    await H.go('/outbox?kind=survey'); const c2 = await H.text('outbox-count');
    H.assert.equal(c2, '100 emails');
    return `Switch off. Run 1: "${flash1.slice(0, 110)}" → outbox ${c1}, all held. Run 2 same day: "${flash2.slice(0, 70)}" → outbox still ${c2}`;
  },
  // P2.3 score 6 then 8 an hour later
  async (H, page) => {
    const six = await anaLink(H, page, '6'); const eight = six.replace(/\/6$/, '/8');
    await page.goto(six);
    H.assert.equal((await page.getByTestId('your-score').textContent()).trim(), '6');
    const q = (await page.getByTestId('follow-up-question').textContent()).trim();
    H.assert.equal(q, "What's the main reason for your score?");
    await H.go('/send'); // back to the app for the dev clock
    let a = await anaResponse(H, page); H.assert.equal(a.score, '6'); H.assert.equal(a.category, 'detractor');
    await H.moveClock(1);
    await page.goto(eight); H.assert.equal((await page.getByTestId('your-score').textContent()).trim(), '8');
    a = await anaResponse(H, page); H.assert.equal(a.score, '8'); H.assert.equal(a.category, 'passive'); H.assert.equal(a.count, 1);
    return `Opened ${six.replace(/\/s\/[^/]+/, '/s/<token>')}: comment page asks "${q}", response 6 detractor; clock +1 h, opened the 8 link: one response, 8 passive`;
  },
  // P2.4 25 hours later
  async (H, page) => {
    await H.go('/send'); await H.moveClock(24);
    const three = (await anaLink(H, page, '3'));
    await page.goto(three);
    const t = (await page.getByTestId('already').textContent()).trim();
    H.assert.equal(t, 'Thanks, we already have your answer.');
    const ten = three.replace(/\/3$/, '/10'); await page.goto(ten);
    H.assert.equal((await page.getByTestId('already').textContent()).trim(), 'Thanks, we already have your answer.');
    const a = await anaResponse(H, page); H.assert.equal(a.score, '8');
    return `Clock +24 h (25 h after first click): the 3 and 10 links show "${t}"; Responses still shows Ana 8 (${a.category})`;
  },
  // P2.5 unsubscribe then +100 days
  async (H, page) => {
    const u = await anaLink(H, page, 'unsubscribe');
    await page.goto(u); H.assert.match(await page.getByTestId('unsubscribed').textContent(), /unsubscribed/);
    await H.signInAs('Grace Kim'); await H.go('/contacts?q=ana%40acmebooks');
    const st = (await page.locator('[data-testid="contact-row"][data-email="ana@acmebooks.example"] [data-testid="contact-status"]').textContent()).trim();
    H.assert.equal(st, 'Unsubscribed');
    await H.go('/send'); await H.moveClock(2400);
    await H.go('/send');
    const emails = await page.getByTestId('due-row').evaluateAll((els) => els.map((e) => e.dataset.email));
    H.assert.ok(!emails.includes('ana@acmebooks.example'));
    H.assert.ok(emails.length > 0 && emails.length <= 100);
    const sum = await H.text('due-summary');
    return `Unsubscribe link → "You're unsubscribed."; Contacts shows Ana ${st}; clock +100 days: preview "${sum}", Ana not listed`;
  },
];
