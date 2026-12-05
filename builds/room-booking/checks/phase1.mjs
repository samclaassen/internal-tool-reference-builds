import { BASE, assert, signInAs, direct, openDb } from './harness.mjs';

async function bookingText(page, room) {
  return (await page.locator(`[data-testid="booking"][data-room="${room}"]`).allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
}
async function openFloor(page, name) {
  await page.getByTestId('floor-tab').filter({ hasText: name }).click();
  await page.waitForLoadState('load');
}

export default [
  async ({ page }) => {
    await signInAs(page, 'Grace Lee');
    await openFloor(page, 'Floor 3');
    const atlas = await bookingText(page, 'Atlas');
    const board = await bookingText(page, 'Boardroom');
    assert(atlas.some((t) => t.includes('Omar Ali') && t.includes('10:00 to 11:00')), 'Atlas block: ' + JSON.stringify(atlas));
    assert(board.some((t) => t.includes('Zoe Hart') && t.includes('13:00 to 14:00')), 'Boardroom block: ' + JSON.stringify(board));
    await openFloor(page, 'Floor 2');
    const birch = await bookingText(page, 'Birch');
    assert(birch.some((t) => t.includes('Priya Nair') && t.includes('14:00 to 15:00')), 'Birch block: ' + JSON.stringify(birch));
    return `Floor 3: Atlas "${atlas[0]}", Boardroom "${board[0]}"; Floor 2: Birch "${birch[0]}".`;
  },
  async ({ page }) => {
    await page.goto(BASE + '/');
    await page.getByTestId('capacity-filter').selectOption({ label: '8 or more' });
    await page.getByTestId('apply-filters').click();
    await page.waitForLoadState('load');
    const seen = [];
    for (const tab of await page.getByTestId('floor-tab').allTextContents()) {
      await openFloor(page, tab.replace(/\s*\(\d+\)$/, ''));
      seen.push(...(await page.getByTestId('room-row').evaluateAll((els) => els.map((e) => e.dataset.room))));
    }
    assert(JSON.stringify(seen.sort()) === JSON.stringify(['Atlas', 'Boardroom']), 'rooms shown: ' + JSON.stringify(seen));
    const tabs = (await page.getByTestId('floor-tab').allTextContents()).join(', ');
    return `With "8 or more", every floor tab together shows only ${seen.join(' and ')} (tabs: ${tabs}).`;
  },
  async ({ page }) => {
    await signInAs(page, 'Omar Ali');
    const links = (await page.locator('header a').allTextContents()).join('|');
    for (const admin of ['Floors and spaces', 'Blocks', 'Groups', 'People', 'Settings', 'Room displays', 'Outbox', 'Reports']) assert(!links.includes(admin), 'admin link offered: ' + admin);
    const getRes = await direct(page, 'GET', '/admin/spaces');
    const postRes = await direct(page, 'POST', '/admin/spaces/s_atlas', { name: 'Renamed by Omar', floor_id: 'f_3', kind: 'room', capacity: '99' });
    assert(getRes.status() === 403 && postRes.status() === 403, `statuses ${getRes.status()} ${postRes.status()}`);
    const db = openDb();
    const row = db.prepare("SELECT name, capacity FROM space WHERE id = 's_atlas'").get(); db.close();
    assert(row.name === 'Atlas' && row.capacity === 10, 'space changed: ' + JSON.stringify(row));
    return `Omar's menu: ${links}. GET /admin/spaces -> ${getRes.status()}; POST /admin/spaces/s_atlas -> ${postRes.status()} (${(await postRes.json()).error}); Atlas still "Atlas", capacity 10.`;
  },
  async () => {
    const db = openDb();
    const omar = db.prepare("SELECT starts_at FROM booking WHERE space_id = 's_atlas' AND title = 'Client call prep'").get();
    const t0 = Date.parse(omar.starts_at) + 5 * 3600000; // 15:00 local
    const ins = db.prepare("INSERT INTO booking (id, space_id, person_id, title, starts_at, ends_at, status, created_by) VALUES (?, 's_atlas', 'p_ben', ?, ?, ?, 'booked', 'p_ben')");
    ins.run('direct_1', 'Direct insert 1', new Date(t0).toISOString(), new Date(t0 + 3600000).toISOString());
    let err = null;
    try { ins.run('direct_2', 'Direct insert 2', new Date(t0 + 1800000).toISOString(), new Date(t0 + 5400000).toISOString()); } catch (e) { err = e.message; }
    let err2 = null;
    try { ins.run('direct_3', 'Direct insert 3', omar.starts_at, new Date(Date.parse(omar.starts_at) + 1800000).toISOString()); } catch (e) { err2 = e.message; }
    const n = db.prepare("SELECT count(*) AS n FROM booking WHERE id LIKE 'direct_%'").get().n; db.close();
    assert(err && /OVERLAP/.test(err) && err2 && /OVERLAP/.test(err2) && n === 1, `errors: ${err} / ${err2}; rows ${n}`);
    return `Direct SQL: first Atlas insert 15:00-16:00 accepted; second 15:30-16:30 failed with "${err}"; an insert over Omar's 10:00 booking failed with "${err2}". Rows kept: ${n}.`;
  },
];
