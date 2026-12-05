import { BASE, assert, reset, signInAs, setClock, direct, openDb } from './harness.mjs';

const TODAY = '2026-10-15';
async function runJob(page) {
  await Promise.all([page.waitForURL(/job=/), page.getByTestId('run-job').click()]);
  return new URL(page.url()).searchParams.get('job');
}
async function displayLink(page, room) {
  await page.goto(BASE + '/admin/displays');
  return page.locator(`[data-testid="display-link"][data-room="${room}"]`).getAttribute('href');
}
const status = (bid) => { const db = openDb(); const r = db.prepare('SELECT status, released_at FROM booking WHERE id = ?').get(bid); db.close(); return r; };
const omarBooking = () => { const db = openDb(); const r = db.prepare("SELECT id FROM booking WHERE title = 'Client call prep'").get(); db.close(); return r.id; };

export default [
  async ({ page }) => {
    // Part 1: no check-in, the job at 10:10 releases the booking.
    await signInAs(page, 'Grace Lee');
    await setClock(page, TODAY, '10:10');
    const unauth = await page.request.post(BASE + '/jobs/tick', { headers: { accept: 'application/json' } });
    const job = await runJob(page);
    const bid = omarBooking();
    const st = status(bid);
    assert(st.status === 'released', 'status ' + st.status);
    const again = await page.request.post(BASE + '/jobs/tick', { headers: { 'x-cron-secret': 'dev-cron-secret' } });
    const againBody = await again.json();
    await page.goto(BASE + '/');
    await page.getByTestId('floor-tab').filter({ hasText: 'Floor 3' }).click();
    const atlasBlocks = await page.locator('[data-testid="booking"][data-room="Atlas"]').evaluateAll((els) => els.map((e) => [e.dataset.status, e.textContent.trim()]));
    assert(atlasBlocks.length === 1 && atlasBlocks[0][0] === 'released' && atlasBlocks[0][1].includes('Released at 10:10'), 'atlas ' + JSON.stringify(atlasBlocks));
    const freeSlot = await page.locator('[data-testid="slot"][data-room="Atlas"][data-time="10:15"]').count();
    assert(freeSlot === 1, 'no free 10:15 slot');
    const atlasDisplay = await displayLink(page, 'Atlas');
    await page.goto(BASE + atlasDisplay);
    const disp = (await page.getByTestId('display-status').textContent()).trim();
    assert(disp === 'Available until 20:00', 'display ' + disp);
    await page.goto(BASE + '/admin/outbox');
    const mail = page.getByTestId('outbox-row').filter({ hasText: 'Released: Atlas at 10:10 (no check-in)' });
    assert((await mail.count()) === 1 && (await mail.textContent()).includes('omar@cedarco.example'), 'no release email to Omar');
    // Part 2 ("instead"): from a fresh seed, Omar checks in at 10:05; the job at 10:10 leaves it booked.
    await reset(page);
    await signInAs(page, 'Omar Ali');
    await setClock(page, TODAY, '10:05');
    await page.goto(BASE + '/my');
    const bid2 = omarBooking();
    await page.locator(`[data-testid="my-booking"][data-id="${bid2}"]`).getByTestId('check-in').click();
    await page.waitForLoadState('load');
    await setClock(page, TODAY, '10:10');
    await runJob(page);
    const st2 = status(bid2);
    assert(st2.status === 'checked_in', 'after check-in: ' + st2.status);
    return `10:10 + job (${job} released-ended): Omar's booking released at ${st.released_at}; day view shows "${atlasBlocks[0][1]}" and a free 10:15 slot; Atlas display "${disp}"; Outbox "Released: Atlas at 10:10 (no check-in)" to omar@cedarco.example. /jobs/tick without CRON_SECRET -> ${unauth.status()}; with it again -> ${again.status()} ${JSON.stringify(againBody)} (safe twice). Fresh seed, check-in at 10:05, job at 10:10: status "${st2.status}".`;
  },
  async ({ page }) => {
    await reset(page);
    await signInAs(page, 'Grace Lee');
    const link = await displayLink(page, 'Atlas');
    await setClock(page, TODAY, '10:05');
    await page.goto(BASE + link);
    const s1 = (await page.getByTestId('display-status').textContent()).trim();
    assert(s1 === 'Client call prep, 10:00 to 11:00. Check in by 10:10', 's1 ' + s1);
    assert(await page.getByTestId('display-checkin').isVisible(), 'no Check in button');
    await page.getByTestId('display-checkin').click();
    await page.waitForLoadState('load');
    const s2 = (await page.getByTestId('display-status').textContent()).trim();
    assert(s2 === 'In use: Client call prep, until 11:00', 's2 ' + s2);
    return `Atlas display at 10:05: "${s1}" with a Check in button; after Check in: "${s2}".`;
  },
  async ({ page }) => {
    await reset(page);
    await signInAs(page, 'Grace Lee');
    const link = await displayLink(page, 'Phone booth');
    const atlasLink = await displayLink(page, 'Atlas');
    await setClock(page, TODAY, '10:00');
    const ctx2 = await page.context().browser().newContext({ viewport: { width: 1024, height: 768 } });
    const tablet = await ctx2.newPage();
    await tablet.goto(BASE + link);
    const s0 = (await tablet.getByTestId('display-status').textContent()).trim();
    assert((await tablet.getByTestId('display-book-15').isVisible()) && (await tablet.getByTestId('display-book-30').isVisible()), 'no book buttons');
    await tablet.getByTestId('display-book-30').click();
    await tablet.waitForLoadState('load');
    const s1 = (await tablet.getByTestId('display-status').textContent()).trim();
    const db = openDb();
    const made = db.prepare("SELECT b.*, s.name FROM booking b JOIN space s ON s.id = b.space_id WHERE b.created_by = 'display'").all(); db.close();
    const tz = 'America/Chicago';
    const hm = (x) => new Date(x).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    assert(made.length === 1 && made[0].name === 'Phone booth' && made[0].title === 'Booked at the room' && hm(made[0].starts_at) === '10:00' && hm(made[0].ends_at) === '10:30', 'made ' + JSON.stringify(made));
    // The display sees only its own room.
    const text = await tablet.locator('body').textContent();
    const others = ['Atlas', 'Boardroom', 'Birch', 'Cedar', 'Client call prep', 'Board prep', 'Design review'].filter((n) => text.includes(n));
    const other = await tablet.request.get(BASE + link + '/schedule?space_id=s_atlas', { headers: { accept: 'application/json' } });
    const otherDay = await tablet.request.get(BASE + link + '/schedule?date=2026-10-16', { headers: { accept: 'application/json' } });
    const own = await (await tablet.request.get(BASE + link + '/schedule')).json();
    const dayView = await tablet.request.get(BASE + '/', { maxRedirects: 0 });
    const bookOther = await tablet.request.post(BASE + atlasLink.replace(/[0-9a-f]{32}$/, '0'.repeat(32)) + '/book', { form: { minutes: '15' }, maxRedirects: 0 });
    assert(others.length === 0 && other.status() === 403 && otherDay.status() === 403 && own.room === 'Phone booth' && dayView.status() === 303 && bookOther.status() === 404, `others ${others} ${other.status()} ${otherDay.status()} ${dayView.status()} ${bookOther.status()}`);
    await ctx2.close();
    return `Phone booth display at 10:00: "${s0}" with Book 15 minutes and Book 30 minutes; Book 30 made "Booked at the room" 10:00 to 10:30 (now "${s1}"). The display page names no other room; its schedule for Atlas -> ${other.status()}, for tomorrow -> ${otherDay.status()}; own schedule lists ${own.bookings.length} booking(s) for "${own.room}"; the day view without a session -> ${dayView.status()} to sign-in.`;
  },
  async ({ page }) => {
    await reset(page);
    await signInAs(page, 'Grace Lee');
    await setClock(page, '2026-10-20', '09:10');
    await runJob(page);
    const db = openDb();
    const sr = db.prepare("SELECT * FROM series WHERE title = 'Sales sync'").get();
    const rows = db.prepare("SELECT starts_at, status FROM booking WHERE series_id = ? ORDER BY starts_at").all(sr.id); db.close();
    const oct20 = rows.find((r) => r.starts_at.startsWith('2026-10-20'));
    const future = rows.filter((r) => r.starts_at > '2026-10-21');
    assert(oct20.status === 'released' && sr.status === 'ended' && sr.released_in_a_row === 3 && future.length === 7 && future.every((r) => r.status === 'cancelled'), JSON.stringify({ sr, rows }));
    await page.goto(BASE + '/admin/outbox');
    const mail = page.getByTestId('outbox-row').filter({ hasText: 'Your weekly Sales sync in Birch has ended after 3 missed check-ins' });
    assert((await mail.count()) === 1 && (await mail.textContent()).includes('ben@cedarco.example'), 'no series-ended email');
    await signInAs(page, 'Ben Cole');
    await page.goto(BASE + '/my');
    const left = await page.getByTestId('my-booking').filter({ hasText: 'Sales sync' }).count();
    assert(left === 0, 'Ben still sees Sales sync dates');
    return `Tue Oct 20 09:10 + job: Oct 20 Sales sync released (3rd in a row), series status "ended", released_in_a_row 3, its 7 future dates (Oct 27 to Dec 8) cancelled; Outbox "Your weekly Sales sync in Birch has ended after 3 missed check-ins" to ben@cedarco.example; Ben's My bookings lists none.`;
  },
];
