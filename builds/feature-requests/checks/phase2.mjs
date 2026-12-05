import { assert, eq, newPage, loginAs, outboxRows, postVotes, text } from './lib.mjs';

async function voterEmails(page, n) {
  await page.goto(`/ideas/${n}`);
  const cells = page.getByTestId('voters').getByTestId('voter-email');
  const out = [];
  for (let i = 0; i < await cells.count(); i++) out.push((await cells.nth(i).innerText()).trim());
  return out;
}

async function selectByText(select, needle) {
  const opts = select.locator('option');
  for (let i = 0; i < await opts.count(); i++) {
    const t = (await opts.nth(i).innerText()).trim();
    if (needle(t)) { await select.selectOption({ index: i }); return t; }
  }
  throw new Error('no option matched');
}

export const phase2 = [
  // 1 merge Dark theme please into Dark mode
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    const dupVoters = await voterEmails(page, 6);
    eq(dupVoters.length, 3, 'Dark theme please voters');
    const before = await postVotes(page, 1);
    eq(before, 48, 'Dark mode votes before');
    const outBefore = (await outboxRows(page)).length;
    await page.goto('/ideas/6');
    const picked = await selectByText(page.getByTestId('merge-target'), (t) => /Dark mode/.test(t) && !/theme/i.test(t));
    await page.getByTestId('merge-submit').click();
    await page.waitForLoadState('load');
    const after = await postVotes(page, 1);
    eq(after, 50, 'Dark mode votes after merge');
    await page.goto('/ideas/6');
    const landed = new URL(page.url()).pathname;
    eq(landed, '/ideas/1', 'opening the duplicate lands on');
    const signedOut = await newPage(browser);
    const r = await signedOut.page.goto('/ideas/6');
    const landed2 = new URL(signedOut.page.url()).pathname;
    await signedOut.ctx.close();
    eq(landed2, '/ideas/1', 'signed out, the duplicate lands on');
    const rows = await outboxRows(page);
    const fresh = rows.slice(0, rows.length - outBefore).filter((x) => x.subject === 'Your vote moved to Dark mode');
    eq(fresh.map((x) => x.to).sort(), [...dupVoters].sort(), 'vote-moved emails go to the duplicate voters');
    await ctx.close();
    return `As Nina, merging #6 Dark theme please into "${picked}" leaves Dark mode with ${after} votes (was ${before}); /ideas/6 now lands on /ideas/1 (also signed out); the outbox has ${fresh.length} "Your vote moved to Dark mode" emails, one to each of the duplicate's 3 voters.`;
  },
  // 2 Offline editing to In progress with a note
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    const voters = await voterEmails(page, 3);
    eq(voters.length, 22, 'Offline editing voters');
    const outBefore = (await outboxRows(page)).length;
    const note = 'Work has started; a beta is due next month.';
    await page.goto('/ideas/3');
    await page.getByTestId('status-select').selectOption({ label: 'In progress' });
    await page.getByTestId('status-note-input').fill(note);
    await page.getByTestId('status-submit').click();
    await page.waitForLoadState('load');
    await page.goto('/ideas/3');
    const status = await text(page.locator('article[data-testid="post-3"]').getByTestId('post-status').first());
    eq(status, 'In progress', 'Offline editing status');
    const rows = await outboxRows(page);
    const fresh = rows.slice(0, rows.length - outBefore);
    const mails = fresh.filter((x) => x.subject === 'In progress: Offline editing');
    eq(mails.length, fresh.length, 'only status emails were written');
    const tos = mails.map((x) => x.to);
    eq(new Set(tos).size, tos.length, 'each recipient once');
    eq([...tos].sort(), [...voters].sort(), 'recipients are the 22 voters');
    assert(mails.every((x) => x.body.includes(note)), 'every email carries the note');
    await ctx.close();
    return `Moving Offline editing from Planned to In progress with the note "${note}" wrote ${mails.length} emails "In progress: Offline editing", one to each of its 22 voters (no duplicates), each containing the note.`;
  },
  // 3 decline without a note refused
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'nina@quill.example');
    await page.goto('/ideas/2');
    await page.getByTestId('status-select').selectOption({ label: 'Declined' });
    await page.getByTestId('status-note-input').fill('');
    await page.getByTestId('status-submit').click();
    await page.waitForLoadState('load');
    const flash = (await page.getByTestId('flash').first().innerText()).trim();
    assert(/note/i.test(flash), `refusal message: ${flash}`);
    await page.goto('/ideas/2');
    const status = await text(page.locator('article[data-testid="post-2"]').getByTestId('post-status').first());
    eq(status, 'Under review', 'Export to Word status after the refused decline');
    const direct = await page.request.post('/ideas/2/status', { headers: { Accept: 'application/json' }, form: { status: 'declined', note: '' } });
    assert(direct.status() >= 400, `direct decline returned ${direct.status()}`);
    await ctx.close();
    return `As Nina, declining Export to Word with an empty note shows "${flash}" and it stays Under review; a direct POST with status=declined and no note returns HTTP ${direct.status()}.`;
  },
  // 4 vote on behalf of Kim
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'omar@quill.example');
    const before = await postVotes(page, 1);
    await page.goto('/ideas/1');
    await page.getByTestId('behalf-form').getByTestId('behalf-email').fill('kim@example.com');
    await page.getByTestId('behalf-form').getByTestId('behalf-note').fill('Asked on a support call');
    await page.getByTestId('behalf-form').getByTestId('behalf-submit').click();
    await page.waitForLoadState('load');
    await page.goto('/ideas/1');
    const row = page.getByTestId('voter-row').filter({ has: page.getByTestId('voter-email').getByText('kim@example.com', { exact: true }) });
    eq(await row.count(), 1, 'Kim voter rows');
    const addedBy = await text(row.getByTestId('voter-added-by'));
    eq(addedBy, 'added by Omar Ali', 'added-by cell');
    const noteCell = await text(row.getByTestId('voter-note'));
    eq(noteCell, 'Asked on a support call', 'note cell');
    const mid = await postVotes(page, 1);
    eq(mid, before + 1, 'Dark mode votes after the vote on behalf');
    await page.getByTestId('behalf-form').getByTestId('behalf-email').fill('kim@example.com');
    await page.getByTestId('behalf-form').getByTestId('behalf-note').fill('Asked on a support call');
    await page.getByTestId('behalf-form').getByTestId('behalf-submit').click();
    await page.waitForLoadState('load');
    const flash = (await page.getByTestId('flash').first().innerText()).trim();
    eq(flash, 'Kim already voted for this idea.', 'second attempt refusal');
    const after = await postVotes(page, 1);
    eq(after, mid, 'Dark mode votes after the refused second attempt');
    await ctx.close();
    return `As Omar, adding a vote on behalf of kim@example.com to Dark mode with "Asked on a support call" takes it from ${before} to ${mid}; the voters list shows kim@example.com with "${addedBy}" and the note; adding it again shows "${flash}" and the count stays ${after}.`;
  },
  // 5 Kim cannot see internal comments or voters
  async (browser) => {
    const team = await newPage(browser);
    await loginAs(team.page, 'nina@quill.example');
    await team.page.goto('/ideas/2');
    const internal = team.page.getByTestId('internal-comment');
    const internalTexts = [];
    for (let i = 0; i < await internal.count(); i++) internalTexts.push((await internal.nth(i).locator('.body').innerText()).trim());
    await team.ctx.close();
    assert(internalTexts.length > 0, 'no internal comment to test with');
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'kim@example.com');
    const who = await text(page.getByTestId('current-user'));
    assert(/kim/i.test(who), `not signed in as Kim: ${who}`);
    await page.goto('/ideas/2');
    const html = await page.content();
    eq(await page.getByTestId('internal-comment').count(), 0, 'internal comment elements');
    eq(await page.getByTestId('voters').count(), 0, 'voters list');
    eq(internalTexts.filter((t) => html.includes(t)), [], 'internal comment text in the page');
    const v = await page.request.get('/api/posts/2/voters');
    const c = await page.request.get('/api/posts/2/internal-comments');
    const p = await page.request.get('/api/posts/2');
    const pj = await p.text();
    eq(v.status(), 403, 'direct voters request');
    eq(c.status(), 403, 'direct internal comments request');
    assert(!internalTexts.some((t) => pj.includes(t)) && !/"voters"\s*:\s*\[/.test(pj), 'post JSON leaks voters or internal comments');
    await ctx.close();
    return `Signed in as Kim, /ideas/2 has no voters list and none of the ${internalTexts.length} internal comment(s); GET /api/posts/2/voters returns ${v.status()}, GET /api/posts/2/internal-comments returns ${c.status()}, and the post's JSON carries neither.`;
  },
];
