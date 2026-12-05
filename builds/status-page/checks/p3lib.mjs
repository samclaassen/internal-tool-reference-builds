import { assert, go, mainText, submitAndWait, errorText } from './lib.mjs';

export async function outbox(page) {
  await go(page, '/admin/outbox');
  const out = [];
  for (const a of await page.locator('main article.email').all()) {
    out.push({
      to: (await a.locator('.email-to').innerText()).trim(),
      subject: (await a.locator('.email-subject').innerText()).trim(),
      body: await a.locator('.email-body').innerText(),
      status: (await a.locator('.email-status').innerText()).trim(),
    });
  }
  return out; // newest first
}
export async function newEmails(page, before) {
  const all = await outbox(page);
  return all.slice(0, all.length - before.length);
}
export async function createIncident(page, { title, message, comps, notify = true, publish = true }) {
  await go(page, '/admin/incidents/new');
  await page.locator('#inc-title').fill(title);
  await page.locator('#inc-message').fill(message);
  for (const [id, label] of Object.entries(comps)) await page.locator('#comp-' + id).selectOption({ label });
  const cb = page.locator('main form.incident-editor input[name=notify]');
  if (notify) await cb.check(); else await cb.uncheck();
  await submitAndWait(page, page.getByRole('button', { name: publish ? 'Publish' : 'Save draft', exact: true }));
  const e = await errorText(page); assert(!e, 'create error ' + e);
  return (await page.locator('main .incident-number').first().innerText()).trim();
}
export async function postUpdate(page, num, { status, message, notify = true }) {
  await go(page, '/admin/incidents/' + num);
  if (status) await page.locator('#inc-status').selectOption({ label: status });
  await page.locator('#inc-message').fill(message);
  const cb = page.locator('main form.incident-editor input[name=notify]');
  if (notify) await cb.check(); else await cb.uncheck();
  await submitAndWait(page, page.getByRole('button', { name: 'Post update', exact: true }));
  const e = await errorText(page); assert(!e, 'update error ' + e);
}
export async function subscribe(page, email, { all = false, comps = [] } = {}) {
  await go(page, '/subscribe');
  await page.locator('#sub-email').fill(email);
  if (all) await page.locator('#sub-all').check();
  for (const c of comps) await page.locator('main .subscribe-form label', { hasText: new RegExp('^\\s*' + c + '\\s*$') }).locator('input').check();
  const [resp] = await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Subscribe', exact: true }).click()]);
  await page.waitForLoadState('load');
  return { alert: await errorText(page), text: await mainText(page) };
}
export const recips = (emails) => emails.map((e) => e.to.split('@')[0]).sort();
export function linkIn(body, kind) {
  const re = kind === 'confirm' ? /https?:\/\/\S+\/subscribe\/confirm\/\S+/ : /https?:\/\/\S+\/unsubscribe\/\S+/;
  const m = body.match(re); return m && m[0];
}
