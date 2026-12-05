import { go, text, assert, apiAs, signInAs, submitAndWait, errorText, clockText, isoFromClock, mondayOf, addDays, setClock, short, BASE } from './lib.mjs';

// Today (team time) per the dev clock
export async function today(page) { return isoFromClock(await clockText(page)); }
export async function currentMonday(page) { return mondayOf(await today(page)); }

export async function openWeek(page, monday, day) {
  await go(page, `/week/${monday}` + (day ? `?day=${day}` : ''));
}

export async function weekStatus(page) { return await text(page, '[data-testid=week-status]'); }
export async function weekTotal(page) { return await text(page, '[data-testid=week-total]'); }

// Add time through the "+ add time" form on the selected day panel
export async function addTime(page, { date, project, hours, note }) {
  const f = page.locator('main form.add-time');
  if (date) await f.locator('select[name=date]').selectOption(date);
  const sel = f.locator('select[name=project_id]');
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.includes(project));
  if (!label) throw new Error(`No project ${project} in picker: ${opts.join(' | ')}`);
  await sel.selectOption({ label });
  await f.locator('input[name=hours]').fill(hours);
  if (note != null) await f.locator('input[name=note]').fill(note);
  await submitAndWait(page, f.getByRole('button', { name: 'Add time' }));
  return await errorText(page);
}

export async function projectOptions(page) {
  return (await page.locator('main form.add-time select[name=project_id] option').allTextContents()).map((s) => s.trim());
}

// Row in the week grid for a project; returns cell texts [Mon..Sun, Total]
export async function gridRow(page, project) {
  const row = page.locator('main .week-grid tbody tr').filter({ has: page.locator('th', { hasText: project }) });
  if (!(await row.count())) return null;
  return (await row.locator('td').allInnerTexts()).map((s) => s.trim());
}

export async function outboxRows(page) {
  await go(page, '/admin/outbox');
  const rows = page.locator('main table tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    out.push({
      to: (await r.locator('td[data-label=To]').innerText()).trim(),
      subject: (await r.locator('td[data-label=Subject]').innerText()).trim(),
      kind: (await r.locator('td[data-label=Kind]').innerText()).trim(),
      status: (await r.locator('td[data-label=Status]').innerText()).trim(),
    });
  }
  return out;
}

export async function clickSubmit(page) {
  const f = page.locator('main form[action$="/submit"]');
  await submitAndWait(page, f.getByRole('button', { name: /Submit/ }));
  return await errorText(page);
}

export { go, text, assert, apiAs, signInAs, submitAndWait, errorText, clockText, isoFromClock, mondayOf, addDays, setClock, short, BASE };
