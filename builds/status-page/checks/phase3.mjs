import { assert, go, mainText, signInAs, apiAs, submitAndWait, errorText, BASE } from './lib.mjs';
import { outbox, newEmails, createIncident, postUpdate, subscribe, recips, linkIn } from './p3lib.mjs';

const ctx = {};
async function advance(page, label) {
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: label, exact: true }));
}

export const checks = [
  {
    phase: 3,
    text: 'Subscribing new@example.com to API only puts a confirmation email in the outbox. Publishing an API incident before she confirms emails sam, lee and ana only; after she confirms, the next update also emails her.',
    fn: async ({ page }) => {
      await signInAs(page, 'Owen Price');
      let before = await outbox(page);
      await signInAs(page, 'Sign out', { expectOk: false });
      const r = await subscribe(page, 'new@example.com', { comps: ['API'] });
      assert(!r.alert, 'subscribe alert ' + r.alert);
      await signInAs(page, 'Owen Price');
      const n1 = await newEmails(page, before);
      assert(n1.length === 1 && n1[0].to === 'new@example.com' && /Confirm your subscription to Larkspur status/.test(n1[0].subject), 'after subscribe ' + JSON.stringify(n1.map((e) => [e.to, e.subject])));
      const confirm = linkIn(n1[0].body, 'confirm');
      assert(confirm, 'no confirm link');
      before = await outbox(page);
      const num = await createIncident(page, { title: 'API requests timing out', message: 'Some API requests are timing out. We are investigating.', comps: { cmp_api: 'Partial outage' } });
      const n2 = await newEmails(page, before);
      assert(JSON.stringify(recips(n2)) === JSON.stringify(['ana', 'lee', 'sam']), 'publish recipients ' + recips(n2));
      // she confirms (as a visitor, from the link in her email)
      await signInAs(page, 'Sign out', { expectOk: false });
      await page.goto(confirm.replace(/^https?:\/\/[^/]+/, BASE));
      const ct = await mainText(page);
      assert(/subscribed|confirmed/i.test(ct) && !(await errorText(page)), 'confirm page ' + ct.slice(0, 200));
      await signInAs(page, 'Owen Price');
      before = await outbox(page);
      await postUpdate(page, num, { status: 'Identified', message: 'We found a slow database query and are fixing it.' });
      const n3 = await newEmails(page, before);
      assert(JSON.stringify(recips(n3)) === JSON.stringify(['ana', 'lee', 'new', 'sam']), 'update recipients ' + recips(n3));
      ctx.apiIncident = num;
      return `Subscribe as visitor with API only: 1 new outbox email, to new@example.com, "${n1[0].subject}". Owen published ${num} (API partial outage, notify on): emails to ${n2.map((e) => e.to).sort().join(', ')} ("${n2[0].subject}"). Visitor opened the confirmation link: "${ct.slice(0, 90)}". Next update (Identified): emails to ${n3.map((e) => e.to).sort().join(', ')}.`;
    },
  },
  {
    phase: 3,
    text: 'Publishing an Email delivery incident emails sam, ana and jo, and not lee or max.',
    fn: async ({ page }) => {
      const before = await outbox(page);
      const num = await createIncident(page, { title: 'Invoice emails slow to arrive', message: 'Invoice emails are arriving late. We are investigating.', comps: { cmp_email_delivery: 'Degraded performance' } });
      const n = await newEmails(page, before);
      assert(JSON.stringify(recips(n)) === JSON.stringify(['ana', 'jo', 'sam']), 'recipients ' + recips(n));
      ctx.emailIncident = num;
      return `Owen published ${num} (Email delivery degraded performance, notify on): ${n.length} emails, to ${n.map((e) => e.to).sort().join(', ')}; none to lee@agency.example or max@pending.example.`;
    },
  },
  {
    phase: 3,
    text: 'An update posted with notify off sends no email.',
    fn: async ({ page }) => {
      const before = await outbox(page);
      await postUpdate(page, ctx.emailIncident, { status: 'Identified', message: 'Our email provider has a queue backlog; emails are delayed, not lost.', notify: false });
      const n = await newEmails(page, before);
      await go(page, '/incidents/' + ctx.emailIncident);
      const t = await mainText(page);
      assert(t.includes('Our email provider has a queue backlog'), 'update not public');
      assert(n.length === 0, 'emails ' + JSON.stringify(n.map((e) => e.to)));
      return `Identified update on ${ctx.emailIncident} with notify unchecked is on the public incident page; outbox count unchanged (${before.length} before and after), 0 new emails.`;
    },
  },
  {
    phase: 3,
    text: 'The unsubscribe link in an email works in one click, and that address gets nothing afterwards.',
    fn: async ({ page }) => {
      const all = await outbox(page);
      const joMail = all.find((e) => e.to === 'jo@freelance.example');
      const link = linkIn(joMail.body, 'unsub');
      assert(link, 'no unsubscribe link');
      await signInAs(page, 'Sign out', { expectOk: false });
      await page.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
      await page.waitForLoadState('load');
      const t = await mainText(page);
      assert(/unsubscribed/i.test(t) && !(await errorText(page)), 'unsubscribe page ' + t.slice(0, 200));
      await signInAs(page, 'Owen Price');
      const before = await outbox(page);
      await postUpdate(page, ctx.emailIncident, { status: 'Monitoring', message: 'The backlog is clearing and new invoice emails are on time.' });
      await go(page, '/admin/incidents/' + ctx.emailIncident);
      await submitAndWait(page, page.getByRole('button', { name: 'Resolve incident' }));
      const n = await newEmails(page, before);
      assert(n.length > 0 && !n.some((e) => e.to === 'jo@freelance.example'), 'after unsubscribe ' + JSON.stringify(n.map((e) => e.to)));
      assert(JSON.stringify(recips(n)) === JSON.stringify(['ana', 'ana', 'sam', 'sam']), 'recipients ' + recips(n));
      return `Opened the unsubscribe link from jo@freelance.example's email once, signed out: "${t.slice(0, 100)}". Then a Monitoring update and Resolve on ${ctx.emailIncident} emailed ${n.map((e) => e.to).join(', ')}; nothing to jo@freelance.example.`;
    },
  },
  {
    phase: 3,
    text: 'A sixth subscribe attempt from the same IP address within an hour is refused.',
    fn: async ({ page }) => {
      await go(page, '/');
      await advance(page, '+1 hour'); // the attempt in the first check is now more than an hour old
      await signInAs(page, 'Sign out', { expectOk: false });
      const res = [];
      for (let i = 1; i <= 6; i++) res.push(await subscribe(page, `rate${i}@example.com`, { all: true }));
      const ok5 = res.slice(0, 5).every((r) => !r.alert);
      assert(ok5, 'first five ' + JSON.stringify(res.slice(0, 5).map((r) => r.alert)));
      assert(res[5].alert, 'sixth not refused: ' + res[5].text.slice(0, 200));
      const direct = await apiAs(page, 'POST', '/subscribe', { form: { email: 'rate7@example.com', all_components: '1' } });
      assert(direct.status === 429 || /too many|try again/i.test(direct.msg), 'direct ' + direct.status + ' ' + direct.msg);
      await signInAs(page, 'Owen Price');
      const ob = await outbox(page);
      const rateMails = ob.filter((e) => /^rate\d@/.test(e.to)).map((e) => e.to).sort();
      assert(JSON.stringify(rateMails) === JSON.stringify(['rate1@example.com', 'rate2@example.com', 'rate3@example.com', 'rate4@example.com', 'rate5@example.com']), 'confirmations ' + rateMails);
      return `After +1 hour, five subscribe attempts (rate1 to rate5@example.com) were accepted and got confirmation emails; the sixth showed "${res[5].alert}"; a direct POST /subscribe then returned ${direct.status} ("${direct.msg.slice(0, 80)}"). No email for rate6 or rate7.`;
    },
  },
  {
    phase: 3,
    text: '/history.atom lists INC-0013 and INC-0014, and /api/v1/status.json shows the overall status and each component\'s status, with no drafts and no subscriber data.',
    fn: async ({ page }) => {
      const draft = await createIncident(page, { title: 'Secret draft about Payments', message: 'Draft only, not for the public page.', comps: { cmp_payments: 'Major outage' }, publish: false });
      await signInAs(page, 'Sign out', { expectOk: false });
      const atomR = await page.request.get(BASE + '/history.atom');
      const atom = await atomR.text();
      assert(atomR.status() === 200 && /atom/.test(atomR.headers()['content-type'] || ''), 'atom ' + atomR.status() + ' ' + atomR.headers()['content-type']);
      assert(atom.includes('INC-0013') && atom.includes('INC-0014'), 'atom incidents');
      const jr = await page.request.get(BASE + '/api/v1/status.json');
      const raw = await jr.text();
      const j = JSON.parse(raw);
      const comps = Object.fromEntries((j.components || []).map((c) => [c.name, c.status]));
      assert(j.overall_status && j.banner, 'overall ' + raw.slice(0, 200));
      assert(['Dashboard', 'API', 'Webhooks', 'Email delivery', 'Payments'].every((n) => comps[n]), 'components ' + JSON.stringify(comps));
      const leaks = [draft, 'Secret draft', '@clientco.example', '@agency.example', '@studio.example', '@freelance.example', '@pending.example', 'new@example.com', 'rate1@', 'Owen', 'Nadia', 'Ivy', 'token'];
      const found = leaks.filter((s) => atom.includes(s) || raw.includes(s));
      assert(!found.length, 'leaks ' + found.join(', '));
      const cors = jr.headers()['access-control-allow-origin'];
      const entries = (atom.match(/<entry>/g) || []).length;
      return `/history.atom (200, ${atomR.headers()['content-type']}) has ${entries} entries including INC-0013 and INC-0014. /api/v1/status.json: overall_status "${j.overall_status}", banner "${j.banner}", components ${JSON.stringify(comps)}, Access-Control-Allow-Origin ${cors}. Neither contains draft ${draft} ("Secret draft about Payments"), any subscriber address, team member name or token.`;
    },
  },
];
