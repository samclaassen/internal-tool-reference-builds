const { BASE, EMAIL, assert, norm, signInAs, setClock, runJob, text, has, post, get } = require('./lib');

// Read Admin → Outbox as Ana, through the page.
async function outbox(page) {
  await signInAs(page, 'ana');
  await page.goto(BASE + '/admin/outbox');
  const rows = page.locator('[data-testid^="outbox-row-"]');
  const n = await rows.count();
  const out = [];
  for (let i = 1; i <= n; i++) {
    const g = async (k) => { const l = page.getByTestId(`outbox-${k}-${i}`); return (await l.count()) ? norm(await l.first().textContent()) : ''; };
    out.push({ n: i, channel: await g('channel'), to: await g('to'), kind: await g('kind'), subject: await g('subject'), status: await g('status'), attempts: await g('attempts'), error: await g('error'), body: await g('body') });
  }
  return out;
}
const fmt = (r) => `${r.kind} to ${r.to}: "${r.subject}" (${r.status}, ${r.attempts} attempt${r.attempts === '1' ? '' : 's'})`;

async function addOoo(page, start, end, note = '') {
  await page.goto(BASE + '/my-settings');
  await page.getByTestId('ooo-start').fill(start);
  await page.getByTestId('ooo-end').fill(end);
  if (note) await page.getByTestId('ooo-note').fill(note);
  await page.getByTestId('ooo-add').click();
  await page.waitForLoadState('load');
}

async function feedNames(page, date, list) {
  await page.goto(BASE + `/standups/product-daily/feed?date=${date}`);
  return (await page.locator(`[data-testid^="feed-${list}-"]:not([data-testid="feed-${list}-count"])`).allInnerTexts()).map(norm).filter((x) => x);
}

