import { assert, go, text, mainText, signInAs, apiAs, seedDay, addDays, banner, uptime, componentStatus, submitAndWait, setClock, errorText } from './lib.mjs';

async function advance(page, label) {
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: label, exact: true }));
}
async function runJob(page) {
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: 'Run scheduled job now' }));
}
async function publicState(page) {
  await go(page, '/');
  const b = await banner(page);
  const s = {};
  for (const n of ['Dashboard', 'API', 'Webhooks', 'Email delivery', 'Payments']) s[n] = await componentStatus(page, n);
  return { banner: b, s };
}

export const checks = [
  {
    phase: 2,
    text: 'Owen creates an incident from "Elevated API errors" and publishes it: it is numbered INC-0015, API shows partial outage and the banner reads "Partial outage".',
    fn: async ({ page }) => {
      await signInAs(page, 'Owen Price');
      await go(page, '/admin');
      await page.getByRole('link', { name: 'From "Elevated API errors"' }).click();
      await page.waitForLoadState('load');
      const title = await page.locator('#inc-title').inputValue();
      const apiSel = await page.locator('#comp-cmp_api option:checked').innerText();
      assert(apiSel.trim() === 'Partial outage', 'template API status ' + apiSel);
      await submitAndWait(page, page.getByRole('button', { name: 'Publish', exact: true }));
      const t = await mainText(page);
      const num = (await page.locator('main .incident-number').innerText()).trim();
      assert(num === 'INC-0015', 'number ' + num);
      const st = await publicState(page);
      assert(st.s.API === 'Partial outage' && st.banner === 'Partial outage', JSON.stringify(st));
      const pub = await (await page.request.get(page.url().replace(/\/$/, '') + '/incidents/INC-0015')).text();
      assert(pub.includes(title), 'public incident page');
      return `From the dashboard link "From \\"Elevated API errors\\"" the editor filled title "${title}" and API: Partial outage; Publish created ${num}. Public page: API "${st.s.API}", banner "${st.banner}".`;
    },
  },
  {
    phase: 2,
    text: 'Using the clock: 10 minutes later Owen posts an Identified update setting API to major outage (the banner reads "Major outage"); 20 minutes after that he resolves it. API returns to operational and its uptime shows 99.94%.',
    fn: async ({ page }) => {
      await go(page, '/admin/incidents/INC-0015');
      await advance(page, '+10 minutes');
      await page.locator('#inc-status').selectOption({ label: 'Identified' });
      await page.locator('#inc-message').fill('A bad deploy is causing failed API requests. We are rolling it back.');
      await page.locator('#comp-cmp_api').selectOption({ label: 'Major outage' });
      await submitAndWait(page, page.getByRole('button', { name: 'Post update', exact: true }));
      const e1 = await errorText(page); assert(!e1, 'error ' + e1);
      const st1 = await publicState(page);
      assert(st1.banner === 'Major outage' && st1.s.API === 'Major outage', JSON.stringify(st1));
      await go(page, '/admin/incidents/INC-0015');
      await advance(page, '+10 minutes');
      await advance(page, '+10 minutes');
      const clock = (await page.locator('#dev-clock').innerText()).trim();
      await submitAndWait(page, page.getByRole('button', { name: 'Resolve incident' }));
      const e2 = await errorText(page); assert(!e2, 'error ' + e2);
      const st2 = await publicState(page);
      const up = await uptime(page, 'API');
      assert(st2.s.API === 'Operational' && st2.banner === 'All systems operational', JSON.stringify(st2));
      assert(up === '99.94%', 'API uptime ' + up);
      return `+10 minutes, Identified update with API Major outage: banner "${st1.banner}", API "${st1.s.API}". +20 minutes (clock ${clock}), Resolve incident: API "${st2.s.API}", banner "${st2.banner}", API uptime ${up}.`;
    },
  },
  {
    phase: 2,
    text: 'Moving the clock to M-0003\'s start (02:00 CDT, 3 days after the seed day; Sunday Oct 18 in the examples) sets Dashboard and API to under maintenance and the banner to "Under maintenance". An incident setting API to partial outage then shows API as partial outage, and resolving it returns API to under maintenance. At 03:00 both return to operational and M-0003 shows completed.',
    fn: async ({ page }) => {
      const day = await seedDay(page);
      const d3 = addDays(day, 3);
      await go(page, '/admin');
      const c1 = await setClock(page, d3, '02:00');
      await runJob(page);
      const st1 = await publicState(page);
      assert(st1.s.Dashboard === 'Under maintenance' && st1.s.API === 'Under maintenance' && st1.banner === 'Under maintenance', JSON.stringify(st1));
      await go(page, '/admin/incidents/new');
      await page.locator('#inc-title').fill('Slow API responses');
      await page.locator('#inc-message').fill('Some API requests are failing during the database upgrade. We are investigating.');
      await page.locator('#comp-cmp_api').selectOption({ label: 'Partial outage' });
      await submitAndWait(page, page.getByRole('button', { name: 'Publish', exact: true }));
      const num = (await page.locator('main .incident-number').innerText()).trim();
      const st2 = await publicState(page);
      assert(st2.s.API === 'Partial outage' && st2.s.Dashboard === 'Under maintenance', JSON.stringify(st2));
      await go(page, '/admin/incidents/' + num);
      await advance(page, '+10 minutes');
      await submitAndWait(page, page.getByRole('button', { name: 'Resolve incident' }));
      const st3 = await publicState(page);
      assert(st3.s.API === 'Under maintenance' && st3.banner === 'Under maintenance', JSON.stringify(st3));
      await go(page, '/admin/maintenance');
      const c2 = await setClock(page, d3, '03:00');
      await runJob(page);
      const st4 = await publicState(page);
      assert(st4.s.Dashboard === 'Operational' && st4.s.API === 'Operational' && st4.banner === 'All systems operational', JSON.stringify(st4));
      await go(page, '/admin/maintenance');
      const m = (await page.locator('main [data-number="M-0003"]').first().innerText()).replace(/\s+/g, ' ');
      assert(/Completed/i.test(m), 'M-0003 ' + m);
      await go(page, '/history');
      const h = await mainText(page);
      assert(/Database upgrade[\s\S]{0,80}Completed/i.test(h) || /Completed[\s\S]{0,80}Database upgrade/i.test(h), 'history ' + h.slice(0, 300));
      return `Clock set to ${c1}: Dashboard "${st1.s.Dashboard}", API "${st1.s.API}", banner "${st1.banner}". ${num} with API Partial outage: API "${st2.s.API}", Dashboard "${st2.s.Dashboard}", banner "${st2.banner}". Resolved: API "${st3.s.API}". Clock ${c2}: Dashboard "${st4.s.Dashboard}", API "${st4.s.API}", banner "${st4.banner}"; admin shows "${m.slice(0, 60)}" and History lists it completed.`;
    },
  },
  {
    phase: 2,
    text: 'A published incident has no Delete action, and a direct delete request is refused; every change above appears in the Activity log with who did it, or "schedule".',
    fn: async ({ page }) => {
      await go(page, '/admin/incidents/INC-0015');
      const dels = await page.locator('main').getByRole('button', { name: /delete/i }).count();
      assert(dels === 0, 'delete buttons ' + dels);
      const r = await apiAs(page, 'POST', '/admin/incidents/INC-0015/delete');
      assert(r.status === 403, 'delete status ' + r.status);
      await go(page, '/incidents/INC-0015');
      assert((await mainText(page)).includes('Elevated API error rates'), 'still public');
      await go(page, '/admin/activity');
      const rows = [];
      for (const tr of await page.locator('main table.activity-log tbody tr').all()) {
        const cells = await tr.locator('td').allInnerTexts();
        rows.push({ who: cells[1].trim(), what: cells[2].replace(/\s+/g, ' ').trim() });
      }
      const has = (who, re) => rows.some((x) => x.who === who && re.test(x.what));
      const need = [
        ['Owen Price', /Created draft INC-0015/], ['Owen Price', /Published INC-0015/], ['Owen Price', /update \(identified\) to INC-0015/i],
        ['Owen Price', /Resolved INC-0015/], ['schedule', /Started M-0003/i], ['Owen Price', /Published INC-0016/], ['Owen Price', /Resolved INC-0016/], ['schedule', /Completed M-0003/i],
      ];
      const missing = need.filter(([w, re]) => !has(w, re));
      assert(!missing.length, 'missing ' + missing.map((m) => m[0] + ' ' + m[1]).join('; ') + ' in ' + JSON.stringify(rows.slice(0, 12)));
      return `INC-0015 admin page has no Delete button; POST /admin/incidents/INC-0015/delete returned ${r.status} ("${r.msg.slice(0, 80)}") and the incident is still public. Activity log: ${need.map(([w, re]) => rows.find((x) => x.who === w && re.test(x.what))).map((x) => x.who + ': ' + x.what.replace(/ (incident|maintenance)\.[a-z_.]+( Details)?$/, '')).join(' | ')}.`;
    },
  },
];
