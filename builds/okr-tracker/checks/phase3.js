const { BASE, assert, signInAs, bodyText, objCard, krRow } = require('./lib');

const clean = (x) => x.replace(/\s+/g, ' ').trim();
const CRON = process.env.CRON_SECRET || 's3cret';

// Next weekday (0=Sun..6=Sat) strictly after the app's current date, from the dev clock text "Sun, Nov 8, 2026, 04:16".
async function nextWeekday(page, wd) {
  const t = (await page.locator('#app-clock').innerText()).trim();
  const m = t.match(/^\w{3}, (\w{3}) (\d+), (\d{4})/);
  const d = new Date(`${m[1]} ${m[2]}, ${m[3]} 12:00 UTC`);
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== wd);
  return d.toISOString().slice(0, 10);
}

async function setClock(page, isoLocal) {
  await page.goto(BASE + '/');
  await page.getByLabel('Set clock to (company time)').fill(isoLocal);
  await page.getByRole('button', { name: 'Set clock', exact: true }).click();
  await page.waitForLoadState('load');
}

async function outboxRows(page) {
  await page.goto(BASE + '/outbox');
  const rows = page.locator('main tbody tr');
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const cells = (await rows.nth(i).locator('td').allInnerTexts()).map(clean);
    out.push(cells);
  }
  return out;
}

