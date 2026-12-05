import { assert, go, mainText, signInAs, apiAs, submitAndWait, errorText, banner, componentStatus, reset, BASE } from './lib.mjs';
import { outbox, newEmails, recips } from './p3lib.mjs';

const ctx = {};
async function automationInfo(page, id) {
  await go(page, '/admin/automation');
  const sec = page.locator(`main #automation-${id}`);
  return { url: (await sec.locator('code.automation-url').innerText()).trim(), token: (await sec.locator('code.automation-token').innerText()).trim() };
}
async function monitorPost(browser, url, token, body) {
  const c = await browser.newContext(); // a monitoring tool: no cookies
  const headers = { 'content-type': 'application/json' };
  if (token !== null) headers['X-Status-Token'] = token;
  const r = await c.request.post(url.replace(/^https?:\/\/[^/]+/, BASE), { headers, data: JSON.stringify(body), failOnStatusCode: false });
  const out = { status: r.status(), body: await r.text() };
  await c.close();
  return out;
}
async function snapshot(page) {
  await go(page, '/');
  const pub = { banner: await banner(page), payments: await componentStatus(page, 'Payments') };
  const json = await (await page.request.get(BASE + '/api/v1/status.json')).json();
  delete json.page; // its updated_at is the time of the request
  const atom = (await (await page.request.get(BASE + '/history.atom')).text()).replace(/<updated>[^<]*<\/updated>\s*(?=<entry>|<link|<author|<title|<id|<generator|<subtitle)/, '');
  const inc15 = (await page.request.get(BASE + '/incidents/INC-0015')).status();
  return { pub, json: JSON.stringify(json), atomEntries: (atom.match(/<entry>/g) || []).length, inc15 };
}
async function adminIncidents(page) {
  await go(page, '/admin/incidents');
  return await mainText(page);
}

