const { BASE, EMAIL, assert, norm, signInAs, setClock, runJob, text, has, post, get } = require('./lib');

function parseCsv(s) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}

async function insightsRow(page, name) {
  const k = name === 'team' ? 'team' : name;
  const g = async (col) => text(page, name === 'team' ? `insights-team-${col}` : `insights-${col}-${k}`);
  return { onTime: await g('on-time'), late: await g('late'), missed: await g('missed'), away: await g('away'), reported: await g('reported') };
}

async function setRange(page, from, to) {
  await page.getByTestId('insights-from').fill(from);
  await page.getByTestId('insights-to').fill(to);
  await page.getByTestId('insights-apply').click();
  await page.waitForLoadState('load');
}

async function outboxRows(page) {
  await signInAs(page, 'ana');
  const r = JSON.parse((await get(page, '/api/outbox')).body);
  await page.goto(BASE + '/admin/outbox');
  return r.notifications;
}

module.exports = [
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/insights');
      const range = await text(page, 'insights-range');
      assert(range === 'Wed 30 Sep – Tue 13 Oct', `range ${range}`);
      const exp = {
        'Sam Okafor': ['7', '0', '0', '0', '7 of 7 (100%)'], 'Ben Cho': ['5', '1', '1', '0', '6 of 7 (86%)'], 'Lee Park': ['5', '2', '0', '0', '7 of 7 (100%)'],
        'Maya Chen': ['6', '1', '0', '0', '7 of 7 (100%)'], 'Jo Park': ['3', '1', '3', '0', '4 of 7 (57%)'], 'Priya Nair': ['6', '1', '0', '0', '7 of 7 (100%)'],
        'Tom Bennett': ['4', '0', '1', '2', '4 of 5 (80%)'], team: ['36', '6', '5', '2', '42 of 47 (89%)'],
      };
      const ev = [];
      for (const [n, e] of Object.entries(exp)) {
        const r = await insightsRow(page, n);
        const got = [r.onTime, r.late, r.missed, r.away, r.reported];
        assert(JSON.stringify(got) === JSON.stringify(e), `${n}: ${got}`);
        ev.push(`${n === 'team' ? 'Team' : n} ${got.slice(0, 4).join('/')} ${r.reported}`);
      }
      const rows = await page.locator('[data-testid^="insights-row-"]').count();
      assert(rows === 8, `7 people + team, got ${rows}`);
      return `Sam's Insights opens on "${range}". Rows (on time/late/missed/away, reported): ${ev.join('; ')}.`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/insights');
      await setRange(page, '2026-10-05', '2026-10-14');
      const range = await text(page, 'insights-range');
      const sam = await insightsRow(page, 'Sam Okafor'); const jo = await insightsRow(page, 'Jo Park'); const ben = await insightsRow(page, 'Ben Cho'); const team = await insightsRow(page, 'team');
      assert(range === 'Mon 5 – Wed 14 Oct', `range ${range}`);
      assert(sam.reported === '8 of 8 (100%)' && jo.reported === '4 of 7 (57%)' && ben.reported === '6 of 7 (86%)' && team.reported === '45 of 50 (90%)', `${sam.reported} ${jo.reported} ${ben.reported} ${team.reported}`);
      return `Range "${range}": Sam Okafor ${sam.reported}, Jo Park ${jo.reported}, Ben Cho ${ben.reported}, Team ${team.reported} (team on time/late/missed/away ${team.onTime}/${team.late}/${team.missed}/${team.away}).`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'ben');
      const resp = await page.goto(BASE + '/standups/product-daily/insights');
      const e1 = await text(page, 'error-message');
      assert(e1.includes('Only managers of Product daily and admins can see insights.') && resp.status() === 403, `insights: ${resp.status()} ${e1}`);
      const r = await page.request.get(BASE + '/standups/product-daily/export?from=2026-10-13&to=2026-10-14', { maxRedirects: 0 });
      const b = await r.text();
      assert(r.status() === 403 && b.includes('Only managers of Product daily and admins can export reports.') && !/text\/csv/.test(r.headers()['content-type'] || ''), `export: ${r.status()}`);
      await signInAs(page, 'sam');
      const resp2 = await page.goto(BASE + '/standups/leadership-weekly/insights');
      const e2 = await text(page, 'error-message');
      assert(e2.includes('Only managers of Leadership weekly and admins can see insights.') && resp2.status() === 403, `LW: ${resp2.status()} ${e2}`);
      return `Ben opening Product daily Insights by URL → ${resp.status()} "${e1}"; direct export request → ${r.status()} with "Only managers of Product daily and admins can export reports." and no CSV. Sam opening Leadership weekly Insights → ${resp2.status()} "${e2}".`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/insights');
      await setRange(page, '2026-10-13', '2026-10-14');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('insights-export').click()]);
      const fname = dl.suggestedFilename();
      const fs = require('fs');
      const p = await dl.path();
      const csv = fs.readFileSync(p, 'utf8');
      const rows = parseCsv(csv).filter((r) => !(r.length === 1 && r[0] === ''));
      const header = rows[0];
      const data = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
      assert(header.join(',') === 'standup,report_date,person,email,schedule_zone,status,prompt_at,due_at,submitted_at,edited_at,question,answer', `header ${header}`);
      assert(data.length === 40, `40 rows, got ${data.length}`);
      assert(fname === 'product-daily-2026-10-13-to-2026-10-14.csv', `filename ${fname}`);
      const s = data.find((r) => r.person === 'Sam Okafor' && r.report_date === '2026-10-14' && r.question === 'Anything blocking you?');
      assert(s && s.status === 'on_time' && s.submitted_at === '2026-10-14T13:50:00Z' && s.answer === 'Blocked: Waiting on Apple review for the 4.2 build', `Sam row ${JSON.stringify(s)}`);
      const tom = data.filter((r) => r.person === 'Tom Bennett');
      assert(tom.length === 2 && tom.every((r) => r.status === 'away' && r.question === '' && r.answer === ''), `Tom rows ${JSON.stringify(tom)}`);
      return `Export CSV downloaded "${fname}" with the header row and ${data.length} data rows. Sam Okafor's 2026-10-14 "Anything blocking you?" row: status ${s.status}, submitted_at ${s.submitted_at}, answer "${s.answer}". Tom Bennett's rows: ${tom.map((r) => `${r.report_date} ${r.status}, question "${r.question}", answer "${r.answer}"`).join('; ')}.`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('settings-pause').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/standups/product-daily/settings');
      const st = await text(page, 'settings-status');
      const pv = await text(page, 'preview-date-Lee Park');
      assert(st === 'Paused' && pv === 'Paused', `status ${st} preview ${pv}`);
      await setClock(page, '2026-10-14T16:35');
      await runJob(page);
      let ob = await outboxRows(page);
      assert(!ob.some((r) => r.kind === 'prompt' && r.to === EMAIL.lee), 'no Lee prompt while paused');
      await signInAs(page, 'lee');
      await page.goto(BASE + '/');
      const lp = await text(page, 'today-paused-Product daily');
      assert(lp === 'Product daily is paused.', `Lee today ${lp}`);
      await signInAs(page, 'jo');
      await page.goto(BASE + '/');
      await page.getByTestId('today-post-Product daily').click();
      await page.waitForLoadState('load');
      await page.getByTestId('checkin-answer-1').fill('Finished the offline sync spike');
      await page.getByTestId('checkin-answer-2').fill('Start the sync conflict UI');
      await page.getByTestId('checkin-blocker-still_blocked').check();
      await page.getByTestId('checkin-submit').click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/');
      const jp = await text(page, 'today-posted-Product daily');
      assert(/Late/.test(jp), `Jo posted ${jp}`);
      await signInAs(page, 'sam');
      await page.goto(BASE + '/standups/product-daily/settings');
      await page.getByTestId('settings-resume').click();
      await page.waitForLoadState('load');
      await runJob(page);
      ob = await outboxRows(page);
      const lee = ob.filter((r) => r.kind === 'prompt' && r.to === EMAIL.lee);
      assert(lee.length === 1 && lee[0].subject === 'Product daily for Wed 14 Oct: post your update by 12:00 (America/Los_Angeles)', `Lee prompts ${JSON.stringify(lee)}`);
      return `Sam paused Product daily (settings "${st}", Lee's preview "${pv}"). At 16:35 UTC the job queued no prompt to Lee Park and his Today reads "${lp}"; Jo still submitted her open Wednesday check-in ("${jp}"). After Resume and another run the outbox has the prompt "${lee[0].subject}" to Lee.`;
    },
  },
  {
    phase: 4,
    run: async (page) => {
      const before = new Set((await outboxRows(page)).map((r) => r.id));
      await setClock(page, '2026-10-26T09:00');
      await runJob(page);
      const ob1 = await outboxRows(page);
      const new1 = ob1.filter((r) => !before.has(r.id) && r.kind === 'prompt' && /^Product daily/.test(r.subject));
      assert(new1.length === 1 && new1[0].to === EMAIL.priya && /Mon 26 Oct/.test(new1[0].subject), `09:00 prompts ${JSON.stringify(new1.map((r) => [r.to, r.subject]))}`);
      const seen = new Set(ob1.map((r) => r.id));
      await setClock(page, '2026-10-26T09:35');
      await runJob(page);
      const ob2 = await outboxRows(page);
      const new2 = ob2.filter((r) => !seen.has(r.id) && r.kind === 'prompt' && /^Product daily/.test(r.subject));
      const to2 = new2.map((r) => r.to).sort();
      assert(JSON.stringify(to2) === JSON.stringify([EMAIL.jo, EMAIL.maya, EMAIL.tom].sort()) && new2.every((r) => /Mon 26 Oct/.test(r.subject)), `09:35 prompts ${to2}`);
      return `Clock Mon 26 Oct 09:00 UTC, job run: the only new Product daily prompt is "${new1[0].subject}" to ${new1[0].to}. At 09:35 UTC another run adds prompts to ${new2.map((r) => r.to).join(', ')} ("${new2[0].subject}").`;
    },
  },
];
