import { BASE, assert, signInAs, direct, openDb } from './harness.mjs';

export async function book(page, { room, title = 'Test', date, start, end, repeat, until }) {
  await page.goto(BASE + '/book');
  const sel = page.getByTestId('bf-space');
  const label = (await sel.locator('option').filter({ hasText: new RegExp('^' + room + ' \\(') }).first().textContent()).trim();
  await sel.selectOption({ label });
  await page.getByTestId('bf-title').fill(title);
  await page.getByTestId('bf-date').fill(date);
  await page.getByTestId('bf-start').selectOption({ label: start });
  await page.getByTestId('bf-end').selectOption({ label: end });
  if (repeat) { await page.getByTestId('bf-repeat').check(); await page.getByTestId('bf-until').fill(until); }
  await Promise.all([page.waitForLoadState('load'), page.getByTestId('bf-save').click()]);
  await page.waitForLoadState('load');
  const err = page.getByTestId('form-error');
  return (await err.count()) ? (await err.textContent()).trim() : null;
}
const TODAY = '2026-10-15';

export default [
  async ({ page }) => {
    await signInAs(page, 'Priya Nair');
    const e1 = await book(page, { room: 'Atlas', date: TODAY, start: '10:30', end: '11:30' });
    assert(e1 === 'Atlas is booked 10:00 to 11:00 by Omar Ali.', 'Priya got: ' + e1);
    await signInAs(page, 'Ben Cole');
    const e2 = await book(page, { room: 'Birch', date: TODAY, start: '09:00', end: '14:00' });
    assert(e2 === 'Rooms can be booked for up to 4 hours.', 'Ben got: ' + e2);
    return `Priya, Atlas 10:30-11:30: "${e1}". Ben, Birch 09:00-14:00: "${e2}".`;
  },
  async ({ page }) => {
    await signInAs(page, 'Omar Ali');
    const e1 = await book(page, { room: 'Boardroom', title: 'Pitch', date: TODAY, start: '15:00', end: '16:00' });
    assert(e1 === 'Only Leadership can book the Boardroom.', 'Omar got: ' + e1);
    await signInAs(page, 'Zoe Hart');
    const e2 = await book(page, { room: 'Boardroom', title: 'Leadership sync', date: TODAY, start: '15:00', end: '16:00' });
    assert(e2 === null, 'Zoe refused: ' + e2);
    const flash = (await page.getByTestId('booked-flash').textContent()).trim();
    assert(flash === 'Booked: Boardroom, Thu Oct 15, 15:00 to 16:00', 'flash ' + flash);
    return `Omar: "${e1}". Zoe: booked, "${flash}".`;
  },
  async ({ page }) => {
    await signInAs(page, 'Priya Nair');
    const e = await book(page, { room: 'Cedar', title: 'Design crit', date: '2026-10-20', start: '15:00', end: '16:00', repeat: true, until: '2026-12-08' });
    assert(e === null, 'refused: ' + e);
    const result = (await page.getByTestId('series-result').textContent()).replace(/\s+/g, ' ').trim();
    const skipped = (await page.getByTestId('series-skipped').textContent()).trim();
    assert(/^7 bookings made/.test(result), 'result ' + result);
    assert(skipped === 'Skipped Tue Oct 27: Cedar is blocked: maintenance', 'skipped ' + skipped);
    await signInAs(page, 'Grace Lee');
    await page.goto(BASE + '/admin/outbox');
    const row = page.getByTestId('outbox-row').filter({ hasText: 'Booked: Cedar every Tuesday, 7 of 8 dates' });
    assert((await row.count()) === 1, 'no outbox row');
    const rowText = await row.textContent();
    assert(rowText.includes('priya@cedarco.example') && rowText.includes('Skipped Tue Oct 27: Cedar is blocked: maintenance'), 'row ' + rowText);
    const href = await row.getByTestId('outbox-ics').getAttribute('href');
    const ics = await (await page.request.get(BASE + href)).text();
    const events = (ics.match(/BEGIN:VEVENT/g) || []).length;
    assert(ics.startsWith('BEGIN:VCALENDAR') && events === 7, 'ics events ' + events);
    return `"${result}"; "${skipped}". Outbox to priya@cedarco.example: "Booked: Cedar every Tuesday, 7 of 8 dates", body lists the skipped date, invite.ics has ${events} VEVENTs.`;
  },
  async ({ page }) => {
    await signInAs(page, 'Ben Cole');
    const e2 = await book(page, { room: 'Atlas', date: '2026-11-16', start: '10:00', end: '11:00' });
    assert(e2 === 'Rooms can be booked up to 30 days ahead.', 'Mon Nov 16: ' + e2);
    const e3 = await book(page, { room: 'Atlas', date: TODAY, start: '19:30', end: '20:30' });
    assert(e3 === 'Rooms can be booked from 07:00 to 20:00, Monday to Friday, in 15-minute steps.', '19:30: ' + e3);
    return `Ben, Atlas on Mon Nov 16 (32 days ahead, the first weekday past 30): "${e2}". Atlas today 19:30 to 20:30: "${e3}".`;
  },
  async ({ page }) => {
    await signInAs(page, 'Zoe Hart');
    await page.goto(BASE + '/desks?date=2026-10-16');
    await Promise.all([page.waitForURL(/booked=/), page.locator('[data-testid="desk"][data-desk="B4"]').getByTestId('book-desk').click()]);
    await page.locator('[data-testid="desk"][data-desk="A2"]').getByTestId('book-desk').click();
    await page.waitForURL(/error=/);
    const err = (await page.getByTestId('desk-error').textContent()).trim();
    assert(err === 'You already have desk B4 on Fri Oct 16.', 'err ' + err);
    const who = await page.getByTestId('whos-in-person').allTextContents();
    assert(JSON.stringify([...who].sort()) === JSON.stringify(['Omar Ali', 'Priya Nair', 'Zoe Hart']), 'who ' + who);
    return `Zoe booked B4 for Fri Oct 16; A2 refused: "${err}". Who's in Fri Oct 16: ${who.join(', ')}.`;
  },
  async ({ page }) => {
    await signInAs(page, 'Omar Ali');
    const db = openDb();
    const b = db.prepare("SELECT id FROM booking WHERE title = 'Design review'").get(); db.close();
    await page.goto(BASE + '/my');
    const mine = await page.getByTestId('my-booking').evaluateAll((els) => els.map((e) => e.dataset.id));
    assert(!mine.includes(b.id), "Priya's booking listed for Omar");
    await page.goto(BASE + '/');
    const cancelOnDay = await page.locator('[data-testid="booking"][data-room="Birch"] button, [data-testid="booking"][data-room="Birch"] a').count();
    const res = await direct(page, 'POST', `/bookings/${b.id}/cancel`, { reason: 'mine now' });
    const db2 = openDb(); const st = db2.prepare('SELECT status FROM booking WHERE id = ?').get(b.id).status; db2.close();
    assert(res.status() === 403 && st === 'booked' && cancelOnDay === 0, `status ${res.status()} ${st}`);
    return `Omar's My bookings doesn't list Priya's Design review and the day view offers no cancel; POST /bookings/${b.id}/cancel -> ${res.status()} (${(await res.json()).error}); booking still "booked".`;
  },
];
