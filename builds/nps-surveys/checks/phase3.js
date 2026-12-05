'use strict';
const { anaLink } = require('./phase2');
async function fuRowStatus(page, email) { return (await page.locator(`[data-testid="fu-all"] [data-testid="fu-row"][data-contact="${email}"] [data-testid="fu-status"]`).first().textContent()).trim(); }
module.exports.checks = [
  // P3.1 score 3 creates follow-up for Omar due Mon Oct 19 + email; change to 9 cancels
  async (H, page) => {
    await H.signInAs('Grace Kim'); await H.go('/send'); await page.getByTestId('run-job').click(); await page.waitForLoadState();
    const three = await anaLink(H, page, '3'); await page.goto(three);
    H.assert.equal((await page.getByTestId('your-score').textContent()).trim(), '3');
    await H.signInAs('Omar Ali'); await H.go('/follow-ups');
    const row = page.locator('[data-testid="fu-mine"] [data-testid="fu-row"][data-contact="ana@acmebooks.example"]');
    H.assert.equal(await row.count(), 1);
    const rowText = (await row.textContent()).replace(/\s+/g, ' ');
    H.assert.match(rowText, /Omar Ali/); H.assert.match(rowText, /Mon Oct 19/); H.assert.match(rowText, /open/);
    await H.signInAs('Grace Kim'); await H.go('/outbox?kind=detractor_alert');
    const alert = page.locator('[data-testid="outbox-row"][data-to="omar@tallyco.example"]');
    H.assert.equal(await alert.count(), 1);
    const subj = (await alert.locator('a').textContent()).trim();
    H.assert.equal(subj, 'Ana Lopez (Acme Books) scored 3: follow up by Mon Oct 19');
    await page.goto(three.replace(/\/3$/, '/9'));
    H.assert.equal((await page.getByTestId('your-score').textContent()).trim(), '9');
    await H.signInAs('Grace Kim'); await H.go('/follow-ups?show=all');
    const st = await fuRowStatus(page, 'ana@acmebooks.example');
    H.assert.equal(st, 'cancelled');
    return `Job run, Ana opened the 3 link: Omar's Follow-ups "Mine" shows Ana, due Mon Oct 19, open; outbox has alert to omar@tallyco.example "${subj}"; Ana opened the 9 link minutes later: follow-up ${st}`;
  },
  // P3.2 Omar logs a note and resolves
  async (H, page) => {
    await H.signInAs('Omar Ali'); await H.go('/follow-ups');
    const row = page.locator('[data-testid="fu-mine"] [data-testid="fu-row"]').first();
    const email = await row.getAttribute('data-contact'); const who = (await row.locator('a').first().textContent()).trim();
    await row.locator('a').first().click();
    await page.getByTestId('fu-new-status').selectOption({ label: 'resolved' });
    await page.getByTestId('fu-note-input').fill('Called her, fixed the export');
    await page.getByTestId('fu-save').click(); await page.waitForLoadState();
    H.assert.equal((await page.getByTestId('fu-status').textContent()).trim(), 'resolved');
    await H.go('/responses');
    const r = await H.responsesRow(email);
    const st = (await r.getByTestId('fu-status').textContent()).replace(/\s+/g, ' ').trim();
    H.assert.match(st, /^resolved/); H.assert.match(st, /Called her, fixed the export/);
    return `Omar opened his follow-up for ${who} (${email}), chose resolved with the note; Responses row shows "${st}"`;
  },
  // P3.3 Priya can't change Omar's
  async (H, page) => {
    await H.signInAs('Priya Nair'); await H.go('/follow-ups?show=all');
    const rows = page.locator('[data-testid="fu-all"] [data-testid="fu-row"][data-owner="Omar Ali"]');
    H.assert.ok(await rows.count() > 0);
    const href = await rows.first().locator('a').first().getAttribute('href');
    await H.go(href);
    H.assert.equal(await page.getByTestId('fu-save').count(), 0);
    const ro = (await page.getByTestId('fu-readonly').textContent()).trim();
    const before = (await page.getByTestId('fu-status').textContent()).trim();
    const res = await H.request('POST', href, { status: 'no_reply', note: 'Priya trying' });
    H.assert.equal(res.status, 403);
    await page.reload(); H.assert.equal((await page.getByTestId('fu-status').textContent()).trim(), before);
    // and an open one of Omar's, if any
    const openRow = page.locator('[data-testid="fu-row"]');
    return `As Priya on Omar's follow-up ${href}: no form ("${ro}"); direct POST status=no_reply → ${res.status}; status still ${before}`;
  },
  // P3.4 tag two October comments Export
  async (H, page) => {
    await H.signInAs('Priya Nair'); await H.go('/responses?month=2026-10');
    const before = await page.locator('[data-testid="theme"][data-tag="Export"]').count();
    H.assert.equal(before, 0);
    for (let i = 0; i < 2; i++) {
      const row = page.locator('[data-testid="response-row"]').filter({ has: page.locator('[data-testid="comment"]:not(:empty)') }).filter({ hasNot: page.locator('[data-testid="tags"] .pill', { hasText: 'Export' }) }).nth(0);
      await row.getByTestId('tag-select').selectOption({ label: 'Export' });
      await row.getByTestId('tag-add').click(); await page.waitForLoadState();
    }
    await H.go('/responses?month=2026-10');
    const t = (await page.locator('[data-testid="theme"][data-tag="Export"]').textContent()).trim();
    H.assert.equal(t, 'Export 2');
    const all = await H.text('themes');
    return `As Priya, tagged two October comments Export; October theme counts: "${all}"`;
  },
  // P3.5 Monday 09:00 digest
  async (H, page) => {
    await H.signInAs('Grace Kim'); await H.go('/send');
    const nowTxt = await H.text('clock-now'); // Thu Oct 15, ~10:xx
    const m = nowTxt.match(/Thu Oct 15, (\d\d):(\d\d)/); if (!m) throw new Error('unexpected clock ' + nowTxt);
    const hours = (24 * 4 - 1) - (Number(m[1]) - 10) - Number(m[2]) / 60; // to Mon Oct 19 09:00
    await H.moveClock(Math.ceil(hours * 4) / 4);
    const now2 = await H.text('clock-now'); H.assert.match(now2, /Mon Oct 19, 09:/);
    await page.getByTestId('run-job').click(); await page.waitForLoadState();
    await page.getByTestId('run-job').click(); await page.waitForLoadState();
    await H.go('/outbox?kind=digest');
    const rows = page.locator('[data-testid="outbox-row"]');
    H.assert.equal(await rows.count(), 1);
    H.assert.equal(await rows.first().getAttribute('data-to'), 'grace@tallyco.example');
    const subj = (await rows.first().locator('a').textContent()).trim();
    H.assert.match(subj, /^NPS last week: -?\d+ \(\d+ responses?\), 1 follow-up overdue$/);
    await rows.first().locator('a').click();
    const body = (await page.getByTestId('email-body').textContent());
    H.assert.match(body, /Vic Hart \(Orbit Partners 113\) scored 4, owner Priya Nair, due Mon Oct 12/);
    return `Clock moved to "${now2}", job run twice: one digest to grace@tallyco.example, "${subj}"; body lists "Vic Hart (Orbit Partners 113) scored 4, owner Priya Nair, due Mon Oct 12"`;
  },
];
