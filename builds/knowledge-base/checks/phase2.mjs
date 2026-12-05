import { go, text, mainText, assert, apiAs, signInAs, submitAndWait, errorText } from './lib.mjs';
import { peopleRows } from './phase1.mjs';

export async function collectionsLine(page) {
  await go(page, '/collections');
  const items = page.locator('#collections li');
  const out = {};
  for (let i = 0; i < (await items.count()); i++) {
    const li = items.nth(i);
    out[await li.getAttribute('data-collection')] = (await li.innerText()).replace(/\s+/g, ' ').trim();
  }
  return out;
}

export async function trustOf(page, n) {
  await go(page, `/cards/${n}`);
  return (await text(page, '#trust .trust-text')).trim();
}

async function personId(page, name) {
  const rows = await peopleRows(page);
  const p = rows.find((r) => r.name === name);
  return p.href.split('/').pop();
}

// Open the editor of card n, apply changes and click a button
export async function editCard(page, n, { body, note, verifyNow, notify, owner, action = 'Publish', noRequired = false } = {}) {
  await go(page, `/cards/${n}/edit`);
  const f = page.locator('#card-editor');
  if (noRequired) await page.evaluate(() => document.querySelectorAll('#card-editor [required]').forEach((e) => e.removeAttribute('required')));
  if (body != null) await f.locator('textarea[name=body]').fill(body);
  if (note != null) await f.locator('input[name=change_note]').fill(note);
  if (owner) await f.locator('select[name=owner_id]').selectOption({ label: owner });
  const vn = f.locator('input[name=verify_now]');
  if (verifyNow != null && (await vn.count())) { if (verifyNow) await vn.check(); else await vn.uncheck(); }
  const nf = f.locator('input[name=notify_followers]');
  if (notify != null && (await nf.count())) { if (notify) await nf.check(); else await nf.uncheck(); }
  await submitAndWait(page, f.getByRole('button', { name: action, exact: true }));
  return errorText(page);
}

