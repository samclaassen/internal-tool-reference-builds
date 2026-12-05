'use strict';
const fs = require('node:fs');
const { as, outbox, moveClock, clientLink, latestCode, clientBrowser, BASE, assert } = require('./lib');
const ANA = 'ana@bluebirdbakery.example';
const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% ' + name + '\n%%EOF\n') });
let r12link;
module.exports = [
  // 1. Code needed in a new browser; works once; a code older than 10 minutes is refused.
  async (browser) => {
    r12link = await clientLink(browser, 'Sam Lee', 'R-0012');
    const ctx1 = await browser.newContext(); const p1 = await ctx1.newPage();
    await p1.goto(r12link);
    await p1.getByTestId('code-input').waitFor();
    assert.equal(await p1.getByTestId('client-progress').count(), 0);
    await p1.getByTestId('send-code').click(); await p1.waitForLoadState();
    const code = await latestCode(browser, ANA);
    await p1.getByTestId('code-input').fill(code); await p1.getByTestId('verify-code').click();
    assert.equal((await p1.getByTestId('client-progress').textContent()).trim(), '5 of 7 done');
    // the same code in a second new browser is refused
    const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage();
    await p2.goto(r12link);
    await p2.getByTestId('code-input').fill(code); await p2.getByTestId('verify-code').click();
    assert.match(await p2.getByTestId('code-message').textContent(), /already been used/);
    // a fresh code, then the clock moves 11 minutes: refused
    await p2.getByTestId('send-code').click(); await p2.waitForLoadState();
    const code2 = await latestCode(browser, ANA);
    const maya = await as(browser, 'Maya Ortiz');
    await moveClock(maya.page, { minutes: 11 });
    await maya.ctx.close();
    await p2.getByTestId('code-input').fill(code2); await p2.getByTestId('verify-code').click();
    const msg = await p2.getByTestId('code-message').textContent();
    assert.match(msg, /expired/);
    assert.equal(await p2.getByTestId('client-progress').count(), 0);
    await ctx1.close(); await ctx2.close();
    return `New browser on R-0012's link shows the code form; code ${code} from "Your code for Ledger & Co: ${code}" opened "5 of 7 done"; reused in a second browser: "That code has already been used. Ask for a new code."; code ${code2} entered after moving the clock 11 minutes: "${msg.trim()}"`;
  },
  // 2. Upload to point-of-sale report, answer owner's draws: 7 of 7, Submit enabled; submitting emails Sam.
  async (browser) => {
    const { ctx, page } = await clientBrowser(browser, r12link, ANA);
    const before = await page.getByTestId('submit').isDisabled();
    await page.getByLabel('Upload for Point-of-sale sales report').setInputFiles(pdf('bluebird-pos-2026.pdf'));
    await page.getByTestId('citem-7').getByRole('button', { name: 'Upload', exact: true }).click(); await page.waitForLoadState();
    await page.getByLabel("Answer for Owner's draws").fill('$38,500');
    await page.getByTestId('citem-8').getByRole('button', { name: 'Save' }).click(); await page.waitForLoadState();
    assert.equal((await page.getByTestId('client-progress').textContent()).trim(), '7 of 7 done');
    assert.equal(await page.getByTestId('submit').isEnabled(), true);
    await page.getByTestId('submit').click(); await page.waitForLoadState();
    assert.match(await page.getByTestId('client-status').textContent(), /^Submitted/);
    await ctx.close();
    const maya = await as(browser, 'Maya Ortiz');
    const mail = (await outbox(maya.page)).find((m) => m.to === 'sam@ledgerco.example' && m.subject === 'Bluebird Bakery submitted Year-end 2026');
    assert.ok(mail, 'no submitted email to Sam');
    await maya.ctx.close();
    return `Submit disabled at "5 of 7 done" (${before}); after uploading bluebird-pos-2026.pdf and answering "$38,500": "7 of 7 done", Submit enabled; submitted; outbox: to sam@ledgerco.example "Bluebird Bakery submitted Year-end 2026"`;
  },
  // 3. 30 MB file or .exe refused with the section 6 message (R-0012 is now submitted, so R-0013's client is used).
  async (browser) => {
    const link = await clientLink(browser, 'Ivy Chen', 'R-0013');
    const { ctx, page } = await clientBrowser(browser, link, 'office@pinedental.example');
    const MSG = 'Files can be up to 25 MB, and PDF, JPG, PNG, HEIC, CSV, XLSX or DOCX.';
    await page.getByLabel('Upload for Payroll summary').setInputFiles({ name: 'payroll-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(30 * 1024 * 1024, 65) });
    await page.getByTestId('citem-3').getByRole('button', { name: 'Upload', exact: true }).click(); await page.waitForLoadState();
    assert.equal((await page.getByTestId('client-message').textContent()).trim(), MSG);
    await page.getByLabel('Upload for Payroll summary').setInputFiles({ name: 'statements.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ fake') });
    await page.getByTestId('citem-3').getByRole('button', { name: 'Upload', exact: true }).click(); await page.waitForLoadState();
    assert.equal((await page.getByTestId('client-message').textContent()).trim(), MSG);
    assert.equal((await page.getByTestId('client-progress').textContent()).trim(), '0 of 7 done');
    // direct request with the client's session: refused too
    const itemAction = await page.getByTestId('citem-3').locator('form[enctype]').getAttribute('action');
    const resp = await page.request.post(BASE + itemAction, { multipart: { file: { name: 'x.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') } } });
    assert.equal(resp.status(), 400);
    await ctx.close();
    return `R-0013 client: 30 MB payroll-scan.pdf and statements.exe both refused with "${MSG}"; progress stays "0 of 7 done"; direct POST of x.exe → 400`;
  },
  // 4. Wrong token; old link stops working after Sam resends.
  async (browser) => {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const bad = await page.goto(BASE + '/r/not-a-real-token-123');
    assert.equal(bad.status(), 404);
    await page.getByRole('heading', { name: "This link isn't valid" }).waitFor();
    const ok = await page.goto(r12link); assert.equal(ok.status(), 200);
    const sam = await as(browser, 'Sam Lee');
    await sam.page.goto(BASE + '/requests/R-0012');
    await sam.page.getByTestId('resend').click(); await sam.page.waitForLoadState();
    const newLink = await sam.page.getByTestId('client-link').getAttribute('href');
    await sam.ctx.close();
    const old = await page.goto(r12link); assert.equal(old.status(), 404);
    await page.getByRole('heading', { name: "This link isn't valid" }).waitFor();
    assert.notEqual(newLink, r12link);
    const fresh = await page.goto(newLink); assert.equal(fresh.status(), 200);
    await ctx.close();
    return `/r/not-a-real-token-123 → 404 "This link isn't valid"; after Sam's Resend link, R-0012's old link → 404 "This link isn't valid" and the new link opens`;
  },
];