module.exports = [
  // 1
  async (page) => {
    await signInAs(page, 'Nora Quinn');
    const before = (await outboxRows(page)).length;
    await page.goto(BASE + '/');
    const mon = await nextWeekday(page, 1);
    await setClock(page, `${mon}T09:00`);
    await page.getByRole('button', { name: 'Run hourly job now' }).click();
    await page.waitForLoadState('load');
    const all = await outboxRows(page);
    const added = all.length - before;
    const rem = all.filter((r) => r.some((c) => /needs? a check-in/.test(c)));
    assert(added === 2 && rem.length === 2, `two new emails (${added}, reminders ${rem.length}) ${JSON.stringify(all)}`);
    const toBen = rem.find((r) => r.includes('ben@fernway.example'));
    const toSam = rem.find((r) => r.includes('sam@fernway.example'));
    assert(toBen && toSam, 'Ben and Sam');
    // open bodies to check contents
    await page.goto(BASE + '/outbox');
    const openBody = async (who) => {
      const row = page.locator('main tbody tr').filter({ hasText: who }).filter({ hasText: 'check-in' }).first();
      await row.getByText('Show email').click();
      return clean(await row.innerText());
    };
    const benBody = await openBody('ben@fernway.example');
    const samBody = await openBody('sam@fernway.example');
    assert(benBody.includes('Launch the partner program page') && !benBody.includes('Publish 20 help articles'), 'Ben body names partner page: ' + benBody);
    assert(samBody.includes('Publish 20 help articles') && !samBody.includes('Launch the partner program page'), 'Sam body names help articles: ' + samBody);
    // second run via the scheduler endpoint and the button
    const r = await page.request.post(BASE + '/jobs/hourly', { headers: { 'X-Cron-Secret': CRON } });
    await page.goto(BASE + '/');
    await page.getByRole('button', { name: 'Run hourly job now' }).click();
    await page.waitForLoadState('load');
    const after = (await outboxRows(page)).length;
    assert(after === all.length, `no more emails (${after} vs ${all.length})`);
    return `Clock ${mon} 09:00: job queued 2 emails: "${toBen.find((c) => /needs? a check-in/.test(c)).replace(/ Show email.*/, '')}" to Ben, "${toSam.find((c) => /needs? a check-in/.test(c)).replace(/ Show email.*/, '')}" to Sam; endpoint rerun HTTP ${r.status()} and button rerun added 0`;
  },
  // 2
  async (page) => {
    const before = await outboxRows(page);
    await page.goto(BASE + '/');
    const fri = await nextWeekday(page, 5);
    await setClock(page, `${fri}T16:00`);
    await page.getByRole('button', { name: 'Run hourly job now' }).click();
    await page.waitForLoadState('load');
    const all = await outboxRows(page);
    const sums = all.slice(0, all.length - before.length).length ? all.filter((r) => !before.some((b) => b.join() === r.join())) : [];
    const to = sums.map((r) => r.find((c) => c.includes('@'))).sort();
    assert(JSON.stringify(to) === JSON.stringify(['ben@fernway.example', 'nora@fernway.example', 'priya@fernway.example', 'sam@fernway.example']), 'recipients ' + JSON.stringify(to));
    // open each summary body
    await page.goto(BASE + '/outbox');
    const bodies = [];
    for (const who of to) {
      const row = page.locator('main tbody tr').filter({ hasText: who }).filter({ hasText: 'behind pace' }).first();
      const det = row.locator('details, summary');
      if (await row.getByText('Show email').count()) await row.getByText('Show email').click();
      bodies.push(clean(await row.innerText()));
    }
    for (const b of bodies) {
      const behind = b.match(/Behind pace[^]*?(?=At risk or off track|$)/i);
      const risk = b.match(/At risk or off track[^]*?(?=Not checked in|$)/i);
      assert(behind && behind[0].includes('Grow self-serve MRR'), 'MRR behind pace in ' + b.slice(0, 300));
      assert(risk && risk[0].includes('Grow self-serve MRR'), 'MRR at risk in ' + b.slice(0, 300));
    }
    const subj = sums[0].find((c) => /behind pace/.test(c)).replace(/ Show email$/, '');
    return `Clock ${fri} 16:00: one summary each to ${to.join(', ')}, subject "${subj}"; each body lists Grow self-serve MRR under behind pace and under at risk or off track`;
  },
  // 3
  async (page) => {
    await page.goto(BASE + '/cycles');
    await page.getByRole('link', { name: 'Close Q4 2026' }).click();
    await page.waitForLoadState('load');
    await page.getByLabel('Carry forward "Sign 10 new partners" to Q1 2027').check();
    await page.getByRole('button', { name: 'Close Q4 2026 and record final scores' }).click();
    await page.waitForLoadState('load');
    await page.goto(BASE + '/?cycle=cycle_q4_2026');
    const card = objCard(page, 'Answer customers faster');
    const ct = clean(await card.innerText());
    assert(ct.includes('Final score: 0.7'), 'score 0.7: ' + ct.slice(0, 200));
    const finals = [];
    for (const r of await page.locator('article.objective tbody tr').all()) {
      const cells = (await r.locator('td').allInnerTexts()).map(clean);
      finals.push(cells[0]);
      assert(/^\d+%/.test(cells[0]), 'final progress shown');
    }
    assert(finals.length === 10, '10 KRs keep final progress');
    const sel = page.getByLabel('Cycle', { exact: true });
    const opts = await sel.locator('option').allTextContents();
    const q1 = opts.find((o) => o.startsWith('Q1 2027'));
    assert(q1, 'Q1 2027 exists: ' + opts.join(','));
    await sel.selectOption({ label: q1 });
    await page.locator('main h2', { hasText: /^Q1 2027/ }).first().waitFor();
    await page.waitForLoadState('load');
    const row = krRow(page.locator('main'), 'Sign 10 new partners');
    const rt = clean(await row.innerText());
    assert(/3 partners → 10 partners/.test(rt), 'start 3 target 10: ' + rt);
    return `Answer customers faster: Final score 0.7; 10 Q4 key results show final progress (${finals.join(', ')}); Q1 2027 created (${q1}) with "Sign 10 new partners" ${rt.match(/3 partners → 10 partners/)[0]}`;
  },
  // 4
  async (page) => {
    await signInAs(page, 'Ben Ortiz');
    const ui = await page.goto(BASE + '/key-results/kr_revenue_2/check-in');
    const ut = clean(await page.locator('main').innerText());
    assert(ut.includes('Q4 2026 is closed.'), 'UI message: ' + ut.slice(0, 200));
    const r = await page.request.post(BASE + '/key-results/kr_revenue_2/check-ins', { form: { value: '50000', confidence: 'on_track', comment: 'After close' }, maxRedirects: 0 });
    const body = await r.text();
    assert(r.status() >= 400 && body.includes('Q4 2026 is closed.'), 'direct ' + r.status());
    await page.goto(BASE + '/key-results/kr_revenue_2');
    assert(!(await bodyText(page)).includes('After close'), 'not saved');
    return `Check-in form for Self-serve MRR (HTTP ${ui.status()}) shows "Q4 2026 is closed."; direct POST HTTP ${r.status()} with "Q4 2026 is closed."`;
  },
  // 5
  async (page) => {
    await page.goto(BASE + '/');
    const sel = page.getByLabel('Cycle', { exact: true });
    const opts = await sel.locator('option').allTextContents();
    await sel.selectOption({ label: opts.find((o) => o.startsWith('Q3 2026')) });
    await page.locator('main h2', { hasText: /^Q3 2026/ }).first().waitFor();
    await page.waitForLoadState('load');
    const card = objCard(page, 'Launch self-serve checkout');
    const ct = clean(await card.innerText());
    assert(ct.includes('Final score: 0.8'), 'Q3 final 0.8: ' + ct.slice(0, 200));
    return 'Q3 2026: "Launch self-serve checkout" Final score: 0.8';
  },
];