export const checks = [
  {
    phase: 2,
    text: 'Signed in as Jo, Collections shows "IT & Accounts · 5 cards · 2 verified (40%)" and "People & Policies · 3 cards · 2 verified (67%)", and not Sales playbook or Finance; opening KB-107 by URL shows "Not found". Signed in as Lee, Sales playbook also shows "1 card · 1 verified (100%)".',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const c = await collectionsLine(page);
      assert(Object.keys(c).sort().join('|') === 'IT & Accounts|People & Policies', 'Jo sees ' + Object.keys(c));
      assert(c['IT & Accounts'] === 'IT & Accounts · 5 cards · 2 verified (40%)', c['IT & Accounts']);
      assert(c['People & Policies'] === 'People & Policies · 3 cards · 2 verified (67%)', c['People & Policies']);
      await go(page, '/cards/107');
      const t = await mainText(page);
      assert(t.includes('Not found') && !t.includes('discount'), 'KB-107 for Jo: ' + t.slice(0, 120));
      const api = await apiAs(page, 'GET', '/cards/107', { headers: { accept: 'application/json' } });
      assert(api.status === 404, 'api 404 got ' + api.status);
      await signInAs(page, 'Lee Park');
      const l = await collectionsLine(page);
      assert(l['Sales playbook'] === 'Sales playbook · 1 card · 1 verified (100%)', 'Lee ' + l['Sales playbook']);
      return `Jo: "${c['IT & Accounts']}", "${c['People & Policies']}" (2 collections). /cards/107 as Jo: "Not found" (JSON request HTTP ${api.status}). Lee: "${l['Sales playbook']}".`;
    },
  },
  {
    phase: 2,
    text: 'KB-101 shows "Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027" and "Updated Tue 13 Oct by Ben Cho: Moved from Cisco AnyConnect to Tailscale". History lists version 2 and version 1, and Compare marks "Install Cisco AnyConnect from the Self Service app." with "-" and "Install Tailscale from tailscale.com/download." with "+".',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const tr = await trustOf(page, 101);
      assert(tr === 'Verified by Ben Cho on Tue 13 Oct · next review by Mon 11 Jan 2027', tr);
      const badge = (await text(page, '#trust .badge')).trim();
      assert(badge === 'Verified', badge);
      const up = (await text(page, '#update-line')).trim();
      assert(up === 'Updated Tue 13 Oct by Ben Cho: Moved from Cisco AnyConnect to Tailscale', up);
      const vers = await page.locator('#history tbody tr').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-version')));
      assert(vers.join(',') === '2,1', 'history ' + vers);
      await submitAndWait(page, page.locator('#history tr[data-version="2"]').getByRole('link', { name: 'Compare' }));
      const lines = (await page.locator('#diff > div').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
      assert(lines.includes('- Install Cisco AnyConnect from the Self Service app.'), 'minus line: ' + lines.join(' / '));
      assert(lines.includes('+ Install Tailscale from tailscale.com/download.'), 'plus line');
      return `Trust: Verified, "${tr}". "${up}". History: versions ${vers.join(', ')}. Compare: ${lines.join(' / ')}`;
    },
  },
  {
    phase: 2,
    text: 'KB-103 shows "Review was due Sun 4 Oct.", KB-104 "Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.", KB-105 "Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October.", KB-109 "Verified by Dana Ruiz on Mon 2 Mar · doesn\'t expire" and KB-112 "Needs a new owner: Kai Brooks is inactive."',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      const want = { 103: 'Review was due Sun 4 Oct.', 104: 'Edited by Sam Okafor on Tue 13 Oct. Waiting for Ben Cho to verify.', 105: 'Flagged by Jo Park on Mon 12 Oct: The meal limit changed to $60 in October.', 109: "Verified by Dana Ruiz on Mon 2 Mar · doesn't expire", 112: 'Needs a new owner: Kai Brooks is inactive.' };
      const ev = [];
      for (const [n, w] of Object.entries(want)) {
        const t = await trustOf(page, n);
        const b = (await text(page, '#trust .badge')).trim();
        assert(t === w, `KB-${n}: ${t}`);
        assert(b === (n === '109' ? 'Verified' : 'Unverified'), `KB-${n} badge ${b}`);
        ev.push(`KB-${n} ${b}: "${t}"`);
      }
      return ev.join('; ');
    },
  },
  {
    phase: 2,
    text: 'Signed in as Sam, KB-104 has no Verify button and a direct request to verify it is refused with "Only the card\'s owner, Ben Cho, can verify it." Signed in as Ben, Verify makes it "Verified by Ben Cho on Wed 14 Oct · next review by Tue 12 Jan 2027", and Collections shows "IT & Accounts · 5 cards · 3 verified (60%)".',
    fn: async ({ page }) => {
      await signInAs(page, 'Sam Okafor');
      await go(page, '/cards/104');
      assert((await page.locator('main').getByRole('button', { name: 'Verify' }).count()) === 0, 'no Verify for Sam');
      const r = await apiAs(page, 'POST', '/cards/104/verify', { form: {} });
      assert(r.msg === "Only the card's owner, Ben Cho, can verify it." && r.status >= 400, `refused ${r.status} ${r.msg}`);
      assert((await trustOf(page, 104)).startsWith('Edited by Sam Okafor'), 'still unverified');
      await signInAs(page, 'Ben Cho');
      await go(page, '/cards/104');
      await submitAndWait(page, page.locator('main').getByRole('button', { name: 'Verify', exact: true }));
      const t = await trustOf(page, 104);
      assert(t === 'Verified by Ben Cho on Wed 14 Oct · next review by Tue 12 Jan 2027', t);
      const c = await collectionsLine(page);
      assert(c['IT & Accounts'] === 'IT & Accounts · 5 cards · 3 verified (60%)', c['IT & Accounts']);
      return `Sam: no Verify button; direct POST /cards/104/verify → HTTP ${r.status} "${r.msg}". Ben clicks Verify: "${t}". Collections: "${c['IT & Accounts']}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Tom, flagging KB-106 with "Is this still 20 days after the new policy?" makes it "Flagged by Tom Bennett on Wed 14 Oct: Is this still 20 days after the new policy?". Flagging it again is refused with "You already flagged this card." Signed in as Ana, a direct request to flag KB-106 is refused with "You own this card. Edit or verify it instead."',
    fn: async ({ page }) => {
      await signInAs(page, 'Tom Bennett');
      await go(page, '/cards/106');
      await page.locator('#flag-reason').fill('Is this still 20 days after the new policy?');
      await submitAndWait(page, page.locator('#flag-form').getByRole('button', { name: 'Flag' }));
      const t = await trustOf(page, 106);
      assert(t === 'Flagged by Tom Bennett on Wed 14 Oct: Is this still 20 days after the new policy?', t);
      let again;
      if (await page.locator('#flag-form').count()) {
        await page.locator('#flag-reason').fill('Second flag attempt here');
        await submitAndWait(page, page.locator('#flag-form').getByRole('button', { name: 'Flag' }));
        again = await errorText(page);
      } else {
        again = (await apiAs(page, 'POST', '/cards/106/flag', { form: { reason: 'Second flag attempt here' } })).msg;
      }
      assert(again === 'You already flagged this card.', 'again: ' + again);
      await signInAs(page, 'Ana Lima');
      const r = await apiAs(page, 'POST', '/cards/106/flag', { form: { reason: 'Owner flagging own card' } });
      assert(r.msg === 'You own this card. Edit or verify it instead.' && r.status >= 400, `Ana ${r.status} ${r.msg}`);
      return `Tom flags KB-106: "${t}". Again: "${again}". Ana direct POST: HTTP ${r.status} "${r.msg}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Ana, publishing an edit of KB-105 without a change note is refused with "Say what changed in 3 to 200 characters." With the body changed from $50 to $60, the note "Meal limit is now $60" and "Verify now" ticked, it becomes version 2, shows "Verified by Ana Lima on Wed 14 Oct · next review by Tue 12 Jan 2027", and Jo\'s flag shows as resolved.',
    fn: async ({ page }) => {
      await signInAs(page, 'Ana Lima');
      const body = 'Upload the receipt in Brex within 30 days.\nMeals are reimbursed up to $60 per person.';
      const e1 = await editCard(page, 105, { body, note: '', verifyNow: true, noRequired: true });
      assert(e1 === 'Say what changed in 3 to 200 characters.', 'no note: ' + e1);
      const e2 = await editCard(page, 105, { body, note: 'Meal limit is now $60', verifyNow: true });
      assert(!e2, 'publish error ' + e2);
      const t = await trustOf(page, 105);
      assert(t === 'Verified by Ana Lima on Wed 14 Oct · next review by Tue 12 Jan 2027', t);
      const vers = await page.locator('#history tbody tr').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-version')));
      assert(vers[0] === '2', 'version 2: ' + vers);
      const flags = await page.locator('#flags li').count();
      assert(flags === 0, 'no open flags');
      const act = await text(page, '#activity');
      assert(/resolved 1 flag/.test(act), 'activity: ' + act.slice(0, 200));
      const b = await text(page, '#card-body');
      assert(b.includes('$60 per person'), 'body $60');
      return `No note: "${e1}". After publish: version ${vers[0]}, "${t}"; open flags: 0; Activity: "${act.split(' · ').slice(0, 3).join(' · ').slice(0, 160)}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Sam, the editor for KB-102 has no "Verify now". After he publishes an edit with the note "Added the sign-in screen steps", KB-102 shows "Edited by Sam Okafor on Wed 14 Oct. Waiting for Ben Cho to verify." and its Activity lists the update by Sam Okafor.',
    fn: async ({ page }) => {
      await signInAs(page, 'Sam Okafor');
      await go(page, '/cards/102/edit');
      assert((await page.locator('#card-editor input[name=verify_now]').count()) === 0, 'no Verify now');
      assert(!(await text(page, '#card-editor')).includes('Verify now'), 'no Verify now text');
      const e = await editCard(page, 102, { body: 'Restart the laptop and click Forgot password on the sign-in screen.\nFollow the steps on the sign-in screen to set a new password.\nIf that fails, message Ben Cho.', note: 'Added the sign-in screen steps' });
      assert(!e, 'err ' + e);
      const t = await trustOf(page, 102);
      assert(t === 'Edited by Sam Okafor on Wed 14 Oct. Waiting for Ben Cho to verify.', t);
      const first = (await page.locator('#activity li').first().innerText()).replace(/\s+/g, ' ');
      assert(first.includes('Sam Okafor') && (await page.locator('#activity li').first().getAttribute('data-event')) === 'updated', 'activity ' + first);
      return `Sam's editor for KB-102 has no Verify now. After publishing: "${t}". Activity first line: "${first}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Jo, opening the draft KB-110 by URL shows "Not found". Signed in as Ana, she publishes it as its owner with "Verify now" ticked: it shows Verified, and Collections shows "People & Policies · 4 cards · 3 verified (75%)".',
    fn: async ({ page }) => {
      await signInAs(page, 'Jo Park');
      await go(page, '/cards/110');
      const t0 = await mainText(page);
      assert(t0.includes('Not found') && !t0.includes('parking'), 'Jo KB-110: ' + t0.slice(0, 100));
      await signInAs(page, 'Ana Lima');
      const e = await editCard(page, 110, { verifyNow: true, action: 'Publish' });
      assert(!e, 'err ' + e);
      await go(page, '/cards/110');
      const b = (await text(page, '#trust .badge')).trim();
      const t = (await text(page, '#trust .trust-text')).trim();
      assert(b === 'Verified', 'badge ' + b);
      const c = await collectionsLine(page);
      assert(c['People & Policies'] === 'People & Policies · 4 cards · 3 verified (75%)', c['People & Policies']);
      return `Jo /cards/110: "Not found". Ana publishes with Verify now: ${b}, "${t}". Collections: "${c['People & Policies']}".`;
    },
  },
  {
    phase: 2,
    text: 'Signed in as Dana, a direct request to make Jo Park the owner of KB-112 is refused with "Jo Park isn\'t an editor of IT & Accounts." Changing its owner to Ben Cho shows "Not verified yet. Waiting for Ben Cho." Signed in as Ben, archiving KB-103 removes it from the IT & Accounts list and its page shows "Archived on Wed 14 Oct by Ben Cho."; restoring it shows "Restored on Wed 14 Oct. Waiting for Ben Cho to verify."',
    fn: async ({ page }) => {
      await signInAs(page, 'Dana Ruiz');
      const jo = await personId(page, 'Jo Park');
      const r = await apiAs(page, 'POST', '/cards/112/owner', { form: { owner_id: jo } });
      assert(r.msg === "Jo Park isn't an editor of IT & Accounts." && r.status >= 400, `${r.status} ${r.msg}`);
      await go(page, '/cards/112');
      await page.locator('#new-owner').selectOption({ label: 'Ben Cho' });
      await submitAndWait(page, page.locator('#owner-form').getByRole('button', { name: 'Change owner' }));
      const t1 = await trustOf(page, 112);
      assert(t1 === 'Not verified yet. Waiting for Ben Cho.', t1);
      await signInAs(page, 'Ben Cho');
      await go(page, '/cards/103');
      await submitAndWait(page, page.locator('#card-actions').getByRole('button', { name: 'Archive' }));
      const arch = await mainText(page);
      assert(arch.includes('Archived on Wed 14 Oct by Ben Cho.'), 'archived line: ' + arch.slice(0, 200));
      await go(page, '/collections');
      await submitAndWait(page, page.locator('#collections').getByRole('link', { name: 'IT & Accounts' }));
      const list = await mainText(page);
      const pubList = await page.locator('main a[href="/cards/103"]').count();
      // Archived tab may list it; the main list must not
      const mainList = (await page.locator('main ul.cards').first().innerText()).replace(/\s+/g, ' ');
      assert(!mainList.includes('KB-103'), 'KB-103 not in list: ' + mainList);
      await go(page, '/cards/103');
      await submitAndWait(page, page.locator('#card-actions').getByRole('button', { name: 'Restore' }));
      const t2 = await trustOf(page, 103);
      assert(t2 === 'Restored on Wed 14 Oct. Waiting for Ben Cho to verify.', t2);
      return `Dana direct POST owner=Jo Park: HTTP ${r.status} "${r.msg}". Owner → Ben Cho: "${t1}". Ben archives KB-103: page shows "Archived on Wed 14 Oct by Ben Cho."; IT & Accounts list: ${mainList.slice(0, 200)}. Restored: "${t2}".`;
    },
  },
];
