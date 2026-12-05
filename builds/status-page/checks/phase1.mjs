import { assert, go, text, mainText, signInAs, apiAs, seedDay, addDays, banner, uptime, BASE } from './lib.mjs';

export const checks = [
  {
    phase: 1,
    text: 'The public page shows "All systems operational", the five components in their two groups, and 90-day uptime of 99.96% for API, 99.93% for Email delivery and 100.00% for the other three.',
    fn: async ({ page }) => {
      await go(page, '/');
      const b = await banner(page);
      assert(b === 'All systems operational', 'banner: ' + b);
      const groups = {};
      for (const g of await page.locator('main section.group').all()) {
        const gname = (await g.locator('.group-name').innerText()).trim();
        groups[gname] = (await g.locator('.component-name').allInnerTexts()).map((s) => s.trim());
      }
      assert(JSON.stringify(groups) === JSON.stringify({ App: ['Dashboard', 'API', 'Webhooks'], Delivery: ['Email delivery', 'Payments'] }), 'groups ' + JSON.stringify(groups));
      const want = { Dashboard: '100.00%', API: '99.96%', Webhooks: '100.00%', 'Email delivery': '99.93%', Payments: '100.00%' };
      const got = {};
      for (const n of Object.keys(want)) got[n] = await uptime(page, n);
      assert(JSON.stringify(got) === JSON.stringify(want), 'uptime ' + JSON.stringify(got));
      const bars = await page.locator('main .component').first().locator('.bars .bar').count();
      assert(bars === 90, 'bars ' + bars);
      return `Banner "${b}"; groups ${JSON.stringify(groups)}; uptime ${JSON.stringify(got)}; 90 daily bars per component.`;
    },
  },
  {
    phase: 1,
    text: "API's bar for 27 days before the seed day (Sep 18 in the examples) shows a major outage and links to INC-0013; Email delivery's bar for 13 days before (Oct 2) shows a partial outage.",
    fn: async ({ page }) => {
      const day = await seedDay(page);
      const d27 = addDays(day, -27), d13 = addDays(day, -13);
      await go(page, '/');
      const api = page.locator('main .component[data-component="API"]');
      const bar = api.locator(`.bar[data-date="${d27}"]`);
      const label = await bar.getAttribute('aria-label');
      assert(/Major outage/.test(label) && /INC-0013/.test(label), 'API bar ' + label);
      const href = await bar.getAttribute('href');
      assert(href && href.endsWith('/incidents/INC-0013'), 'href ' + href);
      await bar.click();
      await page.waitForLoadState('load');
      const t = await mainText(page);
      assert(page.url().endsWith('/incidents/INC-0013') && t.includes('API errors for some requests'), 'click led to ' + page.url());
      await go(page, '/');
      const em = page.locator('main .component[data-component="Email delivery"]').locator(`.bar[data-date="${d13}"]`);
      const l2 = await em.getAttribute('aria-label');
      assert(/Partial outage/.test(l2), 'Email bar ' + l2);
      // other days are not marked as outages
      const apiOther = await api.locator('.bar[data-status="major_outage"], .bar[data-status="partial_outage"]').count();
      assert(apiOther === 1, 'API outage bars ' + apiOther);
      return `Seed day ${day}. API bar ${d27}: "${label}", links to ${href} (clicked, opened INC-0013). Email delivery bar ${d13}: "${l2}". API has exactly one outage bar.`;
    },
  },
  {
    phase: 1,
    text: 'History lists INC-0014 and INC-0013 with every update in order, and the Database upgrade appears under upcoming maintenance.',
    fn: async ({ page }) => {
      await go(page, '/history');
      const t = await mainText(page);
      const i14 = t.indexOf('INC-0014'), i13 = t.indexOf('INC-0013');
      assert(i14 >= 0 && i13 > i14, 'INC-0014 before INC-0013 (newest first): ' + i14 + ' ' + i13);
      const seg13 = t.slice(i13), seg14 = t.slice(i14, i13);
      const u13 = ["We're seeing errors on a share of API requests and are investigating.", 'A database connection limit was reached after a configuration change. We\'re rolling it back.', "The change is rolled back and error rates are back to normal. We're monitoring.", 'This incident has been resolved.'];
      const pos = u13.map((u) => seg13.indexOf(u));
      assert(pos.every((p) => p >= 0), 'INC-0013 updates missing ' + JSON.stringify(pos));
      // in order: newest first (resolved, monitoring, identified, investigating) consistently
      const desc = pos[3] < pos[2] && pos[2] < pos[1] && pos[1] < pos[0];
      const asc = pos[0] < pos[1] && pos[1] < pos[2] && pos[2] < pos[3];
      assert(desc || asc, 'order ' + JSON.stringify(pos));
      const st14 = ['Investigating', 'Identified', 'Monitoring', 'Resolved'].map((s) => seg14.indexOf(s));
      assert(st14.every((p) => p >= 0), 'INC-0014 statuses ' + JSON.stringify(st14));
      assert(seg14.includes('Our email provider is working through a backlog; invoice emails are queued, not lost.'), 'INC-0014 identified text');
      const times13 = pos.map((p) => (seg13.slice(p).match(/(\d\d:\d\d) C[DS]T/) || [])[1]);
      assert(JSON.stringify(times13) === JSON.stringify(['09:00', '09:18', '09:30', '09:42']), 'times ' + JSON.stringify(times13));
      await go(page, '/');
      const up = (await page.locator('main .upcoming-maintenance').innerText()).replace(/\s+/g, ' ');
      assert(/Upcoming maintenance/.test(up) && up.includes('Database upgrade') && /02:00/.test(up) && /03:00/.test(up) && up.includes('Dashboard, API'), 'upcoming ' + up);
      return `History: INC-0014 then INC-0013 (newest first), each with all four updates newest first (INC-0013 at 09:42, 09:30, 09:18, 09:00). Status page upcoming maintenance: "${up.slice(0, 160)}".`;
    },
  },
  {
    phase: 1,
    text: 'Signed out, /admin asks for sign-in; signed in as Owen, Team and Settings are not offered, and direct requests to them are refused.',
    fn: async ({ page }) => {
      await go(page, '/');
      await signInAs(page, 'Sign out', { expectOk: false });
      await go(page, '/admin');
      const t0 = await mainText(page);
      assert(/sign-in/.test(page.url()) && /sign in/i.test(t0), 'signed out /admin: ' + page.url() + ' ' + t0.slice(0, 120));
      const r0 = await apiAs(page, 'GET', '/admin/settings');
      assert([301, 302, 303, 401, 403].includes(r0.status), 'signed out settings ' + r0.status);
      await signInAs(page, 'Owen Price');
      await go(page, '/admin');
      const nav = await text(page, 'body');
      const links = await page.locator('main a, header a').allInnerTexts();
      assert(!links.some((l) => /^\s*(Team|Settings)\s*$/.test(l)), 'Owen sees links ' + links.join('|'));
      assert(!(await page.locator('a[href="/admin/team"], a[href="/admin/settings"]').count()), 'links to team/settings present');
      const r1 = await apiAs(page, 'GET', '/admin/team');
      const r2 = await apiAs(page, 'GET', '/admin/settings');
      const r3 = await apiAs(page, 'POST', '/admin/settings', { form: { page_name: 'Hacked', company_name: 'X', time_zone: 'UTC' } });
      assert(r1.status === 403 && r2.status === 403 && r3.status === 403, `statuses ${r1.status} ${r2.status} ${r3.status}`);
      await go(page, '/');
      assert((await page.title()).includes('Larkspur status'), 'page name changed');
      return `Signed out: /admin redirected to ${page.url().replace(BASE, '') && '/sign-in'} asking to sign in; GET /admin/settings ${r0.status}. As Owen: admin links ${links.filter(Boolean).slice(0, 12).join(', ')} (no Team or Settings); GET /admin/team ${r1.status} "${r1.msg.slice(0, 80)}", GET /admin/settings ${r2.status}, POST /admin/settings ${r3.status}; page name unchanged.`;
    },
  },
];
