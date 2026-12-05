import { assert, eq, newPage, loginAs, outboxRows, boardCounts, postVotes, text } from './lib.mjs';

async function requestLink(page, email) {
  await page.goto('/signin');
  await page.getByTestId('signin-email').fill(email);
  await page.getByTestId('signin-submit').click();
  await page.getByTestId('check-email').waitFor();
  const rows = (await outboxRows(page)).filter((r) => r.to === email && /sign-in link/i.test(r.subject));
  assert(rows.length > 0, `no sign-in email for ${email} in the outbox`);
  const last = rows[0]; // the outbox lists newest first
  const m = last.body.match(/https?:\/\/\S*\/signin\/verify\?token=\S+/);
  assert(m, 'no sign-in link in the email body');
  return { url: m[0], subject: last.subject };
}

export const phase1 = [
  // 1 board order
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    const got = await boardCounts(page);
    await ctx.close();
    eq(got, [['Dark mode', 48], ['Export to Word', 31], ['Offline editing', 22], ['Comment mentions', 15], ['Native Linux app', 6], ['Dark theme please', 3]], 'board rows (title, votes) in order');
    return `Signed out, /ideas lists ${got.map(([t, v]) => `${t} (${v})`).join(', ')} in that order.`;
  },
  // 2 Kim sign-in link, vote, link reuse and expiry refused
  async (browser, shared) => {
    const { ctx, page } = await newPage(browser);
    const link = await requestLink(page, 'kim@example.com');
    eq(link.subject, 'Your sign-in link for Quill ideas', 'sign-in email subject');
    await page.goto(link.url);
    const who = await text(page.getByTestId('current-user'));
    assert(/kim/i.test(who), `not signed in as Kim after using the link (header: ${who})`);
    await page.goto('/ideas/2');
    const before = await postVotes(page, 2);
    eq(before, 31, 'Export to Word votes before Kim votes');
    await page.locator('article[data-testid="post-2"]').getByTestId('vote-button').first().click();
    await page.waitForLoadState('load');
    const after = await postVotes(page, 2);
    eq(after, 32, 'Export to Word votes after Kim votes');
    const board = await boardCounts(page);
    eq(board.find(([t]) => t === 'Export to Word')[1], 32, 'board count for Export to Word');
    // same link again, in a fresh browser
    const b = await newPage(browser);
    const resp = await b.page.goto(link.url);
    const reuseStatus = resp.status();
    const reuseText = await b.page.locator('body').innerText();
    assert(reuseStatus >= 400, `reusing the link returned ${reuseStatus}`);
    assert(/already been used|already used|used/i.test(reuseText), 'no "used" refusal shown on reuse');
    assert(await b.page.getByTestId('current-user').count() === 0, 'reused link signed the browser in');
    const reuseMsg = (await b.page.getByTestId('flash').first().innerText().catch(() => '')).trim();
    // a new link, 16 minutes later
    const link2 = await requestLink(b.page, 'kim@example.com');
    await b.page.goto('/ideas');
    await b.page.getByTestId('dev-clock-16m').click();
    await b.page.waitForLoadState('load');
    const resp2 = await b.page.goto(link2.url);
    const expStatus = resp2.status();
    const expText = await b.page.locator('body').innerText();
    assert(expStatus >= 400, `expired link returned ${expStatus}`);
    assert(/expired/i.test(expText), 'no "expired" refusal shown');
    assert(await b.page.getByTestId('current-user').count() === 0, 'expired link signed the browser in');
    const expMsg = (await b.page.getByTestId('flash').first().innerText().catch(() => '')).trim();
    // put the clock back so later checks in this phase use today
    await b.page.goto('/ideas');
    await b.page.request.post('/dev/clock', { form: { reset: '1' } });
    await b.ctx.close();
    shared.kimCtx = ctx; shared.kimPage = page;
    return `Kim requested a link ("${link.subject}" in the outbox), opened it and was signed in; voting took Export to Word from 31 to 32 (board shows 32). Opening the same link again: HTTP ${reuseStatus}, "${reuseMsg}", not signed in. A new link opened after the dev clock moved 16 minutes: HTTP ${expStatus}, "${expMsg}", not signed in.`;
  },
  // 3 voting on Native Linux app refused, screen and direct
  async (browser, shared) => {
    const page = shared.kimPage;
    await page.goto('/ideas/5');
    const before = await postVotes(page, 5);
    await page.locator('article[data-testid="post-5"]').getByTestId('vote-button').first().click().catch(() => {});
    await page.waitForLoadState('load');
    const flash = (await page.getByTestId('flash').first().innerText()).trim();
    eq(flash, 'This idea is closed to new votes.', 'on-screen message');
    const direct = await page.request.post('/ideas/5/vote', { headers: { Accept: 'application/json' } });
    const dj = await direct.json().catch(() => ({}));
    assert(direct.status() >= 400, `direct vote returned ${direct.status()}`);
    eq(dj.error, 'This idea is closed to new votes.', 'direct request error');
    const after = await postVotes(page, 5);
    eq(after, before, 'Native Linux app votes unchanged');
    eq(after, 6, 'Native Linux app votes');
    return `As Kim, clicking Vote on Native Linux app (Declined) shows "${flash}"; a direct POST /ideas/5/vote returns HTTP ${direct.status()} {"error":"${dj.error}"}; the count stays at ${after}.`;
  },
  // 4 similar-post suggestion
  async (browser, shared) => {
    const page = shared.kimPage;
    await page.goto('/ideas/new');
    await page.getByTestId('title-input').pressSequentially('export word', { delay: 30 });
    const sug = page.getByTestId('similar-suggestions').getByTestId('suggestion-2');
    await sug.waitFor({ state: 'visible' });
    const t = await text(sug);
    assert(/Export to Word/.test(t), `suggestion text: ${t}`);
    return `Typing "export word" into the new idea title shows the suggestion "${t.replace(/\s+/g, ' ')}" before posting.`;
  },
  // 5 signed-out privacy
  async (browser, shared) => {
    // the team view gives the voter names and emails and the internal comments to look for
    const team = await newPage(browser);
    await loginAs(team.page, 'nina@quill.example');
    await team.page.goto('/ideas/2');
    const voterRows = team.page.getByTestId('voters').locator('tbody tr');
    const n = await voterRows.count();
    const voters = [];
    for (let i = 0; i < n; i++) {
      const cells = voterRows.nth(i).locator('td');
      voters.push({ name: (await cells.nth(0).innerText()).trim(), email: (await cells.nth(1).innerText()).trim() });
    }
    const internal = [];
    const ic = team.page.getByTestId('internal-comment');
    for (let i = 0; i < await ic.count(); i++) internal.push((await ic.nth(i).locator('.body').innerText()).trim());
    await team.ctx.close();
    assert(voters.length === 32, `team voters list has ${voters.length} rows`);
    assert(internal.length > 0, 'no internal comment on Export to Word to test with');
    const { ctx, page } = await newPage(browser);
    await page.goto('/ideas/2');
    const count = Number(await text(page.locator('article[data-testid="post-2"]').getByTestId('vote-count').first()));
    eq(count, 32, 'signed-out vote count');
    // the development-only bar (sign-in-as switcher) is not part of the product page; drop it before reading
    await page.evaluate(() => document.querySelector('[data-testid="dev-bar"]')?.remove());
    const body = await page.locator('body').innerText();
    const html = await page.content();
    const leakedEmails = voters.filter((v) => v.email && html.includes(v.email));
    const leakedNames = voters.filter((v) => v.name && v.name.length > 2 && new RegExp(`\\b${v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(body));
    eq(leakedEmails.map((v) => v.email), [], 'voter emails on the signed-out page');
    eq(leakedNames.map((v) => v.name), [], 'voter names on the signed-out page');
    const leakedInternal = internal.filter((c) => html.includes(c));
    eq(leakedInternal, [], 'internal comments on the signed-out page');
    eq(await page.getByTestId('voters').count(), 0, 'voters list element');
    eq(await page.getByTestId('internal-comment').count(), 0, 'internal comment elements');
    await ctx.close();
    if (shared.kimCtx) { await shared.kimCtx.close(); shared.kimCtx = null; }
    return `Signed out, /ideas/2 shows 32 votes; none of the ${voters.length} voter names or emails from the team's voters list appear in the page, and the ${internal.length} internal comment(s) the team sees are absent (development-only bar excluded).`;
  },
];
