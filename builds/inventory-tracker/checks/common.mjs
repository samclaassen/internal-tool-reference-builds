import { go, text, assert, submitAndWait, BASE } from './lib.mjs';
export const SEED_TOTALS = { 'GC-32': 13, 'GL-M': 7, 'DS-1G': 8, 'MF-24': 14, 'MH-01': 18, 'VB-10': 6, 'TB-33': 6, 'PT-12': 4 };
export async function itemsRows(page, q = '/') {
  await go(page, q);
  const rows = page.locator('main table tbody tr');
  const out = {};
  for (let i = 0; i < await rows.count(); i++) {
    const r = rows.nth(i);
    const cells = (await r.locator('td').allInnerTexts()).map((c) => c.replace(/\s+/g, ' ').trim());
    const sku = cells.find((c) => /^[A-Z]{2}-[0-9A-Z]+$/.test(c)) || cells[2];
    out[sku] = cells;
  }
  return out;
}
export async function locQty(page, sku) {
  await go(page, '/i/' + sku);
  const rows = page.locator('main table').first().locator('tbody tr');
  const out = {};
  for (let i = 0; i < await rows.count(); i++) {
    const cells = (await rows.nth(i).locator('th,td').allInnerTexts()).map((c) => c.trim());
    out[cells[0]] = parseInt(cells[1], 10);
  }
  const tot = await page.locator('main [data-total]').first().getAttribute('data-total');
  return { ...out, total: Number(tot) };
}
export async function historyRows(page, sku) {
  if (!page.url().endsWith('/i/' + sku)) await go(page, '/i/' + sku);
  const rows = page.locator('main table.history tbody tr');
  const res = [];
  for (let i = 0; i < await rows.count(); i++) res.push((await rows.nth(i).locator('td').allInnerTexts()).map((c) => c.replace(/\s+/g, ' ').trim()));
  return res;
}
export async function outboxRows(page) {
  await go(page, '/outbox');
  const rows = page.locator('main table tbody tr');
  const res = [];
  for (let i = 0; i < await rows.count(); i++) {
    const c = (await rows.nth(i).locator('td').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
    if (c.length >= 4) res.push(c);
  }
  return res;
}
export async function useAt(page, sku, location, qty) {
  await go(page, '/i/' + sku);
  const f = page.locator('main form#use');
  await f.getByLabel('Location').selectOption({ label: (await f.locator('select[name=location_id] option').allTextContents()).find((o) => o.startsWith(location)) });
  await f.locator('input[name=quantity]').fill(String(qty));
  await submitAndWait(page, f.getByRole('button', { name: 'Use', exact: true }));
  return (await text(page, 'main'));
}
export async function moveStock(page, sku, from, to, qty) {
  await go(page, '/i/' + sku);
  const f = page.locator('main form#move');
  const pick = async (name, loc) => { const s = f.locator(`select[name=${name}]`); await s.selectOption({ label: (await s.locator('option').allTextContents()).find((o) => o.startsWith(loc)) }); };
  await pick('from_location_id', from); await pick('to_location_id', to);
  await f.locator('input[name=quantity]').fill(String(qty));
  await submitAndWait(page, f.getByRole('button', { name: 'Move', exact: true }));
  return (await text(page, 'main'));
}
export async function receive(page, po, lines, location = 'Store room') {
  await go(page, '/purchase-orders/' + po);
  const f = page.locator('main form[action*="/receive"]');
  const sel = f.locator('select[name=location_id]');
  await sel.selectOption({ label: (await sel.locator('option').allTextContents()).find((o) => o.startsWith(location)) });
  for (const [sku, n] of Object.entries(lines)) await f.locator(`tr[data-sku="${sku}"] input`).fill(String(n));
  await submitAndWait(page, f.getByRole('button', { name: 'Receive', exact: true }));
  return text(page, 'main');
}
export async function poStatus(page, po) {
  await go(page, '/purchase-orders/' + po);
  return (await page.locator('main .page-head .badge').first().innerText()).trim();
}
export async function runDailyJob(page) {
  await submitAndWait(page, page.locator('[data-devbar]').getByRole('button', { name: 'Run daily job now' }));
  return text(page, 'body');
}
