import { go, text, assert, submitAndWait, linkRow, apiAs, BASE } from './lib.mjs';
export async function linksCounts(page, slug) {
  await go(page, '/admin/links');
  const row = linkRow(page, slug);
  assert(await row.count() === 1, 'one row for /' + slug);
  const cells = await row.locator('td').allInnerTexts();
  return { cells, clicks: Number((await row.locator('[data-clicks]').innerText()).trim()), scans: Number((await row.locator('[data-scans]').innerText()).trim()) };
}
export async function fillLinkForm(page, f) {
  const form = page.locator('form[data-link-form]');
  if (f.title !== undefined) await form.locator('input[name=title]').fill(f.title);
  if (f.base_url !== undefined) await form.locator('input[name=base_url]').fill(f.base_url);
  if (f.preset) await form.locator('select[name=preset_id]').selectOption({ label: new RegExp('^' + f.preset).source ? (await form.locator('select[name=preset_id] option').allTextContents()).find((o) => o.startsWith(f.preset)) : f.preset });
  if (f.source !== undefined) await form.locator('input[name=utm_source]').fill(f.source);
  if (f.medium !== undefined) await form.locator('input[name=utm_medium]').fill(f.medium);
  if (f.campaign) { const opts = await form.locator('select[name=campaign_id] option').allTextContents(); await form.locator('select[name=campaign_id]').selectOption({ label: opts.find((o) => o.startsWith(f.campaign)) }); }
  if (f.term !== undefined) await form.locator('input[name=utm_term]').fill(f.term);
  if (f.content !== undefined) await form.locator('input[name=utm_content]').fill(f.content);
  if (f.slug !== undefined) await form.locator('input[name=slug]').fill(f.slug);
}
export async function previewText(page) {
  return (await page.locator('aside [data-preview-url]').innerText()).trim();
}
export async function save(page) {
  await submitAndWait(page, page.locator('form[data-link-form] button[value=save]'));
}
export async function formErrors(page) {
  const s = page.locator('main .error-summary, main p.error');
  return (await s.allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
}
export async function linkIdBySlug(page, slug) {
  await go(page, '/admin/links');
  const href = await linkRow(page, slug).locator('a', { hasText: /^Edit$/ }).first().getAttribute('href').catch(() => null);
  return href ? href.split('/')[3] : null;
}
