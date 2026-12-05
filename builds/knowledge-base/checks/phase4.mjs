import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText, setClock, BASE, CRON } from './lib.mjs';
import { editCard, trustOf } from './phase2.mjs';

export async function outboxRows(page) {
  await go(page, '/admin/outbox');
  const rows = page.locator('#outbox tbody tr');
  const out = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const r = rows.nth(i);
    const cell = async (l) => (await r.locator(`td[data-label="${l}"]`).innerText()).replace(/\s+/g, ' ').trim();
    out.push({ id: await r.getAttribute('data-notification'), to: await cell('Recipient'), kind: await cell('Kind'), subject: await cell('Subject'), status: await cell('Status') });
  }
  return out;
}

async function asDana(page) {
  if (!(await text(page, 'header')).includes('Dana Ruiz')) await signInAs(page, 'Dana Ruiz');
  return outboxRows(page);
}

async function runJob(page) {
  await submitAndWait(page, page.locator('#dev-tools').getByRole('button', { name: 'Run scheduled job now' }));
  return (await text(page, '#dev-output')).trim();
}

export async function slackTest(page, who, cmd, mode = 'Signed') {
  const f = page.locator('#dev-slack-tester');
  const sel = f.locator('select[name=user_id]');
  const opts = await sel.locator('option').allTextContents();
  const label = opts.find((o) => o.startsWith(who));
  assert(label, 'tester user ' + who);
  await sel.selectOption({ label });
  await f.locator('input[name=text]').fill(cmd);
  await f.locator('select[name=mode]').selectOption({ label: mode });
  await submitAndWait(page, f.getByRole('button', { name: 'Send' }));
  const out = await page.locator('#dev-output pre').innerText();
  const status = Number((out.match(/HTTP (\d{3})/) || [])[1]);
  const jm = out.match(/JSON: (\{[\s\S]*\})\s*$/);
  const json = jm ? JSON.parse(jm[1]) : null;
  return { status, json, out };
}

const newRows = (before, after) => after.filter((a) => !before.some((b) => b.id === a.id));
const fmt = (rs) => rs.map((r) => `${r.to.split(' ').slice(0, 2).join(' ')}: "${r.subject}" (${r.kind}, ${r.status})`).join('; ');

