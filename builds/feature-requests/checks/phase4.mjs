import fs from 'node:fs';
import { assert, eq, newPage, loginAs, outboxRows, text } from './lib.mjs';

function parseCsv(s) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

async function download(page, testid) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testid).first().click()]);
  const path = await dl.path();
  return { name: dl.suggestedFilename(), rows: parseCsv(fs.readFileSync(path, 'utf8')) };
}

export const phase4 = [
  // 1 exports
  async (browser) => {
    const { ctx, page } = await browser.newContext({ baseURL: process.env.BASE || 'http://127.0.0.1:3100', acceptDownloads: true, viewport: { width: 1440, height: 1050 } }).then(async (ctx) => ({ ctx, page: await ctx.newPage() }));
    ctx.setDefaultTimeout(20000);
    await loginAs(page, 'nina@quill.example');
    await page.goto('/admin');
    const posts = await download(page, 'export-posts-csv');
    const [h, ...rows] = posts.rows;
    const col = (name) => h.findIndex((x) => x.toLowerCase().startsWith(name));
    const ti = col('title'), vi = col('votes'), si = col('status'), ri = col('revenue');
    assert(ti >= 0 && vi >= 0 && si >= 0 && ri >= 0, `posts export header: ${h.join(',')}`);
    eq(rows.map((r) => r[ti]).sort(), ['Comment mentions', 'Dark mode', 'Dark theme please', 'Export to Word', 'Native Linux app', 'Offline editing'], 'posts in the export');
    const byTitle = Object.fromEntries(rows.map((r) => [r[ti], r]));
    eq([byTitle['Dark mode'][vi], byTitle['Export to Word'][vi], byTitle['Offline editing'][vi], byTitle['Comment mentions'][vi], byTitle['Native Linux app'][vi], byTitle['Dark theme please'][vi]].map(Number), [48, 31, 22, 15, 6, 3], 'votes in the export');
    eq(byTitle['Native Linux app'][si], 'Declined', 'Native Linux app status');
    eq(Number(byTitle['Export to Word'][ri]), 3600, 'Export to Word revenue in the export');
    await page.goto('/ideas/2');
    const voters = await download(page, 'export-voters-csv');
    const [vh, ...vrows] = voters.rows;
    const ei = vh.findIndex((x) => /email/i.test(x)), ci = vh.findIndex((x) => /company/i.test(x)), mi = vh.findIndex((x) => /mrr/i.test(x));
    assert(ei >= 0 && ci >= 0 && mi >= 0, `voter export header: ${vh.join(',')}`);
    eq(vrows.length, 31, 'voter rows');
    const known = vrows.filter((r) => r[ci]).map((r) => `${r[ci]} ${Number(r[mi])}`).sort();
    eq(known, ['Acme Books 2400', 'Acme Books 2400', 'Bluebird 900', 'Pine Labs 300'], 'voters with a company and MRR');
    assert(vrows.some((r) => r[ei] === 'ana@acmebooks.example' && r[ci] === 'Acme Books'), 'Ana not listed with Acme Books');
    await ctx.close();
    return `As Nina, "${posts.name}" has header ${h.join(' | ')} and all six posts (Dark mode 48 … Dark theme please 3; Native Linux app Declined; Export to Word revenue ${byTitle['Export to Word'][ri]}). "${voters.name}" has header ${vh.join(' | ')} and 31 voters, each with its company and MRR cells; the four at known accounts read ${known.join(', ')}.`;
  },
  // 2 Kim's sixth idea refused
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    await loginAs(page, 'kim@example.com');
    const titles = ['Keyboard shortcut cheat sheet', 'Pin documents to the sidebar', 'Version history for tables', 'Custom fonts in templates', 'Read-only share links'];
    for (const t of titles) {
      await page.goto('/ideas/new');
      await page.getByTestId('title-input').fill(t);
      await page.getByTestId('submit-idea').click();
      await page.waitForLoadState('load');
      assert(/\/ideas\/\d+$/.test(new URL(page.url()).pathname), `posting "${t}" did not open the new idea (at ${page.url()})`);
    }
    await page.goto('/ideas/new');
    await page.getByTestId('title-input').fill('Table of contents block');
    await page.getByTestId('submit-idea').click();
    await page.waitForLoadState('load');
    const flash = (await page.getByTestId('flash').first().innerText()).trim();
    assert(/daily limit/i.test(flash), `sixth idea message: ${flash}`);
    const board = new Set();
    await page.goto('/ideas?sort=newest');
    const tt = page.getByTestId('post-list').getByTestId('post-title');
    for (let i = 0; i < await tt.count(); i++) board.add((await tt.nth(i).innerText()).trim());
    assert(titles.every((t) => board.has(t)), 'the five ideas are not all on the board');
    assert(!board.has('Table of contents block'), 'the sixth idea was posted');
    await ctx.close();
    return `Signed in as Kim, five new ideas post (${titles.join(', ')}); the sixth, "Table of contents block", is refused with "${flash}" and is not on the board.`;
  },
  // 3 sixth sign-in link refused
  async (browser) => {
    const { ctx, page } = await newPage(browser);
    const email = 'ben@bluebird.example';
    const count = async () => (await outboxRows(page)).filter((r) => r.to === email && r.subject === 'Your sign-in link for Quill ideas').length;
    const start = await count();
    for (let i = 0; i < 5; i++) {
      await page.goto('/signin');
      await page.getByTestId('signin-email').fill(email);
      await page.getByTestId('signin-submit').click();
      await page.getByTestId('check-email').waitFor();
    }
    const afterFive = await count();
    eq(afterFive - start, 5, 'links sent for five requests');
    await page.goto('/signin');
    await page.getByTestId('signin-email').fill(email);
    const [resp] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/signin') && r.request().method() === 'POST'), page.getByTestId('signin-submit').click()]);
    await page.waitForLoadState('load');
    const flash = (await page.getByTestId('flash').first().innerText()).trim();
    eq(await page.getByTestId('check-email').count(), 0, 'check-email confirmation after the sixth request');
    const afterSix = await count();
    eq(afterSix, afterFive, 'links sent after the sixth request');
    await ctx.close();
    return `Signed out, five sign-in link requests for ${email} each put a link in the outbox; the sixth within the hour returns HTTP ${resp.status()} with "${flash}" and no new link is written.`;
  },
];
