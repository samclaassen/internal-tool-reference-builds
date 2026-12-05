const { BASE, assert, click, signInAs, setClock, mainText, direct } = require('./lib');

const IVY_MGR = 'Ivy delivered the billing export on time and mentored Leo through his first on-call week.';

async function reminderRows(page) {
  await page.goto(BASE + '/outbox');
  const rows = page.getByTestId('outbox-row');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const cells = (await rows.nth(i).locator('td').allTextContents()).map((s) => s.trim());
    if (cells[1] === 'reminder') out.push({ to: cells[2], subject: cells[3], status: cells[4] });
  }
  return out;
}

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1);
}

module.exports = [
  // 1. Mon Oct 19 09:00: job sends one self-review reminder each to Leo, Ella, Marcus, Hannah; again nothing.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    const now = await setClock(page, '2026-10-19T09:00');
    await page.goto(BASE + '/outbox');
    await click(page, 'Run reminder job now');
    const first = await reminderRows(page);
    const to = first.map((r) => r.to).sort();
    assert(JSON.stringify(to) === JSON.stringify(['ella@pinecrest.example', 'hannah@pinecrest.example', 'leo@pinecrest.example', 'marcus@pinecrest.example']), 'recipients ' + to);
    assert(first.every((r) => r.subject === 'Your self review is due in 3 days'), 'subjects ' + first.map((r) => r.subject));
    await click(page, 'Run reminder job now');
    const second = await reminderRows(page);
    assert(second.length === 4, 'second run added ' + (second.length - 4));
    // the cron endpoint, too
    const r = await page.context().request.post(BASE + '/cron/reminders', { headers: { 'X-Cron-Secret': 'devsecret' } });
    const third = await reminderRows(page);
    assert(r.status() === 200 && third.length === 4, 'cron run added ' + (third.length - 4));
    const bad = await page.context().request.post(BASE + '/cron/reminders', { headers: { 'X-Cron-Secret': 'wrong' }, failOnStatusCode: false });
    assert(bad.status() === 403, 'wrong secret refused');
    return `Clock ${now}: first run -> 4 reminder emails "Your self review is due in 3 days" to ${to.join(', ')}; second UI run and a cron run (X-Cron-Secret) -> still 4; wrong secret -> 403`;
  },
  // 2. Oct 23: overdue list shows four self reviews.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    const now = await setClock(page, '2026-10-23T09:00');
    await page.goto(BASE + '/cycles/c_h2_2026');
    const rows = page.locator('tr[data-testid="overdue-row"][data-step="self"]');
    const who = (await rows.locator('[data-testid="overdue-who"]').allInnerTexts()).map((s) => s.trim()).sort();
    assert(JSON.stringify(who) === JSON.stringify(['Ella Ford', 'Hannah Cole', 'Leo Grant', 'Marcus Webb']), 'overdue ' + who);
    const all = await page.locator('tr[data-testid="overdue-row"]').count();
    assert(all === 4, 'only four overdue rows, got ' + all);
    return `Clock ${now}: Overdue (${all}) lists self reviews for ${who.join(', ')}`;
  },
  // 3. Ivy's history: H1 (4, Exceeds, acknowledged), H2 in progress; Ivy sees H1 released review but nothing of H2 beyond her self review.
  async (page) => {
    // Give H2 something Ivy must not see: Marcus submits her manager review (clock is Oct 23).
    await signInAs(page, 'Marcus Webb');
    await page.goto(BASE + '/reviews/r_h2_ivy');
    await page.locator('textarea[name="q_went_well"]').fill(IVY_MGR);
    await page.locator('textarea[name="q_do_better"]').fill('Take on more of the planning for the payments team next half.');
    for (const [n, v] of [['q_quality', '4'], ['q_collaboration', '5'], ['q_ownership', '4'], ['q_overall', '4']]) await page.locator(`select[name="${n}"]`).selectOption(v);
    await click(page, 'Submit manager review');
    assert((await mainText(page)).includes('Your manager review is submitted.'), 'Marcus submitted Ivy');
    await signInAs(page, 'Hannah Cole');
    await page.goto(BASE + '/people/p_ivy/history');
    const h1s = (await page.getByTestId('history-status-r_h1_ivy').innerText()).trim();
    const h1f = (await page.getByTestId('history-final-r_h1_ivy').innerText()).trim();
    const h2s = (await page.getByTestId('history-status-r_h2_ivy').innerText()).trim();
    assert(/acknowledged/i.test(h1s) && h1f.includes('4, Exceeds expectations'), 'H1 ' + h1s + ' ' + h1f);
    assert(/In progress/.test(h2s), 'H2 ' + h2s);
    await signInAs(page, 'Ivy Tan');
    await page.goto(BASE + '/history');
    const ht = await mainText(page);
    assert(ht.includes('H1 2026') && ht.includes('4, Exceeds expectations'), 'Ivy H1 in history');
    assert((await page.getByTestId('history-row-r_h2_ivy').count()) === 0, 'no H2 row');
    await page.goto(BASE + '/reviews/r_h1_ivy');
    const h1t = await mainText(page);
    assert(/Manager review/.test(h1t) && h1t.includes('4, Exceeds expectations'), 'H1 review readable');
    await page.goto(BASE + '/reviews/r_h2_ivy');
    const h2html = await page.content();
    assert(h2html.includes('I shipped the new billing export'), 'own self review');
    for (const s of [IVY_MGR, 'Exceeds expectations', 'payments team']) assert(!h2html.includes(s), 'H2 leaks ' + s);
    const j = await (await page.context().request.get(BASE + '/history', { headers: { Accept: 'application/json' } })).text();
    assert(!j.includes(IVY_MGR), 'history JSON leaks');
    return `Admin history: H1 2026 "${h1s}", "${h1f}"; H2 2026 "${h2s}". Ivy's /history lists H1 2026 (4, Exceeds expectations) and no H2 row; H1 review readable; H2 page shows only her self review (Marcus's submitted manager review and rating absent)`;
  },
  // 4. Export: seven rows with each step's status and date; final rating only where manager section submitted.
  async (page) => {
    await signInAs(page, 'Hannah Cole');
    await page.goto(BASE + '/cycles/c_h2_2026');
    const href = await page.getByTestId('export-csv').getAttribute('href');
    const res = await page.context().request.get(BASE + href);
    const rows = parseCsv(await res.text());
    const head = rows[0];
    const body = rows.slice(1);
    assert(body.length === 7, 'seven rows, got ' + body.length);
    const col = (n) => head.indexOf(n);
    for (const n of ['Self status', 'Self submitted date', 'Manager status', 'Manager submitted date', 'Final rating', 'Peers approved', 'Peers submitted', 'Released date', 'Acknowledged date']) assert(col(n) >= 0, 'column ' + n);
    const ev = [];
    for (const r of body) {
      const ms = r[col('Manager status')], fr = r[col('Final rating')];
      assert(r[col('Self status')] && ms, `${r[0]} has statuses`);
      if (r[col('Self status')] === 'submitted') assert(/^\d{4}-\d{2}-\d{2}$/.test(r[col('Self submitted date')]), r[0] + ' self date');
      if (ms === 'submitted') { assert(/^\d{4}-\d{2}-\d{2}$/.test(r[col('Manager submitted date')]), r[0] + ' mgr date'); assert(fr !== '', r[0] + ' final filled'); }
      else assert(fr === '', r[0] + ' final empty');
      ev.push(`${r[0]}: self ${r[col('Self status')]}${r[col('Self submitted date')] ? ' ' + r[col('Self submitted date')] : ''}, manager ${ms}${r[col('Manager submitted date')] ? ' ' + r[col('Manager submitted date')] : ''}, final "${fr}"`);
    }
    assert(body.filter((r) => r[col('Final rating')] !== '').length === 1, 'exactly one final rating (Ivy)');
    return `${body.length} rows; columns: ${head.join(', ')}. ${ev.join('; ')}`;
  },
];
