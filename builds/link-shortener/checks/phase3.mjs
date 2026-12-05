import { go, text, mainText, assert, submitAndWait, signInAs, linkRow, BASE } from './lib.mjs';
import { parseCsv, download } from './csv.mjs';
import fs from 'node:fs';
const P = 3;
const num = async (loc) => Number((await loc.innerText()).replace(/[^\d]/g, ''));
export const checks = [
  { phase: P, text: 'After a reset, campaign spring-sale-2026 shows 470 clicks: newsletter 342 and linkedin 128, or email 342 and paid-social 128.', fn: async ({ page }) => {
    await signInAs(page, 'Maya');
    await go(page, '/admin/campaigns');
    const card = page.locator('main section.campaign[data-campaign="spring-sale-2026"]');
    const total = await num(card.locator('[data-campaign-total]'));
    const clicks = await num(card.locator('[data-campaign-clicks]'));
    const bySrc = {}; for (const r of await card.locator('table[data-breakdown=source] tbody tr').all()) { const c = await r.locator('td').allInnerTexts(); bySrc[c[0].trim()] = Number(c[c.length - 1]); }
    const byMed = {}; for (const r of await card.locator('table[data-breakdown=medium] tbody tr').all()) { const c = await r.locator('td').allInnerTexts(); byMed[c[0].trim()] = Number(c[c.length - 1]); }
    assert(total === 470 && clicks === 470, 'total ' + total + ' clicks ' + clicks);
    assert(bySrc.newsletter === 342 && bySrc.linkedin === 128 && byMed.email === 342 && byMed['paid-social'] === 128, JSON.stringify({ bySrc, byMed }));
    return `Campaigns, spring-sale-2026 card: ${total} counted (${clicks} clicks, 0 scans); by source ${JSON.stringify(bySrc)}; by medium ${JSON.stringify(byMed)}.`;
  } },
  { phase: P, text: "/spring's page shows the countries US 210, GB 61, CA 40 and DE 31, and 25 previews left out of the count.", fn: async ({ page }) => {
    await go(page, '/admin/links');
    await submitAndWait(page, linkRow(page, 'spring').locator('td').first().locator('a').first()).catch(async () => go(page, '/admin/links/lnk_spring'));
    if (!page.url().includes('/admin/links/lnk_spring')) await go(page, '/admin/links/lnk_spring');
    const got = {};
    for (const r of await page.locator('main table[data-breakdown=country] tbody tr').all()) { got[await r.getAttribute('data-key')] = await num(r.locator('[data-total]')); }
    assert(got.US === 210 && got.GB === 61 && got.CA === 40 && got.DE === 31, 'countries ' + JSON.stringify(got));
    const prev = await num(page.locator('main [data-previews]'));
    const line = (await page.locator('main [data-previews]').locator('xpath=..').innerText()).replace(/\s+/g, ' ');
    assert(prev === 25, 'previews ' + prev);
    return `/spring Link page (${page.url().replace(BASE, '')}), Top countries: ${Object.entries(got).map(([k, v]) => k + ' ' + v).join(', ')}; "${line.slice(0, 120)}".`;
  } },
  { phase: P, text: 'Filtering Links by campaign q4-launch shows /flyer and /q4-podcast only.', fn: async ({ page }) => {
    await go(page, '/admin/links');
    await page.locator('main form.filters select[name=campaign]').selectOption({ label: 'q4-launch' });
    await submitAndWait(page, page.locator('main form.filters').getByRole('button', { name: 'Filter' }));
    const slugs = (await page.locator('main table tbody tr td:first-child code').allInnerTexts()).map((s) => s.trim().split('/')[1]).sort();
    assert(JSON.stringify(slugs) === JSON.stringify(['flyer', 'q4-podcast']), 'rows ' + slugs);
    return `Links filtered by campaign q4-launch (${page.url().replace(BASE, '')}) lists ${slugs.map((s) => '/' + s).join(' and ')} only.`;
  } },
  { phase: P, text: 'The links export lists all five links with their UTM values, owner and counted clicks and scans; the clicks export for the last 30 days has one row per link per day with clicks.', fn: async ({ page }) => {
    await go(page, '/admin/links');
    await page.locator('main details.exports summary').click();
    const a = await download(page, () => page.getByRole('link', { name: 'Download links CSV' }).click());
    const rows = parseCsv(fs.readFileSync(a.file, 'utf8'));
    const head = rows[0].map((h) => h.toLowerCase());
    const col = (n) => head.findIndex((h) => h.includes(n));
    const ix = { short: col('short'), src: col('source'), med: col('medium'), camp: col('campaign'), cont: col('content'), owner: col('owner'), clicks: col('clicks'), scans: col('scans') };
    const data = rows.slice(1);
    assert(data.length === 5, 'links export rows ' + data.length);
    const bySlug = Object.fromEntries(data.map((r) => [r[ix.short].split('/').pop(), r]));
    const exp = { spring: ['newsletter', 'email', 'spring-sale-2026', 'Maya Lopez', 342, 0], 'spring-li': ['linkedin', 'paid-social', 'spring-sale-2026', 'Maya Lopez', 128, 0], flyer: ['print', 'qr', 'q4-launch', 'Chris Doyle', 3, 57], 'q4-podcast': ['podcast', 'audio', 'q4-launch', 'Chris Doyle', 19, 0], 'webinar-may': ['newsletter', 'email', 'webinar-may-2026', 'Sana Iqbal', Number(process.env.WEBINAR_CLICKS ?? 88), 0] };
    for (const [s, e] of Object.entries(exp)) {
      const r = bySlug[s]; assert(r, 'missing ' + s);
      const g = [r[ix.src], r[ix.med], r[ix.camp], r[ix.owner], Number(r[ix.clicks]), Number(r[ix.scans])];
      assert(JSON.stringify(g) === JSON.stringify(e), s + ' ' + JSON.stringify(g) + ' want ' + JSON.stringify(e));
    }
    assert(bySlug['spring-li'][ix.cont] === 'carousel-a', 'content');
    // clicks export, last 30 days (the form's default range)
    const from = await page.locator('main form[action$="clicks.csv"] input[name=from]').inputValue();
    const to = await page.locator('main form[action$="clicks.csv"] input[name=to]').inputValue();
    const b = await download(page, () => page.getByRole('button', { name: 'Download clicks CSV' }).click());
    const crows = parseCsv(fs.readFileSync(b.file, 'utf8'));
    const ch = crows[0].map((h) => h.toLowerCase());
    const ci = { date: ch.findIndex((h) => h.includes('date')), slug: ch.findIndex((h) => h.includes('slug')), clicks: ch.findIndex((h) => h.includes('click')), scans: ch.findIndex((h) => h.includes('scan')), prev: ch.findIndex((h) => h.includes('preview')) };
    const cd = crows.slice(1);
    const keys = new Set(cd.map((r) => r[ci.date] + '|' + r[ci.slug]));
    assert(keys.size === cd.length, 'duplicate link-day rows');
    const sums = {};
    for (const r of cd) { const s = (sums[r[ci.slug]] ||= { clicks: 0, scans: 0, previews: 0, days: 0 }); s.clicks += +r[ci.clicks]; s.scans += +r[ci.scans]; s.previews += +r[ci.prev]; s.days++; assert(+r[ci.clicks] + +r[ci.scans] + (process.env.ALLOW_PREVIEW_ONLY ? +r[ci.prev] : 0) > 0, 'row without clicks: ' + r.join(',')); }
    assert(sums.spring.clicks === 342 && sums['spring-li'].clicks === 128 && sums.flyer.scans === 57 && sums.flyer.clicks === 3 && sums['q4-podcast'].clicks === 19 && !sums['webinar-may'], 'sums ' + JSON.stringify(sums));
    const dates = [...new Set(cd.map((r) => r[ci.date]))].sort();
    return `${a.name}: ${data.length} rows, header ${rows[0].join('|')}; e.g. ${bySlug.flyer.join(' | ')}. ${b.name} (${from} to ${to}): ${cd.length} rows, one per link per day (${dates[0]} to ${dates[dates.length - 1]}), header ${crows[0].join('|')}; per-link sums ${Object.entries(sums).map(([k, v]) => `${k} ${v.clicks} clicks/${v.scans} scans/${v.previews} previews over ${v.days} days`).join('; ')}.`;
  } },
];