export const checks = [
  {
    phase: 4,
    text: 'After a reset, a POST to Payments\' automation URL with its token and {"status": "major_outage"} creates draft INC-0015 from "Payments unavailable" and emails Nadia, Owen and Ivy, and the public page does not change.',
    fn: async ({ page, browser }) => {
      await signInAs(page, 'Nadia Brooks');
      const info = await automationInfo(page, 'cmp_payments');
      ctx.info = info;
      const before = await outbox(page);
      const s0 = await snapshot(page);
      const r = await monitorPost(browser, info.url, info.token, { status: 'major_outage' });
      assert(r.status >= 200 && r.status < 300, 'status ' + r.status + ' ' + r.body);
      const s1 = await snapshot(page);
      assert(JSON.stringify(s0) === JSON.stringify(s1), 'public changed ' + JSON.stringify([s0.pub, s1.pub, s0.inc15, s1.inc15]));
      assert(s1.inc15 === 404, 'INC-0015 public ' + s1.inc15);
      await go(page, '/admin/incidents/INC-0015');
      const t = await mainText(page);
      assert(/Draft/i.test(t) && t.includes('INC-0015'), 'admin draft ' + t.slice(0, 300));
      const title = (await page.locator('main h1').innerText()).replace(/\s+/g, ' ').trim();
      const n = await newEmails(page, before);
      const team = n.filter((e) => /Monitor reports Payments: major outage \(draft incident INC-0015\)/.test(e.subject));
      assert(JSON.stringify(recips(team)) === JSON.stringify(['ivy', 'nadia', 'owen']) && team.length === n.length, 'emails ' + JSON.stringify(n.map((e) => [e.to, e.subject])));
      await go(page, '/admin/activity');
      const act = (await mainText(page));
      assert(/automation/.test(act) && /INC-0015/.test(act), 'activity');
      ctx.title = title;
      return `POST ${info.url.replace(/^https?:\/\/[^/]+/, '')} with its X-Status-Token and {"status":"major_outage"}: ${r.status} ${r.body.slice(0, 160)}. Admin shows "${title}" (draft, from the "Payments unavailable" template). Outbox: "${team[0].subject}" to ${team.map((e) => e.to).sort().join(', ')}. Public page, /api/v1/status.json and /history.atom unchanged (banner "${s1.pub.banner}", Payments "${s1.pub.payments}"); /incidents/INC-0015 returns 404.`;
    },
  },
  {
    phase: 4,
    text: 'The same request with a wrong token returns 401 and changes nothing, and repeating the valid request does not create a second draft.',
    fn: async ({ page, browser }) => {
      const info = ctx.info;
      const before = await outbox(page);
      const inc0 = await adminIncidents(page);
      const s0 = await snapshot(page);
      const bad = await monitorPost(browser, info.url, 'wrong-token-123', { status: 'major_outage' });
      const none = await monitorPost(browser, info.url, null, { status: 'major_outage' });
      assert(bad.status === 401 && none.status === 401, 'bad ' + bad.status + ' none ' + none.status);
      const n1 = await newEmails(page, before);
      const inc1 = await adminIncidents(page);
      const s1 = await snapshot(page);
      assert(!n1.length && inc0 === inc1 && JSON.stringify(s0) === JSON.stringify(s1), 'changed after 401');
      const again = await monitorPost(browser, info.url, info.token, { status: 'major_outage' });
      assert(again.status >= 200 && again.status < 300, 'repeat ' + again.status);
      const inc2 = await adminIncidents(page);
      assert(!inc2.includes('INC-0016'), 'second draft');
      const drafts = (inc2.match(/Payments unavailable/g) || []).length;
      const n2 = await newEmails(page, before);
      assert(!n2.length, 'emails after repeat ' + n2.length);
      return `Wrong token: ${bad.status} ${bad.body.slice(0, 80)}; no token: ${none.status}. No new emails, incidents list and public page unchanged. Repeating the valid request: ${again.status} ${again.body.slice(0, 120)}; still one draft (INC-0015, no INC-0016) and no new emails.`;
    },
  },
  {
    phase: 4,
    text: 'After another reset, with auto-publish on for Payments, the same request sets Payments to major outage and publishes the incident; a following {"status": "operational"} resolves it and returns Payments to operational.',
    fn: async ({ page, browser }) => {
      await reset(page);
      await signInAs(page, 'Nadia Brooks');
      await go(page, '/admin/automation');
      const sec = page.locator('main #automation-cmp_payments');
      await sec.locator('input[name=auto_publish]').check();
      await submitAndWait(page, sec.getByRole('button', { name: 'Save automation for Payments' }));
      const e = await errorText(page); assert(!e, e);
      const info = await automationInfo(page, 'cmp_payments');
      assert((await page.locator('main #automation-cmp_payments').getAttribute('data-auto-publish')) === 'on', 'auto-publish not on');
      const r1 = await monitorPost(browser, info.url, info.token, { status: 'major_outage' });
      assert(r1.status >= 200 && r1.status < 300, 'r1 ' + r1.status);
      const s1 = await snapshot(page);
      assert(s1.pub.payments === 'Major outage' && s1.pub.banner === 'Major outage' && s1.inc15 === 200, JSON.stringify(s1.pub) + ' ' + s1.inc15);
      await go(page, '/incidents/INC-0015');
      const p1 = await mainText(page);
      const r2 = await monitorPost(browser, info.url, info.token, { status: 'operational' });
      assert(r2.status >= 200 && r2.status < 300, 'r2 ' + r2.status);
      const s2 = await snapshot(page);
      await go(page, '/incidents/INC-0015');
      const p2 = await mainText(page);
      assert(s2.pub.payments === 'Operational' && s2.pub.banner === 'All systems operational' && /Resolved/.test(p2), JSON.stringify(s2.pub) + ' ' + p2.slice(0, 200));
      return `Reset, Nadia turned on Auto-publish for Payments. major_outage report (${r1.status}): public Payments "${s1.pub.payments}", banner "${s1.pub.banner}", /incidents/INC-0015 public: "${p1.slice(0, 80)}". operational report (${r2.status}): Payments "${s2.pub.payments}", banner "${s2.pub.banner}", INC-0015 shows Resolved.`;
    },
  },
  {
    phase: 4,
    text: 'A postmortem added to INC-0013 appears on its incident page below the updates and in /history.atom.',
    fn: async ({ page }) => {
      await signInAs(page, 'Owen Price');
      await go(page, '/admin/incidents/INC-0013');
      const pm = 'A configuration change lowered the database connection limit from 200 to 50. We now load-test connection limits before every config change.';
      await page.locator('#postmortem-text').fill('## What happened\n\n' + pm);
      await submitAndWait(page, page.getByRole('button', { name: /postmortem/i }).first());
      const e = await errorText(page); assert(!e, e);
      await signInAs(page, 'Sign out', { expectOk: false });
      await go(page, '/incidents/INC-0013');
      const t = await mainText(page);
      const iPm = t.indexOf(pm), iLastUpdate = Math.max(t.indexOf('This incident has been resolved.'), t.indexOf("We're seeing errors on a share of API requests"));
      assert(iPm > 0 && iPm > iLastUpdate && iLastUpdate > 0, `positions pm ${iPm} updates ${iLastUpdate}`);
      const box = await page.locator('main #postmortem').boundingBox();
      const lastUpd = await page.locator('main .update').last().boundingBox();
      assert(box && lastUpd && box.y > lastUpd.y, 'postmortem not below updates visually');
      const atom = await (await page.request.get(BASE + '/history.atom')).text();
      const entry = atom.split('<entry>').find((x) => x.includes('INC-0013')) || '';
      assert(entry.includes('connection limit from 200 to 50'), 'not in feed entry');
      return `Owen added a postmortem to INC-0013. Public /incidents/INC-0013 (signed out) shows it in the Postmortem section below all four updates ("${pm.slice(0, 70)}..."). The INC-0013 entry in /history.atom contains the postmortem text.`;
    },
  },
];