module.exports = [
  {
    phase: 3,
    run: async (page) => {
      const r = await page.request.get(BASE + '/api/cron/tick', { maxRedirects: 0 });
      const body = await r.text();
      assert(r.status() === 401 && body.includes('Unauthorized'), `no header: ${r.status()} ${body}`);
      const r2 = await page.request.post(BASE + '/api/cron/tick', { headers: { Authorization: 'Bearer wrong' }, maxRedirects: 0 });
      assert(r2.status() === 401, `wrong header ${r2.status()}`);
      await runJob(page);
      const ob = await outbox(page);
      const cnt = await text(page, 'outbox-empty').catch(() => '');
      assert(ob.length === 0, `outbox empty, got ${ob.length}`);
      return `GET /api/cron/tick without Authorization → ${r.status()} ${body}; with a wrong bearer → ${r2.status()}. "Run scheduled job now" at Wed 14 Oct 14:00 UTC; Admin → Outbox then shows "${cnt}".`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await setClock(page, '2026-10-14T15:05');
      await runJob(page);
      const ob = await outbox(page);
      assert(ob.length === 1, `one row, got ${ob.length}: ${ob.map(fmt)}`);
      const r = ob[0];
      assert(r.kind === 'reminder' && r.to === EMAIL.ben && r.subject === 'Reminder: Product daily for Wed 14 Oct is due at 12:00 (America/New_York)' && r.status === 'logged', `row: ${fmt(r)}`);
      await runJob(page);
      const ob2 = await outbox(page);
      assert(ob2.length === 1, `still one row, got ${ob2.length}`);
      return `Clock 15:05 UTC, job run: the outbox has 1 row, ${fmt(r)}. After a second run it still has ${ob2.length} row.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await setClock(page, '2026-10-14T16:35');
      await runJob(page);
      await signInAs(page, 'lee');
      await page.goto(BASE + '/');
      const h = await text(page, 'today-heading-Product daily');
      const btn = await page.getByTestId('today-post-Product daily').count();
      assert(btn === 1 && h.startsWith('Product daily · Wed 14 Oct'), `Lee today: ${h} ${btn}`);
      await runJob(page);
      const ob = await outbox(page);
      const prompts = ob.filter((r) => r.kind === 'prompt');
      assert(prompts.length === 1 && prompts[0].to === EMAIL.lee && prompts[0].subject === 'Product daily for Wed 14 Oct: post your update by 12:00 (America/Los_Angeles)', `prompts: ${prompts.map(fmt)}`);
      return `Clock 16:35 UTC, job run: Lee's Today shows "${h}" with Post update. After a second run the outbox has ${prompts.length} prompt: ${fmt(prompts[0])}; ${ob.length} rows in all.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      await page.getByTestId('feed-nudge-Jo Park').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      await page.getByTestId('feed-nudge-Jo Park').click();
      await page.waitForLoadState('load');
      const e = await text(page, 'error-message');
      assert(e.includes('Jo Park was already nudged at 12:35.'), `second: ${e}`);
      const ob = await outbox(page);
      const nudges = ob.filter((r) => r.kind === 'nudge');
      assert(nudges.length === 1 && nudges[0].to === EMAIL.jo && nudges[0].subject === 'Sam Okafor is waiting for your Product daily update for Wed 14 Oct', `nudges: ${nudges.map(fmt)}`);
      return `Sam pressed Nudge next to Jo Park: the outbox has ${fmt(nudges[0])}. A second Nudge → "${e}".`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await setClock(page, '2026-10-14T17:05');
      await runJob(page);
      const ob = await outbox(page);
      const sums = ob.filter((r) => r.kind === 'summary');
      assert(sums.length === 1 && sums[0].to === EMAIL.dana && sums[0].channel === 'Email' && sums[0].subject === 'Product daily, Wed 14 Oct: 3 of 6 reported', `summaries: ${sums.map(fmt)}`);
      // body lines
      const nid = await page.getByTestId(`outbox-row-${sums[0].n}`).getAttribute('data-id');
      await page.goto(BASE + `/admin/outbox/${nid}`);
      const body = await page.getByTestId('outbox-detail-body').innerText();
      const lines = body.split('\n').map((l) => l.trim());
      assert(lines.includes('Waiting: Ben Cho, Jo Park, Lee Park') && lines.includes('Away: Tom Bennett'), `body: ${body}`);
      await runJob(page);
      const ob2 = await outbox(page);
      assert(ob2.filter((r) => r.kind === 'summary').length === 1, 'no second summary');
      return `Clock 17:05 UTC, job run: one summary, ${fmt(sums[0])}; no row to Tom Bennett. Body lines include "Waiting: Ben Cho, Jo Park, Lee Park" and "Away: Tom Bennett" (body starts "${lines.slice(0, 3).join(' / ')}"). A second run adds no summary.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'lee');
      await addOoo(page, '2026-10-15', '2026-10-16');
      const range = await text(page, 'ooo-range-2026-10-15');
      assert(range === 'Thu 15 – Fri 16 Oct', `Lee range ${range}`);
      await signInAs(page, 'tom');
      await addOoo(page, '2026-10-16', '2026-10-19');
      const e = await text(page, 'error-message');
      assert(e.includes('Overlaps your out-of-office Mon 12 – Fri 16 Oct.'), `Tom: ${e}`);
      const rows = await page.locator('[data-testid^="ooo-row-"]').count();
      await page.goto(BASE + '/my-settings');
      const rows2 = await page.locator('[data-testid^="ooo-row-"]').count();
      assert(rows2 === 1, `Tom still 1 period: ${rows2}`);
      return `Lee saved out-of-office "${range}" in My settings. Tom adding Fri 16 – Mon 19 Oct → "${e}"; he still has ${rows2} period.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      const before = (await outbox(page)).length;
      await setClock(page, '2026-10-15T16:35');
      await runJob(page);
      const ob = await outbox(page);
      const newRows = ob.slice(0, ob.length - before);
      const prompts = newRows.filter((r) => r.kind === 'prompt' && /Thu 15 Oct/.test(r.subject));
      const to = prompts.map((r) => r.to).sort();
      const exp = [EMAIL.priya, EMAIL.maya, EMAIL.jo, EMAIL.sam, EMAIL.ben].sort();
      assert(JSON.stringify(to) === JSON.stringify(exp), `prompts to ${to}`);
      assert(!newRows.some((r) => r.to === EMAIL.lee || r.to === EMAIL.tom), 'none to Lee/Tom');
      await signInAs(page, 'ana');
      const awayThu = await feedNames(page, '2026-10-15', 'away');
      const missedWed = await feedNames(page, '2026-10-14', 'missed');
      assert(awayThu.includes('Lee Park') && awayThu.includes('Tom Bennett') && awayThu.length === 2, `away Thu ${awayThu}`);
      assert(missedWed.join() === 'Ben Cho,Jo Park,Lee Park', `missed Wed ${missedWed}`);
      return `Clock Thu 15 Oct 16:35 UTC, job run: new prompts for Thu 15 Oct to ${prompts.map((p) => p.to).join(', ')}; none to Lee Park or Tom Bennett. Thursday feed Away: ${awayThu.join(', ')}. Wednesday feed Missed: ${missedWed.join(', ')}.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/');
      const beforeBtn = await page.getByTestId('today-post-Product daily').count();
      assert(beforeBtn === 1, 'Ben had an open Thursday check-in');
      await addOoo(page, '2026-10-15', '2026-10-15');
      await page.goto(BASE + '/');
      const btn = await page.getByTestId('today-post-Product daily').count();
      const ooo = await text(page, 'today-ooo').catch(() => '');
      const card = norm(await page.getByTestId('today-card-Product daily').innerText());
      assert(btn === 0, 'no form');
      const awayThu = await feedNames(page, '2026-10-15', 'away');
      assert(awayThu.includes('Ben Cho'), `Thu away ${awayThu}`);
      return `Before: Ben's Today had a Post update button for Thu 15 Oct. After adding out-of-office Thu 15 – Thu 15 Oct his Today has no form ("${ooo}"; card: "${card}"), and the Thursday feed's Away list is ${awayThu.join(', ')}.`;
    },
  },
  {
    phase: 3,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('slack-webhook-url').fill('http://example.com/hook');
      await page.getByTestId('slack-webhook-save').click();
      await page.waitForLoadState('load');
      const e = await text(page, 'error-message');
      assert(e.includes('Use a Slack incoming webhook URL that starts with https://hooks.slack.com/services/.'), `bad url: ${e}`);
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('slack-webhook-url').fill('https://hooks.slack.com/services/T0000/B0000/XXXXXXXXXXXX');
      await page.getByTestId('slack-webhook-save').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/settings');
      const saved = await text(page, 'slack-webhook-saved');
      assert(saved === 'Saved, ending in XXXX', `saved: ${saved}`);
      const html = await page.content();
      assert(!html.includes('T0000/B0000'), 'URL not shown in full');
      const before = (await outbox(page)).length;
      await signInAs(page, 'maya');
      await page.goto(BASE + '/');
      await page.getByTestId('today-post-Product daily').click();
      await page.waitForLoadState('load');
      await page.getByTestId('checkin-answer-1').fill('Finished the settings redesign');
      await page.getByTestId('checkin-answer-2').fill('Write the empty state copy');
      await page.getByTestId('checkin-blocker-blocked').check();
      await page.getByTestId('checkin-blocker-text').fill('Waiting for copy from marketing');
      await page.getByTestId('checkin-submit').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-15');
      const late = await text(page, 'report-late-Maya Chen');
      assert(late === 'Late', `late ${late}`);
      const ob = await outbox(page);
      const nw = ob.slice(0, ob.length - before);
      const slack = nw.filter((r) => r.channel === 'Slack');
      assert(slack.length === 1 && slack[0].to === 'Slack: Product daily' && slack[0].subject === 'Maya Chen posted Product daily for Thu 15 Oct (late)' && slack[0].status === 'failed' && slack[0].error && slack[0].attempts === '1', `slack: ${JSON.stringify(slack)}`);
      const bl = nw.filter((r) => r.kind === 'blocker_opened');
      assert(bl.length === 2 && bl.every((r) => r.subject === 'New blocker in Product daily: Maya Chen') && bl.map((r) => r.to).sort().join() === [EMAIL.dana, EMAIL.sam].sort().join(), `blocker emails: ${bl.map(fmt)}`);
      await runJob(page);
      const ob2 = await outbox(page);
      const s2 = ob2.find((r) => r.channel === 'Slack' && r.kind === 'report_post');
      assert(s2.attempts === '2', `attempts after rerun ${s2.attempts}`);
      return `Sam saving "http://example.com/hook" → "${e}"; saving the hooks.slack.com URL shows "${saved}" and the page never contains the full URL. Maya submitted her Thursday check-in with "I'm blocked: Waiting for copy from marketing": the feed marks it "${late}"; the outbox has ${fmt(slack[0])} with error "${slack[0].error.slice(0, 80)}", and ${bl.map(fmt).join('; ')}. After another job run the Slack row shows ${s2.attempts} attempts.`;
    },
  },
];
