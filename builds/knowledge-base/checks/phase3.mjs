import fs from 'node:fs';
import { go, text, mainText, assert, apiAs, signInAs, submitAndWait } from './lib.mjs';

// Type a query in the search box and submit it
export async function search(page, q) {
  await go(page, '/');
  await page.locator('#q').fill(q);
  await submitAndWait(page, page.locator('form.search').getByRole('button', { name: 'Search' }));
  const ids = await page.locator('#results li').evaluateAll((ls) => ls.map((l) => l.getAttribute('data-card')));
  const msg = (await page.locator('#search-message, main .empty, main p.muted').count()) ? (await mainText(page)) : '';
  return { ids, msg };
}

async function resultTrust(page, id) {
  return (await page.locator(`#results li[data-card="${id}"] .trust-text`).innerText()).trim();
}

export const checks = [
  {
    phase: 3,
    text: 'Signed in as Jo, Search with an empty box shows Recently changed starting with "KB-104 Who approves software purchases? · Tue 13 Oct · Sam Okafor · Added the $500 yearly limit", then KB-101 with "Moved from Cisco AnyConnect to Tailscale", and ending with "KB-106 How many vacation days do I get? · Thu 8 Jan · Ana Lima · Published" as the 10th line (archived KB-111 is never listed).',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      await go(page, '/');
      const lines = (await page.locator('#recently-changed li').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
      assert(lines.length === 10, '10 lines, got ' + lines.length);
      assert(lines[0] === 'KB-104 Who approves software purchases? · Tue 13 Oct · Sam Okafor · Added the $500 yearly limit', 'first ' + lines[0]);
      assert(lines[1].startsWith('KB-101') && lines[1].includes('Moved from Cisco AnyConnect to Tailscale'), 'second ' + lines[1]);
      assert(lines[9] === 'KB-106 How many vacation days do I get? · Thu 8 Jan · Ana Lima · Published', '10th ' + lines[9]);
      assert(!lines.some((l) => l.includes('KB-111')), 'no KB-111');
      return lines.map((l, i) => `${i + 1}. ${l}`).join(' | ');
    },
  },
  {
    phase: 3,
    text: 'Signed in as Jo, "vpn not working" returns only KB-101, and "password" returns KB-102 and then KB-103, which shows "Review was due Sun 4 Oct."',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const a = await search(page, 'vpn not working');
      assert(a.ids.join(',') === 'KB-101', 'vpn ' + a.ids);
      const b = await search(page, 'password');
      assert(b.ids.join(',') === 'KB-102,KB-103', 'password ' + b.ids);
      const t = await resultTrust(page, 'KB-103');
      assert(t === 'Review was due Sun 4 Oct.', t);
      return `"vpn not working" → ${a.ids.join(', ')}. "password" → ${b.ids.join(', ')}; KB-103 shows "${t}".`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Jo, "laptop" returns KB-102, KB-101 and KB-112 in that order, and "office" returns KB-103 and then KB-109, without KB-110.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const a = await search(page, 'laptop');
      assert(a.ids.join(',') === 'KB-102,KB-101,KB-112', 'laptop ' + a.ids);
      const b = await search(page, 'office');
      assert(b.ids.join(',') === 'KB-103,KB-109', 'office ' + b.ids);
      return `"laptop" → ${a.ids.join(', ')}. "office" → ${b.ids.join(', ')} (no KB-110).`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Jo, "How do I get reimbursed for meals?" returns only KB-105, "Wi-Fi" returns KB-103, and "the and of" shows "Type a word to search for."',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const a = await search(page, 'How do I get reimbursed for meals?');
      assert(a.ids.join(',') === 'KB-105', 'meals ' + a.ids);
      const b = await search(page, 'Wi-Fi');
      assert(b.ids.join(',') === 'KB-103', 'wifi ' + b.ids);
      const c = await search(page, 'the and of');
      assert(c.ids.length === 0 && c.msg.includes('Type a word to search for.'), 'stop words: ' + c.msg.slice(0, 200));
      return `"How do I get reimbursed for meals?" → ${a.ids.join(', ')}. "Wi-Fi" → ${b.ids.join(', ')}. "the and of" → "Type a word to search for."`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Jo, "discount" shows "No cards match "discount"." Signed in as Lee, "discount" returns KB-107.',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const a = await search(page, 'discount');
      assert(a.ids.length === 0 && a.msg.includes('No cards match "discount".'), 'Jo discount: ' + a.msg.slice(0, 200));
      await signInAs(page, 'Lee Park');
      const b = await search(page, 'discount');
      assert(b.ids.join(',') === 'KB-107', 'Lee ' + b.ids);
      return `Jo "discount" → "No cards match "discount".". Lee "discount" → ${b.ids.join(', ')}.`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Dana, Insights shows 6 of 10 verified (60%) with IT & Accounts 40%, People & Policies 67%, Sales playbook 100% and Finance 100%; Needs review lists Ana Lima: KB-105, Ben Cho: KB-103 and KB-104, and Kai Brooks (inactive): KB-112; Searches with no results lists parking pass 3, payroll date 2, discount 1 and dental plan 1, in that order, with no names.',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/insights');
      const overall = await text(page, '#score-overall');
      assert(overall.includes('6 of 10 verified (60%)'), overall);
      const by = {};
      for (const r of await page.locator('#score-by-collection tbody tr').all()) by[await r.getAttribute('data-collection')] = (await r.locator('td[data-label=Score]').innerText()).trim();
      assert(by['IT & Accounts'] === '40%' && by['People & Policies'] === '67%' && by['Sales playbook'] === '100%' && by.Finance === '100%', JSON.stringify(by));
      const groups = [];
      for (const s of await page.locator('#needs-review section').all()) {
        const h = (await s.locator('h3').innerText()).replace(/\s+/g, ' ').replace(/ \(\d+\)$/, '').trim();
        const cards = await s.locator('li').evaluateAll((ls) => ls.map((l) => l.getAttribute('data-card')));
        groups.push(`${h}: ${cards.join(' and ')}`);
      }
      assert(groups.join('; ') === 'Ana Lima: KB-105; Ben Cho: KB-103 and KB-104; Kai Brooks (inactive): KB-112', groups.join('; '));
      const nr = [];
      for (const r of await page.locator('#no-results tbody tr').all()) nr.push(`${(await r.locator('td[data-label=Search]').innerText()).trim()} ${(await r.locator('td[data-label=Searches]').innerText()).trim()}`);
      assert(nr.join(', ') === 'parking pass 3, payroll date 2, discount 1, dental plan 1', nr.join(', '));
      const sec = await text(page, '#no-results');
      for (const n of ['Jo', 'Lee', 'Dana', 'Ben']) assert(!sec.includes(n), 'no names: ' + n);
      return `"${overall}"; by collection ${JSON.stringify(by)}. Needs review: ${groups.join('; ')}. Searches with no results: ${nr.join(', ')} (no names).`;
    },
  },
  {
    phase: 3,
    text: 'Signed in as Ben, "shared drive" shows "No cards match "shared drive"." even though KB-111 is archived in his collection. Signed in as Dana, Export downloads a Cards CSV with 12 rows: KB-103 has trust unverified, trust_reason "Review was due Sun 4 Oct." and verified_until 2026-10-04, KB-101 has verified_at 2026-10-13T14:00:00Z, and KB-110 has status draft, empty trust and version 0.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ben Cho');
      const a = await search(page, 'shared drive');
      assert(a.ids.length === 0 && a.msg.includes('No cards match "shared drive".'), 'shared drive: ' + a.msg.slice(0, 200));
      await signInAs(page, 'Dana Ruiz');
      await go(page, '/admin/export');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Cards CSV' }).click()]);
      const name = dl.suggestedFilename();
      const csv = fs.readFileSync(await dl.path(), 'utf8');
      const parse = (s) => { const rows = []; let row = [], f = '', q = false; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c; } if (f || row.length) { row.push(f); rows.push(row); } return rows; };
      const rows = parse(csv);
      const head = rows[0];
      const data = rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
      assert(data.length === 12, '12 rows got ' + data.length);
      const byNum = Object.fromEntries(data.map((d) => [d.number.replace('KB-', ''), d]));
      const k3 = byNum['103'], k1 = byNum['101'], k10 = byNum['110'];
      assert(k3.trust === 'unverified' && k3.trust_reason === 'Review was due Sun 4 Oct.' && k3.verified_until === '2026-10-04', JSON.stringify(k3));
      assert(k1.verified_at === '2026-10-13T14:00:00Z', 'KB-101 verified_at ' + k1.verified_at);
      assert(k10.status === 'draft' && k10.trust === '' && k10.version === '0', JSON.stringify(k10));
      return `Ben "shared drive" → "No cards match "shared drive".". Export file ${name}: ${data.length} rows, columns ${head.join(',')}. KB-103 trust=${k3.trust}, trust_reason="${k3.trust_reason}", verified_until=${k3.verified_until}; KB-101 verified_at=${k1.verified_at}; KB-110 status=${k10.status}, trust="${k10.trust}", version=${k10.version}.`;
    },
  },
];
