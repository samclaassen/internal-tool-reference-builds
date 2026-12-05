const { BASE, EMAIL, assert, norm, signInAs, setClock, text, has, post, get } = require('./lib');

async function openOwnCheckin(page, standup = 'Product daily') {
  await page.goto(BASE + '/');
  const post = page.getByTestId(`today-post-${standup}`);
  if (await post.count()) await post.click(); else await page.getByTestId(`today-edit-${standup}`).click();
  await page.waitForLoadState('load');
}

module.exports = [
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'jo');
      await page.goto(BASE + '/');
      const h = await text(page, 'today-heading-Product daily');
      const pd = await text(page, 'today-past-due-Product daily');
      assert(h === 'Product daily · Wed 14 Oct · due 12:00 (Europe/London)', `heading: ${h}`);
      assert(pd === 'Past due: your update will be marked late.', `past due: ${pd}`);
      await openOwnCheckin(page);
      const q2 = await text(page, 'checkin-question-text-2');
      const lt = await text(page, 'checkin-last-time-2');
      assert(q2.includes('What will you do today?') && lt === 'Last time (Tue 13 Oct): Start the offline sync spike', `last time: ${q2} / ${lt}`);
      const ob = await text(page, 'checkin-open-blocker');
      assert(ob.includes('Need staging database access from Ana (since Tue 13 Oct)'), `open blocker: ${ob}`);
      const opts = [];
      for (const a of ['still_blocked', 'unblocked', 'blocked_other', 'none', 'blocked']) if (await page.getByTestId(`checkin-blocker-${a}`).count()) opts.push(a);
      const labels = norm(await page.getByTestId('checkin-question-3').innerText());
      assert(opts.join() === 'still_blocked,unblocked,blocked_other' && /Still blocked/.test(labels) && /Unblocked/.test(labels) && /Blocked by something else/.test(labels), `options: ${opts} ${labels}`);
      await page.getByTestId('checkin-answer-1').fill('Finished the offline sync spike');
      await page.getByTestId('checkin-blocker-still_blocked').check();
      await page.getByTestId('checkin-choice-4-Heavy').check();
      await page.getByTestId('checkin-submit').click();
      await page.waitForLoadState('load');
      const e = await text(page, 'error-message');
      assert(e.includes('Answer "What will you do today?" before submitting.'), `error: ${e}`);
      const st = JSON.parse((await get(page, '/api/today')).body).cards.find((c) => c.standup_name === 'Product daily');
      assert(st.kind === 'open', `still open after refusal: ${st.kind}`);
      return `Jo's Today: "${h}" and "${pd}". The form shows "${lt}" under "${q2}", "${ob}" with the options Still blocked, Unblocked and Blocked by something else (inputs ${opts.join(', ')}). Submitting with only "What will you do today?" empty → "${e}"; the check-in stays open.`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'jo');
      await openOwnCheckin(page);
      await page.getByTestId('checkin-answer-1').fill('Finished the offline sync spike');
      await page.getByTestId('checkin-answer-2').fill('Start the sync conflict UI');
      await page.getByTestId('checkin-blocker-still_blocked').check();
      await page.getByTestId('checkin-choice-4-Heavy').check();
      await page.getByTestId('checkin-submit').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      const late = await text(page, 'report-late-Jo Park');
      assert(late === 'Late', `late: ${late}`);
      const a3 = await text(page, 'report-answer-text-Jo Park-3');
      await page.goto(BASE + '/blockers');
      const line = await text(page, 'blocker-line-Jo Park-Product daily');
      assert(line.endsWith('since Tue 13 Oct · last reported Wed 14 Oct'), `line: ${line}`);
      return `Jo submitted the four answers; the feed shows her report with "${late}" and blocker answer "${a3}". Blockers page: "${line}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'sam');
      const r = await post(page, `/standups/product-daily/checkins/${EMAIL.ben}/2026-10-14/submit`, { q1: 'x', q2: 'y', blocker_action: 'none', q4: 'Light' });
      assert(r.status === 403 && r.body.includes('Only Ben Cho can answer this check-in.'), `direct: ${r.status} ${r.body}`);
      await signInAs(page, 'ben');
      await openOwnCheckin(page);
      await page.getByTestId('checkin-answer-1').fill('Fixed the cart badge count');
      await page.getByTestId('checkin-answer-2').fill('Build the empty cart screen');
      await page.getByTestId('checkin-blocker-blocked').check();
      await page.getByTestId('checkin-blocker-text').fill('Need the empty cart design');
      await page.getByTestId('checkin-submit').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/');
      const posted = await text(page, 'today-posted-Product daily');
      assert(/On time/.test(posted), `posted: ${posted}`);
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      const lateCount = await page.getByTestId('report-late-Ben Cho').count();
      const a3 = await text(page, 'report-answer-text-Ben Cho-3');
      assert(lateCount === 0 && a3 === 'Blocked: Need the empty cart design', `feed: late ${lateCount}, ${a3}`);
      return `Sam's direct submit of Ben's check-in → ${r.status} ${r.body}. Ben submitted "I'm blocked: Need the empty cart design" through the form; his Today reads "${posted}" and the feed shows no "Late" and "${a3}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ben');
      await page.goto(BASE + '/blockers');
      const c = await text(page, 'blockers-count');
      const lines = (await page.locator('[data-testid^="blocker-line-"]').allInnerTexts()).map(norm);
      assert(c === '3 open blockers', `count ${c}`);
      assert(lines.length === 3 && /^Jo Park .*since Tue 13 Oct/.test(lines[0]) && /^Sam Okafor .*since Wed 14 Oct/.test(lines[1]) && /^Ben Cho .*since Wed 14 Oct/.test(lines[2]) && !lines.some((l) => /Leadership weekly/.test(l)), `order: ${lines.join(' | ')}`);
      await signInAs(page, 'dana');
      await page.goto(BASE + '/blockers');
      const c2 = await text(page, 'blockers-count');
      const l2 = (await page.locator('[data-testid^="blocker-line-"]').allInnerTexts()).map(norm);
      assert(c2 === '4 open blockers' && /^Dana Ruiz · Leadership weekly/.test(l2[0]), `Dana: ${c2} ${l2[0]}`);
      return `Ben: "${c}": ${lines.join(' | ')}. Dana: "${c2}", first "${l2[0]}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'lee');
      await page.goto(BASE + '/');
      const n = await text(page, 'today-next-Product daily');
      assert(n === 'Your next Product daily check-in opens Wed 14 Oct at 09:30 (America/Los_Angeles).', `next: ${n}`);
      const forms = await page.getByTestId('today-post-Product daily').count();
      assert(forms === 0, 'no form');
      return `Lee's Today: "${n}", no Post update button.`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'ana');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      const h = await text(page, 'feed-header');
      assert(h === '5 of 6 reported', `header ${h}`);
      const reports = page.locator('[data-testid^="report-name-"]');
      const names = (await reports.allInnerTexts()).map(norm);
      const exp = [['Priya Nair', '01:10'], ['Maya Chen', '05:05'], ['Sam Okafor', '09:50'], ['Ben Cho', '10:00'], ['Jo Park', '10:00']];
      assert(names.join() === exp.map((x) => x[0]).join(), `order ${names}`);
      const ev = [];
      for (const [n, t] of exp) {
        const tt = await text(page, `report-time-${n}`);
        assert(tt === t, `${n} time ${tt}`);
        const late = (await page.getByTestId(`report-late-${n}`).count()) ? ' Late' : '';
        assert((n === 'Jo Park') === !!late, `${n} late flag`);
        ev.push(`${n} ${tt}${late}`);
      }
      const w = norm(await page.getByTestId('feed-waiting').innerText());
      const a = norm(await page.getByTestId('feed-away').innerText());
      const wn = (await page.locator('[data-testid^="feed-waiting-"]:not([data-testid="feed-waiting-count"])').allInnerTexts()).map(norm);
      const an = (await page.locator('[data-testid^="feed-away-"]:not([data-testid="feed-away-count"])').allInnerTexts()).map(norm);
      assert(wn.join() === 'Lee Park' && an.join() === 'Tom Bennett', `waiting ${wn} away ${an}`);
      const missed = await page.locator('[data-testid^="feed-missed-"]:not([data-testid="feed-missed-count"])').count();
      assert(missed === 0, 'no missed');
      return `Ana's Product daily feed for Wed 14 Oct: "${h}"; reports ${ev.join(', ')}; "${w}"; "${a}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'maya');
      await openOwnCheckin(page);
      const ro = await text(page, 'checkin-blocker-readonly');
      const radios = await page.locator('[data-testid^="checkin-blocker-"]:not([data-testid="checkin-blocker-readonly"])').count();
      assert(radios === 0 && ro === 'No blockers', `blocker read-only: ${ro}, ${radios} inputs`);
      await page.getByTestId('checkin-answer-2').fill('Review the settings redesign with Sam and Jo');
      await page.getByTestId('checkin-save').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/feed?date=2026-10-14');
      const a2 = await text(page, 'report-answer-text-Maya Chen-2');
      const ed = await text(page, 'report-edited-Maya Chen');
      const late = await page.getByTestId('report-late-Maya Chen').count();
      assert(a2 === 'Review the settings redesign with Sam and Jo' && ed === 'edited' && late === 0, `feed: ${a2} ${ed} ${late}`);
      await page.goto(BASE + '/');
      const posted = await text(page, 'today-posted-Product daily');
      assert(/On time/.test(posted), `posted ${posted}`);
      return `Maya's edit form shows the blocker answer read-only ("${ro}", no blocker inputs). After saving, the feed shows "${a2}" with "${ed}" and no Late; her Today reads "${posted}".`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/blockers');
      await page.getByTestId('blocker-note-Jo Park-Product daily').fill('Ana granted access');
      await page.getByTestId('blocker-resolve-Jo Park-Product daily').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/blockers');
      const still = await page.getByTestId('blocker-row-Jo Park-Product daily').count();
      assert(still === 0, 'left open list');
      await page.getByTestId('blockers-tab-resolved').click();
      await page.waitForLoadState('load');
      const lines = (await page.locator('[data-testid^="resolved-line-"]').allInnerTexts()).map(norm);
      assert(lines.includes('Resolved by Sam Okafor on Wed 14 Oct: Ana granted access'), `resolved: ${lines}`);
      const samBlocker = JSON.parse((await get(page, '/api/blockers')).body).open.find((b) => b.person_name === 'Sam Okafor');
      await signInAs(page, 'ben');
      const r = await post(page, `/blockers/${samBlocker.id}/resolve`, { note: 'x' });
      assert(r.status === 403 && r.body.includes('Only Sam Okafor, a manager of Product daily or an admin can resolve this blocker.'), `direct: ${r.status} ${r.body}`);
      return `Sam resolved Jo's blocker with the note; it left the open list and the Resolved tab shows "${lines[0]}". Ben's direct request to resolve Sam's blocker → ${r.status} ${r.body}.`;
    },
  },
  {
    phase: 2,
    run: async (page) => {
      await setClock(page, '2026-10-15T00:30');
      await signInAs(page, 'maya');
      const cid = (await page.request.get(BASE + `/api/standups/product-daily/feed?date=2026-10-14`).then((r) => r.json())).reports.find((r) => r.name === 'Maya Chen').check_in_id;
      await page.goto(BASE + `/checkins/${cid}`);
      const m = await text(page, 'checkin-message');
      const forms = await page.getByTestId('checkin-save').count();
      const r = await post(page, `/checkins/${cid}/edit`, { q2: 'Too late' });
      const msg = 'This check-in closed at 00:00 on Thu 15 Oct (Europe/London). Reports can\'t be changed after that.';
      assert(m === msg && forms === 0, `page: ${m}`);
      assert(r.status >= 400 && r.body.includes(msg), `direct: ${r.status} ${r.body}`);
      return `Clock at Thu 15 Oct 00:30 UTC. Maya's Wednesday check-in page shows "${m}" with no Save button, and a direct edit → ${r.status} ${r.body}.`;
    },
  },
];
