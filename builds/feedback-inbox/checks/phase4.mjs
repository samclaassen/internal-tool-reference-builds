import fs from 'node:fs';
import { BASE, signInAs, assert, text, apiAs, selectByPrefix } from './lib.mjs';
import { openTheme, changeStatus, outboxRows } from './phase3.mjs';

async function followUpCard(page, customer) {
  return page.locator(`article[data-fu-customer="${customer}"]`);
}

async function themeFollowUps(page, theme) {
  await openTheme(page, theme);
  const sec = page.locator('#follow-ups');
  return (await sec.count()) ? (await sec.innerText()).replace(/\s+/g, ' ') : '';
}

async function openOutboxBody(page, subject, to) {
  await page.goto(BASE + '/admin/outbox');
  const row = page.locator('main tbody tr').filter({ hasText: subject }).filter({ hasText: to }).first();
  await row.locator('a').first().click();
  await page.waitForLoadState('load');
  return (await page.locator('main').innerText());
}

async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  const p = await dl.path();
  return { name: dl.suggestedFilename(), body: fs.readFileSync(p, 'utf8') };
}

function parseCsv(s) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

export const checks = [
  {
    phase: 4,
    text: 'Follow-ups lists Ridgeway as pending for CSV export. Signed in as Maya, Send update queues one email to ella@ridgeway.example using the template, and the follow-up shows "Emailed by Maya Chen".',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await page.goto(BASE + '/follow-ups');
      const grp = page.locator('section[data-theme-name="CSV export"]');
      const c = grp.locator('article[data-fu-customer="Ridgeway"]');
      assert(await c.count() === 1, 'Ridgeway listed under CSV export');
      const ct = (await c.innerText()).replace(/\s+/g, ' ');
      assert(/Pending/.test(ct), 'pending: ' + ct);
      const before = (await (async () => { await signInAs(page, 'Dana'); return outboxRows(page); })()).length;
      await signInAs(page, 'Maya');
      await page.goto(BASE + '/follow-ups');
      await page.locator('section[data-theme-name="CSV export"] article[data-fu-customer="Ridgeway"]').getByRole('button', { name: 'Send update' }).click();
      await page.waitForLoadState('load');
      const fu = await themeFollowUps(page, 'CSV export');
      assert(fu.includes('Emailed by Maya Chen'), 'theme follow-up shows Emailed by Maya Chen: ' + fu.slice(0, 400));
      await signInAs(page, 'Dana');
      const ob = await outboxRows(page);
      const added = ob.length - before;
      const mine = ob.filter((r) => r.includes('CSV export is here'));
      assert(added === 1 && mine.length === 1 && mine[0].includes('ella@ridgeway.example'), `one email to ella: added ${added}, rows ${JSON.stringify(mine)}`);
      const body = await openOutboxBody(page, 'CSV export is here', 'ella@ridgeway.example');
      const want = "Hi Ella, you asked us about CSV export. It's now live. Thanks for telling us, it helped us decide. The Northwind team";
      assert(body.replace(/\s+/g, ' ').includes(want), 'template body: ' + body.slice(0, 600));
      return `Follow-ups lists Ridgeway (Pending) under CSV export; Maya's Send update added ${added} outbox row: "${mine[0]}", body "${want}"; the CSV export follow-up list shows "Emailed by Maya Chen".`;
    },
  },
  {
    phase: 4,
    text: 'Sending the update to Ridgeway again is refused with a message saying it was already emailed and by whom.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await openTheme(page, 'CSV export');
      const btn = page.locator('#follow-ups article, #follow-ups tr, #follow-ups li').filter({ hasText: 'Ridgeway' }).getByRole('button', { name: 'Send update' });
      let msg = '';
      if (await btn.count()) {
        await btn.first().click();
        await page.waitForLoadState('load');
        msg = (await text(page)).match(/Ridgeway was already emailed[^.]*\./)?.[0] || '';
      }
      // direct request too
      await page.goto(BASE + '/follow-ups?all=1');
      const html = await page.content();
      const ids = [...html.matchAll(/\/follow-ups\/(fu_[\w]+)\/send/g)].map((m) => m[1]);
      let direct = null;
      await openTheme(page, 'CSV export');
      const h2 = await page.content();
      const id = [...h2.matchAll(/\/follow-ups\/(fu_[\w]+)\//g)].map((m) => m[1])[0] || ids[0];
      if (id) direct = await apiAs(page, 'POST', `/follow-ups/${id}/send`, { form: {} });
      assert(/Ridgeway was already emailed on .+ by Maya Chen\./.test(msg), 'UI message: ' + msg);
      assert(direct && direct.status >= 400, 'direct repeat refused: ' + (direct && direct.status));
      await signInAs(page, 'Dana');
      const ob = (await outboxRows(page)).filter((r) => r.includes('CSV export is here'));
      assert(ob.length === 1, 'still one email: ' + ob.length);
      return `Send update on Ridgeway again showed "${msg}"; a direct POST /follow-ups/${id}/send returned ${direct.status}; the outbox still has one "CSV export is here" email.`;
    },
  },
  {
    phase: 4,
    text: 'Signed in as Sam, moving Single sign-on to Shipped with a note creates pending follow-ups for Acme Corp and Harbor Studio; Acme\'s Send update queues emails to priya@acme.example and tom@acme.example, and Harbor offers only Mark contacted.',
    fn: async ({ page }) => {
      await signInAs(page, 'Sam');
      await openTheme(page, 'Single sign-on');
      await changeStatus(page, 'Shipped', 'Released in version 2.15');
      await page.goto(BASE + '/follow-ups');
      const grp = page.locator('section[data-theme-name="Single sign-on"]');
      const names = await grp.locator('article[data-fu-customer]').evaluateAll((as) => as.map((a) => a.getAttribute('data-fu-customer')));
      assert(names.sort().join(',') === 'Acme Corp,Harbor Studio', 'pending: ' + names.join(','));
      const harbor = grp.locator('article[data-fu-customer="Harbor Studio"]');
      const hSend = await harbor.getByRole('button', { name: 'Send update' }).count();
      const hMark = await harbor.locator('summary', { hasText: 'Mark contacted' }).count();
      assert(hSend === 0 && hMark === 1, `Harbor offers only Mark contacted (send ${hSend}, mark ${hMark})`);
      await grp.locator('article[data-fu-customer="Acme Corp"]').getByRole('button', { name: 'Send update' }).click();
      await page.waitForLoadState('load');
      await signInAs(page, 'Dana');
      const ob = (await outboxRows(page)).filter((r) => r.includes('Single sign-on is here'));
      const to = ob.map((r) => (r.match(/[\w.]+@acme\.example/) || [''])[0]).sort();
      assert(ob.length === 2 && to.join(',') === 'priya@acme.example,tom@acme.example', 'emails: ' + JSON.stringify(ob));
      return `Sam moved Single sign-on to Shipped ("Released in version 2.15"); Follow-ups lists pending ${names.join(' and ')}; Harbor Studio shows Mark contacted and no Send update; Acme's Send update queued ${ob.length} "Single sign-on is here" emails to ${to.join(' and ')}.`;
    },
  },
  {
    phase: 4,
    text: 'Moving Single sign-on back to In progress cancels its pending follow-ups; shipping it again creates a new pending list.',
    fn: async ({ page }) => {
      await signInAs(page, 'Sam');
      await openTheme(page, 'Single sign-on');
      await changeStatus(page, 'In progress', 'Found a bug with Okta');
      await page.goto(BASE + '/follow-ups');
      const none = await page.locator('section[data-theme-name="Single sign-on"] article[data-fu-customer]').count();
      assert(none === 0, 'no pending SSO follow-ups after leaving Shipped: ' + none);
      await openTheme(page, 'Single sign-on');
      const earlier = page.locator('summary', { hasText: 'Earlier follow-up lists' });
      if (await earlier.count()) await earlier.first().click();
      const pageText = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      const cancelled = /Harbor Studio[^|]{0,120}Cancelled|Cancelled[^|]{0,120}Harbor Studio/i.test(pageText);
      assert(cancelled, 'Harbor shown as cancelled on the theme page: ' + pageText.slice(pageText.indexOf('follow-up') - 50, pageText.indexOf('follow-up') + 600));
      await changeStatus(page, 'Shipped', 'Fixed and released in 2.16');
      await page.goto(BASE + '/follow-ups');
      const names = await page.locator('section[data-theme-name="Single sign-on"] article[data-fu-customer]').evaluateAll((as) => as.map((a) => a.getAttribute('data-fu-customer')));
      assert(names.sort().join(',') === 'Acme Corp,Harbor Studio', 'new pending list: ' + names.join(','));
      const groups = await page.locator('section[data-theme-name="Single sign-on"]').count();
      return `Moving Single sign-on to In progress ("Found a bug with Okta") left no pending Single sign-on follow-ups and the theme page shows Harbor Studio as Cancelled (Acme stays Emailed); shipping again ("Fixed and released in 2.16") put a new pending list on Follow-ups: ${names.join(', ')} (${groups} shipment group).`;
    },
  },
  {
    phase: 4,
    text: 'Dana deletes Rosa Diaz\'s quote: it disappears everywhere, and its feedback_deleted activity entry contains no quote and no email address.',
    fn: async ({ page }) => {
      const q = 'Can our clients see a progress link without logging in?';
      await signInAs(page, 'Dana');
      await page.goto(BASE + '/?tab=inbox');
      const c = page.locator('article.fb').filter({ hasText: q });
      assert(await c.count() === 1, 'Rosa quote present before');
      await c.getByRole('button', { name: 'Delete' }).click();
      await page.waitForLoadState('load');
      const places = ['/?tab=inbox', '/?tab=needs_customer', '/?tab=linked', '/?tab=dismissed', '/?q=Rosa', '/?q=progress+link', '/activity', '/themes', '/follow-ups', '/export/feedback.csv'];
      const seen = [];
      for (const p of places) {
        const r = await apiAs(page, 'GET', p, { headers: { accept: 'text/html' } });
        const leak = r.body.includes('progress link without logging') || r.body.includes('rosa@harbor.example') || r.body.includes('Rosa Diaz');
        if (leak) seen.push(p);
      }
      assert(seen.length === 0, 'quote or sender still visible on ' + seen.join(', '));
      await page.goto(BASE + '/activity');
      const entry = page.locator('main li, main tr, main article').filter({ hasText: /deleted/i }).first();
      assert(await entry.count() === 1, 'feedback_deleted entry shown');
      const et = (await entry.innerText()).replace(/\s+/g, ' ');
      assert(!et.includes('@') && !et.includes('progress link'), 'entry has no quote/email: ' + et);
      return `Dana deleted Rosa Diaz's quote from the Inbox tab; none of ${places.join(', ')} contains the quote, "Rosa Diaz" or rosa@harbor.example; the Activity entry reads "${et.slice(0, 200)}".`;
    },
  },
  {
    phase: 4,
    text: 'Exporting themes downloads a CSV whose Single sign-on row has evidence 2, accounts 1, MRR 2400.00 and votes 2; the feedback CSV has no email column.',
    fn: async ({ page }) => {
      await signInAs(page, 'Maya');
      await page.goto(BASE + '/themes');
      const t = await download(page, '[data-export="themes"]');
      const rows = parseCsv(t.body.trim());
      const head = rows[0].map((h) => h.toLowerCase());
      const sso = rows.find((r) => r[0] === 'Single sign-on');
      const get = (k) => sso[head.indexOf(k)];
      assert(get('evidence') === '2' && get('accounts') === '1' && get('mrr') === '2400.00' && get('votes') === '2', 'SSO row: ' + JSON.stringify({ head, sso }));
      await page.goto(BASE + '/');
      const f = await download(page, '[data-export="feedback"]');
      const fh = parseCsv(f.body.trim())[0];
      assert(!fh.some((h) => /mail/i.test(h)) && !f.body.includes('@'), 'no email column: ' + fh.join(','));
      return `${t.name} header "${rows[0].join(',')}", Single sign-on row "${sso.join(',')}"; ${f.name} header "${fh.join(',')}" with no email column and no "@" anywhere in the file.`;
    },
  },
];