export const checks = [
  {
    phase: 4,
    text: 'A request to /api/cron/tick without the Authorization header gets 401. "Run scheduled job now" at the seed clock adds one email, to Ben Cho: "KB-103 is overdue for review (due Sun 4 Oct)", with status logged. Running it again adds nothing.',
    fn: async ({ page }) => {
      const r = await page.context().request.post(BASE + '/api/cron/tick', { failOnStatusCode: false });
      const g = await page.context().request.get(BASE + '/api/cron/tick', { failOnStatusCode: false, headers: { authorization: 'Bearer wrong' } });
      assert(r.status() === 401 && g.status() === 401, `401s: ${r.status()} ${g.status()}`);
      const before = await asDana(page);
      assert(before.length === 0, 'outbox starts empty');
      await runJob(page);
      const a1 = await outboxRows(page);
      const n1 = newRows(before, a1);
      assert(n1.length === 1 && n1[0].to.startsWith('Ben Cho') && n1[0].subject === 'KB-103 is overdue for review (due Sun 4 Oct)' && n1[0].status === 'logged', 'first run: ' + fmt(n1));
      await runJob(page);
      const a2 = await outboxRows(page);
      assert(a2.length === a1.length, 'second run adds nothing: ' + fmt(newRows(a1, a2)));
      return `POST /api/cron/tick without header: HTTP ${r.status()} (GET with a wrong bearer: ${g.status()}). First run adds ${fmt(n1)}. Second run: outbox still ${a2.length} row.`;
    },
  },
  {
    phase: 4,
    text: 'Set the clock to Mon 19 Oct 2026, 09:00 and run the job. The outbox gains exactly one email, to Rosa Quinn: "KB-107 needs review by Sun 25 Oct".',
    fn: async ({ page }) => {
      const before = await asDana(page);
      const c = await setClock(page, '2026-10-19', '09:00');
      assert(c === 'Today: Mon 19 Oct 2026, 09:00 (America/New_York)', c);
      await runJob(page);
      const n = newRows(before, await outboxRows(page));
      assert(n.length === 1 && n[0].to.startsWith('Rosa Quinn') && n[0].subject === 'KB-107 needs review by Sun 25 Oct', fmt(n));
      return `Clock "${c}"; job adds exactly ${fmt(n)}.`;
    },
  },
  {
    phase: 4,
    text: 'In the Slack command tester, as Jo Park, "vpn not working" gets HTTP 200 with response_type ephemeral, "1 card matches "vpn not working":" and "KB-101 How do I connect to the VPN? · Verified". The request "payroll date" sent with "Wrong signature" gets 401, and so does one with "Timestamp 10 minutes old".',
    fn: async ({ page }) => {
      await go(page, '/');
      const a = await slackTest(page, 'Jo Park', 'vpn not working');
      assert(a.status === 200 && a.json.response_type === 'ephemeral', `${a.status} ${a.json && a.json.response_type}`);
      assert(a.json.text.includes('1 card matches "vpn not working":') && a.json.text.includes('KB-101 How do I connect to the VPN? · Verified'), a.json.text);
      const b = await slackTest(page, 'Jo Park', 'payroll date', 'Wrong signature');
      assert(b.status === 401, 'wrong sig ' + b.status);
      const c = await slackTest(page, 'Jo Park', 'payroll date', 'Timestamp 10 minutes old');
      assert(c.status === 401, 'old ts ' + c.status);
      return `Signed "vpn not working": HTTP ${a.status}, ${a.json.response_type}, text "${a.json.text.replace(/\n/g, ' / ')}". "payroll date" wrong signature: HTTP ${b.status}; timestamp 10 minutes old: HTTP ${c.status}.`;
    },
  },
  {
    phase: 4,
    text: 'In the tester, as Jo Park, "discount" replies "No cards match "discount"." and "post KB-101" replies with response_type in_channel and the line "Verified by Ben Cho on Tue 13 Oct". As Lee Park, "post KB-107" replies "KB-107 is in a collection not everyone can see, so it can\'t be posted to a channel." As an unlinked Slack user, any text replies "Your Slack account isn\'t linked to the knowledge base. Ask an admin to link it in Admin → People."',
    fn: async ({ page }) => {
      await go(page, '/');
      const a = await slackTest(page, 'Jo Park', 'discount');
      assert(a.status === 200 && a.json.text === 'No cards match "discount".', a.json && a.json.text);
      const b = await slackTest(page, 'Jo Park', 'post KB-101');
      const lines = b.json.text.split('\n');
      assert(b.json.response_type === 'in_channel' && lines.length === 4 && lines[0] === 'KB-101 How do I connect to the VPN?' && lines[1].startsWith('Verified by Ben Cho on Tue 13 Oct'), b.json.text);
      const c = await slackTest(page, 'Lee Park', 'post KB-107');
      assert(c.json.text === "KB-107 is in a collection not everyone can see, so it can't be posted to a channel." && c.json.response_type === 'ephemeral', c.json.text);
      const d = await slackTest(page, 'Unlinked', 'vpn');
      assert(d.json.text === "Your Slack account isn't linked to the knowledge base. Ask an admin to link it in Admin → People.", d.json.text);
      return `Jo "discount": "${a.json.text}". Jo "post KB-101": ${b.json.response_type}, lines: ${lines.join(' / ')}. Lee "post KB-107": ${c.json.response_type} "${c.json.text}". U0NOBODY "vpn": "${d.json.text}".`;
    },
  },
  {
    phase: 4,
    text: 'Signed in as Tom, flagging KB-106 adds "Tom Bennett flagged KB-106: How many vacation days do I get?" for Ana Lima. Signed in as Ana, verifying KB-106 adds "Ana Lima verified KB-106 after your flag" for Tom Bennett.',
    fn: async ({ page }) => {
      const b0 = await asDana(page);
      await signInAs(page, 'Tom Bennett');
      await go(page, '/cards/106');
      await page.locator('#flag-reason').fill('Is this still 20 days after the new policy?');
      await submitAndWait(page, page.locator('#flag-form').getByRole('button', { name: 'Flag' }));
      const b1 = await asDana(page);
      const n1 = newRows(b0, b1);
      assert(n1.length === 1 && n1[0].to.startsWith('Ana Lima') && n1[0].subject === 'Tom Bennett flagged KB-106: How many vacation days do I get?', fmt(n1));
      await signInAs(page, 'Ana Lima');
      await go(page, '/cards/106');
      await submitAndWait(page, page.locator('#card-actions').getByRole('button', { name: 'Verify', exact: true }));
      const n2 = newRows(b1, await asDana(page));
      assert(n2.length === 1 && n2[0].to.startsWith('Tom Bennett') && n2[0].subject === 'Ana Lima verified KB-106 after your flag', fmt(n2));
      return `Tom flags KB-106 → ${fmt(n1)}. Ana verifies → ${fmt(n2)}.`;
    },
  },
  {
    phase: 4,
    text: 'Signed in as Ben, publishing an edit of KB-101 with the note "Added the Linux client", "Verify now" and "Notify followers" ticked adds "KB-101 updated: How do I connect to the VPN?" for Jo Park and Lee Park, and nothing for Ben.',
    fn: async ({ page }) => {
      const b0 = await asDana(page);
      await signInAs(page, 'Ben Cho');
      const e = await editCard(page, 101, { body: 'Install Tailscale from tailscale.com/download (Linux: sudo apt install tailscale).\nSign in with your company Google account.\nIf your laptop isn\'t listed, message Ben Cho.', note: 'Added the Linux client', verifyNow: true, notify: true });
      assert(!e, 'err ' + e);
      const n = newRows(b0, await asDana(page));
      const to = n.map((r) => r.to.split(' ').slice(0, 2).join(' ')).sort();
      assert(n.length === 2 && to.join(',') === 'Jo Park,Lee Park' && n.every((r) => r.subject === 'KB-101 updated: How do I connect to the VPN?' && r.kind === 'card_updated'), fmt(n));
      return `Ben publishes KB-101 version 3 → ${fmt(n)}; nothing for Ben Cho.`;
    },
  },
  {
    phase: 4,
    text: 'Signed in as Sam, publishing an edit of KB-102 adds "Sam Okafor edited KB-102. Please verify it." for Ben Cho. Signed in as Dana, Link Slack accounts with no SLACK_BOT_TOKEN set shows "Slack isn\'t configured. Set SLACK_BOT_TOKEN first."',
    fn: async ({ page }) => {
      const b0 = await asDana(page);
      await signInAs(page, 'Sam Okafor');
      const e = await editCard(page, 102, { body: 'Restart the laptop and click Forgot password on the sign-in screen.\nFollow the steps on the sign-in screen.\nIf that fails, message Ben Cho.', note: 'Added the sign-in screen steps' });
      assert(!e, 'err ' + e);
      const n = newRows(b0, await asDana(page));
      assert(n.length === 1 && n[0].to.startsWith('Ben Cho') && n[0].subject === 'Sam Okafor edited KB-102. Please verify it.' && n[0].kind === 'verify_request', fmt(n));
      await go(page, '/admin/people');
      await submitAndWait(page, page.getByRole('button', { name: 'Link Slack accounts' }));
      const m = (await errorText(page)) || (await mainText(page));
      assert(m.includes("Slack isn't configured. Set SLACK_BOT_TOKEN first."), 'link: ' + m.slice(0, 200));
      return `Sam publishes KB-102 → ${fmt(n)}. Link Slack accounts: "Slack isn't configured. Set SLACK_BOT_TOKEN first."`;
    },
  },
  {
    phase: 4,
    text: 'Signed in as Dana, Insights now lists discount with 1 search (from the tester), and payroll date still with 2, because the request with the wrong signature wrote nothing.',
    fn: async ({ page }) => {
      await asDana(page);
      await go(page, '/insights');
      const nr = {};
      for (const r of await page.locator('#no-results tbody tr').all()) nr[(await r.locator('td[data-label=Search]').innerText()).trim()] = (await r.locator('td[data-label=Searches]').innerText()).trim();
      assert(nr.discount === '1' && nr['payroll date'] === '2', JSON.stringify(nr));
      return `Searches with no results: ${Object.entries(nr).map(([k, v]) => `${k} ${v}`).join(', ')}.`;
    },
  },
];
