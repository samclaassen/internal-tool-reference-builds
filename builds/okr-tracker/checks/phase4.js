const fs = require('fs');
const { BASE, assert, signInAs, bodyText, objCard, krRow } = require('./lib');

const clean = (x) => x.replace(/\s+/g, ' ').trim();

function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.length > 1);
}

module.exports = [
  // 1
  async (page) => {
    await signInAs(page, 'Mia Chen');
    await page.getByRole('link', { name: 'Alignment' }).first().click();
    await page.waitForLoadState('load');
    const card = (t) => page.locator('main article, main section.card, main .card').filter({ has: page.getByRole('heading', { name: t, exact: true }) }).first();
    const g = clean(await card('Grow revenue from self-serve customers').innerText());
    const k = clean(await card('Keep customers longer').innerText());
    assert(g.includes('Build a partner channel') && g.includes('Make the trial easier to start') && !g.includes('Answer customers faster'), 'grow card: ' + g);
    assert(k.includes('Answer customers faster') && !k.includes('Build a partner channel') && !k.includes('Make the trial easier to start'), 'keep card: ' + k);
    return `Under "Grow revenue from self-serve customers": Build a partner channel, Make the trial easier to start; under "Keep customers longer": Answer customers faster (viewed as Mia)`;
  },
  // 2
  async (page) => {
    await page.goto(BASE + '/key-results/kr_revenue_2');
    // check-ins from the history
    const hist = await page.locator('#check-in-history tbody tr').all();
    const values = [];
    for (const r of hist) values.push(clean((await r.locator('td').allInnerTexts())[2]));
    const chart = page.locator('#weekly-chart');
    assert(await chart.isVisible(), 'chart visible');
    const pts = chart.locator('.week-point');
    const n = await pts.count();
    assert(n >= 2, 'weekly points ' + n);
    const titles = [];
    for (let i = 0; i < n; i++) titles.push(await pts.nth(i).locator('title').textContent());
    assert(titles.every((t, i) => t.startsWith(`Week ${i + 1}`)), 'one point per week: ' + titles.join(' | '));
    const weekRows = clean(await page.locator('table').filter({ hasText: 'Weekly points of the chart' }).innerText());
    for (const v of values) assert(weekRows.includes(v), `check-in value ${v} plotted`);
    const line = chart.locator('.expected-line');
    assert((await line.count()) === 1, 'one expected line');
    const [x1, y1, x2, y2] = await Promise.all(['x1', 'y1', 'x2', 'y2'].map((a) => line.getAttribute(a)));
    // axis: 0% gridline and 100% gridline positions from the y-axis labels
    const ylab = async (label) => Number(await chart.locator('text', { hasText: new RegExp(`^${label}$`) }).first().getAttribute('y')) - 4;
    const y0 = await ylab('0%'); const y100 = await ylab('100%');
    const axis = chart.locator('line').first();
    const ax1 = await axis.getAttribute('x1'); const ax2 = await axis.getAttribute('x2');
    assert(Number(y1) === y0 && Number(y2) === y100 && x1 === ax1 && x2 === ax2, `expected line ${x1},${y1} → ${x2},${y2} vs axis ${ax1}-${ax2}, 0%=${y0}, 100%=${y100}`);
    const lt = clean(await page.locator('main').innerText());
    assert(lt.includes('Expected pace: 0% at the start to 100% at the end'), 'legend');
    return `${n} weekly points (${titles.join(' | ')}); check-in values ${values.join(', ')} appear in the weekly points; one straight dashed expected-pace line from 0% at the cycle start (x=${x1}) to 100% at the cycle end (x=${x2})`;
  },
  // 3
  async (page) => {
    await page.goto(BASE + '/');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download Q4 2026 as CSV' }).click()]);
    const p = await dl.path();
    const rows = parseCsv(fs.readFileSync(p, 'utf8'));
    const head = rows[0];
    const data = rows.slice(1);
    assert(data.length === 10, 'rows ' + data.length);
    const col = (n) => head.indexOf(n);
    for (const c of ['progress %', 'pace', 'confidence', 'last check-in date']) assert(col(c) >= 0, 'column ' + c);
    await page.goto(BASE + '/');
    let compared = 0;
    for (const r of data) {
      const card = objCard(page, r[col('objective')]);
      const cells = (await krRow(card, r[col('key result')]).locator('td').allInnerTexts()).map(clean);
      const pagePct = cells[0].match(/^(\d+)%/)[1];
      const pace = cells[1] === 'No pace' ? '' : cells[1];
      assert(r[col('progress %')] === pagePct, `${r[col('key result')]} progress ${r[col('progress %')]} vs ${pagePct}`);
      assert((r[col('pace')] || '') === pace || (pace === '' && /no pace/i.test(r[col('pace')])), `${r[col('key result')]} pace ${r[col('pace')]} vs ${cells[1]}`);
      assert(r[col('confidence')] === cells[2], `confidence ${r[col('confidence')]} vs ${cells[2]}`);
      const m = cells[4].match(/^(\w{3}) (\d+)/);
      const d = new Date(`${m[1]} ${m[2]}, 2026 12:00 UTC`);
      assert(r[col('last check-in date')].endsWith(`-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`), 'date ' + r[col('last check-in date')] + ' vs ' + cells[4]);
      compared++;
    }
    return `okrs CSV ${dl.suggestedFilename()}: 10 rows; progress, pace, confidence and last check-in matched the OKRs page for ${compared} of 10 key results (e.g. ${data[1].slice(4, 5)} ${data[1][col('progress %')]}% ${data[1][col('pace')]} ${data[1][col('confidence')]} ${data[1][col('last check-in date')]})`;
  },
  // 4
  async (page) => {
    await signInAs(page, 'Nora Quinn');
    await page.goto(BASE + '/objectives/obj_retention/edit');
    await page.getByRole('button', { name: 'Delete objective' }).click();
    await page.waitForLoadState('load');
    const msg = clean(await page.locator('.errors').first().innerText());
    assert(msg.includes('Answer customers faster'), 'message names the aligned objective: ' + msg);
    const r = await page.request.post(BASE + '/objectives/obj_retention/delete', { maxRedirects: 0 });
    assert(r.status() >= 400, 'direct ' + r.status());
    await page.goto(BASE + '/');
    assert((await objCard(page, 'Keep customers longer').count()) === 1, 'still there');
    return `Delete refused: "${msg}"; direct POST HTTP ${r.status()}; objective still on the OKRs page`;
  },
];
