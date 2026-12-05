'use strict';
const { as, outbox, moveClock, runJob, clientLink, clientBrowser, rowText, BASE, assert } = require('./lib');
const JO = 'jo@harborstudio.example', PINE = 'office@pinedental.example';
const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% ' + name + '\n%%EOF\n') });
const REQUIRED = ['Bank statements, January to December', 'Credit card statements', 'Payroll summary', 'Vehicle mileage', 'Any new loans or leases?', 'Point-of-sale sales report', "Owner's draws"];
async function pineReminders(browser) {
  const { ctx, page } = await as(browser, 'Maya Ortiz');
  const mails = (await outbox(page)).filter((m) => m.to === PINE && m.subject.startsWith('Reminder:'));
  await page.goto(BASE + '/requests/R-0013');
  const list = (await page.getByTestId('reminder-list').locator('li').allTextContents().catch(() => []));
  const count = (await page.getByTestId('reminders-sent').textContent()).trim();
  await ctx.close();
  return { mails, list, count };
}
module.exports = [
  // 1. Changes requested -> back to in progress, client emailed; client uploads again; Sam accepts all -> completed, "All done".
  async (browser) => {
    const sam = await as(browser, 'Sam Lee');
    await sam.page.goto(BASE + '/requests/R-0011');
    await sam.page.getByTestId('item-1').getByTestId('changes-comment').fill('December is missing');
    await sam.page.getByTestId('item-1').getByTestId('request-changes').click(); await sam.page.waitForLoadState();
    assert.equal((await sam.page.locator('h1 + div [data-testid=status]').textContent()).trim(), 'In progress');
    assert.equal((await sam.page.getByTestId('item-1').getByTestId('review-comment').textContent()).trim(), 'Changes requested: December is missing');
    const maya = await as(browser, 'Maya Ortiz');
    const ask = (await outbox(maya.page)).find((m) => m.to === JO && m.subject === 'Ledger & Co asked about: Bank statements');
    assert.ok(ask && ask.body.includes('December is missing'), 'no changes email with the comment');
    // the client sees the comment and uploads again
    const link = await clientLink(browser, 'Sam Lee', 'R-0011');
    const cl = await clientBrowser(browser, link, JO);
    assert.equal((await cl.page.getByTestId('citem-1').getByTestId('staff-comment').textContent()).trim(), 'Ledger & Co: December is missing');
    await cl.page.getByLabel('Upload for Bank statements, January to December').setInputFiles(pdf('harbor-bank-december-2026.pdf'));
    await cl.page.getByTestId('citem-1').getByRole('button', { name: 'Upload', exact: true }).click(); await cl.page.waitForLoadState();
    assert.equal((await cl.page.getByTestId('citem-1').getByTestId('item-state').textContent()).trim(), 'Done');
    await cl.ctx.close();
    // Sam accepts every required item
    await sam.page.goto(BASE + '/requests/R-0011');
    for (let n = 0; n < 7; n++) {
      const btn = sam.page.getByTestId('accept').first();
      await btn.click(); await sam.page.waitForLoadState();
    }
    assert.equal((await sam.page.locator('h1 + div [data-testid=status]').textContent()).trim(), 'Completed');
    assert.equal((await sam.page.getByTestId('staff-progress').textContent()).trim(), '7 of 7 accepted (100%)');
    const done = (await outbox(maya.page)).find((m) => m.to === JO && m.subject === 'All done: Year-end 2026');
    assert.ok(done, 'no All done email');
    await sam.ctx.close(); await maya.ctx.close();
    return 'R-0011: "Request changes" on bank statements with "December is missing" → In progress; outbox to jo@harborstudio.example "Ledger & Co asked about: Bank statements" with the comment; client view shows the comment; client uploaded harbor-bank-december-2026.pdf; Sam accepted 7 required items → Completed, "7 of 7 accepted (100%)"; outbox "All done: Year-end 2026" to Jo';
  },
  // 2. Request changes without a comment is refused (in the browser and by direct request).
  async (browser) => {
    const sam = await as(browser, 'Sam Lee');
    await sam.page.goto(BASE + '/requests/R-0012');
    await sam.page.getByTestId('item-1').getByTestId('request-changes').click(); await sam.page.waitForLoadState();
    assert.equal((await sam.page.getByTestId('refused').textContent()).trim(), 'A comment is required to request changes.');
    await sam.page.goto(BASE + '/requests/R-0012');
    const action = await sam.page.getByTestId('item-1').locator('form:has([data-testid=request-changes])').getAttribute('action');
    const resp = await sam.page.request.post(BASE + action, { form: { comment: '   ' }, maxRedirects: 0 });
    assert.equal(resp.status(), 400);
    await sam.page.goto(BASE + '/requests/R-0012');
    assert.equal((await sam.page.getByTestId('item-1').getByTestId('review').textContent()).trim(), 'answered');
    assert.equal(await rowText((await sam.page.goto(BASE + '/'), sam.page), 'R-0012', 'status'), 'In progress');
    await sam.ctx.close();
    return 'Empty comment on R-0012 bank statements: page says "A comment is required to request changes."; direct POST with a blank comment → 400; item stays "answered"';
  },
  // 3. Job today: R-0013's first reminder lists all 7 required items; a second run sends nothing.
  async (browser) => {
    const maya = await as(browser, 'Maya Ortiz');
    const before = (await outbox(maya.page)).length;
    await maya.page.goto(BASE + '/');
    const first = await runJob(maya.page);
    const afterFirst = await outbox(maya.page);
    const rem = afterFirst.filter((m) => m.to === PINE && m.subject.startsWith('Reminder:'));
    assert.equal(rem.length, 1);
    assert.equal(rem[0].subject, 'Reminder: 7 items still needed for Year-end 2026');
    for (const l of REQUIRED) assert.ok(rem[0].body.includes('- ' + l), 'missing ' + l);
    assert.ok(!rem[0].body.includes('Loan or lease documents'));
    await maya.page.goto(BASE + '/');
    const second = await runJob(maya.page);
    const afterSecond = await outbox(maya.page);
    assert.equal(afterSecond.length, afterFirst.length);
    await maya.ctx.close();
    return `Run 1: "${first.trim()}"; outbox +${afterFirst.length - before} including "Reminder: 7 items still needed for Year-end 2026" to office@pinedental.example listing the 7 required items; run 2: "${second.trim()}", outbox unchanged at ${afterSecond.length}`;
  },
  // 4. Day by day to Oct 30 (and on to Nov 5): reminders exactly on Oct 15, 19, 23, 27, 28 and 30.
  async (browser) => {
    const maya = await as(browser, 'Maya Ortiz');
    const days = [];
    for (let d = 16; d <= 36; d++) { // Oct 16 .. Nov 5
      await moveClock(maya.page, { days: 1 });
      await runJob(maya.page);
    }
    await maya.ctx.close();
    const { mails, list, count } = await pineReminders(browser);
    assert.equal(mails.length, 6);
    const dates = list.map((t) => t.split(':')[0]);
    assert.deepEqual(dates, ['Oct 15', 'Oct 19', 'Oct 23', 'Oct 27', 'Oct 28', 'Oct 30']);
    assert.equal(count, '6');
    return `Clock moved one day at a time from Oct 15 to Nov 5 with the job run each day: R-0013 reminders on ${dates.join(', ')} (${mails.length} emails, "Reminders sent" ${count}); none after Oct 30`;
  },
];
