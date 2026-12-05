import { go, text, assert, apiAs, BASE } from './lib.mjs';

export const TZ = 'America/New_York';
// App "today" (team time) as YYYY-MM-DD, with optional day offset (calendar arithmetic)
export function isoToday(offsetDays = 0, base = new Date()) {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(base);
  return addDays(s, offsetDays);
}
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
export function short(iso) { // "Oct 30"
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export async function openProject(page, client) {
  await go(page, '/projects?status=');
  const link = page.locator('main a', { hasText: client }).first();
  if (!(await link.count())) {
    await go(page, '/?cancelled=1&older=1');
  }
  await page.locator('main a', { hasText: client }).first().click();
  await page.waitForLoadState('load');
  return new URL(page.url()).pathname; // /projects/:id
}

export function taskLi(page, title) { return page.locator(`main li.task[data-task="${title}"]`); }

export async function taskAction(page, title, action) { // returns the form action path for complete/reopen
  const f = taskLi(page, title).locator('form.tick');
  return await f.getAttribute('action');
}

export async function taskId(page, title) {
  const a = await taskAction(page, title);
  return a.split('/tasks/')[1].split('/')[0];
}

export async function tick(page, title) {
  const cb = taskLi(page, title).locator('input[type=checkbox]');
  assert(await cb.isEnabled(), `checkbox for ${title} is disabled`);
  await Promise.all([page.waitForNavigation(), cb.click()]);
  await page.waitForLoadState('load');
}

export async function errorText(page) {
  const e = page.locator('.error, [role=alert]');
  return (await e.count()) ? (await e.first().innerText()).trim() : '';
}

export async function boardCard(page, client) {
  const c = page.locator(`li.pcard`, { hasText: client }).first();
  const col = await c.evaluate((el) => el.closest('section.col').id.replace('col-', ''));
  const t = (await c.innerText()).replace(/\s+/g, ' ');
  return { col, t };
}

export async function handOff(page, toOwner, note) {
  const sec = page.locator('#handoff');
  if (toOwner) {
    const sel = sec.locator('select[name=to_owner_id]');
    await sel.selectOption({ label: toOwner });
  }
  if (note != null) await sec.locator('textarea[name=note]').fill(note);
  await Promise.all([page.waitForNavigation(), sec.getByRole('button', { name: 'Hand off' }).click()]);
  await page.waitForLoadState('load');
}

export async function skipTask(page, title, reason) {
  const li = taskLi(page, title);
  await li.locator('details.skip summary').click();
  await li.locator('details.skip input[name=reason]').fill(reason);
  await Promise.all([page.waitForNavigation(), li.getByRole('button', { name: 'Skip task' }).click()]);
  await page.waitForLoadState('load');
}

export async function editTask(page, title, { owner, due } = {}) {
  await taskLi(page, title).getByRole('link', { name: 'Edit' }).click();
  await page.waitForLoadState('load');
  if (owner) await page.locator('select[name=owner_id]').selectOption({ label: owner });
  if (due) await page.locator('input[name=due_date]').fill(due);
  await Promise.all([page.waitForNavigation(), page.locator('main form').filter({ has: page.locator('select[name=owner_id]') }).getByRole('button').first().click()]);
  await page.waitForLoadState('load');
}

export async function progressText(page) {
  return (await text(page, 'main')).match(/PROGRESS (\d+%)/i)?.[1] || (await text(page, 'main')).match(/Progress\s*(\d+%)/i)?.[1];
}

export async function activityLog(page) {
  const d = page.locator('#activity details');
  if (!(await d.getAttribute('open'))) await d.locator('summary').click();
  return (await page.locator('#activity ol').innerText()).split('\n').filter(Boolean);
}

export async function setClock(page, dateIso, time) {
  await go(page, '/admin/settings');
  const f = page.locator('form[action="/dev/clock"]').filter({ has: page.locator('input[name=date]') });
  await f.locator('input[name=date]').fill(dateIso);
  await f.locator('input[name=time]').fill(time);
  await Promise.all([page.waitForNavigation(), f.getByRole('button', { name: 'Set clock' }).click()]);
  await page.waitForLoadState('load');
}

export async function clockDays(page, n) {
  await go(page, '/admin/settings');
  const name = n > 0 ? '+ 1 day' : '− 1 day';
  for (let i = 0; i < Math.abs(n); i++) {
    await Promise.all([page.waitForNavigation(), page.getByRole('button', { name }).click()]);
    await page.waitForLoadState('load');
  }
}
