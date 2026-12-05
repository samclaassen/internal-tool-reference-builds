import { BASE, assert, signInAs, direct } from './harness.mjs';

export default [
  async ({ page }) => {
    await signInAs(page, 'Grace Lee');
    await page.goto(BASE + '/admin/reports');
    await page.getByTestId('report-week').fill('2026-10-05');
    await Promise.all([page.waitForURL(/week=2026-10-05/), page.getByTestId('report-show').click()]);
    const util = async (room) => (await page.locator(`[data-testid="report-row"][data-room="${room}"]`).getByTestId('util').textContent()).trim();
    const a = await util('Atlas'), b = await util('Birch'), c = await util('Cedar');
    const ns = (await page.getByTestId('report-noshow').textContent()).replace(/\s+/g, ' ').trim();
    assert(a === '40%' && b === '20%' && c === '6%', `util ${a} ${b} ${c}`);
    assert(ns.startsWith('No-show rate: 13% (3 of 23 bookings released)'), 'noshow ' + ns);
    return `Week of Mon Oct 5: Atlas ${a}, Birch ${b}, Cedar ${c}; "${ns}".`;
  },
  async ({ page }) => {
    await page.goto(BASE + '/admin/reports?week=2026-10-05');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('report-csv').click()]);
    const text = await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8');
    const lines = text.trim().split(/\r?\n/);
    const rows = lines.slice(1).map((l) => l.split(','));
    const byRoom = Object.fromEntries(rows.map((r) => [r[0], r]));
    assert(lines[0] === 'Room,Floor,Capacity,Office hours,Booked hours used,Utilisation %,Bookings,Released,No-show %', 'header ' + lines[0]);
    assert(rows.length === 5 && new Set(rows.map((r) => r[0])).size === 5, 'rows ' + rows.length);
    assert(byRoom.Boardroom?.[5] === '0' && byRoom['Phone booth']?.[5] === '0' && byRoom.Atlas[5] === '40' && byRoom.Birch[5] === '20' && byRoom.Cedar[5] === '6', JSON.stringify(byRoom));
    return `${dl.suggestedFilename()}: header "${lines[0]}"; ${rows.length} rows, one per room: ${rows.map((r) => `${r[0]} ${r[5]}%`).join(', ')}.`;
  },
  async ({ page }) => {
    await signInAs(page, 'Omar Ali');
    const links = (await page.locator('header a').allTextContents()).join('|');
    assert(!links.includes('Reports'), 'Reports offered');
    const r1 = await direct(page, 'GET', '/admin/reports?week=2026-10-05');
    const r2 = await direct(page, 'GET', '/admin/reports.csv?week=2026-10-05');
    assert(r1.status() === 403 && r2.status() === 403, `${r1.status()} ${r2.status()}`);
    return `Omar's menu: ${links}. GET /admin/reports -> ${r1.status()}; GET /admin/reports.csv -> ${r2.status()}.`;
  },
];
