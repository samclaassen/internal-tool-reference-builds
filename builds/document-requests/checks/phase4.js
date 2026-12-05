'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { as, outbox, moveClock, runJob, BASE, assert } = require('./lib');
module.exports = [
  // 1. Zip of R-0012's accepted files: one folder per accepted file item.
  async (browser) => {
    const { ctx, page } = await as(browser, 'Sam Lee');
    await page.goto(BASE + '/requests/R-0012');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
    const file = path.join(os.tmpdir(), 'dr-r0012.zip');
    await dl.saveAs(file);
    await ctx.close();
    const names = execFileSync('unzip', ['-Z1', file]).toString().trim().split('\n');
    execFileSync('unzip', ['-tq', file]);
    const folders = names.filter((n) => n.endsWith('/'));
    assert.deepEqual(folders, ['02 Credit card statements/', '03 Payroll summary/']);
    assert.deepEqual(names.filter((n) => !n.endsWith('/')), ['02 Credit card statements/bluebird-credit-card-2026.pdf', '03 Payroll summary/bluebird-payroll-summary-2026.pdf']);
    return `${dl.suggestedFilename()}: ${names.join(' | ')} (unzip -t OK); accepted file items on R-0012 are credit card statements and payroll summary (mileage, also accepted, is a text answer)`;
  },
  // 2. Retention warning on Oct 15; deletion on Oct 22 with answers and history kept.
  async (browser) => {
    const maya = await as(browser, 'Maya Ortiz');
    await runJob(maya.page);
    const warn = (await outbox(maya.page)).filter((m) => m.to === 'sam@ledgerco.example' && m.subject.startsWith('Files for R-0009'));
    assert.equal(warn.length, 1);
    assert.equal(warn[0].subject, 'Files for R-0009 will be deleted on Oct 22');
    const sam = await as(browser, 'Sam Lee');
    await sam.page.goto(BASE + '/requests/R-0009');
    const fileHref = await sam.page.getByTestId('item-1').locator('a[href^="/files/"]').first().getAttribute('href');
    let filesOct21 = 0;
    for (let day = 16; day <= 22; day++) {
      await maya.page.goto(BASE + '/');
      await moveClock(maya.page, { days: 1 });
      await runJob(maya.page);
      if (day === 21) { await sam.page.goto(BASE + '/requests/R-0009'); filesOct21 = await sam.page.getByTestId('item-1').locator('a[href^="/files/"]').count(); }
    }
    assert.equal(filesOct21, 4);
    await sam.page.goto(BASE + '/requests/R-0009');
    assert.equal(await sam.page.getByTestId('item-1').locator('a[href^="/files/"]').count(), 0);
    assert.match(await sam.page.getByTestId('item-1').textContent(), /4 file\(s\) deleted under retention/);
    assert.equal((await sam.page.getByTestId('item-2').getByTestId('answer').textContent()).trim(), 'Two of the June receipts are for the new oven.');
    const timeline = await sam.page.getByTestId('timeline').textContent();
    for (const t of ['created', 'sent', 'submitted', 'completed', 'retention warning', 'files deleted']) assert.ok(timeline.includes(t), 'timeline missing ' + t);
    const gone = await sam.page.request.get(BASE + fileHref); assert.equal(gone.status(), 404);
    const warnings = (await outbox(maya.page)).filter((m) => m.subject.startsWith('Files for R-0009'));
    assert.equal(warnings.length, 1);
    await maya.ctx.close(); await sam.ctx.close();
    return 'Job on Oct 15: outbox to sam@ledgerco.example "Files for R-0009 will be deleted on Oct 22"; day by day: 4 files still listed on Oct 21; after the Oct 22 run: no files, "4 file(s) deleted under retention", the answer "Two of the June receipts are for the new oven." and the timeline (created, sent, submitted, completed, retention warning, files deleted) remain; an old file link → 404; one warning in all';
  },
  // 3. CSV export: all four requests with status, items done and accepted, reminders sent.
  async (browser) => {
    const { ctx, page } = await as(browser, 'Maya Ortiz');
    const expected = {};
    for (const n of ['R-0009', 'R-0011', 'R-0012', 'R-0013']) {
      await page.goto(BASE + '/requests/' + n);
      const cp = (await page.getByTestId('client-progress').textContent()).match(/(\d+) of (\d+)/);
      const sp = (await page.getByTestId('staff-progress').textContent()).match(/(\d+) of (\d+)/);
      expected[n] = { status: (await page.locator('h1 + div [data-testid=status]').textContent()).trim().toLowerCase().replace(' ', '_'), required: cp[2], done: cp[1], accepted: sp[1], reminders: (await page.getByTestId('reminders-sent').textContent()).trim() };
    }
    await page.goto(BASE + '/');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()]);
    const csv = fs.readFileSync(await dl.path(), 'utf8').trim().split(/\r?\n/).map((l) => l.split(','));
    await ctx.close();
    assert.deepEqual(csv[0], ['number', 'client', 'title', 'owner', 'status', 'sent', 'submitted', 'completed', 'due', 'required items', 'done', 'accepted', 'reminders sent']);
    assert.deepEqual(csv.slice(1).map((r) => r[0]), ['R-0009', 'R-0011', 'R-0012', 'R-0013']);
    for (const r of csv.slice(1)) {
      const e = expected[r[0]];
      assert.deepEqual([r[4], r[9], r[10], r[11], r[12]], [e.status, e.required, e.done, e.accepted, e.reminders], r[0]);
    }
    const r12 = csv.find((r) => r[0] === 'R-0012');
    assert.deepEqual([r12[4], r12[10], r12[11]], ['in_progress', '5', '3']);
    return `${dl.suggestedFilename()}: 4 rows, each matching its Request page: ` + csv.slice(1).map((r) => `${r[0]} ${r[4]} done ${r[10]}/${r[9]} accepted ${r[11]} reminders ${r[12]}`).join('; ');
  },
];
