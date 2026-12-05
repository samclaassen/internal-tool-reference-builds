import { BASE, SECRET, signInAs, assert, text, apiAs } from './lib.mjs';

export async function counts(page) {
  await page.goto(BASE + '/');
  const out = {};
  for (const k of ['inbox', 'needs_customer', 'linked', 'dismissed']) {
    out[k] = Number(await page.locator(`[data-count="${k}"]`).innerText());
  }
  return out;
}
const total = (c) => c.inbox + c.needs_customer + c.linked + c.dismissed;

export function card(page, quoteFragment) {
  return page.locator('article.fb').filter({ hasText: quoteFragment });
}

export async function inbound(page, body, secret = SECRET) {
  const r = await page.context().request.post(BASE + '/api/inbound', {
    headers: { Authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    data: body, failOnStatusCode: false,
  });
  return { status: r.status(), body: await r.text() };
}

export const checks = [
  {
    phase: 2,
    text: 'The Inbox tab shows Harbor Studio\'s quote with its MRR ($490), source Call and sender Rosa Diaz; the Linked tab shows four items.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      await page.goto(BASE + '/?tab=inbox');
      const c = card(page, 'Can our clients see a progress link without logging in?');
      assert(await c.count() === 1, 'Harbor quote on Inbox tab');
      const t = (await c.innerText()).replace(/\s+/g, ' ');
      assert(t.includes('Harbor Studio') && t.includes('$490') && t.includes('Call') && t.includes('Rosa Diaz'), 'card details: ' + t);
      await page.goto(BASE + '/?tab=linked');
      const n = await page.locator('article.fb').count();
      assert(n === 4, 'Linked tab has 4 items, got ' + n);
      const label = await page.locator('[data-count="linked"]').innerText();
      return `Inbox tab card: "${t.slice(0, 160)}"; Linked tab lists ${n} cards (tab count ${label}).`;
    },
  },
  {
    phase: 2,
    text: 'Capturing a quote shorter than 10 characters, or with a received date in the future, is refused and saves nothing.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const before = await counts(page);
      // Short quote through the form
      await page.goto(BASE + '/feedback/new');
      await page.selectOption('#cf-customer', { label: 'Ridgeway' });
      await page.selectOption('#cf-source', { label: 'Call' });
      await page.fill('#cf-quote', 'Too short');
      await page.getByRole('button', { name: 'Capture' }).click();
      await page.waitForLoadState('load');
      const t1 = await text(page);
      assert(/10/.test(t1) && /(at least|10 to 3,000)/i.test(t1) && page.url().includes('/feedback'), 'short quote refused: ' + t1.slice(0, 300));
      const msg1 = (await page.locator('.flash.err, .error, [role=alert]').first().innerText().catch(() => '')).trim();
      // Future date through the form (strip the browser max so the server decides)
      await page.goto(BASE + '/feedback/new');
      await page.selectOption('#cf-customer', { label: 'Ridgeway' });
      await page.selectOption('#cf-source', { label: 'Call' });
      await page.fill('#cf-quote', 'Please add a dark mode for late shifts.');
      await page.evaluate(() => document.getElementById('cf-received').removeAttribute('max'));
      const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
      await page.fill('#cf-received', future);
      await page.getByRole('button', { name: 'Capture' }).click();
      await page.waitForLoadState('load');
      const t2 = await text(page);
      const msg2 = (await page.locator('.flash.err, .error, [role=alert]').first().innerText().catch(() => '')).trim();
      assert(/future/i.test(t2), 'future date refused: ' + t2.slice(0, 300));
      // Direct requests too
      const custs = await page.locator('#cf-customer option').evaluateAll((os) => os.map((o) => [o.textContent, o.value]));
      const ridge = custs.find(([n]) => n === 'Ridgeway')[1];
      const r1 = await apiAs(page, 'POST', '/feedback', { form: { customer_id: ridge, source: 'call', quote: 'Short', received_at: new Date().toISOString().slice(0, 10) } });
      const r2 = await apiAs(page, 'POST', '/feedback', { form: { customer_id: ridge, source: 'call', quote: 'Please add a dark mode for late shifts.', received_at: future } });
      assert(r1.status >= 400 && r2.status >= 400, `direct POSTs refused: ${r1.status} ${r2.status}`);
      const after = await counts(page);
      assert(total(after) === total(before), `nothing saved: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
      return `Form with quote "Too short" refused ("${msg1 || t1.slice(0, 100)}"); form with received date ${future} refused ("${msg2 || t2.slice(0, 100)}"); direct POST /feedback returned ${r1.status} and ${r2.status}; tab counts unchanged (${JSON.stringify(after)}).`;
    },
  },
  {
    phase: 2,
    text: 'Linking Harbor\'s quote to a new theme typed as "Client progress link" moves it to the Linked tab; typing "single sign-on" as a new theme name links to nothing and shows "A theme called Single sign-on already exists."',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const q = 'Can our clients see a progress link without logging in?';
      // First the duplicate name on Harbor's card
      await page.goto(BASE + '/?tab=inbox');
      let c = card(page, q);
      await c.locator('summary', { hasText: 'Link to theme' }).click();
      await c.locator('input[name="new_theme_name"]').fill('single sign-on');
      await c.getByRole('button', { name: 'Link', exact: true }).click();
      await page.waitForLoadState('load');
      const t1 = await text(page);
      assert(t1.includes('A theme called Single sign-on already exists.'), 'duplicate refused: ' + t1.slice(0, 300));
      await page.goto(BASE + '/?tab=inbox');
      assert(await card(page, q).count() === 1, 'Harbor quote still in Inbox tab after refusal');
      const linkedBefore = (await counts(page)).linked;
      // Now the new theme
      await page.goto(BASE + '/?tab=inbox');
      c = card(page, q);
      await c.locator('summary', { hasText: 'Link to theme' }).click();
      await c.locator('input[name="new_theme_name"]').fill('Client progress link');
      await c.getByRole('button', { name: 'Link', exact: true }).click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/?tab=linked');
      const lc = card(page, q);
      assert(await lc.count() === 1, 'Harbor quote on Linked tab');
      const lt = (await lc.innerText()).replace(/\s+/g, ' ');
      assert(lt.includes('Client progress link'), 'linked to Client progress link: ' + lt);
      await page.goto(BASE + '/?tab=inbox');
      assert(await card(page, q).count() === 0, 'gone from Inbox tab');
      return `Typing "single sign-on" on Harbor's card showed "A theme called Single sign-on already exists." and the card stayed on the Inbox tab (Linked count ${linkedBefore}); typing "Client progress link" moved it to the Linked tab with "Theme: Client progress link".`;
    },
  },
  {
    phase: 2,
    text: 'A POST to /api/inbound with the wrong secret returns 401 and nothing appears.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const before = await counts(page);
      const r = await inbound(page, { external_id: 'zd-0999', from_email: 'lee@acme.example', from_name: 'Lee Wong', subject: 'Audit log', text: 'We need an audit log of who changed what.' }, 'wrong-secret');
      assert(r.status === 401, 'status 401, got ' + r.status);
      const after = await counts(page);
      assert(total(after) === total(before), 'nothing saved');
      await page.goto(BASE + '/?q=audit+log');
      const n = await page.locator('article.fb').count();
      assert(n === 0, 'no audit log quote anywhere');
      return `POST /api/inbound with "Bearer wrong-secret" returned 401 (${r.body.slice(0, 80)}); tab counts unchanged ${JSON.stringify(after)}; searching "audit log" finds nothing.`;
    },
  },
  {
    phase: 2,
    text: 'A POST with the right secret from lee@acme.example (external_id "zd-1001") puts the quote in the Inbox tab for Acme Corp with source Email; sending the same external_id again creates nothing new.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const body = { external_id: 'zd-1001', from_email: 'lee@acme.example', from_name: 'Lee Wong', subject: 'Audit log', text: 'We need an audit log of who changed what in our workspace.' };
      const r = await inbound(page, body);
      assert(r.status === 201, 'first POST 201, got ' + r.status + ' ' + r.body);
      const id = JSON.parse(r.body).id;
      const before = await counts(page);
      await page.goto(BASE + '/?tab=inbox');
      const c = card(page, 'We need an audit log');
      assert(await c.count() === 1, 'quote on Inbox tab');
      const t = (await c.innerText()).replace(/\s+/g, ' ');
      assert(t.includes('Acme Corp') && t.includes('Email') && t.includes('lee@acme.example'), 'Acme Corp, Email: ' + t);
      const r2 = await inbound(page, body);
      assert(r2.status === 200 && JSON.parse(r2.body).id === id, 'repeat returns 200 with same id: ' + r2.status + ' ' + r2.body);
      const after = await counts(page);
      assert(total(after) === total(before), 'nothing new');
      await page.goto(BASE + '/?q=audit+log');
      assert(await page.locator('article.fb').count() === 1, 'still one audit log quote');
      return `First POST returned 201 id ${id}; Inbox tab card: "${t.slice(0, 160)}"; repeat with zd-1001 returned 200 with the same id; tab counts unchanged ${JSON.stringify(after)}.`;
    },
  },
  {
    phase: 2,
    text: 'A POST from nina@newco.example lands in Needs customer, and trying to link it to a theme is refused with "Assign a customer before linking this to a theme."',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const r = await inbound(page, { external_id: 'zd-1002', from_email: 'nina@newco.example', from_name: 'Nina Park', subject: 'Bulk edit', text: 'Could we bulk edit tasks across projects?' });
      assert(r.status === 201, 'POST 201, got ' + r.status);
      await page.goto(BASE + '/?tab=needs_customer');
      const c = card(page, 'Could we bulk edit tasks');
      assert(await c.count() === 1, 'in Needs customer');
      await c.locator('summary', { hasText: /Link/ }).click();
      await c.locator('select[name="theme_id"]').selectOption({ label: 'CSV export' });
      await c.getByRole('button', { name: 'Link', exact: true }).click();
      await page.waitForLoadState('load');
      const t = await text(page);
      assert(t.includes('Assign a customer before linking this to a theme.'), 'refusal: ' + t.slice(0, 300));
      await page.goto(BASE + '/?tab=needs_customer');
      assert(await card(page, 'Could we bulk edit tasks').count() === 1, 'still in Needs customer');
      const fid = JSON.parse(r.body).id;
      const themes = await page.locator('select[name="theme_id"] option').evaluateAll((os) => os.map((o) => [o.textContent, o.value]));
      const csv = themes.find(([n]) => n === 'CSV export')[1];
      const d = await apiAs(page, 'POST', `/feedback/${fid}/link`, { form: { theme_id: csv, expected_theme_id: '' } });
      assert(d.status >= 400, 'direct link refused: ' + d.status);
      return `POST from nina@newco.example returned 201 and the card is on Needs customer; Link to CSV export showed "Assign a customer before linking this to a theme." and the card stayed there; direct POST /feedback/${fid}/link returned ${d.status}.`;
    },
  },
  {
    phase: 2,
    text: 'Dismissing Olsen\'s quote requires a reason; Restore returns it to the Inbox tab with no theme.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      const q = 'Would love Slack alerts when a client approves something.';
      await page.goto(BASE + '/?tab=linked');
      let c = card(page, q);
      await c.locator('summary', { hasText: 'Dismiss' }).click();
      await c.locator('textarea[name="reason"]').evaluate((el) => { el.removeAttribute('required'); el.removeAttribute('minlength'); });
      await c.getByRole('button', { name: 'Dismiss' }).click();
      await page.waitForLoadState('load');
      const t1 = await text(page);
      assert(/reason/i.test(t1), 'reason required message: ' + t1.slice(0, 300));
      await page.goto(BASE + '/?tab=linked');
      c = card(page, q);
      assert(await c.count() === 1, 'still linked after empty reason');
      await c.locator('summary', { hasText: 'Dismiss' }).click();
      await c.locator('textarea[name="reason"]').fill('Duplicate of a call note');
      await c.getByRole('button', { name: 'Dismiss' }).click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/?tab=dismissed');
      c = card(page, q);
      assert(await c.count() === 1, 'on Dismissed tab');
      const dt = (await c.innerText()).replace(/\s+/g, ' ');
      await c.getByRole('button', { name: 'Restore' }).click();
      await page.waitForLoadState('load');
      await page.goto(BASE + '/?tab=inbox');
      c = card(page, q);
      assert(await c.count() === 1, 'back on Inbox tab');
      const it = (await c.innerText()).replace(/\s+/g, ' ');
      assert(!it.includes('Theme:') && !it.includes('Slack alerts when') === false, 'no theme');
      assert(!/Theme:\s*Slack alerts/.test(it), 'no theme shown: ' + it);
      return `Dismiss with an empty reason was refused ("${t1.match(/[^.]*reason[^.]*\./i)?.[0] || ''}"); with "Duplicate of a call note" the card moved to Dismissed ("${dt.slice(0, 120)}"); Restore put it on the Inbox tab with no theme line ("${it.slice(0, 140)}").`;
    },
  },
  {
    phase: 2,
    text: 'On the Linked tab, combining the Ticket source filter with the search "SSO" shows only Priya Shah\'s quote.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo');
      await page.goto(BASE + '/?tab=linked');
      await page.selectOption('#f-source', { label: 'Ticket' });
      await page.fill('#f-q', 'SSO');
      await page.getByRole('button', { name: 'Filter' }).click();
      await page.waitForLoadState('load');
      const cards = page.locator('article.fb');
      const n = await cards.count();
      assert(n === 1, 'one card, got ' + n);
      const t = (await cards.first().innerText()).replace(/\s+/g, ' ');
      assert(t.includes('Priya Shah') && t.includes('We need SSO before we can roll this out'), 'Priya: ' + t);
      return `Linked tab with source Ticket and search "SSO" (${page.url().replace(BASE, '')}) shows 1 card: "${t.slice(0, 150)}".`;
    },
  },
];
